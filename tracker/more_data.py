"""Extra data for the insights: game changes (updates, new titles/thumbnails), comment texts and
leaderboards of your games, and Astrocade's popular search suggestions."""
import json
import logging
import string
import time

from . import api, db, scraper

log = logging.getLogger("more_data")

SCHEMA = """
CREATE TABLE IF NOT EXISTS game_changes(
  game_id TEXT, ts INTEGER, field TEXT, old TEXT, new TEXT
);
CREATE INDEX IF NOT EXISTS ix_changes_game ON game_changes(game_id, ts);

CREATE TABLE IF NOT EXISTS comments(
  id TEXT PRIMARY KEY, game_id TEXT, parent_id TEXT, username TEXT, text TEXT,
  created INTEGER, likes INTEGER, replies INTEGER, first_seen INTEGER
);
CREATE INDEX IF NOT EXISTS ix_comments_game ON comments(game_id, created);

CREATE TABLE IF NOT EXISTS lb_snapshots(
  game_id TEXT, ts INTEGER, rank INTEGER, username TEXT, score REAL,
  PRIMARY KEY(game_id, ts, rank)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS search_snapshots(
  ts INTEGER, prefix TEXT, rank INTEGER, type TEXT, item_id TEXT, name TEXT,
  PRIMARY KEY(ts, prefix, rank)
) WITHOUT ROWID;
"""

TRACKED_FIELDS = ("title", "thumbnail", "description", "last_published")
HOURLY = 3600
SEARCH_PREFIXES = list(string.ascii_lowercase) + ["steal", "escape", "obby", "tycoon", "roll", "grow", "pet", "brain", "merge", "idle"]


def ensure_schema(con):
    con.executescript(SCHEMA)
    cols = {r[1] for r in con.execute("PRAGMA table_info(game_snapshots)")}
    if "comments" not in cols:
        con.execute("ALTER TABLE game_snapshots ADD COLUMN comments INTEGER")


def record_changes(con, game_id, old, rec, ts):
    """Log changed title / thumbnail / description / publish time of a known game."""
    for f in TRACKED_FIELDS:
        a, b = old.get(f), rec.get(f)
        if a is None or b is None or a == b:
            continue
        if f == "last_published" and abs(int(b) - int(a)) < 60:
            continue
        con.execute("INSERT INTO game_changes(game_id, ts, field, old, new) VALUES(?,?,?,?,?)",
                    (game_id, ts, f, str(a), str(b)))


def _due(con, key, every):
    return time.time() - int(db.get_meta(con, key, 0) or 0) >= every


def collect_comments(con, lock, game_ids):
    """Newest comments (and their reply counts) of the given games."""
    now = db.now()
    got = 0
    for gid in game_ids:
        try:
            data = api.comments(gid, "newest", page_size=100)
        except scraper.FetchError as e:
            log.info("comments %s: %s", gid, e)
            continue
        rows = data.get("comments", [])
        with lock:
            for c in rows:
                con.execute("""INSERT INTO comments(id, game_id, parent_id, username, text, created, likes, replies, first_seen)
                               VALUES(?,?,?,?,?,?,?,?,?)
                               ON CONFLICT(id) DO UPDATE SET likes=excluded.likes, replies=excluded.replies, text=excluded.text""",
                            (c.get("id"), gid, c.get("parentId"), c.get("username"), c.get("text"),
                             int((c.get("timestamp") or 0) / 1000), c.get("likeCount"), c.get("replyCount"), now))
            con.commit()
        got += len(rows)
    return got


def collect_leaderboards(con, lock, game_ids):
    now = db.now()
    for gid in game_ids:
        try:
            entries = api.leaderboard(gid, 10)
        except scraper.FetchError:
            continue
        with lock:
            for i, e in enumerate(entries, 1):
                try:
                    score = float(e.get("score"))
                except (TypeError, ValueError):
                    continue
                con.execute("INSERT OR REPLACE INTO lb_snapshots(game_id, ts, rank, username, score) VALUES(?,?,?,?,?)",
                            (gid, now, i, e.get("username"), score))
            con.commit()


def collect_search(con, lock):
    """What Astrocade's search suggests for common prefixes: a cheap popularity signal."""
    now = db.now()
    n = 0
    for prefix in SEARCH_PREFIXES:
        try:
            items = api.suggest(prefix)
        except Exception:
            continue
        with lock:
            for i, s in enumerate(items, 1):
                con.execute("INSERT OR REPLACE INTO search_snapshots(ts, prefix, rank, type, item_id, name) VALUES(?,?,?,?,?,?)",
                            (now, prefix, i, s.get("type"), s.get("id"), s.get("name")))
            con.commit()
        n += len(items)
        time.sleep(0.3)
    return n


def collect(con, lock, me):
    """Called once per collection cycle; each part runs on its own schedule."""
    notes = []
    mine = [r[0] for r in con.execute("SELECT game_id FROM games WHERE is_mine=1 AND gone=0 AND plays IS NOT NULL")]
    watched = [r[0] for r in con.execute(
        "SELECT key FROM watchlist WHERE kind='game'")] if con.execute(
        "SELECT 1 FROM sqlite_master WHERE name='watchlist'").fetchone() else []
    if _due(con, "comments_ts", HOURLY):
        ids = [r[0] for r in con.execute(
            f"SELECT game_id FROM games WHERE game_id IN ({','.join('?' * len(mine + watched))}) AND COALESCE(comments,0) > 0",
            mine + watched)] if mine + watched else []
        n = collect_comments(con, lock, ids)
        with lock:
            db.set_meta(con, "comments_ts", db.now())
            con.commit()
        notes.append(f"{n} comments")
    if _due(con, "lb_ts", HOURLY):
        ids = [r[0] for r in con.execute(
            f"SELECT game_id FROM games WHERE game_id IN ({','.join('?' * len(mine))}) AND has_leaderboard=1", mine)] if mine else []
        collect_leaderboards(con, lock, ids)
        with lock:
            db.set_meta(con, "lb_ts", db.now())
            con.commit()
    if _due(con, "search_ts", 24 * HOURLY):
        n = collect_search(con, lock)
        with lock:
            db.set_meta(con, "search_ts", db.now())
            con.commit()
        notes.append(f"{n} search suggestions")
    return notes


def flagged_scores(con, game_id, me=None):
    """Leaderboard entries that are almost certainly not real (cheated or overflow)."""
    last = con.execute("SELECT MAX(ts) FROM lb_snapshots WHERE game_id=?", (game_id,)).fetchone()[0]
    if not last:
        return []
    rows = [dict(r) for r in con.execute(
        "SELECT rank, username, score FROM lb_snapshots WHERE game_id=? AND ts=? ORDER BY rank", (game_id, last))]
    scores = sorted(r["score"] for r in rows if r["score"] is not None)
    if len(scores) < 3:
        return []
    median = scores[len(scores) // 2]
    out = []
    for r in rows:
        s = r["score"]
        if s is None:
            continue
        # compared with the rest of the top 10, not with a fixed number: incremental games
        # legitimately reach scores in the quadrillions
        others = sorted(x["score"] for x in rows if x is not r and x["score"] is not None)
        ref = others[len(others) // 2] if others else median
        if ref > 0 and s > 1000 * ref and (r["username"] or "").lower() != (me or "").lower():
            out.append(r)
    return out


def json_load(v):
    try:
        return json.loads(v) if v else None
    except ValueError:
        return None
