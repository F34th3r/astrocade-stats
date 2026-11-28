"""Insights built from the collected history: launches, category boosts, trends, gaps, best time
to publish, update effects, comments and audience."""
import math
import re
import statistics
import time
from collections import Counter, defaultdict
from datetime import datetime

from . import forecast

HOUR = 3600
DAY = 24 * HOUR
MAX_FIRST_GAP = 12 * HOUR   # a new game counts for launch stats if the tracker saw it within 12 h of release
LABELS = {"trending": "Discover More", "top_picks": "Players' Choice", "beta": "Community Playtests",
          "local_multiplayer": "Multiple Players"}


def label(cat):
    return LABELS.get(cat, cat.replace("_", " ").title())


def _median(xs):
    xs = [x for x in xs if x is not None]
    return statistics.median(xs) if xs else None


def _pct_rank(values, v):
    if not values or v is None:
        return None
    return sum(1 for x in values if x <= v) / len(values)


def _series(con, game_id, since=0):
    ts, vals = [], []
    for t, p in con.execute("SELECT ts, plays FROM game_snapshots WHERE game_id=? AND ts>=? ORDER BY ts", (game_id, since)):
        if p is not None:
            ts.append(t)
            vals.append(p)
    return ts, vals


def _gain(ts, vals, a, b):
    if len(ts) < 2:
        return None
    return forecast._gain(ts, vals, a, b)


# ---------------------------------------------------------------- launches

def _launch_series(con, game_id, pub):
    """Snapshots of a new game with a 0 at its publish time (a brand-new game has no plays)."""
    ts, vals = _series(con, game_id)
    if not ts or ts[0] < pub or ts[0] - pub > MAX_FIRST_GAP:
        return None
    return [pub] + ts, [0] + vals


def _new_games(con, since):
    return [dict(r) for r in con.execute(
        """SELECT g.game_id, g.title, g.username, g.thumbnail, g.is_mine, COALESCE(g.first_published, g.created_at) pub
           FROM games g WHERE COALESCE(g.first_published, g.created_at) >= ? AND g.gone=0""", (since,))]


def launches(con, me):
    first = con.execute("SELECT MIN(ts) FROM game_snapshots").fetchone()[0] or time.time()
    now = time.time()
    typical24, typical_curves = [], []
    mine = []
    for g in _new_games(con, first):
        s = _launch_series(con, g["game_id"], g["pub"])
        if not s:
            continue
        ts, vals = s
        pub = g["pub"]
        p24 = _gain(ts, vals, pub, pub + DAY) if ts[-1] >= pub + DAY else None
        if p24 is not None:
            typical24.append(p24)
        if ts[-1] >= pub + 72 * HOUR:
            hours = [_gain(ts, vals, pub + h * HOUR, pub + (h + 1) * HOUR) or 0 for h in range(72)]
            tot = sum(hours)
            if tot >= 50:
                typical_curves.append([x / tot for x in hours])
        if g["is_mine"]:
            span = int(min(72, (ts[-1] - pub) // HOUR))
            curve = [[h + 1, round(_gain(ts, vals, pub + h * HOUR, pub + (h + 1) * HOUR) or 0)] for h in range(span)]
            peak = max(curve, key=lambda c: c[1]) if curve else None
            t1k = None
            for t, v in zip(ts, vals):
                if v >= 1000:
                    t1k = (t - pub) / HOUR
                    break
            mine.append({
                "game_id": g["game_id"], "title": g["title"], "thumbnail": g["thumbnail"], "published": pub,
                "plays_24h": round(p24) if p24 is not None else None,
                "plays_48h": round(_gain(ts, vals, pub, pub + 2 * DAY)) if ts[-1] >= pub + 2 * DAY else None,
                "plays_72h": round(_gain(ts, vals, pub, pub + 3 * DAY)) if ts[-1] >= pub + 3 * DAY else None,
                "hours_tracked": round((ts[-1] - pub) / HOUR, 1),
                "peak_hour": peak[0] if peak else None, "peak_plays": peak[1] if peak else None,
                "peak_local": datetime.fromtimestamp(pub + (peak[0] - 1) * HOUR).strftime("%a %H:00") if peak else None,
                "hours_to_1k": round(t1k, 1) if t1k is not None else None,
                "curve": curve,
            })
    for m in mine:
        m["percentile_24h"] = _pct_rank(typical24, m["plays_24h"])
    typical24.sort()
    curve = [round(sum(c[h] for c in typical_curves) / len(typical_curves) * 100, 2) for h in range(72)] if typical_curves else []
    # when do players come in: share of the first 72 h by hour of the day (your launches)
    by_hour = [0.0] * 24
    for m in mine:
        for h, v in m["curve"]:
            by_hour[datetime.fromtimestamp(m["published"] + (h - 1) * HOUR).hour] += v
    tot = sum(by_hour)
    return {
        "mine": sorted(mine, key=lambda m: -m["published"]),
        "typical": {
            "games": len(typical24),
            "median_24h": typical24[len(typical24) // 2] if typical24 else None,
            "p75_24h": typical24[int(len(typical24) * .75)] if typical24 else None,
            "p90_24h": typical24[int(len(typical24) * .9)] if typical24 else None,
            "p99_24h": typical24[int(len(typical24) * .99)] if typical24 else None,
            "curve_share": curve, "curve_games": len(typical_curves),
            "first_day_share": round(sum(curve[:24]), 1) if curve else None,
        },
        "your_hours": [round(x / tot * 100, 1) for x in by_hour] if tot else [],
        "since": first, "generated": int(now),
    }


# ---------------------------------------------------------------- category boost

def _episodes(con, gap=2 * HOUR):
    """Continuous stretches a game was listed in a category: {(cat, game): [(start, end, best_rank)]}."""
    per = defaultdict(list)
    for cat, gid, ts, rank in con.execute("SELECT category, game_id, ts, rank FROM chart_snapshots ORDER BY category, game_id, ts"):
        per[(cat, gid)].append((ts, rank))
    out = {}
    for key, pts in per.items():
        eps, s, e, best = [], pts[0][0], pts[0][0], pts[0][1]
        for t, r in pts[1:]:
            if t - e > gap:
                eps.append((s, e, best))
                s, best = t, r
            e, best = t, min(best, r)
        eps.append((s, e, best))
        out[key] = eps
    return out


def _midnights(days):
    today = datetime.now().replace(hour=0, minute=0, second=0, microsecond=0)
    return [int(today.timestamp()) - k * DAY for k in range(days, -1, -1)]


def _ols(xs, ys):
    """Slope, intercept and the slope's standard error of y = a + b x."""
    n = len(xs)
    mx, my = sum(xs) / n, sum(ys) / n
    sxx = sum((x - mx) ** 2 for x in xs)
    if sxx <= 0 or n < 3:
        return None, None, None
    b = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / sxx
    a = my - b * mx
    res = sum((y - a - b * x) ** 2 for x, y in zip(xs, ys)) / max(1, n - 2)
    return b, a, math.sqrt(res / sxx)


def category_boost(con, me):
    """How much being listed in a category changes a game's plays.

    Each game is compared with itself, day by day: the change in plays from one day to the next
    against the change in how much of the day it was listed (0 = not listed, 1 = listed all
    day). Averaged over all games, the slope is the extra plays a full day of listing brings,
    on top of the game's normal ups and downs. Days are only used when the category was read
    the whole day."""
    bounds = _midnights(14)
    cat_ts = defaultdict(list)
    listed = defaultdict(lambda: defaultdict(list))      # cat -> game -> [(ts, rank)]
    for cat, gid, ts, rank in con.execute("SELECT category, game_id, ts, rank FROM chart_snapshots WHERE ts >= ?", (bounds[0],)):
        listed[cat][gid].append((ts, rank))
    for cat, ts in con.execute("SELECT DISTINCT category, ts FROM chart_snapshots WHERE ts >= ?", (bounds[0],)):
        cat_ts[cat].append(ts)
    mine = {r[0]: (r[1], r[2]) for r in con.execute("SELECT game_id, title, thumbnail FROM games WHERE is_mine=1")}
    series = {}
    out, my_days = {}, []
    for cat, games in listed.items():
        reads = sorted(cat_ts[cat])
        per_day = [sum(1 for t in reads if bounds[k] <= t < bounds[k + 1]) for k in range(len(bounds) - 1)]
        full = max(per_day) if per_day else 0
        good_day = [n >= 0.3 * full and n >= 12 for n in per_day]   # the PC may have been off part of the day
        xs, ys, xs3 = [], [], []
        for gid, pts in games.items():
            if gid not in series:
                series[gid] = _series(con, gid, bounds[0] - DAY)
            ts, vals = series[gid]
            if len(ts) < 3:
                continue
            frac, top3, plays = [], [], []
            for k in range(len(bounds) - 1):
                a, b2 = bounds[k], bounds[k + 1]
                in_day = [r for t, r in pts if a <= t < b2]
                frac.append(len(in_day) / per_day[k] if per_day[k] else 0)
                top3.append(sum(1 for r in in_day if r <= 3) / per_day[k] if per_day[k] else 0)
                plays.append(_gain(ts, vals, a, b2) if b2 <= time.time() else None)
            for k in range(1, len(plays)):
                if not (good_day[k] and good_day[k - 1]) or plays[k] is None or plays[k - 1] is None:
                    continue
                if plays[k] < 20 or plays[k - 1] < 20:
                    continue
                y = math.log(plays[k] / plays[k - 1])
                xs.append(frac[k] - frac[k - 1])
                xs3.append(top3[k] - top3[k - 1])
                ys.append(y)
                if gid in mine and frac[k] > 0:
                    my_days.append({"game_id": gid, "title": mine[gid][0], "thumbnail": mine[gid][1], "category": cat,
                                    "label": label(cat), "day": bounds[k], "share_listed": frac[k], "top3": top3[k],
                                    "plays": plays[k], "plays_day_before": plays[k - 1], "listed_day_before": frac[k - 1]})
        b, a0, se = _ols(xs, ys) if len(xs) >= 3 else (None, None, None)
        b3, _, se3 = _ols(xs3, ys) if len(xs3) >= 3 and any(xs3) else (None, None, None)
        changed = sum(1 for x in xs if abs(x) >= 0.25)
        out[cat] = {
            "label": label(cat), "pairs": len(xs), "games": len(games), "informative": changed,
            "boost": math.exp(b) - 1 if b is not None else None,
            "boost_low": math.exp(b - 1.96 * se) - 1 if b is not None else None,
            "boost_high": math.exp(b + 1.96 * se) - 1 if b is not None else None,
            "top3_boost": math.exp(b3) - 1 if b3 is not None else None,
            "typical_day_change": math.exp(a0) - 1 if a0 is not None else None,
            "days_read": sum(good_day), "enough": changed >= 8 and len(xs) >= 100 and b is not None,
        }
    ranked = sorted(out.items(), key=lambda kv: (not kv[1]["enough"], -(kv[1]["boost"] if kv[1]["boost"] is not None else -9)))
    my_days.sort(key=lambda d: (-d["day"], -d["share_listed"]))
    return {"categories": dict(ranked), "mine": my_days[:60]}


# ---------------------------------------------------------------- trends

STOP = set("""a an the of and or for to in on at by with from your you my me i we our is are be it its this that
game games new vs v2 v3 2d 3d io simulator sim online free fun best super mega ultra pro edition remix remake
de la le el und der die das""".split())
WORD = re.compile(r"[a-z0-9']+")


def _terms(title):
    words = [w.strip("'") for w in WORD.findall((title or "").lower())]
    words = [w for w in words if w and not w.isdigit()]
    terms = {w for w in words if len(w) >= 3 and w not in STOP}
    terms |= {f"{a} {b}" for a, b in zip(words, words[1:]) if not (a in STOP and b in STOP) and len(a + b) >= 5}
    return terms


def trends(con):
    now = time.time()
    rate = {r[0]: r[1] for r in con.execute("SELECT game_id, rate_3d FROM forecasts")}
    verdict = {r[0]: r[1] for r in con.execute("SELECT game_id, verdict FROM forecasts")}
    stats = defaultdict(lambda: {"all": 0, "d7": 0, "prev7": 0, "rates": [], "growing": 0, "games": []})
    for gid, title, user, thumb, pub, plays in con.execute(
            """SELECT game_id, title, username, thumbnail, COALESCE(first_published, created_at), plays
               FROM games WHERE gone=0 AND title IS NOT NULL"""):
        age = now - (pub or 0)
        for t in _terms(title):
            s = stats[t]
            s["all"] += 1
            if age <= 7 * DAY:
                s["d7"] += 1
            elif age <= 14 * DAY:
                s["prev7"] += 1
            if age <= 14 * DAY:
                r = rate.get(gid)
                if r is not None:
                    s["rates"].append(r)
                    s["games"].append((r, gid, title, user, thumb))
                if verdict.get(gid) == "growing":
                    s["growing"] += 1
    searched = Counter()
    last = con.execute("SELECT MAX(ts) FROM search_snapshots").fetchone()[0]
    if last:
        for (name,) in con.execute("SELECT name FROM search_snapshots WHERE ts>=?", (last - DAY,)):
            for t in _terms(name):
                searched[t] += 1
    out = []
    for t, s in stats.items():
        n14 = s["d7"] + s["prev7"]
        if n14 < 3 or not s["rates"]:
            continue
        med = statistics.median(s["rates"])
        growth = (s["d7"] - s["prev7"]) / max(1, s["prev7"])
        top = max(s["games"], default=None)
        score = med * math.sqrt(n14) * (1 + max(-0.5, min(3, growth)))
        out.append({"term": t, "new_7d": s["d7"], "new_prev7": s["prev7"], "growth": growth, "all_games": s["all"],
                    "median_per_day": med, "growing": s["growing"], "searched": searched.get(t, 0), "score": score,
                    "top": {"game_id": top[1], "title": top[2], "username": top[3], "thumbnail": top[4], "per_day": top[0]} if top else None})
    out.sort(key=lambda x: -x["score"])
    # drop a single word when its two-word phrase says the same
    seen, final = set(), []
    for x in out:
        if " " not in x["term"] and any(x["term"] in y["term"].split() and abs(y["new_7d"] - x["new_7d"]) <= 1 for y in final):
            continue
        final.append(x)
        seen.add(x["term"])
        if len(final) >= 40:
            break
    # underserved: many plays per new game, few games overall
    gaps = sorted([x for x in out if x["all_games"] <= 25 and x["median_per_day"] >= 100],
                  key=lambda x: -x["median_per_day"] / math.sqrt(x["all_games"]))[:15]
    return {"rising": final, "underserved": gaps, "search_terms": searched.most_common(30)}


# ---------------------------------------------------------------- gaps (categories)

def gaps(con):
    now = time.time()
    rate = {r[0]: r[1] for r in con.execute("SELECT game_id, rate_3d FROM forecasts")}
    pub = {r[0]: r[1] for r in con.execute("SELECT game_id, COALESCE(first_published, created_at) FROM games")}
    out = []
    for cat, in con.execute("SELECT DISTINCT category FROM chart_snapshots"):
        rows = con.execute("SELECT game_id, ts, rank FROM chart_snapshots WHERE category=? AND ts>=?",
                           (cat, now - 7 * DAY)).fetchall()
        if not rows:
            continue
        games = {r[0] for r in rows}
        slots = max(r[2] for r in rows)
        snaps = len({r[1] for r in rows})
        rates = [rate[g] for g in games if rate.get(g) is not None]
        new_share = sum(1 for g in games if pub.get(g) and now - pub[g] <= 14 * DAY) / len(games)
        turnover = len(games) / max(1, slots)
        med = _median(rates)
        opp = (med or 0) * (0.3 + new_share) / math.sqrt(max(1, turnover))
        out.append({"category": cat, "label": label(cat), "games_7d": len(games), "slots": slots, "snapshots": snaps,
                    "median_per_day": med, "new_share": new_share, "turnover": turnover, "opportunity": opp})
    out.sort(key=lambda x: -x["opportunity"])
    return {"categories": out}


# ---------------------------------------------------------------- best time to publish

def timing(con):
    first = con.execute("SELECT MIN(ts) FROM game_snapshots").fetchone()[0] or time.time()
    cells = defaultdict(list)
    hours = defaultdict(list)
    days = defaultdict(list)
    n = 0
    for g in _new_games(con, first):
        s = _launch_series(con, g["game_id"], g["pub"])
        if not s or s[0][-1] < g["pub"] + DAY:
            continue
        ts, vals = s
        p24 = _gain(ts, vals, g["pub"], g["pub"] + DAY)
        if p24 is None:
            continue
        d = datetime.fromtimestamp(g["pub"])
        cells[(d.weekday(), d.hour // 4)].append(p24)
        hours[d.hour].append(p24)
        days[d.weekday()].append(p24)
        n += 1
    grid = [[{"median": _median(cells.get((wd, b), [])), "n": len(cells.get((wd, b), []))} for b in range(6)] for wd in range(7)]
    by_hour = [{"hour": h, "median": _median(hours.get(h, [])), "n": len(hours.get(h, []))} for h in range(24)]
    by_day = [{"day": wd, "median": _median(days.get(wd, [])), "n": len(days.get(wd, []))} for wd in range(7)]
    ok = [c for c in by_hour if c["n"] >= 10 and c["median"] is not None]
    best = sorted(ok, key=lambda c: -c["median"])[:3]
    return {"games": n, "grid": grid, "by_hour": by_hour, "by_day": by_day, "best_hours": best, "since": first}


# ---------------------------------------------------------------- update effects

def _expected_factor(con, model, game_id, ts, vals, cut, days):
    games = {game_id: con.execute("SELECT COALESCE(first_published, created_at), gone FROM games WHERE game_id=?", (game_id,)).fetchone()}
    f = forecast._features(game_id, ts, vals, cut, games.get(game_id), {c: ([], {}) for c in forecast.CHARTS}, allow_short=True)
    if not f or not model:
        return None
    yhat, _ = forecast._predict(model, f[0])
    b = forecast._rate_b(yhat)
    return math.exp(b * days / 2)


def updates(con, me, game_id=None):
    model = forecast.load_model(con)
    where = "g.game_id=?" if game_id else "g.is_mine=1"
    args = (game_id,) if game_id else ()
    events = []
    first = con.execute("SELECT MIN(ts) FROM game_snapshots").fetchone()[0] or 0
    for gid, title, thumb, fp, lp in con.execute(
            f"SELECT g.game_id, g.title, g.thumbnail, g.first_published, g.last_published FROM games g WHERE {where}", args):
        seen = set()
        changes = [(int(r[1]) if r[0] == "last_published" else r[2], r[0], r[3], r[4]) for r in con.execute(
            "SELECT field, new, ts, old, new FROM game_changes WHERE game_id=? ORDER BY ts", (gid,))]
        if lp and fp and lp - fp > HOUR and lp > first:
            changes.append((lp, "last_published", None, None))
        ts, vals = _series(con, gid)
        if len(ts) < 3:
            continue
        for t, field, old, new in sorted(changes, key=lambda c: (c[0], c[1])):
            key = (field, t // 600)
            if key in seen:
                continue
            seen.add(key)
            before = _gain(ts, vals, t - 2 * DAY, t)
            span = min(2 * DAY, ts[-1] - t)
            if before is None or span < 6 * HOUR:
                events.append({"game_id": gid, "title": title, "thumbnail": thumb, "ts": t, "field": field,
                               "old": old, "new": new, "status": "waiting", "hours_after": max(0, round((ts[-1] - t) / HOUR, 1))})
                continue
            after = _gain(ts, vals, t, t + span)
            rb, ra = before / 48, after / (span / HOUR)
            fac = _expected_factor(con, model, gid, ts, vals, t, span / DAY)
            exp_rate = rb * fac if fac else rb
            effect = ra / exp_rate - 1 if exp_rate > 0 else None
            verdict = None if effect is None else "helped" if effect > 0.15 else "hurt" if effect < -0.15 else "no clear effect"
            events.append({"game_id": gid, "title": title, "thumbnail": thumb, "ts": t, "field": field, "old": old, "new": new,
                           "status": "measured", "rate_before": rb, "rate_after": ra, "expected": exp_rate,
                           "effect": effect, "verdict": verdict, "hours_after": round(span / HOUR, 1)})
    events.sort(key=lambda e: -e["ts"])
    return {"events": events[:60]}


# ---------------------------------------------------------------- comments

LEX = {
    "bug": "bug bugs bugged glitch glitched glitchy broken crash crashes crashed lag laggy lags stuck freeze frozen freezes "
           "error doesnt doesn't dont don't cant can't cannot wont won't working work fix fixed reset lost wiped black screen loading".split(),
    "request": "add please pls plz update more new feature could should wish want need".split(),
    "praise": "love loved best fun good great cool awesome amazing nice fire goat w peak favorite favourite epic op addicting addictive".split(),
    "negative": "bad boring hate worst trash terrible awful sucks suck mid scam unfair cheater cheaters hacker hackers".split(),
    "question": "how why what when where who ?".split(),
}
NEG_PHRASES = ("not working", "doesnt work", "doesn't work", "cant buy", "can't buy", "lost my", "pay to win")


def _classify(text):
    low = (text or "").lower()
    words = set(WORD.findall(low)) | ({"?"} if "?" in low else set())
    tags = {k for k, vocab in LEX.items() if words & set(vocab)}
    if "admin" in words and ("abuse" in words or "event" in words):
        tags.add("admin")      # players asking for an "admin abuse" event: hype, not a complaint
    if any(p in low for p in NEG_PHRASES):
        tags.add("bug" if "work" in low or "buy" in low or "lost" in low else "negative")
    pos = len(words & set(LEX["praise"]))
    neg = len(words & set(LEX["negative"])) + (1 if "bug" in tags else 0)
    return tags, (pos > neg) - (neg > pos)


def comment_insights(con, me, game_id=None):
    now = time.time()
    where = "c.game_id=?" if game_id else "g.is_mine=1"
    args = (game_id,) if game_id else ()
    rows = [dict(r) for r in con.execute(
        f"""SELECT c.*, g.title FROM comments c JOIN games g ON g.game_id=c.game_id WHERE {where}
            ORDER BY c.created DESC""", args)]
    words = Counter()
    tags = Counter()
    per_game = defaultdict(lambda: {"n": 0, "d7": 0, "pos": 0, "neg": 0, "tags": Counter()})
    examples = defaultdict(list)
    daily = Counter()
    for c in rows:
        t, sent = _classify(c["text"])
        for w in WORD.findall((c["text"] or "").lower()):
            if len(w) >= 3 and w not in STOP and w not in ("admin", "abuse") and not w.isdigit():
                words[w] += 1
        g = per_game[c["game_id"]]
        g["title"] = c["title"]
        g["n"] += 1
        g["d7"] += 1 if now - (c["created"] or 0) <= 7 * DAY else 0
        g["pos"] += sent > 0
        g["neg"] += sent < 0
        for x in t:
            tags[x] += 1
            g["tags"][x] += 1
            examples[x].append(c)
        if c["created"]:
            daily[datetime.fromtimestamp(c["created"]).strftime("%Y-%m-%d")] += 1
    for k in examples:
        examples[k] = [{"username": c["username"], "text": c["text"], "likes": c["likes"], "created": c["created"],
                        "game_id": c["game_id"], "title": c["title"]}
                       for c in sorted(examples[k], key=lambda c: (-(c["likes"] or 0), -(c["created"] or 0)))[:8]]
    games = sorted(({"game_id": k, "title": v["title"], "comments": v["n"], "last_7d": v["d7"],
                     "mood": (v["pos"] - v["neg"]) / v["n"] if v["n"] else None, "tags": dict(v["tags"])}
                    for k, v in per_game.items()), key=lambda x: -x["comments"])
    pos = sum(1 for c in rows if _classify(c["text"])[1] > 0)
    neg = sum(1 for c in rows if _classify(c["text"])[1] < 0)
    return {"total": len(rows), "mood": (pos - neg) / len(rows) if rows else None, "positive": pos, "negative": neg,
            "tags": dict(tags), "words": words.most_common(40), "games": games, "examples": dict(examples),
            "daily": sorted(daily.items())[-30:]}


# ---------------------------------------------------------------- audience

def audience(con, me):
    c = con.execute("SELECT username FROM creators WHERE username=? COLLATE NOCASE", (me,)).fetchone()
    name = c[0] if c else me
    followers = [[r[0], r[1]] for r in con.execute(
        "SELECT ts, followers FROM creator_snapshots WHERE username=? AND followers IS NOT NULL ORDER BY ts", (name,))]
    site_ratio = [r[0] for r in con.execute(
        "SELECT CAST(likes AS REAL) / plays FROM games WHERE plays >= 1000 AND likes IS NOT NULL AND gone=0")]
    site_med = _median(site_ratio)
    mine = []
    for gid, title, plays, likes, comments, shares in con.execute(
            "SELECT game_id, title, plays, likes, comments, shares FROM games WHERE is_mine=1 AND gone=0 AND plays > 0 ORDER BY plays DESC"):
        lr = likes / plays if likes is not None else None
        mine.append({"game_id": gid, "title": title, "plays": plays, "likes": likes, "comments": comments, "shares": shares,
                     "like_rate": lr, "like_percentile": _pct_rank(site_ratio, lr) if lr is not None else None,
                     "comment_rate": comments / plays if comments is not None else None,
                     "share_rate": shares / plays if shares is not None else None})
    return {"followers": followers, "site_like_rate": site_med, "games": mine}
