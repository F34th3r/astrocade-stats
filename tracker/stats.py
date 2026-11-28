"""Read-side queries: rankings, growth, time series."""
import json
import os
import time

from . import alerts, categories, db, forecast, traffic

HOUR = 3600
DAY = 24 * HOUR

GAME_COLS = """g.game_id, g.slug, g.title, g.username, g.thumbnail, g.plays, g.shares, g.remix_count,
               g.likes, g.comments, g.data_ts, g.first_published, g.created_at, g.is_remix, g.review_status,
               g.tracked, g.is_mine, g.has_leaderboard"""


# ---------------------------------------------------------------- growth windows
#
# Every row in one table is measured over the SAME window length, so rankings compare like
# with like. The window is min(nominal, history available for ~75% of the rows). For each row
# the window ends at its latest data point, and the value at the window start is linearly
# interpolated between the two snapshots around it. Rows without history that far back get
# no value ("new").

WINDOWS = (("h1", HOUR), ("d1", DAY), ("d7", 7 * DAY))
COVERAGE_QUANTILE = 0.75
MIN_WINDOW = 5 * 60


def _windows(spans):
    """Effective window lengths for a set of rows, given each row's history length in seconds
    (latest data point minus first snapshot). ~75% of rows must have that much history."""
    spans = sorted(x for x in spans if x is not None)
    if not spans:
        return {a: {"seconds": 0, "hours": 0, "complete": False, "nominal_hours": w // HOUR} for a, w in WINDOWS}
    cov = spans[int(len(spans) * (1 - COVERAGE_QUANTILE))]
    out = {}
    for alias, w in WINDOWS:
        eff = max(0, min(w, cov))
        if eff < MIN_WINDOW:
            eff = 0
        out[alias] = {"seconds": eff, "hours": round(eff / HOUR, 2), "complete": eff >= w * 0.98,
                      "nominal_hours": w // HOUR}
    return out


def _window_sql(table, key_col, key_expr, value_col, latest_ts_expr):
    """Snapshot just before / just after (latest - window) for each window, packed as 'ts:value'."""
    parts = []
    for alias, _ in WINDOWS:
        parts.append(f"""
        (SELECT s.ts || ':' || s.{value_col} FROM {table} s WHERE s.{key_col}={key_expr}
           AND s.ts <= {latest_ts_expr} - :w_{alias} ORDER BY s.ts DESC LIMIT 1) AS {alias}_lo,
        (SELECT s.ts || ':' || s.{value_col} FROM {table} s WHERE s.{key_col}={key_expr}
           AND s.ts > {latest_ts_expr} - :w_{alias} ORDER BY s.ts ASC LIMIT 1) AS {alias}_hi""")
    return ",".join(parts)


def _unpack(v):
    if not v:
        return None
    t, x = str(v).split(":", 1)
    return int(t), float(x)


def _apply_windows(d, current, latest_ts, windows):
    for alias, _ in WINDOWS:
        lo, hi = _unpack(d.pop(f"{alias}_lo", None)), _unpack(d.pop(f"{alias}_hi", None))
        w = windows[alias]["seconds"]
        if not w or lo is None or current is None or latest_ts is None:
            d[alias] = None
            continue
        t0 = latest_ts - w
        if hi is None or hi[0] == lo[0]:
            base = lo[1]
        else:
            base = lo[1] + (hi[1] - lo[1]) * (t0 - lo[0]) / (hi[0] - lo[0])
        d[alias] = max(0, round(current - base))
    w = windows["d1"]["hours"]
    d["rate"] = d["d1"] / w if d.get("d1") is not None and w else None


def _params(windows, extra=None):
    p = {f"w_{a}": max(1, windows[a]["seconds"]) for a, _ in WINDOWS}
    p.update(extra or {})
    return p


def game_windows(con, where, params):
    firsts = [r[0] for r in con.execute(f"""
        SELECT g.data_ts - (SELECT MIN(s.ts) FROM game_snapshots s WHERE s.game_id=g.game_id)
        FROM games g WHERE g.plays IS NOT NULL AND g.gone=0 AND ({where})""", params)]
    return _windows(firsts)


def game_rows(con, where="1=1", params=None, order="g.plays DESC", limit=100, offset=0, windows=None):
    params = dict(params or {})
    if windows is None:
        windows = game_windows(con, where, params)
    params = _params(windows, params)
    params.update(limit=limit, offset=offset)
    sql = f"""
      SELECT {GAME_COLS}, {_window_sql('game_snapshots', 'game_id', 'g.game_id', 'plays', 'g.data_ts')}
      FROM games g
      WHERE g.plays IS NOT NULL AND g.gone=0 AND ({where})
      ORDER BY {order}
      LIMIT :limit OFFSET :offset"""
    out = []
    ranks = rank_map(con, "games")
    for r in con.execute(sql, params):
        d = dict(r)
        d["rank"] = ranks.get(d["game_id"])
        _apply_windows(d, d["plays"], d["data_ts"], windows)
        out.append(d)
    _attach_outlook(con, out)
    return out


def _attach_outlook(con, rows):
    """Add the compact forecast (verdict, confidence, change, next 7 days) to game rows."""
    try:
        f = forecast.for_games(con, [d["game_id"] for d in rows])
    except Exception:  # forecasts table not created yet
        f = {}
    for d in rows:
        x = f.get(d["game_id"])
        if x:
            d["outlook"] = {k: x[k] for k in ("verdict", "confidence", "change", "next7", "rate_3d")}
            d["outlook"]["reason"] = forecast.main_reason(x["verdict"], x["drivers"])
        else:
            d["outlook"] = None


def rank_map(con, kind):
    """Competition rank (1 = most plays) for every game or creator."""
    if kind == "games":
        rows = con.execute("SELECT game_id, plays FROM games WHERE plays IS NOT NULL AND gone=0 ORDER BY plays DESC")
    else:
        rows = con.execute("SELECT username, total_plays FROM creators WHERE total_plays IS NOT NULL ORDER BY total_plays DESC")
    out, prev, rank = {}, None, 0
    for i, (k, v) in enumerate(rows, 1):
        if v != prev:
            rank, prev = i, v
        out[k] = rank
    return out


GROWTH_SORTS = {"gain_h1": "h1", "gain": "d1", "gain_d1": "d1", "rate": "d1", "gain_d7": "d7"}


def _growth_sort(rows, key):
    rows.sort(key=lambda d: (d.get(key) is None, -(d.get(key) or 0),
                             -(d.get("plays") or d.get("total_plays") or 0)))


def games_ranking(con, sort="plays", q="", creator="", limit=50, offset=0, mine=False):
    where, params = ["1=1"], {}
    if q:
        where.append("(g.title LIKE :q OR g.username LIKE :q)")
        params["q"] = f"%{q}%"
    if creator:
        where.append("g.username = :creator")
        params["creator"] = creator
    if mine:
        where.append("(g.is_mine=1)")
    w = " AND ".join(where)
    total = con.execute(f"SELECT COUNT(*) FROM games g WHERE g.plays IS NOT NULL AND g.gone=0 AND ({w})",
                        params).fetchone()[0]
    windows = game_windows(con, w, params)
    if sort in GROWTH_SORTS:
        rows = game_rows(con, w, params, "g.plays DESC", limit=1000000, windows=windows)
        _growth_sort(rows, GROWTH_SORTS[sort])
        return total, rows[offset:offset + limit], windows
    order = {"plays": "g.plays DESC", "shares": "g.shares DESC", "likes": "COALESCE(g.likes,-1) DESC",
             "newest": "COALESCE(g.first_published, g.created_at, 0) DESC", "remixes": "g.remix_count DESC",
             "title": "g.title COLLATE NOCASE ASC",
             "outlook": "COALESCE((SELECT f.change FROM forecasts f WHERE f.game_id=g.game_id AND f.verdict!='quiet'), -9) DESC, g.plays DESC",
             "comments": "COALESCE(g.comments,-1) DESC",
             }.get(sort, "g.plays DESC")
    return total, game_rows(con, w, params, order, limit, offset, windows=windows), windows


def creators_ranking(con, sort="plays", q="", limit=50, offset=0):
    params = {"limit": limit, "offset": offset}
    where = "c.total_plays IS NOT NULL"
    if q:
        where += " AND c.username LIKE :q"
        params["q"] = f"%{q}%"
    total = con.execute(f"SELECT COUNT(*) FROM creators c WHERE {where}", params).fetchone()[0]
    firsts = [r[0] for r in con.execute(f"""
        SELECT c.data_ts - (SELECT MIN(s.ts) FROM creator_snapshots s WHERE s.username=c.username)
        FROM creators c WHERE {where}""", params)]
    windows = _windows(firsts)
    params = _params(windows, params)
    base = f"""
      SELECT c.username, c.avatar, c.total_plays, c.followers, c.followees, c.data_ts,
        (SELECT COUNT(*) FROM games g WHERE g.username=c.username AND g.plays IS NOT NULL AND g.gone=0) AS games,
        (SELECT g.title FROM games g WHERE g.username=c.username AND g.gone=0 ORDER BY g.plays DESC LIMIT 1) AS top_game,
        (SELECT g.game_id FROM games g WHERE g.username=c.username AND g.gone=0 ORDER BY g.plays DESC LIMIT 1) AS top_game_id,
        {_window_sql('creator_snapshots', 'username', 'c.username', 'total_plays', 'c.data_ts')}
      FROM creators c WHERE {where}"""
    if sort in GROWTH_SORTS:
        rows = [dict(r) for r in con.execute(base + " ORDER BY c.total_plays DESC", params)]
    else:
        order = {"plays": "c.total_plays DESC", "followers": "c.followers DESC",
                 "games": "games DESC", "name": "c.username COLLATE NOCASE"}.get(sort, "c.total_plays DESC")
        rows = [dict(r) for r in con.execute(base + f" ORDER BY {order} LIMIT :limit OFFSET :offset", params)]
    ranks = rank_map(con, "creators")
    for d in rows:
        d["rank"] = ranks.get(d["username"])
        _apply_windows(d, d["total_plays"], d["data_ts"], windows)
    if sort in GROWTH_SORTS:
        _growth_sort(rows, GROWTH_SORTS[sort])
        rows = rows[offset:offset + limit]
    return total, rows, windows


def _entity_growth(con, d, table, key_col, key, value_col, current, latest_ts):
    """Growth for a single game/creator over its own available history."""
    p = _params(d["windows"], {"k": key, "latest": latest_ts or 0})
    row = con.execute(f"SELECT {_window_sql(table, key_col, ':k', value_col, ':latest')}", p).fetchone()
    d.update(dict(row))
    _apply_windows(d, current, latest_ts, d["windows"])


def series(con, table, key_col, key, value_col="plays", since=None):
    since = since or 0
    return [[r[0], r[1]] for r in con.execute(
        f"SELECT ts, {value_col} FROM {table} WHERE {key_col}=? AND ts>=? ORDER BY ts", (key, since))]


def hourly_gains(points, hours=48):
    """Turn a cumulative series [[ts, value]] into per-hour gains via linear interpolation."""
    if len(points) < 2:
        return []
    now_h = int(time.time()) // HOUR * HOUR
    start = max(now_h - hours * HOUR, points[0][0] // HOUR * HOUR)

    def at(t):
        if t < points[0][0] or t > points[-1][0]:
            return None
        lo, hi = 0, len(points) - 1
        while hi - lo > 1:
            mid = (lo + hi) // 2
            if points[mid][0] <= t:
                lo = mid
            else:
                hi = mid
        (t0, v0), (t1, v1) = points[lo], points[hi]
        if t1 == t0:
            return v0
        return v0 + (v1 - v0) * (t - t0) / (t1 - t0)

    out = []
    t = start
    while t < now_h + HOUR:
        a = at(t)
        b = at(min(t + HOUR, points[-1][0]))
        if a is not None and b is not None and t + HOUR <= points[-1][0] + 1:
            out.append([t, round(b - a)])
        elif a is not None and b is not None and points[-1][0] > t:
            out.append([t, round(b - a), "partial"])
        t += HOUR
    return out


def creator_detail(con, username):
    c = con.execute("SELECT * FROM creators WHERE username=?", (username,)).fetchone()
    if not c:
        return None
    c = dict(c)
    c["rank"] = con.execute("SELECT COUNT(*)+1 FROM creators WHERE total_plays > ?", (c["total_plays"] or 0,)).fetchone()[0]
    c["creators_total"] = con.execute("SELECT COUNT(*) FROM creators WHERE total_plays IS NOT NULL").fetchone()[0]
    c["rank_followers"] = con.execute("SELECT COUNT(*)+1 FROM creators WHERE followers > ?", (c["followers"] or 0,)).fetchone()[0]
    pts = series(con, "creator_snapshots", "username", username, "total_plays")
    c["series"] = pts
    c["followers_series"] = series(con, "creator_snapshots", "username", username, "followers")
    c["hourly"] = hourly_gains(pts, 48)
    c["windows"] = _windows([(c["data_ts"] - pts[0][0]) if pts and c["data_ts"] else None])
    _entity_growth(con, c, "creator_snapshots", "username", username, "total_plays", c["total_plays"], c["data_ts"])
    _, c["games"], c["games_windows"] = games_ranking(con, creator=username, limit=500)
    c["outlook"] = creator_outlook(con, c["games"])
    c["social"] = social_summary(con, username, c["games"])
    if c["outlook"].get("verdict"):
        c["outlook"]["history"] = daily_gains(pts, 7)
    return c


def creator_outlook(con, games):
    ids = [g["game_id"] for g in games if g.get("outlook")]
    fc = list(forecast.for_games(con, ids).values()) if ids else []
    out = forecast.summarize(fc)
    if out.get("verdict"):
        out["path"] = forecast.portfolio_path(con, ids)
    return out


def game_detail(con, game_id):
    span = con.execute("""SELECT g.data_ts - (SELECT MIN(ts) FROM game_snapshots WHERE game_id=g.game_id)
                           FROM games g WHERE g.game_id=?""", (game_id,)).fetchone()
    windows = _windows([span[0] if span else None])
    rows = game_rows(con, "g.game_id = :gid", {"gid": game_id}, limit=1, windows=windows)
    if not rows:
        r = con.execute("SELECT * FROM games WHERE game_id=?", (game_id,)).fetchone()
        return dict(r) if r else None
    d = rows[0]
    d["windows"] = windows
    extra = con.execute("SELECT description, sitemap_lastmod, first_seen, extra FROM games WHERE game_id=?", (game_id,)).fetchone()
    d.update(dict(extra))
    d["extra"] = json.loads(d["extra"]) if d.get("extra") else {}
    d["remix"] = remix_info(con, game_id, d.get("base_game_id"), d["extra"].get("remix_root_game_id"))
    d["series"] = series(con, "game_snapshots", "game_id", game_id, "plays")
    d["hourly"] = hourly_gains(d["series"], 48)
    d["forecast"] = forecast.game(con, game_id, d.get("plays"))
    if d["forecast"]:
        d["forecast"]["history"] = daily_gains(d["series"], 7, end=d.get("data_ts"))
    d["charts"] = [dict(r) for r in con.execute(
        """SELECT category, MIN(rank) best_rank, COUNT(*) samples, MAX(ts) last_seen
           FROM chart_snapshots WHERE game_id=? GROUP BY category""", (game_id,))]
    return d


def _game_brief(con, game_id):
    if not game_id:
        return None
    r = con.execute("SELECT game_id, slug, title, username, thumbnail, plays FROM games WHERE game_id=?", (game_id,)).fetchone()
    return dict(r) if r else {"game_id": game_id}


def remix_info(con, game_id, base_id, root_id):
    """What this game is a remix of, and the remixes of it the tracker has seen."""
    rows = [dict(r) for r in con.execute(
        """SELECT game_id, slug, title, username, thumbnail, plays FROM games
           WHERE base_game_id=? AND gone=0 AND plays IS NOT NULL ORDER BY plays DESC""", (game_id,))]
    if not base_id and root_id:   # Astrocade sometimes only names the original game
        base_id, root_id = root_id, None
    return {
        "base": _game_brief(con, base_id),
        "root": _game_brief(con, root_id) if root_id and root_id != base_id else None,
        "known_remixes": rows[:20], "known_remixes_count": len(rows),
        "known_remixes_plays": sum(r["plays"] or 0 for r in rows),
    }


def social_summary(con, username, games):
    """Likes, comments and remix numbers across a creator's games."""
    ids = [g["game_id"] for g in games]
    out = {
        "likes": sum(g.get("likes") or 0 for g in games),
        "comments": sum(g.get("comments") or 0 for g in games),
        "own_remixes": sum(1 for g in games if g.get("is_remix")),
        "own_remix_plays": sum(g.get("plays") or 0 for g in games if g.get("is_remix")),
        "remixed_by_others": 0, "remixed_by_others_plays": 0, "remix_count_total": sum(g.get("remix_count") or 0 for g in games),
    }
    for i in range(0, len(ids), 500):
        chunk = ids[i:i + 500]
        q = ",".join("?" * len(chunk))
        n, p = con.execute(f"""SELECT COUNT(*), COALESCE(SUM(plays),0) FROM games
                               WHERE base_game_id IN ({q}) AND username != ? AND gone=0""", (*chunk, username)).fetchone()
        out["remixed_by_others"] += n
        out["remixed_by_others_plays"] += p
    return out


def overview(con, me, collector_state):
    out = {"username": me, "now": int(time.time())}
    out["me"] = creator_detail(con, me)
    out["platform"] = {
        "games": con.execute("SELECT COUNT(*) FROM games WHERE plays IS NOT NULL AND gone=0").fetchone()[0],
        "games_known": con.execute("SELECT COUNT(*) FROM games WHERE gone=0").fetchone()[0],
        "creators": con.execute("SELECT COUNT(*) FROM creators WHERE total_plays IS NOT NULL").fetchone()[0],
        "total_plays": con.execute("SELECT COALESCE(SUM(plays),0) FROM games WHERE gone=0").fetchone()[0],
        "snapshots": con.execute("SELECT COUNT(*) FROM game_snapshots").fetchone()[0],
        "series": [[r[0], r[1], r[2]] for r in con.execute(
            "SELECT ts, total_plays, games FROM platform_snapshots ORDER BY ts")],
    }
    # current chart placements
    charts = {}
    for cat, in con.execute("SELECT DISTINCT category FROM chart_snapshots"):
        last = con.execute("SELECT MAX(ts) FROM chart_snapshots WHERE category=?", (cat,)).fetchone()[0]
        charts[cat] = [dict(r) for r in con.execute(
            """SELECT c.rank, c.game_id, c.plays, g.title, g.username, g.thumbnail, g.is_mine
               FROM chart_snapshots c LEFT JOIN games g ON g.game_id=c.game_id
               WHERE c.category=? AND c.ts=? ORDER BY c.rank""", (cat, last))]
    out["charts"] = charts
    _, out["top_games_today"], out["top_games_windows"] = games_ranking(con, sort="gain", limit=10)
    _, out["top_creators_today"], out["top_creators_windows"] = creators_ranking(con, sort="gain", limit=10)
    out["status"] = status(con, collector_state)
    try:
        out["site_forecast"] = traffic.site_forecast(con)
    except Exception:
        out["site_forecast"] = None
    return out


def status(con, collector_state):
    runs = [dict(r) for r in con.execute("SELECT * FROM runs ORDER BY id DESC LIMIT 15")]
    size = sum(os.path.getsize(p) for p in (db.DB_PATH, db.DB_PATH + "-wal") if os.path.exists(p))
    stale = con.execute("SELECT MIN(last_fetch) FROM games WHERE gone=0 AND last_fetch IS NOT NULL").fetchone()[0]
    never = con.execute("SELECT COUNT(*) FROM games WHERE gone=0 AND last_fetch IS NULL").fetchone()[0]
    return {
        "collector": collector_state,
        "runs": runs,
        "db_bytes": size,
        "sitemap_ts": int(db.get_meta(con, "sitemap_ts", 0) or 0),
        "sitemap_games": int(db.get_meta(con, "sitemap_games", 0) or 0),
        "oldest_fetch": stale,
        "never_fetched": never,
        "gone": con.execute("SELECT COUNT(*) FROM games WHERE gone=1").fetchone()[0],
    }


def find_creator(con, name):
    name = (name or "").strip().lstrip("@")
    row = con.execute("SELECT username FROM creators WHERE username = ? COLLATE NOCASE", (name,)).fetchone()
    return row[0] if row else None


def report(con, name, me, cycle_minutes=10):
    """Everything the tracker knows about one creator, for the quick-look report window."""
    username = find_creator(con, name)
    if not username:
        return None
    c = creator_detail(con, username)
    charts = categories.current_charts(con, cycle_minutes)
    c["placements"] = categories.placements_for(con, username, charts, cycle_minutes=cycle_minutes)
    _, every = categories.leaders(con, charts, cycle_minutes=cycle_minutes, limit=None)
    row = next((r for r in every if r["username"] == username), None)
    c["chart_position"] = row["position"] if row and (row["placements_now"] or row["hours_week"]) else None
    c["chart_creators"] = len(every)
    c["is_me"] = username.lower() == (me or "").lower()
    c["generated"] = int(time.time())
    games = c["games"]
    c["summary"] = {
        "games": len(games),
        "game_plays": sum(g["plays"] or 0 for g in games),
        "shares": sum(g["shares"] or 0 for g in games),
        "likes": sum(g["likes"] or 0 for g in games if g["likes"] is not None),
        "avg_plays": round(sum(g["plays"] or 0 for g in games) / len(games)) if games else None,
        "newest": max((g["first_published"] or g["created_at"] or 0 for g in games), default=None),
        "oldest": min((g["first_published"] or g["created_at"] or 0 for g in games if (g["first_published"] or g["created_at"])), default=None),
    }
    return c


def daily_gains(points, days=7, end=None):
    """Plays gained per day for the last `days` full days of a cumulative series [[ts, value]]."""
    if len(points) < 2:
        return []
    end = end or points[-1][0]
    ts = [p[0] for p in points]
    vals = [p[1] for p in points]
    out = []
    for k in range(days, 0, -1):
        a, b = end - k * DAY, end - (k - 1) * DAY
        x, y = forecast._at(ts, vals, a), forecast._at(ts, vals, b)
        if x is not None and y is not None:
            out.append([b, round(max(0, y - x))])
    return out


def outlook(con, me):
    """Everything for the Outlook tab: my games, the whole site, rising and falling games."""
    info = forecast.model_info(con)
    out = {"model": info, "username": me, "now": int(time.time())}
    _, mine, _ = games_ranking(con, mine=True, limit=500)
    out["mine"] = [g for g in mine if g.get("outlook")]
    out["mine_summary"] = creator_outlook(con, mine)
    c = con.execute("SELECT username FROM creators WHERE username=? COLLATE NOCASE", (me,)).fetchone()
    pts = series(con, "creator_snapshots", "username", c[0], "total_plays") if c else []
    out["mine_history"] = daily_gains(pts, 7)

    cols = """g.game_id, g.title, g.username, g.thumbnail, g.plays, g.is_mine, f.verdict, f.confidence, f.change,
              f.rate_1d, f.rate_3d, f.next7, f.next7_lo, f.next7_hi, f.drivers"""
    def rows(sql, *args):
        res = []
        for r in con.execute(sql, args):
            d = dict(r)
            d["drivers"] = json.loads(d["drivers"] or "[]")
            res.append(d)
        return res
    out["rising"] = rows(f"""SELECT {cols} FROM forecasts f JOIN games g USING(game_id)
        WHERE f.verdict='growing' AND f.rate_3d >= 50 AND g.gone=0
        ORDER BY f.change * COALESCE(f.confidence, 0.3) DESC LIMIT 15""")
    out["falling"] = rows(f"""SELECT {cols} FROM forecasts f JOIN games g USING(game_id)
        WHERE f.verdict='losing' AND g.gone=0
        ORDER BY (f.rate_3d * 7 - f.next7) DESC LIMIT 10""")
    out["creators_rising"] = [dict(r) for r in con.execute("""
        SELECT g.username, COUNT(*) games, SUM(f.rate_3d) * 7 now7, SUM(f.next7 * COALESCE(f.smear, 1)) next7,
               SUM(f.verdict='growing') growing, SUM(f.verdict='losing') losing,
               (SELECT avatar FROM creators c WHERE c.username=g.username) avatar,
               (SELECT total_plays FROM creators c WHERE c.username=g.username) total_plays
        FROM forecasts f JOIN games g USING(game_id) WHERE g.gone=0
        GROUP BY g.username HAVING now7 >= 2000
        ORDER BY next7 / now7 DESC LIMIT 10""")]
    try:
        out["site_trend"] = traffic.site_forecast(con)
    except Exception:
        out["site_trend"] = None
    allf = [dict(r) for r in con.execute(
        "SELECT verdict, rate_3d, next7, next7_lo, next7_hi, smear FROM forecasts")]
    if allf:
        sm = forecast.summarize(allf)
        if sm.get("verdict"):
            out["site"] = {"now7": sm["last7_rate"], "next7": sm["next7"], "next7_lo": sm["next7_lo"],
                           "next7_hi": sm["next7_hi"], "change": sm["change"], "counts": sm["counts"]}
    return out


def watch_overview(con, me):
    """You next to every creator and game on your watchlist."""
    wl = alerts.watchlist(con)
    names = [me] + [w["key"] for w in wl if w["kind"] == "creator"]
    creators = []
    for n in names:
        u = find_creator(con, n)
        if not u:
            creators.append({"username": n, "missing": True})
            continue
        c = creator_detail(con, u)
        creators.append({
            "username": c["username"], "avatar": c["avatar"], "is_me": n == me, "total_plays": c["total_plays"],
            "followers": c["followers"], "rank": c["rank"], "h1": c.get("h1"), "d1": c.get("d1"), "d7": c.get("d7"),
            "games": len(c["games"]), "outlook": {k: v for k, v in (c.get("outlook") or {}).items() if k not in ("path", "history")},
            "best_game": c["games"][0]["title"] if c["games"] else None,
            "daily": daily_gains(c["series"], 14),
            "in_charts": con.execute(
                """SELECT COUNT(DISTINCT c.game_id) FROM chart_snapshots c JOIN games g ON g.game_id=c.game_id
                   WHERE g.username=? AND c.ts >= (SELECT MAX(ts) FROM chart_snapshots) - 1800""", (c["username"],)).fetchone()[0],
        })
    ids = [w["key"] for w in wl if w["kind"] == "game"]
    games = []
    if ids:
        q = ",".join(f":g{i}" for i in range(len(ids)))
        games = game_rows(con, f"g.game_id IN ({q})", {f"g{i}": x for i, x in enumerate(ids)}, limit=500)
    return {"watchlist": wl, "creators": creators, "games": games}
