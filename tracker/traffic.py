"""Site-wide traffic for astrocade.com: plays per day, new games, growth, health and alerts."""
import bisect
import json
import math
import statistics
import time
from datetime import datetime, timedelta

from . import db

DAY = 86400

SCHEMA = """
CREATE TABLE IF NOT EXISTS platform_daily(
  day TEXT PRIMARY KEY, start_ts INTEGER, plays INTEGER, creators INTEGER, computed INTEGER
);
"""
PANEL_DAYS = 8


def _midnights(days):
    today = datetime.now().replace(hour=0, minute=0, second=0, microsecond=0)
    return [int((today - timedelta(days=i)).timestamp()) for i in range(days, -1, -1)]


def compute_daily(con, days=30):
    """Plays per calendar day across all known creators.

    Each creator's total-plays history is interpolated at midnight; a creator counts for a day
    only when its history covers that whole day, so partial knowledge never inflates a day."""
    con.executescript(SCHEMA)
    if "panel_plays" not in {r[1] for r in con.execute("PRAGMA table_info(platform_daily)")}:
        con.execute("ALTER TABLE platform_daily ADD COLUMN panel_plays INTEGER")
        con.execute("ALTER TABLE platform_daily ADD COLUMN panel_creators INTEGER")
    bounds = _midnights(days)
    since = bounds[0] - 2 * DAY
    series = {}
    for user, ts, v in con.execute(
            "SELECT username, ts, total_plays FROM creator_snapshots WHERE ts >= ? ORDER BY username, ts", (since,)):
        series.setdefault(user, ([], []))
        series[user][0].append(ts)
        series[user][1].append(v)
    # one point before the window so the first midnight can be interpolated
    for user, ts, v in con.execute(
            """SELECT s.username, s.ts, s.total_plays FROM creator_snapshots s
               JOIN (SELECT username, MAX(ts) m FROM creator_snapshots WHERE ts < ? GROUP BY username) p
                 ON p.username=s.username AND p.m=s.ts""", (since,)):
        t, x = series.setdefault(user, ([], []))
        t.insert(0, ts)
        x.insert(0, v)

    def at(ts_list, vals, t):
        if not ts_list or t < ts_list[0] or t > ts_list[-1]:
            return None
        i = bisect.bisect_right(ts_list, t)
        if i == 0:
            return vals[0]
        if i >= len(ts_list):
            return vals[-1]
        t0, t1, v0, v1 = ts_list[i - 1], ts_list[i], vals[i - 1], vals[i]
        return v0 if t1 == t0 else v0 + (v1 - v0) * (t - t0) / (t1 - t0)

    n = len(bounds) - 1
    totals = [0.0] * n
    counts = [0] * n
    gains_by_creator = []
    for ts_list, vals in series.values():
        gains = [None] * n
        prev = at(ts_list, vals, bounds[0])
        for k in range(1, len(bounds)):
            cur = at(ts_list, vals, bounds[k])
            if prev is not None and cur is not None and cur >= prev:
                totals[k - 1] += cur - prev
                counts[k - 1] += 1
                gains[k - 1] = cur - prev
            prev = cur
        gains_by_creator.append(gains)
    # "same creators" panel: the creators known for every one of the last PANEL_DAYS well-covered
    # days, so days can be compared even while the tracker is still discovering creators
    top = max(counts) if counts else 0
    good = [k for k in range(n) if top and counts[k] >= 0.8 * top]
    panel = [None] * n
    panel_n = 0
    if good:
        last = good[-1]
        span = range(max(0, last - PANEL_DAYS + 1), last + 1)
        sums = [0.0] * n
        for gains in gains_by_creator:
            if all(gains[k] is not None for k in span):
                panel_n += 1
                for k in span:
                    sums[k] += gains[k]
        for k in span:
            panel[k] = int(sums[k])
    _store_trend_panel(con, bounds, gains_by_creator, totals, counts)
    now = db.now()
    for k in range(len(bounds) - 1):
        day = datetime.fromtimestamp(bounds[k]).strftime("%Y-%m-%d")
        con.execute("""INSERT OR REPLACE INTO platform_daily(day, start_ts, plays, creators, computed, panel_plays, panel_creators)
                       VALUES(?,?,?,?,?,?,?)""",
                    (day, bounds[k], int(totals[k]), counts[k], now, panel[k], panel_n if panel[k] is not None else None))
    con.commit()


def _series(con, source, metric, since=0):
    return [[r[0], r[1]] for r in con.execute(
        "SELECT ts, value FROM ext_metrics WHERE source=? AND metric=? AND ts>=? ORDER BY ts", (source, metric, since))]


def _value_at(series, t):
    """Last value at or before t."""
    best = None
    for ts, v in series:
        if ts <= t:
            best = v
        else:
            break
    return best


def _info(con, source):
    r = con.execute("SELECT ts, data, error FROM ext_info WHERE source=?", (source,)).fetchone()
    if not r:
        return None
    d = json.loads(r[1]) if r[1] else {}
    d["_ts"], d["_error"] = r[0], r[2]
    return d


def _pct(a, b):
    return None if not b else round((a - b) / b * 100, 1)


TREND_MAX_DAYS = 21
TREND_MIN_SHARE = 0.6     # the panel must still hold this share of the latest day's plays


def _store_trend_panel(con, bounds, gains_by_creator, totals, counts):
    """Longest run of recent complete days over which one fixed group of creators can be compared
    (still covering >= 60 % of all plays). Stored in meta for the site forecast."""
    n = len(bounds) - 1
    last = n - 1
    while last >= 0 and not counts[last]:
        last -= 1
    if last < 4:
        return
    best = None
    for length in range(5, min(TREND_MAX_DAYS, last + 1) + 1):
        span = range(last - length + 1, last + 1)
        members = [g for g in gains_by_creator if all(g[k] is not None for k in span)]
        sums = [sum(g[k] for g in members) for k in span]
        share = sums[-1] / totals[last] if totals[last] else 0
        if share < TREND_MIN_SHARE:
            break
        best = {"days": [bounds[k] for k in span], "plays": [int(x) for x in sums], "creators": len(members),
                "share": round(share, 3), "total_last": int(totals[last])}
    if best:
        db.set_meta(con, "site_trend_panel", json.dumps(best))


def site_forecast(con):
    """Is Astrocade growing or losing? A robust trend through plays per day of a fixed group of
    creators (so newly discovered creators never look like growth), projected 7 days ahead and
    scaled up to the whole site."""
    raw = db.get_meta(con, "site_trend_panel")
    if not raw:
        return None
    p = json.loads(raw)
    ys = [math.log(v) for v in p["plays"] if v > 0]
    n = len(ys)
    if n < 5:
        return None
    xs = list(range(n))
    # Theil-Sen: median of all pairwise slopes, not thrown off by one odd day
    slopes = sorted((ys[j] - ys[i]) / (j - i) for i in range(n) for j in range(i + 1, n))
    b = slopes[len(slopes) // 2]
    b = max(-0.05, min(0.05, b))        # at most +-5 % per day
    a = statistics.median(y - b * x for x, y in zip(xs, ys))
    res = [y - (a + b * x) for x, y in zip(xs, ys)]
    # x1.5: neighbouring days are not independent (weekdays, events), so the plain formula is too sure
    sd = 1.5 * math.sqrt(sum(r * r for r in res) / max(1, n - 2))
    xbar = sum(xs) / n
    sxx = sum((x - xbar) ** 2 for x in xs)
    se_b = sd / math.sqrt(sxx)
    scale = p["total_last"] / p["plays"][-1] if p["plays"][-1] else 1
    last7 = sum(p["plays"][-7:]) / len(p["plays"][-7:]) * 7 * scale
    path, lo_path, hi_path = [], [], []
    for h in range(1, 8):
        x = n - 1 + h
        mid = math.exp(a + b * x) * scale
        se = math.sqrt(sd * sd / n + ((x - xbar) * se_b) ** 2 + sd * sd)
        path.append(mid)
        lo_path.append(mid * math.exp(-se))
        hi_path.append(mid * math.exp(se))
    next7 = sum(path)
    # uncertainty of the 7-day total: trend uncertainty plus day-to-day noise that partly averages out
    se7 = math.sqrt(sd * sd / n + ((n + 3 - xbar) * se_b) ** 2 + sd * sd / 7)
    change = next7 / last7 - 1 if last7 else None
    z = math.log(next7 / last7) / se7 if last7 and se7 else 0
    p_up = 0.5 * (1 + math.erf(z / math.sqrt(2)))
    verdict = "growing" if change > 0.05 else "losing" if change < -0.05 else "steady"
    return {
        "verdict": verdict, "change": change, "per_day_trend": math.exp(b) - 1,
        "p_growing": p_up, "next7": next7, "next7_lo": next7 * math.exp(-se7), "next7_hi": next7 * math.exp(se7),
        "last7": last7, "history": [[t + DAY, round(v * scale)] for t, v in zip(p["days"], p["plays"])],
        "path": [[i + 1, round(m), round(l), round(h)] for i, (m, l, h) in enumerate(zip(path, lo_path, hi_path))],
        "days": n, "creators": p["creators"], "share": p["share"],
    }


def overview(con, creators_window):
    """Everything for the Site traffic page. creators_window = (rows, windows) from creators_ranking."""
    now = int(time.time())
    out = {"now": now}
    rows, windows = creators_window

    # ---- headline numbers
    tot = con.execute("SELECT COALESCE(SUM(total_plays),0), COUNT(*) FROM creators WHERE total_plays IS NOT NULL").fetchone()
    games = con.execute("SELECT COUNT(*), COALESCE(SUM(plays),0) FROM games WHERE plays IS NOT NULL AND gone=0").fetchone()
    d1 = sum(r["d1"] or 0 for r in rows)
    d1_cov = sum(1 for r in rows if r["d1"] is not None)
    out["totals"] = {
        "plays": tot[0], "creators": tot[1], "games": games[0], "game_plays": games[1],
        "gain_window_hours": windows["d1"]["hours"], "gain_window_complete": windows["d1"]["complete"],
        "gain": d1, "gain_creators": d1_cov,
        "per_hour": round(d1 / windows["d1"]["hours"]) if windows["d1"]["hours"] else None,
    }

    # ---- plays per day
    daily = [dict(r) for r in con.execute(
        "SELECT day, start_ts, plays, creators, panel_plays, panel_creators FROM platform_daily ORDER BY day")]
    max_cov = max((d["creators"] for d in daily), default=0)
    for d in daily:
        d["coverage"] = round(d["creators"] / max_cov, 3) if max_cov else 0
    out["daily"] = daily
    good = [d for d in daily if d["coverage"] >= 0.8]

    # ---- content: new games / creators / updates per day (last 30 days)
    since = now - 30 * DAY
    out["new_games"] = [list(r) for r in con.execute(
        """SELECT date(COALESCE(first_published, created_at), 'unixepoch', 'localtime') d, COUNT(*)
           FROM games WHERE COALESCE(first_published, created_at) >= ? GROUP BY d ORDER BY d""", (since,))]
    out["new_creators"] = [list(r) for r in con.execute(
        """SELECT date(f, 'unixepoch', 'localtime') d, COUNT(*) FROM
             (SELECT username, MIN(COALESCE(first_published, created_at)) f FROM games
              WHERE username IS NOT NULL GROUP BY username)
           WHERE f >= ? GROUP BY d ORDER BY d""", (since,))]
    out["updated_games"] = [list(r) for r in con.execute(
        """SELECT date(last_published, 'unixepoch', 'localtime') d, COUNT(*) FROM games
           WHERE last_published >= ? GROUP BY d ORDER BY d""", (since,))]
    out["removed_games_7d"] = con.execute(
        "SELECT COUNT(*) FROM games WHERE gone=1 AND last_fetch >= ?", (now - 7 * DAY,)).fetchone()[0]

    # ---- outside signals
    tranco = _series(con, "tranco", "rank")
    members = _series(con, "discord", "members")
    online = _series(con, "discord", "online")
    out["tranco"] = {"series": tranco, "info": _info(con, "tranco")}
    out["discord"] = {"members": members, "online": online, "info": _info(con, "discord")}
    out["play"] = {"info": _info(con, "play"), "ratings": _series(con, "play", "ratings")}
    out["ios"] = {"info": _info(con, "ios"), "ratings": _series(con, "ios", "ratings")}
    out["news"] = [dict(r) for r in con.execute(
        "SELECT title, url, outlet, source, published FROM news ORDER BY COALESCE(published, first_seen) DESC LIMIT 30")]

    # ---- health
    out["health"] = health(con, now)

    # ---- growth verdict and alerts
    signals = []
    panel = [d for d in daily if d.get("panel_plays") is not None]
    if len(panel) >= 4:
        h = len(panel) // 2
        a = sum(d["panel_plays"] for d in panel[-h:]) / h
        b = sum(d["panel_plays"] for d in panel[:h]) / h
        signals.append({"name": f"Plays per day, last {h} days vs the {h} before (same {panel[-1]['panel_creators']:,} creators)",
                        "change": _pct(a, b), "weight": 3})
    elif len(good) >= 14:
        a = sum(d["plays"] for d in good[-7:])
        b = sum(d["plays"] for d in good[-14:-7])
        signals.append({"name": "Plays, last 7 days vs the 7 before", "change": _pct(a, b), "weight": 3})
    elif len(good) >= 4:
        n = len(good) // 2
        a = sum(d["plays"] for d in good[-n:]) / n
        b = sum(d["plays"] for d in good[-2 * n:-n]) / n
        signals.append({"name": f"Plays per day, last {n} days vs the {n} before", "change": _pct(a, b), "weight": 2})
    if tranco:
        r_now = tranco[-1][1]
        r_7 = _value_at(tranco, tranco[-1][0] - 7 * DAY)
        r_30 = _value_at(tranco, tranco[-1][0] - 30 * DAY)
        # a lower rank is better, so improvement = positive change
        if r_7:
            signals.append({"name": "Global site rank, 7 days", "change": _pct(r_7, r_now), "weight": 1,
                            "detail": f"#{int(r_7):,} → #{int(r_now):,}"})
        if r_30:
            signals.append({"name": "Global site rank, 30 days", "change": _pct(r_30, r_now), "weight": 0.5,
                            "detail": f"#{int(r_30):,} → #{int(r_now):,}"})
    if members:
        m7 = _value_at(members, members[-1][0] - 7 * DAY) or (members[0][1] if members[-1][0] - members[0][0] > DAY else None)
        if m7:
            signals.append({"name": "Discord members" + (", 7 days" if members[-1][0] - members[0][0] >= 7 * DAY else " since tracking began"),
                            "change": _pct(members[-1][1], m7), "weight": 1})
    if online and online[-1][0] - online[0][0] >= 2 * DAY:
        last = [v for t, v in online if t >= now - DAY]
        prev = [v for t, v in online if now - 2 * DAY <= t < now - DAY]
        if last and prev:
            signals.append({"name": "People online in Discord, last 24h vs day before",
                            "change": _pct(statistics.mean(last), statistics.mean(prev)), "weight": 1})
    pr = _series(con, "play", "ratings")
    if len(pr) >= 2 and pr[-1][0] - pr[0][0] >= DAY:
        signals.append({"name": "New Google Play ratings per day", "change": None,
                        "detail": f"{(pr[-1][1] - pr[0][1]) / ((pr[-1][0] - pr[0][0]) / DAY):.0f} per day", "weight": 0})
    # each signal counts at most +-50% so one big swing cannot decide alone
    weighted = [(max(-50, min(50, s["change"])), s["weight"]) for s in signals if s.get("change") is not None and s["weight"]]
    score = sum(c * w for c, w in weighted) / sum(w for _, w in weighted) if weighted else None
    ups = [c for c, w in weighted if c >= 5]
    downs = [c for c, w in weighted if c <= -5]
    if score is None:
        verdict = None
    elif ups and downs and abs(score) < 10:
        verdict = "mixed"
    else:
        verdict = "growing" if score > 1.5 else "shrinking" if score < -1.5 else "steady"
    out["growth"] = {"signals": signals, "score": None if score is None else round(score, 1), "verdict": verdict}
    out["forecast"] = site_forecast(con)
    out["alerts"] = alerts(con, out, now)
    return out


def health(con, now):
    out = []
    for (target,) in con.execute("SELECT DISTINCT target FROM health"):
        rows = con.execute("SELECT ts, status, ms, ok, error FROM health WHERE target=? AND ts>=? ORDER BY ts",
                           (target, now - 7 * DAY)).fetchall()
        if not rows:
            continue
        last = rows[-1]
        day = [r for r in rows if r[0] >= now - DAY]
        ms_day = [r[2] for r in day if r[3]]
        incidents, cur = [], None
        for r in rows:
            if not r[3]:
                if cur is None:
                    cur = {"start": r[0], "end": r[0], "checks": 0, "error": r[4] or f"HTTP {r[1]}"}
                cur["end"] = r[0]
                cur["checks"] += 1
            elif cur:
                incidents.append(cur)
                cur = None
        if cur:
            cur["ongoing"] = True
            incidents.append(cur)
        out.append({
            "target": target, "ok": bool(last[3]), "status": last[1], "ms": last[2], "ts": last[0], "error": last[4],
            "uptime_24h": round(100 * sum(r[3] for r in day) / len(day), 2) if day else None,
            "uptime_7d": round(100 * sum(r[3] for r in rows) / len(rows), 2),
            "median_ms_24h": int(statistics.median(ms_day)) if ms_day else None,
            "p95_ms_24h": int(sorted(ms_day)[int(len(ms_day) * 0.95) - 1]) if len(ms_day) >= 20 else None,
            "series": [[r[0], r[2] if r[3] else None] for r in rows if r[0] >= now - 2 * DAY],
            "incidents": incidents[-10:],
        })
    order = ["Website", "Game page", "Data API", "Image CDN", "Sitemap"]
    out.sort(key=lambda h: order.index(h["target"]) if h["target"] in order else 99)
    return out


def alerts(con, o, now):
    a = []
    for h in o["health"]:
        if not h["ok"]:
            a.append({"level": "critical", "text": f"{h['target']} is failing right now ({h['error'] or 'HTTP ' + str(h['status'])})."})
        elif h["uptime_24h"] is not None and h["uptime_24h"] < 99:
            a.append({"level": "warning", "text": f"{h['target']} failed {100 - h['uptime_24h']:.1f}% of checks in the last 24 hours."})
        if h["median_ms_24h"] and h["ms"] and h["ms"] > 3 * h["median_ms_24h"] and h["ms"] > 1500:
            a.append({"level": "warning", "text": f"{h['target']} is slow right now: {h['ms']:,} ms (usually {h['median_ms_24h']:,} ms)."})
    g = o["growth"]
    for s in g["signals"]:
        if s.get("change") is not None and s["change"] <= -10:
            a.append({"level": "warning", "text": f"{s['name']}: {s['change']:+.1f}%."})
    daily = [d for d in o["daily"] if d["coverage"] >= 0.8]
    if len(daily) >= 8:
        last, base = daily[-1]["plays"], statistics.median(d["plays"] for d in daily[-8:-1])
        if base and last < base * 0.7:
            a.append({"level": "warning", "text": f"Yesterday had {last:,} plays, {100 - last / base * 100:.0f}% below the usual {int(base):,}."})
        if base and last > base * 1.4:
            a.append({"level": "good", "text": f"Yesterday had {last:,} plays, {last / base * 100 - 100:.0f}% above the usual {int(base):,}."})
    for src in ("tranco", "discord", "play", "ios", "news"):
        i = _info(con, src)
        if i and i.get("_error"):
            a.append({"level": "info", "text": f"Could not read {src} last time: {i['_error'][:120]}"})
    if o["removed_games_7d"]:
        a.append({"level": "info", "text": f"{o['removed_games_7d']} games disappeared from Astrocade in the last 7 days."})
    return a
