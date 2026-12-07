"""The Astrocade creator economy, built from the tracker's database.

Everything here is public data the tracker already collects: each creator's total plays (their
whole account), followers, and the games it has seen. Earnings are an estimate at the same rate
the Money tab uses, applied to every creator's plays.

"Top creator" is not an official Astrocade badge — Astrocade doesn't expose one — so this defines
tiers by total plays and says so. "Time to reach top" uses the date of the earliest game the
tracker has recorded for a creator as a proxy for when they started; it can only be as early as
that game, so it is an upper bound, labelled as such in the page.
"""
import time

from . import money

HOUR, DAY = 3600, 86400

# Tiers by total plays. The 1M line is the "Top Creator" tier the user asked about.
TIERS = [
    ("hall_of_fame", "Hall of Fame", 10_000_000),
    ("legend", "Legend", 5_000_000),
    ("top", "Top Creator", 1_000_000),
    ("established", "Established", 500_000),
    ("rising", "Rising", 100_000),
    ("growing", "Growing", 10_000),
    ("starter", "Starter", 1_000),
    ("new", "New", 0),
]
TOP_THRESHOLD = 1_000_000  # the "Top Creator" tier
MILESTONE = 100_000       # where earnings begin on Astrocade; used for the "reach the top" cohorts
PLAY_BUCKETS = [1_000, 10_000, 100_000, 500_000, 1_000_000, 5_000_000, 10_000_000]
EARN_BUCKETS = [1, 10, 50, 100, 200, 500, 1_000, 2_000, 5_000, 10_000]
AGE_COHORTS = [("1 week", 7), ("1 month", 30), ("3 months", 90), ("6 months", 180), ("1 year", 365)]
BOARD = 60  # rows per leaderboard


def _at(ts, vals, t):
    """Linear-interpolated value of a (ts, vals) series at time t; None before it starts."""
    if not ts or t < ts[0] - 1000:
        return None
    if t >= ts[-1]:
        return vals[-1]
    lo, hi = 0, len(ts) - 1
    while hi - lo > 1:
        mid = (lo + hi) // 2
        if ts[mid] <= t:
            lo = mid
        else:
            hi = mid
    span = ts[hi] - ts[lo] or 1
    return vals[lo] + (vals[hi] - vals[lo]) * (t - ts[lo]) / span


def _d7_growth(con, now, min_plays):
    """Plays gained in the last 7 days, per creator, for creators above min_plays. Needs snapshots."""
    out = {}
    rows = con.execute(
        "SELECT s.username, s.ts, s.total_plays FROM creator_snapshots s "
        "JOIN creators c ON c.username = s.username "
        "WHERE c.total_plays >= ? AND s.ts >= ? ORDER BY s.username, s.ts",
        (min_plays, now - 8 * DAY)).fetchall()
    cur = None
    ts, vals = [], []
    def flush(name):
        if name and len(ts) >= 2:
            a = _at(ts, vals, now - 7 * DAY)
            if a is not None:
                out[name] = max(0, vals[-1] - a)
    for name, t, p in rows:
        if name != cur:
            flush(cur)
            cur, ts, vals = name, [], []
        ts.append(t)
        vals.append(p)
    flush(cur)
    return out


def build(con, me, cfg):
    now = int(time.time())
    st = money.settings(cfg)
    per = st["per_play"]  # $ per play
    creators = con.execute(
        "SELECT username, owner_id, avatar, total_plays, followers FROM creators "
        "WHERE total_plays IS NOT NULL").fetchall()
    if not creators:
        return {"ready": False}
    first = dict(con.execute(
        "SELECT username, MIN(first_published) FROM games WHERE first_published IS NOT NULL GROUP BY username").fetchall())
    ngames = dict(con.execute(
        "SELECT username, COUNT(*) FROM games WHERE username IS NOT NULL GROUP BY username").fetchall())
    growth = _d7_growth(con, now, 100_000)

    C = []
    for u, oid, avatar, plays, foll in creators:
        plays = plays or 0
        fp = first.get(u)
        C.append({"u": u, "avatar": avatar, "plays": plays, "foll": foll or 0,
                  "first": fp, "age": (now - fp) / DAY if fp else None,
                  "games": ngames.get(u, 0), "d7": growth.get(u, 0)})
    n = len(C)

    # tiers and distributions
    tiers = []
    for key, label, thr in TIERS:
        cnt = sum(1 for c in C if c["plays"] >= thr)
        tiers.append({"key": key, "label": label, "min_plays": thr, "count": cnt})
    play_dist = [{"min": b, "count": sum(1 for c in C if c["plays"] >= b)} for b in PLAY_BUCKETS]
    earn_dist = [{"usd": b, "count": sum(1 for c in C if c["plays"] * per >= b)} for b in EARN_BUCKETS]

    # histogram of creators by play magnitude (log-ish bins) for a chart
    import math
    hist = {}
    for c in C:
        p = c["plays"]
        b = 0 if p < 100 else min(8, int(math.log10(p)))  # 100,1k,10k,100k,1M,10M,100M
        hist[b] = hist.get(b, 0) + 1
    histogram = [{"exp": b, "count": hist.get(b, 0)} for b in range(2, 9)]

    # the 1M "Top Creator" count (for the KPI)
    top = [c for c in C if c["plays"] >= TOP_THRESHOLD]
    # "reach the top" cohorts: speed to the 100k earning milestone (from first game seen)
    reached = [c for c in C if c["plays"] >= MILESTONE and c["age"] is not None]
    ages = sorted(c["age"] for c in reached)
    cohorts = [{"label": lbl, "days": d, "count": sum(1 for a in ages if a <= d)} for lbl, d in AGE_COHORTS]
    cohorts.append({"label": "over 1 year", "days": None, "count": sum(1 for a in ages if a > 365)})
    median_age = ages[len(ages) // 2] if ages else None

    # leaderboards
    def board(items, extra=lambda c: {}):
        return [{"u": c["u"], "avatar": c["avatar"], "plays": c["plays"], "foll": c["foll"],
                 "games": c["games"], "age": round(c["age"]) if c["age"] is not None else None, **extra(c)}
                for c in items]

    biggest = board(sorted(C, key=lambda c: -c["plays"])[:BOARD])
    most_followed = board(sorted(C, key=lambda c: -c["foll"])[:BOARD])
    # fastest climbers: top creators by average plays/day since their first game (needs a real age)
    climbers = [c for c in C if c["plays"] >= 250_000 and c["age"] and c["age"] >= 3]
    for c in climbers:
        c["ppd"] = c["plays"] / c["age"]
    fastest = board(sorted(climbers, key=lambda c: -c["ppd"])[:BOARD], lambda c: {"ppd": round(c["ppd"])})
    # hottest this week: biggest 7-day play gains (creators with snapshots)
    hot = [c for c in C if c["d7"] > 0]
    hottest = board(sorted(hot, key=lambda c: -c["d7"])[:BOARD], lambda c: {"d7": round(c["d7"])})
    # youngest top creators (reached 1M fastest)
    young_top = board(sorted(reached, key=lambda c: c["age"])[:BOARD])

    # where the owner stands
    by_plays = sorted(C, key=lambda c: -c["plays"])
    me_row = next((c for c in C if c["u"].lower() == (me or "").lower()), None)
    mine = None
    if me_row:
        rank = next((i + 1 for i, c in enumerate(by_plays) if c["u"] == me_row["u"]), None)
        foll_rank = sorted(C, key=lambda c: -c["foll"])
        frank = next((i + 1 for i, c in enumerate(foll_rank) if c["u"] == me_row["u"]), None)
        tier = next((t_lbl for _, t_lbl, thr in TIERS if me_row["plays"] >= thr), "New")
        to_next = next((thr - me_row["plays"] for _, _, thr in reversed(TIERS) if thr > me_row["plays"]), None)
        mine = {"u": me_row["u"], "plays": me_row["plays"], "foll": me_row["foll"], "games": me_row["games"],
                "rank": rank, "pct": round((1 - (rank - 1) / n) * 100, 1) if rank else None,
                "foll_rank": frank, "tier": tier, "age": round(me_row["age"]) if me_row["age"] else None,
                "to_next_plays": to_next, "d7": round(me_row["d7"]) if me_row["d7"] else 0}

    total_plays = sum(c["plays"] for c in C)
    return {
        "ready": True, "now": now, "built": now, "rate": per, "cur": st["cur"],
        "total": n, "total_plays": total_plays, "paid_est": total_plays * per,
        "with_games": sum(1 for c in C if c["games"] > 0),
        "earning_any": sum(1 for c in C if c["plays"] * per >= 1),
        "tiers": tiers, "play_dist": play_dist, "earn_dist": earn_dist, "histogram": histogram,
        "top_count": len(top), "milestone": MILESTONE, "milestone_count": len(reached),
        "median_top_age": round(median_age) if median_age else None,
        "cohorts": cohorts,
        "boards": {"biggest": biggest, "fastest": fastest, "most_followed": most_followed,
                   "hottest": hottest, "young_top": young_top},
        "me": mine,
    }
