"""Astro Squad: a public page about four Astrocade creators.

    python3 squad/build.py [site/squad]

Runs after the main tracker in the same workflow and uses its database for the history (public
play counts it has read since November 2026). It reads the four profiles again from Astrocade's
public API and writes data.json and history.json next to the page.

This output is NOT encrypted, on purpose. So only the creators listed in squad/config.json go in,
only their public games, and nothing about individual players: no commenter names, no follower
names, no leaderboard names. Nothing else from the tracker's database may be added here.
"""
import bisect
import collections
import concurrent.futures as cf
import json
import os
import re
import shutil
import sys
import time
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))

from tracker import api, db  # noqa: E402
from tracker.scraper import category_label  # noqa: E402

TZ = ZoneInfo("Europe/Berlin")
HOUR, DAY = 3600, 86400
SCHEMA = """
CREATE TABLE IF NOT EXISTS sq_creator(owner_id TEXT, ts INTEGER, plays INTEGER, followers INTEGER, following INTEGER,
  friends INTEGER, likes INTEGER, shares INTEGER, comments INTEGER, remixes INTEGER, games INTEGER, rank INTEGER,
  PRIMARY KEY(owner_id, ts)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS sq_game(game_id TEXT, ts INTEGER, plays INTEGER, likes INTEGER, shares INTEGER,
  comments INTEGER, remixes INTEGER, PRIMARY KEY(game_id, ts)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS sq_comment(id TEXT PRIMARY KEY, game_id TEXT, ts INTEGER, likes INTEGER, replies INTEGER,
  lang TEXT, own INTEGER, text TEXT);
CREATE INDEX IF NOT EXISTS ix_sq_comment ON sq_comment(game_id);
CREATE TABLE IF NOT EXISTS sq_update(game_id TEXT, ts INTEGER, PRIMARY KEY(game_id, ts)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS sq_state(key TEXT PRIMARY KEY, value TEXT);
"""
GAME_STEPS = [1000, 5000, 10000, 25000, 50000, 100000, 250000, 500000, 1000000, 1500000, 2000000, 3000000, 5000000, 10000000]


def num(v):
    try:
        return int(v or 0)
    except (TypeError, ValueError):
        return 0


def state(con, key, value=None):
    if value is None:
        r = con.execute("SELECT value FROM sq_state WHERE key=?", (key,)).fetchone()
        return json.loads(r[0]) if r else None
    con.execute("INSERT OR REPLACE INTO sq_state VALUES(?,?)", (key, json.dumps(value)))


# ---------------------------------------------------------------- reading

def read_creator(c):
    games = api.user_games(c["id"])
    name = next((g.get("username") for g in games if g.get("username")), c["name"])
    user = api.user(name) or {}
    lists = {}
    for kind in ("followers", "following"):
        try:
            lists[kind] = {u.get("userId") for u in api.follows(c["id"], kind, 5000)}
        except Exception:  # noqa: BLE001
            lists[kind] = set()
    return {"cfg": c, "name": name, "user": user, "games": games, **lists}


def read_comments(con, games, budget=150):
    """New comments of every game whose comment count changed. No commenter names are kept."""
    seen = state(con, "comment_counts") or {}
    owner = {g["gameId"]: g.get("username") for g in games}
    todo = [g for g in games if num(g.get("commentsCount")) and seen.get(g["gameId"]) != num(g.get("commentsCount"))]
    todo.sort(key=lambda g: -num(g.get("commentsCount")))
    end = time.time() + budget

    def one(g):
        gid, token, rows = g["gameId"], None, []
        for _ in range(6 if gid not in seen else 2):
            if time.time() > end:
                return gid, rows, False
            p = {"gameId": gid, "pageSize": 100, "sortBy": "newest"}
            if token:
                p["paginationToken"] = token
            try:
                page = api.get("/comments", p, timeout=15, retries=2)
            except Exception:  # noqa: BLE001
                return gid, rows, False
            rows += page.get("comments") or []
            token = page.get("paginationToken")
            if not token or not page.get("comments"):
                break
        return gid, rows, True
    n = 0
    with cf.ThreadPoolExecutor(6) as ex:
        for gid, rows, done in ex.map(one, todo):
            for c in rows:
                con.execute("INSERT INTO sq_comment VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET "
                            "likes=excluded.likes, replies=excluded.replies",
                            (c.get("id"), gid, num(c.get("timestamp")) // 1000, num(c.get("likeCount")), num(c.get("replyCount")),
                             c.get("language"), 1 if c.get("username") == owner[gid] else 0, c.get("text") or ""))
            n += len(rows)
            if done:
                seen[gid] = next(num(g.get("commentsCount")) for g in todo if g["gameId"] == gid)
    state(con, "comment_counts", seen)
    return n


# ---------------------------------------------------------------- series

class Series:
    """A counter that only goes up, readable at any moment by straight lines between readings."""

    def __init__(self, rows):
        best, self.t, self.v = None, [], []
        for t, v in sorted((int(t), v) for t, v in rows if v is not None):
            best = v if best is None else max(best, v)
            if self.t and self.t[-1] == t:
                self.v[-1] = best
            else:
                self.t.append(t)
                self.v.append(best)

    def at(self, t):
        if not self.t or t < self.t[0]:
            return None
        if t >= self.t[-1]:
            return self.v[-1]
        i = bisect.bisect_right(self.t, t)
        a, b = self.t[i - 1], self.t[i]
        return self.v[i - 1] + (self.v[i] - self.v[i - 1]) * (t - a) / (b - a)

    def gain(self, seconds):
        """Growth over the last N seconds, or None if the history is shorter."""
        if not self.t:
            return None
        end = self.t[-1]
        a = self.at(end - seconds)
        return None if a is None else round(self.v[-1] - a)

    def crossed(self, level):
        """When the counter passed a level, or None if it was already above it when first read."""
        i = bisect.bisect_left(self.v, level)
        if i == 0 or i >= len(self.v):
            return None
        a, b = self.v[i - 1], self.v[i]
        return round(self.t[i - 1] + (self.t[i] - self.t[i - 1]) * ((level - a) / (b - a) if b > a else 1))


def without_removed(rows):
    """A creator's total falls when a game is deleted. If it stays lower, take the missing plays out
    of the older readings too, so the growth around that moment is right and the end is today's total.
    Short dips are only an older cached answer and are left to Series."""
    rows = sorted((int(t), v) for t, v in rows if v is not None)
    out, best = [], None
    for i, (t, v) in enumerate(rows):
        if best is not None and v < best - 500:
            later = [x for a, x in rows[i:] if a - t <= 4 * HOUR]
            if len(later) > 1 and rows[-1][0] - t > 4 * HOUR and max(later) < best - (best - v) * 0.5:
                gap = best - v
                out = [(a, max(0, x - gap)) for a, x in out]
                best = v
        best = v if best is None else max(best, v)
        out.append((t, v))
    return out


def midnight(ts, shift=0):
    d = datetime.fromtimestamp(ts, TZ).date() + timedelta(days=shift)
    return int(datetime(d.year, d.month, d.day, tzinfo=TZ).timestamp())


def r(v):
    return None if v is None else round(v)


# ---------------------------------------------------------------- comments in numbers

EMOJI = re.compile("[\U0001F300-\U0001FAFF\u2600-\u27BF\u2B50\u2764]")
WORD = re.compile(r"[^\W\d_]{3,}", re.U)
STOP = set("""the and you for this that with are was but not have its it's can your just all get got one out what how why when who
they them there then than too very has had him her his she our from will would could should did does dont don't didnt cant im ive
like game games play make made more some much any even also only really about into been because were want wants need needs give
que con por para una los las este esta muy pero como mas más sin del nao não você voce uma com isso essa esse jogo juego und ich
das ist der die mit nicht ein eine auf les des est pas une dans pour sur jeu mais der het een dit bir ama için ini yang dan itu
saya aku main yg gak omg lol""".split())
GOOD = set("""love loved best good great amazing awesome fun cool nice cute wow perfect fire goat favorite favourite addictive
beautiful peak epic enjoy enjoyed fantastic incredible super masterpiece bueno buenísimo encanta genial divertido bom ótimo amei
legal melhor bonito gut geil toll super génial adore bagus keren seru""".split())
BAD = set("""bad boring trash worst hate sucks suck terrible awful broken laggy lag glitch bug bugs buggy ugly cringe annoying
unfair slop malo aburrido basura feo ruim chato lixo pior schlecht langweilig nul moche jelek""".split())
RATED = {"en", "es", "pt", "de", "fr", "id"}  # the languages the word lists cover
ASK = re.compile(r"\b(add|please|pls|plz|update|part 2|more levels|can you|could you|should add|make it)\b", re.I)
# comments are only shown if nothing in them could point to a person
UNSAFE = re.compile(r"\d|@|#|http|www|\.com|snap|insta|insta|tiktok|discord|whats|phone|number|years? old|year old|my name|i am|"
                    r"i'm|im |live in|school|follow|friend|sub |subscribe|channel|sex|porn|nude|kill|suicid|die|dead|f+u+c+k|shit|bitch|"
                    r"\bass\b|dick|cock|cunt|nigg|fag|gay|retard|rape|hitler|nazi|hate|stupid|idiot", re.I)


def comment_stats(con, ids, now):
    q = ",".join("?" * len(ids))
    rows = con.execute(f"SELECT game_id, ts, likes, replies, lang, own, text FROM sq_comment WHERE game_id IN ({q})", ids).fetchall()
    langs, words, emoji, hours = (collections.Counter() for _ in range(4))
    days = collections.Counter()
    good = bad = ask = own = likes = length = rated = 0
    quotes = []
    for gid, ts, lk, rp, lang, mine, text in rows:
        if mine:
            own += 1
            continue
        langs[(lang or "?").split("-")[0].lower()] += 1
        likes += lk or 0
        length += len(text)
        dt = datetime.fromtimestamp(ts, TZ)
        hours[dt.hour] += 1
        days[(now - ts) // DAY] += 1
        toks = {w.lower() for w in WORD.findall(text)}
        if (lang or "").split("-")[0].lower() in RATED:
            rated += 1
            good += bool(toks & GOOD)
            bad += bool(toks & BAD and not toks & GOOD)
            ask += bool(ASK.search(text))
        words.update(t for t in toks if t not in STOP and t not in BAD and t != "don")
        emoji.update(set(EMOJI.findall(text)))
        if (lang or "").startswith("en") and 12 <= len(text) <= 120 and text.isascii() and not UNSAFE.search(text) and toks & GOOD and not toks & BAD and len(toks) > 2 and "not" not in toks:
            quotes.append((lk or 0, text.strip(), gid))
    n = len(rows) - own
    quotes.sort(key=lambda x: -x[0])
    picked, used = [], set()
    for lk, text, gid in quotes:
        if gid not in used:
            used.add(gid)
            picked.append({"text": text, "likes": lk, "game": gid})
        if len(picked) == 4:
            break
    return {"read": n, "own": own, "likes": likes, "avg_len": round(length / n) if n else 0,
            "rated": rated, "good": good, "bad": bad, "ask": ask, "langs": langs.most_common(12), "words": words.most_common(28),
            "emoji": emoji.most_common(12), "hours": [hours[h] for h in range(24)], "days": [days[d] for d in range(29, -1, -1)],
            "quotes": picked}


# ---------------------------------------------------------------- build

def build(con, cfg):
    now = int(time.time())
    con.executescript(SCHEMA)
    with cf.ThreadPoolExecutor(4) as ex:
        people = list(ex.map(read_creator, cfg["creators"]))
    if not all(p["games"] for p in people):
        raise RuntimeError("a profile came back empty")
    raw = [g for p in people for g in p["games"]]
    ids = [g["gameId"] for g in raw]
    marks = ",".join("?" * len(ids))
    who = {g["gameId"]: i for i, p in enumerate(people) for g in p["games"]}

    for g in raw:
        con.execute("INSERT OR REPLACE INTO sq_game VALUES(?,?,?,?,?,?,?)",
                    (g["gameId"], now, num(g.get("plays")), num(g.get("likeCount")), num(g.get("shares")),
                     num(g.get("commentsCount")), num(g.get("remixCount"))))
        if g.get("lastPublishedTimestamp"):
            con.execute("INSERT OR IGNORE INTO sq_update VALUES(?,?)", (g["gameId"], int(g["lastPublishedTimestamp"])))
    con.execute("DELETE FROM sq_game WHERE ts<?", (now - 14 * DAY,))  # the main tracker keeps the long history
    con.commit()
    read = read_comments(con, raw)
    con.commit()

    # ---- readings of the main tracker plus our own
    gs = collections.defaultdict(list)
    for sql in ("SELECT game_id, ts, plays FROM game_snapshots", "SELECT game_id, ts, plays FROM sq_game"):
        for gid, t, v in con.execute(f"{sql} WHERE game_id IN ({marks})", ids):
            gs[gid].append((t, v))
    gser = {gid: Series(gs[gid]) for gid in ids}
    likes_week = {}
    for gid, lk in con.execute(f"SELECT game_id, MIN(likes) FROM sq_game WHERE ts>=? AND game_id IN ({marks}) GROUP BY game_id",
                               [now - 7 * DAY] + ids):
        likes_week[gid] = lk

    creators, all_t0 = [], []
    pseries, fseries = [], []
    for i, p in enumerate(people):
        oid = p["cfg"]["id"]
        names = {p["name"].lower()} | {n.lower() for n in p["cfg"].get("previous", [])}
        names |= {x[0].lower() for x in con.execute("SELECT username FROM creators WHERE owner_id=?", (oid,))}
        ph, fh = [], []
        for n in names:
            for t, v, f in con.execute("SELECT ts, total_plays, followers FROM creator_snapshots WHERE username=? COLLATE NOCASE", (n,)):
                ph.append((t, v))
                fh.append((t, f))
        for t, v, f in con.execute("SELECT ts, plays, followers FROM sq_creator WHERE owner_id=?", (oid,)):
            ph.append((t, v))
            fh.append((t, f))
        u = p["user"]
        total = num(u.get("totalPlays")) or max(ph)[1]
        ph.append((now, total))
        fh.append((now, num(u.get("followerCount"))))
        s = Series(without_removed(ph))
        pseries.append(s)
        fd = sorted((t, v) for t, v in fh if v is not None)
        fseries.append(fd)
        all_t0.append(s.t[0])
        rank = con.execute("SELECT COUNT(*)+1 FROM creators WHERE total_plays>? AND COALESCE(owner_id,'')<>?", (total, oid)).fetchone()[0]
        frank = con.execute("SELECT COUNT(*)+1 FROM creators WHERE followers>? AND COALESCE(owner_id,'')<>?",
                            (num(u.get("followerCount")), oid)).fetchone()[0]
        g = p["games"]
        tot = {k: sum(num(x.get(f)) for x in g) for k, f in
               (("likes", "likeCount"), ("shares", "shares"), ("comments", "commentsCount"), ("remixes", "remixCount"))}
        con.execute("INSERT OR REPLACE INTO sq_creator VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                    (oid, now, total, num(u.get("followerCount")), num(u.get("followeeCount")), num(u.get("friendCount")),
                     tot["likes"], tot["shares"], tot["comments"], tot["remixes"], len(g), rank))
        creators.append({"id": oid, "key": p["cfg"]["key"], "name": p["name"], "avatar": u.get("profilePicture"),
                         "cover": u.get("backgroundImage"), "plays": total, "followers": num(u.get("followerCount")),
                         "following": num(u.get("followeeCount")), "friends": num(u.get("friendCount")),
                         "rank": rank, "follower_rank": frank, "games": len(g), **tot,
                         "h1": s.gain(HOUR), "d1": s.gain(DAY), "d7": s.gain(7 * DAY), "d30": s.gain(30 * DAY)})
    con.commit()

    # ---- hourly totals and daily followers, all on one clock
    start = min(all_t0)
    h0 = (start // HOUR) * HOUR
    hours = list(range(h0, now + 1, HOUR))
    d0 = midnight(start)
    days = []
    t = d0
    while t <= now:
        days.append(t)
        t = midnight(t + 12 * HOUR, 1)
    ends = [min(midnight(t + 12 * HOUR, 1), now) for t in days]

    def last_before(rows, t):
        i = bisect.bisect_right(rows, (t, 10 ** 12))
        return rows[i - 1][1] if i else None
    for c, s, f in zip(creators, pseries, fseries):
        c["hour"] = [r(s.at(t)) for t in hours]
        c["day"] = [r(s.at(t)) for t in ends]
        c["first"] = r(s.at(max(d0, s.t[0])))
        c["day_followers"] = [last_before(f, t) for t in ends]
        grid, cnt = [[0.0] * 24 for _ in range(7)], [[0] * 24 for _ in range(7)]
        best_hour = None
        for a, b, x, y in zip(hours, hours[1:], c["hour"], c["hour"][1:]):
            if x is None or y is None:
                continue
            dt = datetime.fromtimestamp(a, TZ)
            grid[dt.weekday()][dt.hour] += y - x
            cnt[dt.weekday()][dt.hour] += 1
            if best_hour is None or y - x > best_hour["v"]:
                best_hour = {"t": a, "v": y - x}
        c["heat"] = [[round(g / n) if n else None for g, n in zip(gr, cn)] for gr, cn in zip(grid, cnt)]
        gains = [(None if a is None or b is None else b - a) for a, b in zip([None if s.t[0] > d0 + HOUR else c["first"]] + c["day"], c["day"])]
        c["gain"] = gains
        full = [(v, d) for v, d in zip(gains[:-1], days[:-1]) if v is not None]
        c["best_day"] = dict(zip(("v", "t"), max(full))) if full else None
        c["best_hour"] = best_hour

    # ---- games
    platform = [x[0] for x in con.execute("SELECT plays FROM games WHERE plays IS NOT NULL AND gone=0 ORDER BY plays")]
    games, hist, launch = [], {}, {}
    h_from = max(0, len(hours) - 73)
    for g in sorted(raw, key=lambda g: -num(g.get("plays"))):
        gid, s = g["gameId"], gser[g["gameId"]]
        plays = num(g.get("plays"))
        fp = num(g.get("firstPublishedTimestamp")) or num(g.get("createdAt"))
        fresh = bool(s.t) and fp and s.t[0] - fp < DAY  # read from its first day on: the start is known
        if fresh:
            s = Series([(fp, 0)] + list(zip(s.t, s.v)))
            launch[gid] = [r(s.at(fp + d * DAY)) for d in range(0, 46) if fp + d * DAY <= now]
        young = {k: (plays if fresh and s.gain(n) is None else s.gain(n)) for k, n in (("d1", DAY), ("d7", 7 * DAY), ("d30", 30 * DAY))}
        games.append({
            "id": gid, "c": who[gid], "t": g.get("title") or "Untitled", "d": (g.get("description") or "")[:400], "th": g.get("thumbnailUrl"),
            "p": plays, "l": num(g.get("likeCount")), "s": num(g.get("shares")), "m": num(g.get("commentsCount")), "r": num(g.get("remixCount")),
            "rx": 1 if g.get("isRemix") else 0, "lb": 1 if g.get("hasLeaderboard") else 0, "fp": fp,
            "lp": num(g.get("lastPublishedTimestamp")) or fp, "h1": s.gain(HOUR), **young,
            "l7": num(g.get("likeCount")) - likes_week.get(gid, num(g.get("likeCount"))),
            "rank": len(platform) - bisect.bisect_right(platform, plays) + 1})
        dv = [r(s.at(t)) for t in ends]
        k = next((i for i, v in enumerate(dv) if v is not None), len(dv))
        hv = [r(s.at(t)) for t in hours[h_from:]]
        hist[gid] = {"o": k, "d": dv[k:], "h": hv if any(a != b for a, b in zip(hv, hv[1:])) else None}
    con.commit()

    # ---- what happened
    title = {g["id"]: g["t"] for g in games}
    events = []
    for g in games:
        if g["fp"]:
            events.append({"k": "new", "t": g["fp"], "g": g["id"], "c": g["c"]})
        for step in GAME_STEPS:
            t = gser[g["id"]].crossed(step)
            if t:
                events.append({"k": "plays", "t": t, "g": g["id"], "c": g["c"], "v": step})
    ups = collections.defaultdict(set)
    fps = {g["id"]: g["fp"] for g in games}
    for gid, t in con.execute(f"SELECT game_id, ts FROM sq_update WHERE game_id IN ({marks})", ids):
        ups[gid].add(int(t))
    has = {x[0] for x in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if "game_changes" in has:
        for gid, t, field, old, new in con.execute(f"SELECT game_id, ts, field, old, new FROM game_changes WHERE game_id IN ({marks})", ids):
            if field == "last_published" and str(new).isdigit():
                ups[gid].add(int(new))
            elif field == "title" and old and new:
                events.append({"k": "title", "t": t, "g": gid, "c": who[gid], "v": old[:80], "w": new[:80]})
            elif field == "thumbnail":
                events.append({"k": "thumb", "t": t, "g": gid, "c": who[gid]})
    for gid, ts in ups.items():
        for t in ts:
            if t - (fps.get(gid) or 0) > 600:
                events.append({"k": "update", "t": t, "g": gid, "c": who[gid]})
    for i, (c, s) in enumerate(zip(creators, pseries)):
        for step in range(250000, c["plays"] + 1, 250000):
            t = s.crossed(step)
            if t:
                events.append({"k": "total", "t": t, "c": i, "v": step})
        for step in range(100, c["followers"] + 1, 100):
            rows = fseries[i]
            for (t1, a), (t2, b) in zip(rows, rows[1:]):
                if a < step <= b:
                    events.append({"k": "followers", "t": t2, "c": i, "v": step})
                    break

    # ---- category lists
    samples = collections.defaultdict(list)
    for cat, t in con.execute("SELECT DISTINCT category, ts FROM chart_snapshots ORDER BY ts"):
        samples[cat].append(t)
    hold = {}
    for cat, ts in samples.items():
        for a, b in zip(ts, ts[1:] + [ts[-1] + 1800]):
            hold[(cat, a)] = min(b - a, 3 * HOUR)
    place = {}
    daily = [[set() for _ in days] for _ in creators]
    for cat, t, rank, gid in con.execute(f"SELECT category, ts, rank, game_id FROM chart_snapshots WHERE game_id IN ({marks}) ORDER BY ts", ids):
        x = place.setdefault((gid, cat), {"g": gid, "cat": cat, "best": rank, "first": t, "sec": 0, "now": None})
        if rank < x["best"]:
            x["best"] = rank
        x["sec"] += hold.get((cat, t), 0)
        x["last"] = t
        if t == samples[cat][-1] and now - t < 8 * HOUR:
            x["now"] = rank
        k = bisect.bisect_right(days, t) - 1
        if k >= 0:
            daily[who[gid]][k].add((gid, cat))
    cats = []
    for x in place.values():
        x["label"] = category_label(x["cat"])
        x["hours"] = round(x.pop("sec") / HOUR, 1)
        x["c"] = who[x["g"]]
        cats.append(x)
        events.append({"k": "chart", "t": x["first"], "g": x["g"], "c": x["c"], "v": x["label"], "w": x["best"]})
    live_cats = {cat: len([1 for _ in con.execute("SELECT 1 FROM chart_snapshots WHERE category=? AND ts=?", (cat, ts[-1]))])
                 for cat, ts in samples.items() if now - ts[-1] < 8 * HOUR}
    for i, c in enumerate(creators):
        c["day_charts"] = [len(s) for s in daily[i]]
    events = [e for e in events if e["t"] <= now]
    events.sort(key=lambda e: -e["t"])
    activity = [[0] * 0 for _ in creators]
    per_day = [collections.Counter() for _ in creators]
    for e in events:
        if e["k"] in ("new", "update"):
            per_day[e["c"]][datetime.fromtimestamp(e["t"], TZ).strftime("%Y-%m-%d")] += 1
    activity = [dict(x) for x in per_day]
    first_new = [e for e in events if e["k"] == "new"]
    feed = events[:260]

    # ---- records that need history
    fastest = {}
    for step in (1000, 10000, 100000, 1000000):
        lst = []
        for g in games:
            if g["id"] in launch:
                t = Series([(g["fp"], 0)] + list(zip(gser[g["id"]].t, gser[g["id"]].v))).crossed(step)
                if t:
                    lst.append({"g": g["id"], "sec": t - g["fp"]})
        fastest[step] = sorted(lst, key=lambda x: x["sec"])[:5]
    big = []
    for gid, h in hist.items():
        d = h["d"]
        for k in range(1, len(d)):
            if h["o"] + k < len(days) - 1:
                big.append((d[k] - d[k - 1], gid, days[h["o"] + k]))
    big.sort(reverse=True)
    top_days, used = [], set()
    for v, gid, t in big:
        if gid not in used:
            used.add(gid)
            top_days.append({"g": gid, "v": v, "t": t})
        if len(top_days) == 8:
            break

    # ---- audience
    sets = [p["followers"] for p in people]
    overlap = [[len(a & b) for b in sets] for a in sets]
    follows = [[1 if people[j]["cfg"]["id"] in people[i]["following"] else 0 for j in range(len(people))] for i in range(len(people))]
    in_n = collections.Counter(u for s in sets for u in s)
    for i, c in enumerate(creators):
        c["talk"] = comment_stats(con, [g["id"] for g in games if g["c"] == i], now)
    site = con.execute("SELECT COUNT(*), COALESCE(SUM(total_plays),0) FROM creators WHERE total_plays IS NOT NULL").fetchone()

    data = {"v": 1, "generated": now, "start": start, "h0": h0, "days": days, "creators": creators, "games": games, "events": feed,
            "cats": cats, "live_cats": live_cats, "activity": activity, "published": len(first_new), "fastest": fastest, "top_days": top_days,
            "audience": {"overlap": overlap, "follows": follows, "union": len(in_n), "by_count": [sum(1 for v in in_n.values() if v == k) for k in (1, 2, 3, 4)]},
            "site": {"creators": site[0], "plays": site[1], "games": len(platform)}}
    history = {"generated": now, "h_from": hours[h_from], "days": days, "games": hist, "launch": launch}
    return data, history, read


def main(out):
    t = time.time()
    with open(os.path.join(HERE, "config.json"), encoding="utf-8") as f:
        cfg = json.load(f)
    con = db.connect()
    con.executescript(SCHEMA)
    try:
        data, history, read = build(con, cfg)
        state(con, "last", {"data": data, "history": history})
        con.commit()
        note = f"{read} comments read"
    except Exception as e:  # noqa: BLE001  keep the page up with the last good numbers
        con.rollback()
        last = state(con, "last")
        if not last:
            raise
        data, history, note = last["data"], last["history"], f"kept the previous data ({type(e).__name__}: {e})"
    shutil.rmtree(out, ignore_errors=True)
    shutil.copytree(os.path.join(HERE, "site"), out)
    for name, obj in (("data.json", data), ("history.json", history)):
        with open(os.path.join(out, name), "w", encoding="utf-8") as f:
            json.dump(obj, f, separators=(",", ":"), ensure_ascii=False)
    con.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    con.close()
    kb = {n: os.path.getsize(os.path.join(out, n)) // 1024 for n in ("data.json", "history.json")}
    print(f"squad: ok {time.time() - t:.0f} s, {len(data['games'])} games, {note}, KB {kb}", flush=True)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(HERE), "site", "squad"))
