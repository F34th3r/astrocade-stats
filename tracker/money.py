"""Money tab: an estimate of what your games earn on Astrocade.

Astrocade pays creators per 1,000 "significant" plays. The tracker only sees total plays, so it
uses one reference reading from your Astrocade dashboard (config.json "earnings"): total plays,
significant plays and the pay rate at that moment. The share of significant plays comes from it,
and plays since then are counted on at that share. Everything here is an estimate.

All days are calendar days in Europe/Berlin (the owner's time zone)."""
import time
from datetime import datetime, timedelta

from . import forecast

DEFAULTS = {"plays": 709000, "sig": 600000, "rate": 0.40, "cur": "$", "at": "2026-11-17T17:15:00Z"}
HOUR = 3600
DAY = 86400
TZ_NAME = "Europe/Berlin"


def _tz():
    try:
        from zoneinfo import ZoneInfo
        return ZoneInfo(TZ_NAME)
    except Exception:
        return None


def _midnight(ts, tz, shift_days=0):
    """Start of the local calendar day containing ts, moved by shift_days (DST-safe)."""
    if tz is None:
        return (int(ts) // DAY + shift_days) * DAY
    d = datetime.fromtimestamp(ts, tz).date() + timedelta(days=shift_days)
    return int(datetime(d.year, d.month, d.day, tzinfo=tz).timestamp())


def _parse_at(s):
    try:
        return int(datetime.fromisoformat(str(s).replace("Z", "+00:00")).timestamp())
    except Exception:
        return None


def settings(cfg):
    e = dict(DEFAULTS)
    e.update({k: v for k, v in (cfg.get("earnings") or {}).items() if v is not None})
    plays, sig, rate = float(e["plays"]), float(e["sig"]), float(e["rate"])
    ratio = min(1.0, max(0.0, sig / plays)) if plays > 0 else 0.0
    return {"ref_plays": int(plays), "ref_sig": int(sig), "rate": rate, "cur": str(e.get("cur") or "$"),
            "ref_at": _parse_at(e.get("at")), "ratio": ratio, "per_play": ratio * rate / 1000.0}


def _series(con, table, key_col, key, col, since=0):
    rows = con.execute(f"SELECT ts, {col} FROM {table} WHERE {key_col}=? AND ts>=? AND {col} IS NOT NULL ORDER BY ts",
                       (key, since)).fetchall()
    ts, vals, last = [], [], None
    for t, v in rows:
        if last is not None and v < last:  # a counter that goes down: keep the higher value
            v = last
        ts.append(int(t))
        vals.append(float(v))
        last = v
    return ts, vals


def _gain(ts, vals, a, b):
    if not ts:
        return None
    return forecast._gain(ts, vals, a, b)


def build(con, me, cfg):
    st = settings(cfg)
    tz = _tz()
    row = con.execute("SELECT username FROM creators WHERE username=? COLLATE NOCASE", (me,)).fetchone()
    if not row:
        return {"settings": st, "ready": False}
    ts, vals = _series(con, "creator_snapshots", "username", row[0], "total_plays")
    if len(ts) < 2:
        return {"settings": st, "ready": False}
    now, total = ts[-1], vals[-1]
    first = ts[0]

    # all-time significant plays, anchored at the reference reading
    ref_at = st["ref_at"]
    base = st["ref_plays"]
    if ref_at is not None:
        at_ref = forecast._at(ts, vals, ref_at)
        if at_ref is not None and abs(at_ref - st["ref_plays"]) / max(1, st["ref_plays"]) < 0.05:
            base = at_ref
    sig_now = st["ref_sig"] + max(0.0, total - base) * st["ratio"]

    # plays per local day (most recent first is easier to reason about; we send oldest first)
    days = []
    d0 = _midnight(now, tz)
    k = 0
    while True:
        a, b = _midnight(now, tz, -k), _midnight(now, tz, -k + 1)
        if b <= first:
            break
        lo, hi = max(a, first), min(b, now)
        g = _gain(ts, vals, lo, hi)
        if g is not None:
            days.append({"day": a, "plays": round(g), "full": a >= first and b <= now})
        k += 1
        if k > 400:
            break
    days.reverse()
    full = [d for d in days if d["full"]]

    # today vs yesterday at the same clock time
    today = _gain(ts, vals, max(d0, first), now)
    y0 = _midnight(now, tz, -1)
    y_same = _gain(ts, vals, y0, y0 + (now - d0)) if y0 >= first else None
    y_full = _gain(ts, vals, y0, d0) if y0 >= first else None

    # forecast for today: typical share of a day reached by this clock time
    secs = now - d0
    fracs = []
    for d in full[-14:]:
        tot = d["plays"]
        part = _gain(ts, vals, d["day"], d["day"] + secs)
        if tot > 0 and part is not None:
            fracs.append(part / tot)
    last7 = [d["plays"] for d in full[-7:]]
    typical = sum(last7) / len(last7) if last7 else None
    fc = None
    if today is not None and (typical or len(fracs) >= 3):
        f = sorted(fracs)[len(fracs) // 2] if len(fracs) >= 3 else None
        if f and f >= 0.05:
            w = min(1.0, f * 1.3)
            end = w * (today / f) + (1 - w) * max(typical or 0, today)
        else:
            f = f or 0.0
            end = max(typical or today, today)
        end = max(end, today)
        rem = end - today
        spread = 0.15 + 0.25 * (1 - f)
        prev7 = [d["plays"] for d in full[-10:-3]]
        last3 = [d["plays"] for d in full[-3:]]
        trend = (sum(last3) / len(last3)) / (sum(prev7) / len(prev7)) if last3 and prev7 and sum(prev7) > 0 else 1.0
        trend = min(1.3, max(0.7, trend))
        tmr = (typical or end) * (1 + (trend - 1) * 0.5)
        fc = {"end": round(end), "low": round(today + rem * (1 - spread)), "high": round(today + rem * (1 + spread)),
              "tomorrow": round(tmr), "trend": round(trend, 3), "share_by_now": round(f, 3) if f else None,
              "days_learned": len(fracs)}

    # plays per hour (UTC hour starts) for the last 60 days, for rhythm charts in local time
    hourly = []
    h = max(first // HOUR * HOUR, (now // HOUR - 60 * 24) * HOUR)
    while h + HOUR <= now:
        g = _gain(ts, vals, max(h, first), h + HOUR)
        if g is not None and h >= first:
            hourly.append([h, round(g)])
        h += HOUR

    # month to date (local calendar month)
    if tz is not None:
        n = datetime.fromtimestamp(now, tz)
        m0 = int(datetime(n.year, n.month, 1, tzinfo=tz).timestamp())
        nm = datetime(n.year + (n.month == 12), n.month % 12 + 1, 1, tzinfo=tz)
        m1 = int(nm.timestamp())
    else:
        m0, m1 = now - 30 * DAY, now
    mtd = _gain(ts, vals, max(m0, first), now)

    # your games: plays per local day (whole history, up to 120 days) and per hour (last 7 days)
    games = []
    gdays = days[-120:]
    since = gdays[0]["day"] - DAY if gdays else now - 121 * DAY
    gh0 = (now // HOUR - 7 * 24) * HOUR
    ghours = list(range(max(gh0, first // HOUR * HOUR + HOUR), now // HOUR * HOUR, HOUR))
    for gid, title, plays in con.execute(
            "SELECT game_id, title, plays FROM games WHERE is_mine=1 AND plays IS NOT NULL ORDER BY plays DESC LIMIT 300"):
        gts, gvals = _series(con, "game_snapshots", "game_id", gid, "plays", since)
        daily, ghourly = [], []
        for d in gdays:
            a = d["day"]
            b = min(_midnight(a + 2 * HOUR, tz, 1), now)
            g = _gain(gts, gvals, max(a, gts[0]), b) if gts and b > gts[0] else None
            daily.append(None if g is None else round(g))
        for hh in ghours:
            g = _gain(gts, gvals, hh, hh + HOUR) if gts else None
            ghourly.append(None if g is None else round(g))
        games.append({"game_id": gid, "title": title, "plays": plays, "daily": daily, "hourly": ghourly})

    return {
        "ready": True, "settings": st, "now": now, "first": first, "total_plays": round(total),
        "sig_now": round(sig_now), "earned": round(sig_now * st["rate"] / 1000.0, 2),
        "today": None if today is None else round(today),
        "yesterday_same_time": None if y_same is None else round(y_same),
        "yesterday": None if y_full is None else round(y_full),
        "forecast": fc, "month": {"start": m0, "end": m1, "plays": None if mtd is None else round(mtd),
                                  "from_start": first <= m0},
        "days": days, "hourly": hourly, "games": games, "game_days": len(gdays),
        "game_hours_start": ghours[0] if ghours else None, "tz": TZ_NAME, "built": int(time.time()),
    }
