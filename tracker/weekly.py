"""Weekly report: every Monday (from 9:00) the tracker renders /weekly.html to a PNG with
Microsoft Edge in headless mode, saves it in data/reports and sends it to the alert channels."""
import json
import logging
import os
import subprocess
import threading
import time
import urllib.request
import uuid
from datetime import datetime, timedelta

from . import alerts, categories, db, stats, traffic, insights

log = logging.getLogger("weekly")
REPORTS = os.path.join(db.DATA_DIR, "reports")
EDGE = [r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"]
DAY = 86400


def data(con, me, cycle_minutes=10):
    """Numbers for the weekly page: the last 7 complete days vs the 7 before."""
    end = int(datetime.now().replace(hour=0, minute=0, second=0, microsecond=0).timestamp())
    c = stats.creator_detail(con, stats.find_creator(con, me) or me) or {}
    pts = c.get("series", [])
    days14 = stats.daily_gains(pts, 14, end=end)
    week_start = end - 7 * DAY
    this_week = [v for t, v in days14 if t > week_start]
    last_week = [v for t, v in days14 if t <= week_start]
    last7 = sum(this_week) if len(this_week) >= 7 else None
    # a week with a missing day (tracker just started) is scaled up from the days it has
    prev7 = sum(last_week) * 7 / len(last_week) if len(last_week) >= 5 else None
    fol = c.get("followers_series") or []
    f_now = fol[-1][1] if fol else None
    f_week = next((v for t, v in reversed(fol) if t <= end - 7 * DAY), fol[0][1] if fol else None)
    games = c.get("games") or []
    top = sorted(games, key=lambda g: -(g.get("d7") or 0))[:6]
    charts = categories.current_charts(con, cycle_minutes)
    place = categories.placements_for(con, c.get("username") or me, charts, cycle_minutes=cycle_minutes) if c else None
    al = [dict(r) for r in con.execute("SELECT ts, kind, title, body FROM alerts WHERE ts>=? ORDER BY ts DESC LIMIT 5",
                                       (end - 7 * DAY,))]
    tr = insights.trends(con)["rising"][:6]
    up = [e for e in insights.updates(con, me)["events"] if e["ts"] >= end - 7 * DAY and e["status"] == "measured"][:5]
    cm = insights.comment_insights(con, me)
    site = traffic.site_forecast(con)
    return {
        "username": c.get("username") or me, "avatar": c.get("avatar"), "week_end": end,
        "week_label": f"{datetime.fromtimestamp(end - 7 * DAY):%d %b} – {datetime.fromtimestamp(end - DAY):%d %b %Y}",
        "total_plays": c.get("total_plays"), "plays_7d": last7, "plays_prev7": prev7, "daily": days14,
        "followers": f_now, "followers_gained": (f_now - f_week) if f_now is not None and f_week is not None else None,
        "top_games": [{"title": g["title"], "thumbnail": g["thumbnail"], "plays": g["plays"], "d7": g.get("d7"),
                       "outlook": g.get("outlook")} for g in top],
        "outlook": {k: v for k, v in (c.get("outlook") or {}).items() if k != "history"},
        "placements": place, "alerts": al, "trends": tr, "updates": up,
        "comments": {"total": cm["total"], "mood": cm["mood"], "tags": cm["tags"]},
        "site": {k: site[k] for k in ("verdict", "change", "per_day_trend")} if site else None,
        "generated": int(time.time()),
    }


def _edge():
    return next((p for p in EDGE if os.path.exists(p)), None)


def render_png(port, path):
    edge = _edge()
    if not edge:
        raise RuntimeError("Microsoft Edge was not found, so the PNG cannot be rendered.")
    profile = os.path.join(db.DATA_DIR, "edge-render")
    os.makedirs(profile, exist_ok=True)
    subprocess.run([edge, "--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run",
                    f"--user-data-dir={profile}", "--virtual-time-budget=15000", "--window-size=1000,1420",
                    f"--screenshot={path}", f"http://localhost:{port}/weekly.html"],
                   creationflags=0x08000000, timeout=90, capture_output=True)
    if not os.path.exists(path):
        raise RuntimeError("Edge did not produce the image.")


def _discord_file(hook, path, text):
    boundary = uuid.uuid4().hex
    with open(path, "rb") as f:
        img = f.read()
    body = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"payload_json\"\r\nContent-Type: application/json\r\n\r\n"
            f"{json.dumps({'username': 'Astrocade Tracker', 'content': text})}\r\n"
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"files[0]\"; filename=\"{os.path.basename(path)}\"\r\n"
            f"Content-Type: image/png\r\n\r\n").encode() + img + f"\r\n--{boundary}--\r\n".encode()
    req = urllib.request.Request(hook, data=body, method="POST",
                                 headers={"Content-Type": f"multipart/form-data; boundary={boundary}", "User-Agent": "AstrocadeTracker"})
    with urllib.request.urlopen(req, timeout=30) as r:
        r.read()


def run(con, lock, me, port):
    """Render and send the report now. Returns the PNG path."""
    os.makedirs(REPORTS, exist_ok=True)
    path = os.path.join(REPORTS, f"weekly-{datetime.now():%Y-%m-%d}.png")
    render_png(port, path)
    cfg = alerts.settings(con)
    d = data(con, me)
    change = (d["plays_7d"] / d["plays_prev7"] - 1) if d["plays_7d"] and d["plays_prev7"] else None
    body = f"{d['week_label']}: {int(d['plays_7d'] or 0):,} plays" + (f" ({change:+.0%} vs the week before)" if change is not None else "")
    with lock:
        alerts.add(con, "weekly", "Your weekly Astrocade report is ready", body, cfg=cfg, notify=False)
        con.commit()
    if cfg["kinds"].get("weekly", True):
        alerts.deliver({**cfg, "discord_webhook": ""}, "Your weekly Astrocade report is ready", body, "weekly")
        if cfg.get("discord_webhook"):
            try:
                _discord_file(cfg["discord_webhook"], path, f"**Weekly report** · {body}")
            except Exception as e:
                log.warning("weekly report to Discord failed: %s", e)
    return path


def maybe_run(con, lock, me, port):
    """Mondays from 9:00, once a week, in the background."""
    now = datetime.now()
    week = now.strftime("%G-%V")
    if now.weekday() != 0 or now.hour < 9 or db.get_meta(con, "weekly_week") == week:
        return
    with lock:
        db.set_meta(con, "weekly_week", week)
        con.commit()

    def job():
        c = db.connect()
        try:
            run(c, threading.Lock(), me, port)
        except Exception as e:
            log.warning("weekly report failed: %s", e)
        finally:
            c.close()
    threading.Thread(target=job, daemon=True).start()
