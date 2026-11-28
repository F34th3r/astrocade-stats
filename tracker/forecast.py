"""Outlook: predicts whether a game will grow, hold steady or lose players over the next days.

The model is trained on the tracker's own history. At many past moments ("cut points") it looks
at what each game did before (momentum over the last day, trend over the last 3 vs the 2 days
before, age, size, time on Discover More / Players' Choice) and what happened in the 3 days
after. A small ridge regression learns how those signals translate into the change of plays
per day. Before the final model is fitted, a version trained only on older cut points is
tested on the newest one ("backtest"); its hit rate per prediction strength is what the app
shows as confidence, so the percentages are measured, not guessed.

Verdicts compare the next 3 days with the last 3 days (average plays per day):
  growing  > +15 %     steady  within +-15 %     losing  < -15 %
"""
import bisect
import json
import math
import time

from . import db

HOUR = 3600
DAY = 24 * HOUR
HORIZON = 3 * DAY          # what is predicted: next 3 days vs last 3 days
LOOKBACK = 5 * DAY         # history a training example needs before its cut point
END_MARGIN = 8 * HOUR      # most games are re-read every few hours: stop training data this far before the newest snapshot
STEP = 12 * HOUR           # spacing of training cut points
THRESH = math.log(1.15)    # +-15 % = steady
MIN_PLAYS_3D = 30          # below this a game is "quiet": too few plays to call a direction
RIDGE = 2.0
HALF_LIFE = 2 * DAY        # weight of a training example halves every 2 days of age
RETRAIN_EVERY = 12 * HOUR
CHARTS = {"trending": "Discover More", "top_picks": "Players' Choice"}

FEATURES = ["momentum", "trend", "age", "size", "trending", "top_picks"]

SCHEMA = """
CREATE TABLE IF NOT EXISTS forecasts(
  game_id TEXT PRIMARY KEY, ts INTEGER, data_ts INTEGER, verdict TEXT, confidence REAL,
  change REAL, change_lo REAL, change_hi REAL, rate_1d REAL, rate_3d REAL,
  next7 REAL, next7_lo REAL, next7_hi REAL, b REAL, b_lo REAL, b_hi REAL,
  drivers TEXT, history_days REAL, smear REAL
);
CREATE INDEX IF NOT EXISTS ix_forecasts_verdict ON forecasts(verdict);
"""

# yhat bins for calibration (log change of plays/day)
BINS = [-0.6, -0.3, -THRESH, THRESH, 0.3, 0.6]
SIZES = [100, 1000]        # plays/day: small < 100 <= medium < 1000 <= large


def ensure_schema(con):
    con.executescript(SCHEMA)
    if "smear" not in {r[1] for r in con.execute("PRAGMA table_info(forecasts)")}:
        con.execute("ALTER TABLE forecasts ADD COLUMN smear REAL")


# ---------------------------------------------------------------- data access

def _chart_index(con):
    """{category: (sorted chart timestamps, {game_id: sorted timestamps it was listed})}"""
    out = {}
    for cat in CHARTS:
        all_ts, per = set(), {}
        for ts, gid in con.execute("SELECT ts, game_id FROM chart_snapshots WHERE category=?", (cat,)):
            all_ts.add(ts)
            per.setdefault(gid, []).append(ts)
        for v in per.values():
            v.sort()
        out[cat] = (sorted(all_ts), per)
    return out


def _chart_share(index, cat, gid, a, b):
    """Share of chart snapshots in [a, b] that listed the game (0..1)."""
    all_ts, per = index[cat]
    n = bisect.bisect_right(all_ts, b) - bisect.bisect_left(all_ts, a)
    if not n:
        return 0.0
    mine = per.get(gid)
    if not mine:
        return 0.0
    return min(1.0, (bisect.bisect_right(mine, b) - bisect.bisect_left(mine, a)) / n)


def _games(con):
    return {r[0]: (r[1] or r[2], r[3]) for r in con.execute(
        "SELECT game_id, first_published, created_at, gone FROM games")}


def _stream(con, min_ts=0):
    """Yield (game_id, ts list, plays list) one game at a time, in primary-key order."""
    gid, ts, vals = None, [], []
    for g, t, p in con.execute(
            "SELECT game_id, ts, plays FROM game_snapshots WHERE ts>=? ORDER BY game_id, ts", (min_ts,)):
        if p is None:
            continue
        if g != gid:
            if gid is not None and len(ts) >= 2:
                yield gid, ts, vals
            gid, ts, vals = g, [], []
        ts.append(t)
        vals.append(p)
    if gid is not None and len(ts) >= 2:
        yield gid, ts, vals


def _at(ts, vals, t):
    """Cumulative plays at time t, interpolated; None outside the observed range."""
    if t < ts[0] or t > ts[-1]:
        return None
    i = bisect.bisect_right(ts, t) - 1
    if ts[i] == t or i == len(ts) - 1:
        return vals[i]
    t0, t1, v0, v1 = ts[i], ts[i + 1], vals[i], vals[i + 1]
    return v0 + (v1 - v0) * (t - t0) / (t1 - t0)


def _gain(ts, vals, a, b):
    x, y = _at(ts, vals, a), _at(ts, vals, b)
    if x is None or y is None:
        return None
    return max(0.0, y - x)


def _features(gid, ts, vals, cut, meta, charts, allow_short=False):
    """Feature vector at a cut point, plus the plays/day it is measured against."""
    g1 = _gain(ts, vals, cut - DAY, cut)
    g3 = _gain(ts, vals, cut - 3 * DAY, cut)
    g47 = _gain(ts, vals, cut - LOOKBACK, cut - 3 * DAY)   # the 2 days before that
    short = False
    if g3 is None or g47 is None or g1 is None:
        if not allow_short:
            return None
        span = cut - ts[0]
        if span < DAY or _at(ts, vals, cut) is None:
            return None
        short = True
        # not enough history: use what there is
        if g3 is None:
            got = _gain(ts, vals, ts[0], cut)
            g3 = got * 3 * DAY / span
        if g1 is None:
            g1 = g3 / 3
        g47 = None
    r1, r3 = g1, g3 / 3
    r47 = g47 / ((LOOKBACK - 3 * DAY) / DAY) if g47 is not None else r3
    pub = meta[0] if meta else None
    age = max(0.0, (cut - pub) / DAY) if pub else 30.0
    x = [
        math.log((r1 + 1) / (r3 + 1)),
        math.log((r3 + 1) / (r47 + 1)),
        math.log1p(age),
        math.log1p(r3),
        _chart_share(charts, "trending", gid, cut - DAY, cut),
        _chart_share(charts, "top_picks", gid, cut - DAY, cut),
    ]
    return x, r1, r3, age, short


# ---------------------------------------------------------------- tiny linear algebra

def _solve(a, b):
    n = len(b)
    m = [row[:] + [b[i]] for i, row in enumerate(a)]
    for c in range(n):
        p = max(range(c, n), key=lambda r: abs(m[r][c]))
        m[c], m[p] = m[p], m[c]
        if abs(m[c][c]) < 1e-12:
            continue
        for r in range(n):
            if r != c:
                f = m[r][c] / m[c][c]
                if f:
                    for k in range(c, n + 1):
                        m[r][k] -= f * m[c][k]
    return [m[i][n] / m[i][i] if abs(m[i][i]) > 1e-12 else 0.0 for i in range(n)]


def _fit(rows):
    """Weighted ridge regression on standardized features. rows: [(x, y, weight)]."""
    k = len(FEATURES)
    wsum = sum(r[2] for r in rows)
    mean = [sum(r[0][j] * r[2] for r in rows) / wsum for j in range(k)]
    std = [math.sqrt(sum((r[0][j] - mean[j]) ** 2 * r[2] for r in rows) / wsum) or 1.0 for j in range(k)]
    ata = [[0.0] * (k + 1) for _ in range(k + 1)]
    aty = [0.0] * (k + 1)
    for x, y, w in rows:
        z = [1.0] + [(x[j] - mean[j]) / std[j] for j in range(k)]
        for i in range(k + 1):
            aty[i] += w * z[i] * y
            wz = w * z[i]
            row = ata[i]
            for j in range(k + 1):
                row[j] += wz * z[j]
    for i in range(1, k + 1):
        ata[i][i] += RIDGE * wsum / len(rows)
    coef = _solve(ata, aty)
    return {"mean": mean, "std": std, "coef": coef}


def _weights(ex, cuts, newest):
    """Recent cut points count more: the platform's mood changes from week to week."""
    return [0.5 ** ((newest - cuts[ci]) / HALF_LIFE) for ci, *_ in ex]


def _predict(model, x):
    z = [(x[j] - model["mean"][j]) / model["std"][j] for j in range(len(FEATURES))]
    contrib = [model["coef"][j + 1] * z[j] for j in range(len(FEATURES))]
    return model["coef"][0] + sum(contrib), contrib


def _verdict(y):
    return "growing" if y > THRESH else "losing" if y < -THRESH else "steady"


def _size_bucket(r3):
    return 0 if r3 < SIZES[0] else 1 if r3 < SIZES[1] else 2


def _bin(y):
    return bisect.bisect_right(BINS, y)


# ---------------------------------------------------------------- training

def _examples(con, end):
    """Training examples at cut points every STEP, newest cut = end - HORIZON."""
    games = _games(con)
    charts = _chart_index(con)
    first = con.execute("SELECT MIN(ts) FROM game_snapshots").fetchone()[0] or end
    cuts = []
    c = end - HORIZON
    while c - LOOKBACK >= first:
        cuts.append(c)
        c -= STEP
    out = []   # (cut_index, x, y, r3)
    for gid, ts, vals in _stream(con):
        meta = games.get(gid)
        for ci, cut in enumerate(cuts):
            if cut + HORIZON > ts[-1] or cut - LOOKBACK < ts[0]:
                continue
            f = _features(gid, ts, vals, cut, meta, charts)
            if not f:
                continue
            x, r1, r3, age, _ = f
            if r3 * 3 < MIN_PLAYS_3D:
                continue
            gn = _gain(ts, vals, cut, cut + HORIZON)
            if gn is None:
                continue
            y = max(-3.0, min(3.0, math.log((gn / 3 + 1) / (r3 + 1))))
            out.append((ci, x, y, r3))
    return cuts, out


def _calibrate(model, test):
    """Hit rate of the model's verdict per (size bucket, prediction bin), from held-out data."""
    cells, bins = {}, {}
    for x, y, r3 in test:
        yh, _ = _predict(model, x)
        hit = _verdict(yh) == _verdict(y)
        for key, store in (((_size_bucket(r3), _bin(yh)), cells), (_bin(yh), bins)):
            s = store.setdefault(key, [0, 0])
            s[0] += hit
            s[1] += 1
    return ({f"{a}:{b}": v for (a, b), v in cells.items()}, {str(k): v for k, v in bins.items()})


def train(con, now=None):
    """Fit the model, backtest it, store it in meta['forecast_model']. Returns the model dict."""
    t0 = time.time()
    end = now or (con.execute("SELECT MAX(ts) FROM game_snapshots").fetchone()[0] or 0) - END_MARGIN
    cuts, ex = _examples(con, end)
    if len(cuts) < 2 or len(ex) < 500:
        return None
    # backtest: train on cut points whose 3-day outcome ended before the newest cut began
    test_cut = cuts[0]
    train_ex = [e for e in ex if cuts[e[0]] + HORIZON <= test_cut]
    train_rows = [(e[1], e[2], w) for e, w in zip(train_ex, _weights(train_ex, cuts, cuts[min(e[0] for e in train_ex)] if train_ex else 0))]
    test = [(x, y, r3) for ci, x, y, r3 in ex if ci == 0]
    backtest = None
    cal_cells, cal_bins = {}, {}
    if len(train_rows) >= 300 and len(test) >= 100:
        m0 = _fit(train_rows)
        hits = naive = steady = 0
        errs = []
        per_class = {v: [0, 0] for v in ("growing", "steady", "losing")}
        for x, y, r3 in test:
            yh, _ = _predict(m0, x)
            v, truth = _verdict(yh), _verdict(y)
            hits += v == truth
            naive += _verdict(x[1]) == truth
            steady += truth == "steady"
            per_class[v][0] += v == truth
            per_class[v][1] += 1
            errs.append(abs(math.exp(yh - y) - 1))
        errs.sort()
        n = len(test)
        backtest = {
            "games": n, "accuracy": hits / n, "naive_accuracy": naive / n, "steady_accuracy": steady / n,
            "median_error": errs[n // 2],
            "precision": {k: (a / b if b else None) for k, (a, b) in per_class.items()},
            "predicted": {k: b for k, (a, b) in per_class.items()},
            "test_cut": test_cut, "train_examples": len(train_rows),
        }
        cal_cells, cal_bins = _calibrate(m0, test)
    ws = _weights(ex, cuts, cuts[0])
    model = _fit([(x, y, w) for (_, x, y, _), w in zip(ex, ws)])
    res = [y - _predict(model, x)[0] for _, x, y, _ in ex]
    by_size = {}
    for (_, x, y, r3), e, w in zip(ex, res, ws):
        by_size.setdefault(_size_bucket(r3), []).append((e, w))
    def wmean(pairs, f):
        return sum(f(e) * w for e, w in pairs) / sum(w for _, w in pairs)
    allp = [(e, w) for e, w in zip(res, ws)]
    model.update({
        "features": FEATURES,
        "sigma": {str(k): math.sqrt(wmean(v, lambda e: e * e)) for k, v in by_size.items()},
        "sigma_all": math.sqrt(wmean(allp, lambda e: e * e)),
        # the model predicts the most likely (median) change; sums over many games need the mean,
        # which is higher because surprises upward are bigger than surprises downward
        "smear": {str(k): wmean(v, math.exp) for k, v in by_size.items()},
        "smear_all": wmean(allp, math.exp),
        "examples": len(ex), "cuts": len(cuts), "trained": int(time.time()), "data_end": end,
        "backtest": backtest, "cal_cells": cal_cells, "cal_bins": cal_bins,
        "seconds": round(time.time() - t0, 1),
    })
    db.set_meta(con, "forecast_model", json.dumps(model))
    return model


def load_model(con):
    raw = db.get_meta(con, "forecast_model")
    return json.loads(raw) if raw else None


# ---------------------------------------------------------------- prediction

def _rate_b(y):
    """Daily log growth b such that the average plays/day over the next 3 days is e^y times today's."""
    if abs(y) < 1e-6:
        return 0.0
    lo, hi = -6.0, 6.0
    target = math.exp(y)
    for _ in range(60):
        mid = (lo + hi) / 2
        avg = (math.exp(3 * mid) - 1) / (3 * mid) if abs(mid) > 1e-9 else 1.0
        if avg < target:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2


def path(rate, b, days=7):
    """Expected plays per day for the next `days` days. The trend is assumed to halve after day 3."""
    out = []
    for d in range(days):
        t = d + 0.5
        out.append(rate * math.exp(b * min(t, 3) + b * 0.5 * max(0.0, t - 3)))
    return out


def _confidence(model, r3, yh):
    cell = model.get("cal_cells", {}).get(f"{_size_bucket(r3)}:{_bin(yh)}")
    if not cell or cell[1] < 40:
        cell = model.get("cal_bins", {}).get(str(_bin(yh)))
    if not cell or cell[1] < 20:
        return None
    return cell[0] / cell[1]


# Each driver describes how the game differs from a typical active game (feature above or below
# the training average); its effect says how much that pushes the forecast up or down.
DRIVER_TEXT = {
    "momentum": ("Faster in the last 24 h than its 3-day average", "Slower in the last 24 h than its 3-day average"),
    "trend": ("Last 3 days stronger than the 2 days before", "Last 3 days weaker than the 2 days before"),
    "age": ("Older than most active games", "Newer than most active games"),
    "size": ("Bigger audience than most games", "Smaller audience than most games"),
    "trending": ("Listed on Discover More", None),
    "top_picks": ("Listed in Players' Choice", None),
}


def _drivers(model, x, contrib):
    out = []
    for j, name in enumerate(FEATURES):
        c = contrib[j]
        if abs(c) < 0.03:
            continue
        above = x[j] > model["mean"][j]
        if name in ("trending", "top_picks") and x[j] <= 0:
            continue
        txt = DRIVER_TEXT[name][0 if above else 1]
        if txt:
            out.append({"factor": name, "effect": round(math.exp(c) - 1, 3), "text": txt})
    base = model["coef"][0]
    if abs(base) >= 0.03:
        out.append({"factor": "baseline", "effect": round(math.exp(base) - 1, 3),
                    "text": "Most active games are losing players right now" if base < 0
                    else "Most active games are gaining players right now"})
    out.sort(key=lambda d: -abs(math.log1p(d["effect"])))
    return out[:5]


def main_reason(verdict, drivers):
    """The driver that best explains the verdict (pushes in the same direction)."""
    if not drivers or verdict == "quiet":
        return None
    if verdict == "steady":
        return drivers[0]["text"]
    want = 1 if verdict == "growing" else -1
    same = [d for d in drivers if d["effect"] * want > 0]
    own = [d for d in same if d["factor"] != "baseline"]   # something about this game first
    return (own or same or drivers)[0]["text"]


def baseline(model):
    """Expected change for a typical active game right now (the model's intercept)."""
    return math.exp(model["coef"][0]) - 1


def predict_all(con, model=None, min_history=DAY):
    """Forecast every game with recent history; replaces the forecasts table."""
    model = model or load_model(con)
    if not model:
        return 0
    games = _games(con)
    charts = _chart_index(con)
    now = int(time.time())
    since = now - LOOKBACK - 2 * DAY
    rows = []
    for gid, ts, vals in _stream(con, since):
        meta = games.get(gid)
        if meta and meta[1]:
            continue          # removed from the site
        cut = ts[-1]
        if now - cut > 2 * DAY or cut - ts[0] < min_history:
            continue
        f = _features(gid, ts, vals, cut, meta, charts, allow_short=True)
        if not f:
            continue
        x, r1, r3, age, short = f
        hist = (cut - ts[0]) / DAY
        if r3 * 3 < MIN_PLAYS_3D:
            rows.append((gid, now, cut, "quiet", None, None, None, None, r1, r3,
                         r3 * 7, None, None, 0.0, None, None, "[]", hist, 1.0))
            continue
        yh, contrib = _predict(model, x)
        sig = model["sigma"].get(str(_size_bucket(r3)), model["sigma_all"])
        if short:
            sig *= 1.3
        # one-sigma band, a bit narrower than the residual spread (~68 % of outcomes fall inside)
        lo, hi = yh - sig, yh + sig
        b, blo, bhi = _rate_b(yh), _rate_b(lo), _rate_b(hi)
        n7, n7lo, n7hi = sum(path(r3, b)), sum(path(r3, blo)), sum(path(r3, bhi))
        conf = _confidence(model, r3, yh)
        if short and conf is not None:
            conf *= 0.85
        rows.append((gid, now, cut, _verdict(yh), conf, math.exp(yh) - 1, math.exp(lo) - 1, math.exp(hi) - 1,
                     r1, r3, n7, n7lo, n7hi, b, blo, bhi, json.dumps(_drivers(model, x, contrib)), hist,
                     model.get("smear", {}).get(str(_size_bucket(r3)), model.get("smear_all", 1.0))))
    con.execute("DELETE FROM forecasts")
    con.executemany("INSERT INTO forecasts VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", rows)
    db.set_meta(con, "forecast_ts", now)
    return len(rows)


def refresh(con, lock, force=False):
    """Called by the collector: retrain twice a day, re-forecast every call."""
    model = load_model(con)
    if force or not model or time.time() - model.get("trained", 0) > RETRAIN_EVERY:
        with lock:
            model = train(con) or model
            con.commit()
    if model:
        with lock:
            n = predict_all(con, model)
            con.commit()
        return n
    return 0


# ---------------------------------------------------------------- read side

COLS = ["verdict", "confidence", "change", "change_lo", "change_hi", "rate_1d", "rate_3d",
        "next7", "next7_lo", "next7_hi", "b", "b_lo", "b_hi", "drivers", "history_days", "ts", "smear"]


def _row(r):
    d = {k: r[k] for k in COLS}
    d["drivers"] = json.loads(d["drivers"] or "[]")
    return d


def for_games(con, ids):
    ids = list(ids)
    out = {}
    for i in range(0, len(ids), 500):
        chunk = ids[i:i + 500]
        q = ",".join("?" * len(chunk))
        for r in con.execute(f"SELECT game_id, {', '.join(COLS)} FROM forecasts WHERE game_id IN ({q})", chunk):
            out[r["game_id"]] = _row(r)
    return out


def game(con, game_id, plays=None):
    """Forecast for one game with a day-by-day path (expected and low/high)."""
    r = con.execute(f"SELECT {', '.join(COLS)} FROM forecasts WHERE game_id=?", (game_id,)).fetchone()
    if not r:
        return None
    d = _row(r)
    rate = d["rate_3d"] or 0
    if d["verdict"] == "quiet":
        d["path"] = [[i + 1, rate, rate, rate] for i in range(7)]
    else:
        p, lo, hi = path(rate, d["b"]), path(rate, d["b_lo"]), path(rate, d["b_hi"])
        d["path"] = [[i + 1, round(p[i], 1), round(lo[i], 1), round(hi[i], 1)] for i in range(7)]
    if plays is not None:
        d["milestone"] = milestone(plays, [x[1] for x in d["path"]])
    return d


def milestone(plays, daily):
    """Next round number of total plays and the expected day it is reached (within 30 days)."""
    if not plays or not daily or daily[-1] <= 0:
        return None
    mag = 10 ** max(2, int(math.log10(plays)))
    step = mag // 2 if plays < mag * 5 else mag
    target = (int(plays // step) + 1) * step
    total, day = plays, 0
    while day < 30:
        rate = daily[min(day, len(daily) - 1)]
        if total + rate >= target:
            return {"plays": target, "days": round(day + (target - total) / rate, 1)}
        total += rate
        day += 1
    return {"plays": target, "days": None}


COMMON = 0.10   # share of a portfolio's swing that hits all games at once (site-wide ups and downs)


def _band(mid, devs_lo, devs_hi):
    """Likely range of a sum of games. Their surprises mostly cancel out (they are largely
    independent), plus a common part for site-wide swings that hits every game together."""
    lo = mid - math.sqrt(sum(d * d for d in devs_lo)) - COMMON * mid
    hi = mid + math.sqrt(sum(d * d for d in devs_hi)) + COMMON * mid
    return max(0.0, lo), hi


def summarize(forecasts, plays_by_game=None):
    """Combined outlook for a set of games (a creator, or 'my games')."""
    counts = {"growing": 0, "steady": 0, "losing": 0, "quiet": 0}
    now7 = next7 = 0.0
    dlo, dhi = [], []
    for f in forecasts:
        counts[f["verdict"]] = counts.get(f["verdict"], 0) + 1
        k = f.get("smear") or 1.0   # expected value, not the most likely one: totals add up means
        n7 = f["next7"] or 0
        now7 += (f["rate_3d"] or 0) * 7
        next7 += n7 * k
        if f["next7_lo"] is not None:
            dlo.append(n7 * k - f["next7_lo"])
            dhi.append(f["next7_hi"] - n7 * k)
    if not forecasts or now7 <= 0:
        return {"counts": counts, "verdict": None}
    lo7, hi7 = _band(next7, dlo, dhi)
    y = math.log((next7 + 1) / (now7 + 1))
    # a whole portfolio moves less than one game; same thresholds on its 7-day total
    v = "growing" if y > THRESH * 0.7 else "losing" if y < -THRESH * 0.7 else "steady"
    return {"counts": counts, "verdict": v, "last7_rate": now7, "next7": next7, "next7_lo": lo7,
            "next7_hi": hi7, "change": next7 / now7 - 1 if now7 else None}


def portfolio_path(con, game_ids):
    """Sum of the expected daily paths of several games, with a combined likely range."""
    mids = [0.0] * 7
    dlo = [[] for _ in range(7)]
    dhi = [[] for _ in range(7)]
    for gid in game_ids:
        g = game(con, gid)
        if not g:
            continue
        k = g.get("smear") or 1.0
        for i, p in enumerate(g["path"]):
            m = p[1] * k
            mids[i] += m
            dlo[i].append(m - p[2])
            dhi[i].append(p[3] - m)
    out = []
    for i in range(7):
        lo, hi = _band(mids[i], dlo[i], dhi[i])
        out.append([i + 1, round(mids[i]), round(lo), round(hi)])
    return out


def model_info(con):
    m = load_model(con)
    if not m:
        return None
    return {k: m.get(k) for k in ("trained", "data_end", "examples", "cuts", "backtest", "sigma_all", "seconds")} | {
        "weights": dict(zip(FEATURES, [round(c, 3) for c in m["coef"][1:]])),
        "baseline": baseline(m), "threshold": math.exp(THRESH) - 1,
        "forecast_ts": int(db.get_meta(con, "forecast_ts", 0) or 0),
    }
