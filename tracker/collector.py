"""Collection cycles: decide what to fetch, fetch it in parallel, store snapshots."""
import json
import logging
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed

from . import api, db, external, scraper, traffic, forecast, more_data, alerts

log = logging.getLogger("collector")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CONFIG_PATH = os.path.join(ROOT, "config.json")

DEFAULTS = {
    "username": "featherr",
    "port": 8765,
    "cycle_minutes": 10,
    "catalogue_refresh_hours": 4,
    "concurrency": 4,
    "sitemap_refresh_hours": 12,
    "categories": "auto",
    "my_game_ids": [],
}
CREATOR_SNAPSHOT_HEARTBEAT = 60 * 60  # store an unchanged value at most once an hour


def load_config():
    cfg = dict(DEFAULTS)
    try:
        with open(CONFIG_PATH, encoding="utf-8") as f:
            cfg.update(json.load(f))
    except FileNotFoundError:
        pass
    return cfg


# ---------------------------------------------------------------- storage

def store_game(con, rec, me, ts_now, tracked=None, slug=None):
    """Upsert a game record + snapshot + its creator. Returns True if the game is new.

    Astrocade sometimes serves an older cached number. Play counts never go down, so a value
    lower than the one we already have is treated as stale and ignored.
    """
    gid = rec["game_id"]
    row = con.execute("SELECT data_ts, plays, likes, comments, title, thumbnail, description, last_published FROM games WHERE game_id=?",
                      (gid,)).fetchone()
    is_new = row is None
    is_mine = 1 if (rec.get("username") or "").lower() == me.lower() else 0
    if is_new:
        con.execute(
            "INSERT INTO games(game_id, first_seen, tracked, is_mine) VALUES(?,?,?,?)",
            (gid, ts_now, 1 if (tracked or is_mine) else 0, is_mine))
    prev_plays = row["plays"] if row else None
    prev_ts = (row["data_ts"] if row else None) or 0
    stale = rec["plays"] is None or (prev_plays is not None and rec["plays"] < prev_plays)
    likes = rec["likes"] if rec["likes"] is not None else (row["likes"] if row else None)
    comments = rec["comments"] if rec["comments"] is not None else (row["comments"] if row else None)
    if not stale:
        ts = max(rec["data_ts"], prev_ts)
        if row is not None:
            more_data.record_changes(con, gid, dict(row), rec, ts)
        con.execute("""
          UPDATE games SET title=?, description=?, username=?, owner_id=?, thumbnail=?, created_at=?,
            first_published=?, last_published=?, is_remix=?, base_game_id=?, review_status=?,
            has_leaderboard=?, plays=?, shares=MAX(COALESCE(shares,0), ?), remix_count=?, likes=?, comments=?,
            data_ts=?, is_mine=MAX(is_mine, ?), tracked=MAX(tracked, ?), gone=0, fetch_errors=0,
            slug=COALESCE(?, slug)
          WHERE game_id=?""",
            (rec["title"], rec["description"], rec["username"], rec["owner_id"], rec["thumbnail"],
             rec["created_at"], rec["first_published"], rec["last_published"], rec["is_remix"],
             rec["base_game_id"], rec["review_status"], rec["has_leaderboard"], rec["plays"],
             rec["shares"] or 0, rec["remix_count"], likes, comments, ts, is_mine, is_mine, slug, gid))
        if prev_plays is None or rec["plays"] != prev_plays or ts > prev_ts:
            con.execute(
                "INSERT OR REPLACE INTO game_snapshots(game_id, ts, plays, shares, remix_count, likes, comments) VALUES(?,?,?,?,?,?,?)",
                (gid, ts, rec["plays"], rec["shares"], rec["remix_count"], rec["likes"], comments))
    else:
        con.execute("UPDATE games SET likes=?, comments=?, gone=0, fetch_errors=0, slug=COALESCE(?, slug) WHERE game_id=?",
                    (likes, comments, slug, gid))
    if rec.get("extra"):
        con.execute("UPDATE games SET extra=? WHERE game_id=?", (json.dumps(rec["extra"]), gid))
    store_creator(con, rec["creator"], rec["data_ts"], ts_now)
    return is_new


def store_creator(con, c, data_ts, ts_now):
    name = c.get("username")
    if not name or c.get("total_plays") is None:
        return
    row = con.execute("SELECT total_plays, data_ts, snap_ts FROM creators WHERE username=?", (name,)).fetchone()
    if row is None:
        con.execute("INSERT INTO creators(username, first_seen) VALUES(?,?)", (name, ts_now))
        row = {"total_plays": None, "data_ts": None, "snap_ts": None}
    if row["total_plays"] is not None and c["total_plays"] < row["total_plays"]:
        return  # stale cached value
    ts = max(data_ts, row["data_ts"] or 0)
    con.execute("""UPDATE creators SET owner_id=?, avatar=COALESCE(?, avatar), total_plays=?, followers=?,
                   followees=?, friends=?, data_ts=? WHERE username=?""",
                (c["owner_id"], c["avatar"], c["total_plays"], c["followers"], c["followees"],
                 c["friends"], ts, name))
    if "bio" in c:
        con.execute("UPDATE creators SET bio=?, background=? WHERE username=?", (c.get("bio"), c.get("background"), name))
    changed = row["total_plays"] is None or c["total_plays"] != row["total_plays"]
    snap_ts = row["snap_ts"] or 0
    if changed or ts >= snap_ts + CREATOR_SNAPSHOT_HEARTBEAT:
        con.execute("INSERT OR REPLACE INTO creator_snapshots(username, ts, total_plays, followers) VALUES(?,?,?,?)",
                    (name, ts, c["total_plays"], c["followers"]))
        con.execute("UPDATE creators SET snap_ts=? WHERE username=?", (ts, name))


def read_game(game_id, slug=None):
    """Live numbers for one game: Astrocade's JSON API (small), or its page if the API fails."""
    try:
        return api.game(game_id)
    except scraper.FetchError as e:
        if e.status == 404:
            raise
        return scraper.fetch_game(game_id, slug, fresh=True)


# ---------------------------------------------------------------- collector

class Collector:
    def __init__(self):
        self.cfg = load_config()
        self.con = db.connect()
        self.lock = threading.Lock()
        self.wake = threading.Event()
        self.stop = threading.Event()
        self.state = {"running": False, "phase": "idle", "progress": 0, "total": 0,
                      "last_cycle": None, "next_cycle": None, "last_error": None}
        self._seed_my_games()
        external.ensure_schema(self.con)
        self.con.executescript(traffic.SCHEMA)
        forecast.ensure_schema(self.con)
        more_data.ensure_schema(self.con)
        alerts.ensure_schema(self.con)
        self.con.commit()

    def _seed_my_games(self):
        ts = db.now()
        for gid in self.cfg.get("my_game_ids", []):
            self.con.execute("INSERT OR IGNORE INTO games(game_id, first_seen, tracked, is_mine) VALUES(?,?,1,1)",
                             (gid, ts))
            self.con.execute("UPDATE games SET tracked=1, is_mine=1 WHERE game_id=?", (gid,))
        self.con.commit()

    # -- public controls
    def trigger(self):
        self.wake.set()

    def track(self, game_id, tracked=True):
        with self.lock:
            ts = db.now()
            self.con.execute("INSERT OR IGNORE INTO games(game_id, first_seen) VALUES(?,?)", (game_id, ts))
            self.con.execute("UPDATE games SET tracked=? WHERE game_id=?", (1 if tracked else 0, game_id))
            self.con.commit()
        if tracked:
            try:
                rec = read_game(game_id)
                with self.lock:
                    store_game(self.con, rec, self.cfg["username"], db.now(), tracked=True)
                    self.con.commit()
                return rec
            except scraper.FetchError as e:
                return {"error": str(e)}
        return None

    def sync_creator(self, username):
        """Read a creator's profile and ALL their public games from Astrocade's API.

        Works for any username, including creators the tracker has never seen.
        Returns {"username", "games"} or None if the username does not exist."""
        u = api.user(username)
        if not u:
            return None
        ts = db.now()
        raws = api.user_games(u["userId"])
        me = self.cfg["username"]
        mine = (u.get("username") or "").lower() == me.lower()
        with self.lock:
            store_creator(self.con, api.creator_record(u), ts, ts)
            for raw in raws:
                rec = scraper.normalize_game(raw, ts)
                store_game(self.con, rec, me, ts, tracked=mine)
                self.con.execute("UPDATE games SET last_fetch=? WHERE game_id=?", (ts, rec["game_id"]))
            # the profile total is authoritative: store it again after the games (which carry it too)
            store_creator(self.con, api.creator_record(u), ts, ts)
            self.con.commit()
        return {"username": u.get("username"), "games": len(raws)}

    def ensure_game(self, game_id):
        """Read one game from the API if the tracker does not know it yet (e.g. picked from search)."""
        if self.con.execute("SELECT 1 FROM games WHERE game_id=? AND plays IS NOT NULL", (game_id,)).fetchone():
            return True
        raw = api.game_raw(game_id)
        ts = db.now()
        with self.lock:
            store_game(self.con, scraper.normalize_game(raw, ts), self.cfg["username"], ts)
            self.con.execute("UPDATE games SET last_fetch=? WHERE game_id=?", (ts, game_id))
            self.con.commit()
        return True

    def refresh_creator(self, username, limit=60):
        """Re-read one creator live (used when a report is opened). API first, pages as fallback."""
        try:
            r = self.sync_creator(username)
            if r:
                return r["games"]
        except scraper.FetchError as e:
            log.warning("API refresh of %s failed (%s), reading pages instead", username, e)
        ids = [r[0] for r in self.con.execute(
            "SELECT game_id FROM games WHERE username=? COLLATE NOCASE AND gone=0 ORDER BY plays DESC LIMIT ?",
            (username, limit))]
        done = 0
        with ThreadPoolExecutor(max_workers=self.cfg["concurrency"]) as pool:
            for fut in as_completed([pool.submit(scraper.fetch_game, gid, None, True) for gid in ids]):
                try:
                    rec = fut.result()
                except Exception:
                    continue
                with self.lock:
                    store_game(self.con, rec, self.cfg["username"], db.now())
                    self.con.execute("UPDATE games SET last_fetch=? WHERE game_id=?", (db.now(), rec["game_id"]))
                done += 1
        with self.lock:
            self.con.commit()
        return done

    def run_forever(self):
        interval = max(2, int(self.cfg["cycle_minutes"])) * 60
        while not self.stop.is_set():
            started = time.time()
            try:
                self.cycle()
            except Exception as e:  # keep the loop alive no matter what
                log.exception("cycle failed")
                self.state["last_error"] = f"{type(e).__name__}: {e}"
            self.state["next_cycle"] = int(started + interval)
            self.wake.wait(max(5, started + interval - time.time()))
            self.wake.clear()

    def categories(self):
        """Category slugs to read. With "categories": "auto", probe the known slugs once a day."""
        cfg_cats = self.cfg.get("categories", "auto")
        if isinstance(cfg_cats, list) and cfg_cats:
            return cfg_cats
        known = json.loads(db.get_meta(self.con, "categories", "[]") or "[]")
        last = int(db.get_meta(self.con, "categories_ts", 0) or 0)
        if known and time.time() - last < 24 * 3600:
            return known
        self.state["phase"] = "Finding categories"
        cands = list(dict.fromkeys(known + scraper.CATEGORY_CANDIDATES))
        found = []

        def probe(c):
            try:
                return c, len(scraper.fetch_category(c))
            except scraper.FetchError:
                return c, 0
        with ThreadPoolExecutor(max_workers=self.cfg["concurrency"]) as pool:
            for c, n in pool.map(probe, cands):
                if n:
                    found.append(c)
        if found:
            with self.lock:
                db.set_meta(self.con, "categories", json.dumps(found))
                db.set_meta(self.con, "categories_ts", db.now())
                self.con.commit()
            log.info("categories: %s", found)
            return found
        return known or ["trending", "top_picks"]

    # -- one cycle
    def cycle(self):
        cfg = self.cfg
        me = cfg["username"]
        st = self.state
        st.update(running=True, phase="starting", progress=0, total=0, last_error=None)
        run_id = self.con.execute("INSERT INTO runs(started, kind) VALUES(?, 'cycle')", (db.now(),)).lastrowid
        self.con.commit()
        ok = failed = new_games = 0
        notes = []
        try:
            # 1) sitemap refresh (discovers the site's game catalogue)
            last_sm = int(db.get_meta(self.con, "sitemap_ts", 0) or 0)
            if time.time() - last_sm > cfg["sitemap_refresh_hours"] * 3600:
                st["phase"] = "Reading sitemap"
                try:
                    games, profiles = scraper.fetch_sitemap()
                    ts = db.now()
                    with self.lock:
                        for gid, (slug, lastmod) in games.items():
                            if self.con.execute("INSERT OR IGNORE INTO games(game_id, slug, first_seen, in_sitemap, sitemap_lastmod) VALUES(?,?,?,1,?)",
                                                (gid, slug, ts, lastmod)).rowcount:
                                new_games += 1
                            else:
                                self.con.execute("UPDATE games SET slug=?, in_sitemap=1, sitemap_lastmod=? WHERE game_id=?",
                                                 (slug, lastmod, gid))
                        db.set_meta(self.con, "sitemap_ts", ts)
                        db.set_meta(self.con, "sitemap_games", len(games))
                        db.set_meta(self.con, "sitemap_profiles", len(profiles))
                        self.con.commit()
                    notes.append(f"sitemap {len(games)} games")
                except scraper.FetchError as e:
                    notes.append(f"sitemap failed: {e}")

            # 1b) data the GitHub collector gathered while this PC was off
            if (cfg.get("cloud") or {}).get("repo"):
                st["phase"] = "Importing data collected in the cloud"
                try:
                    from . import cloud_sync
                    r = cloud_sync.sync(self.con, self.lock, cfg)
                    if r and r["files"]:
                        notes.append(f"cloud: {r['files']} files, {r['games']} game readings")
                except Exception as e:
                    log.warning("cloud import failed: %s", e)
                    notes.append(f"cloud import: {e}")

            # 2) category charts (Discover More, Players' Choice, genres...) - ranks, likes, comments
            cats = self.categories()
            st.update(phase=f"Reading {len(cats)} categories", total=len(cats), progress=0)
            chart_ts = db.now()
            with ThreadPoolExecutor(max_workers=cfg["concurrency"]) as pool:
                futs = {pool.submit(scraper.fetch_category, c): c for c in cats}
                for fut in as_completed(futs):
                    cat = futs[fut]
                    st["progress"] += 1
                    try:
                        items = fut.result()
                    except scraper.FetchError as e:
                        failed += 1
                        notes.append(f"{cat}: {e}")
                        continue
                    ts = db.now()
                    with self.lock:
                        for rank, rec in enumerate(items, 1):
                            new_games += store_game(self.con, rec, me, ts)
                            self.con.execute("INSERT OR IGNORE INTO chart_snapshots(ts, category, rank, game_id, plays) VALUES(?,?,?,?,?)",
                                             (chart_ts, cat, rank, rec["game_id"], rec["plays"]))
                        self.con.commit()
                    ok += 1

            # 3) tracked games (mine + pinned) every cycle, plus a rolling batch of the catalogue sized so
            #    every game is re-read every `catalogue_refresh_hours`. All pages are read live (not from
            #    Astrocade's CDN cache) so every game's numbers are equally fresh.
            st.update(phase="Reading your profile", total=0, progress=0)
            api_ok = False
            try:
                r = self.sync_creator(me)
                api_ok = bool(r)
                ok += 1
                if r:
                    notes.append(f"your {r['games']} games")
            except scraper.FetchError as e:
                notes.append(f"API: {e}")
            tracked = [r[0] for r in self.con.execute(
                "SELECT game_id FROM games WHERE (tracked=1 OR is_mine=1) AND gone=0"
                + (" AND is_mine=0" if api_ok else ""))]
            catalogue = self.con.execute(
                "SELECT COUNT(*) FROM games WHERE tracked=0 AND is_mine=0 AND gone=0").fetchone()[0]
            cycles_per_pass = max(1, cfg.get("catalogue_refresh_hours", 4) * 60 / max(1, cfg["cycle_minutes"]))
            batch = int(catalogue / cycles_per_pass) + 1
            # until most games have been read twice (needed for growth numbers), read in big batches
            sparse = self.con.execute(
                """SELECT COUNT(*) FROM games g WHERE g.gone=0 AND g.tracked=0 AND g.is_mine=0
                   AND (SELECT COUNT(*) FROM game_snapshots s WHERE s.game_id=g.game_id) < 2""").fetchone()[0]
            if sparse > catalogue * 0.1:
                batch = max(batch, cfg.get("initial_sweep_batch_size", 600))
            sweep = [(r[0], r[1]) for r in self.con.execute(
                """SELECT game_id, slug FROM games WHERE tracked=0 AND is_mine=0
                     AND (gone=0 OR COALESCE(last_fetch, 0) < ?)
                   ORDER BY COALESCE(last_fetch, 0) ASC, in_sitemap DESC LIMIT ?""", (db.now() - 86400, batch))]
            jobs = [(gid, None, True) for gid in tracked] + [(gid, slug, True) for gid, slug in sweep]
            st.update(phase="Reading game pages", total=len(jobs), progress=0)

            with ThreadPoolExecutor(max_workers=cfg["concurrency"]) as pool:
                futs = {pool.submit(read_game, gid, slug): (gid, slug) for gid, slug, _fresh in jobs}
                for fut in as_completed(futs):
                    gid, slug = futs[fut]
                    ts = db.now()
                    with self.lock:
                        try:
                            rec = fut.result()
                            new_games += store_game(self.con, rec, me, ts, slug=slug)
                            ok += 1
                        except scraper.FetchError as e:
                            failed += 1
                            gone = 1 if e.status == 404 else 0
                            self.con.execute("UPDATE games SET fetch_errors=fetch_errors+1, gone=MAX(gone, ?) WHERE game_id=?",
                                             (gone, gid))
                        except Exception as e:
                            failed += 1
                            log.warning("parse error %s: %s", gid, e)
                            self.con.execute("UPDATE games SET fetch_errors=fetch_errors+1 WHERE game_id=?", (gid,))
                        self.con.execute("UPDATE games SET last_fetch=? WHERE game_id=?", (ts, gid))
                        st["progress"] += 1
                        if st["progress"] % 25 == 0:
                            self.con.commit()
                with self.lock:
                    self.con.commit()

            # 4) outside signals (site rank, app stores, Discord, news, uptime) and site-wide daily plays
            st.update(phase="Reading site traffic signals", total=0, progress=0)
            done, bad = external.collect(self.con, self.lock)
            if bad:
                notes.extend(bad)
            if time.time() - int(db.get_meta(self.con, "daily_ts", 0) or 0) > 3600:
                st["phase"] = "Calculating site-wide plays per day"
                with self.lock:
                    traffic.compute_daily(self.con)
                    db.set_meta(self.con, "daily_ts", db.now())
                    self.con.commit()

            # 4a) comments and leaderboards of your games (hourly), search suggestions (daily)
            st["phase"] = "Reading comments, leaderboards and search"
            try:
                notes.extend(more_data.collect(self.con, self.lock, me))
            except Exception as e:
                log.exception("extra data failed")
                notes.append(f"extra data: {e}")

            # 4b) outlook: retrain the growth model twice a day, re-forecast every game each cycle
            st["phase"] = "Forecasting which games grow or lose players"
            try:
                forecast.refresh(self.con, self.lock)
            except Exception as e:  # never let the model break data collection
                log.exception("forecast failed")
                notes.append(f"forecast: {e}")

            try:
                from . import live
                live.write_games_file(self.con, me)
            except Exception as e:
                notes.append(f"games file: {e}")

            # 4c) alerts (category, outlook, milestones, comments, competitors) and the weekly report
            st["phase"] = "Checking alerts"
            try:
                alerts.check(self.con, self.lock, me)
            except Exception as e:
                log.exception("alerts failed")
                notes.append(f"alerts: {e}")
            try:
                from . import weekly
                weekly.maybe_run(self.con, self.lock, me, self.cfg.get("port", 8765))
            except Exception as e:
                log.exception("weekly report failed")
                notes.append(f"weekly report: {e}")

            # 5) platform-wide totals for the history chart
            with self.lock:
                row = self.con.execute(
                    "SELECT COUNT(*) g, COALESCE(SUM(plays),0) p FROM games WHERE plays IS NOT NULL AND gone=0").fetchone()
                cr = self.con.execute("SELECT COUNT(*) FROM creators").fetchone()[0]
                self.con.execute("INSERT OR REPLACE INTO platform_snapshots(ts, games, creators, total_plays) VALUES(?,?,?,?)",
                                 (db.now(), row["g"], cr, row["p"]))
                self.con.commit()
        finally:
            with self.lock:
                self.con.execute("UPDATE runs SET finished=?, ok=?, failed=?, new_games=?, note=? WHERE id=?",
                                 (db.now(), ok, failed, new_games, "; ".join(notes), run_id))
                self.con.commit()
            st.update(running=False, phase="idle", last_cycle=db.now())
            log.info("cycle done ok=%s failed=%s new=%s %s", ok, failed, new_games, notes)
