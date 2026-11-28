"""Alerts: category in/out, outlook flips, milestones, comment spikes, competitors, suspicious
leaderboard scores and new games of watched creators. Sent as a Windows notification, and
optionally to a Discord webhook and/or an ntfy.sh topic (phone push) the user configures."""
import json
import logging
import subprocess
import sys
import threading
import time
import urllib.request
from xml.sax.saxutils import escape

from . import db, more_data, scraper

log = logging.getLogger("alerts")

SCHEMA = """
CREATE TABLE IF NOT EXISTS alerts(
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, kind TEXT, title TEXT, body TEXT,
  game_id TEXT, username TEXT, seen INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS watchlist(
  kind TEXT, key TEXT, added INTEGER, PRIMARY KEY(kind, key)
);
"""

KINDS = {
    "category": "Your game enters or leaves a category",
    "outlook": "The outlook of your game changes",
    "milestone": "A game of yours (or your total) reaches a milestone",
    "comments": "A sudden burst of comments on your game",
    "competitor": "A watched creator passes you (or you pass them)",
    "watch": "A watched creator publishes a game / a watched game enters a category",
    "cheater": "A suspicious score appears on your leaderboard",
    "weekly": "Your weekly report is ready",
}
DEFAULTS = {"windows": True, "discord_webhook": "", "ntfy_topic": "", "kinds": {k: True for k in KINDS}}
LABELS = {"trending": "Discover More", "top_picks": "Players' Choice", "beta": "Community Playtests",
          "local_multiplayer": "Multiple Players"}
MILESTONES = [m * 10 ** e for e in range(2, 10) for m in (1, 2.5, 5)]


def ensure_schema(con):
    con.executescript(SCHEMA)


def label(cat):
    return LABELS.get(cat, cat.replace("_", " ").title())


# ---------------------------------------------------------------- settings & watchlist

def settings(con):
    raw = db.get_meta(con, "alert_settings")
    s = json.loads(raw) if raw else {}
    out = {**DEFAULTS, **s}
    out["kinds"] = {**DEFAULTS["kinds"], **(s.get("kinds") or {})}
    return out


def save_settings(con, new):
    cur = settings(con)
    for k in ("windows", "discord_webhook", "ntfy_topic"):
        if k in new:
            cur[k] = new[k]
    if isinstance(new.get("kinds"), dict):
        cur["kinds"].update({k: bool(v) for k, v in new["kinds"].items() if k in KINDS})
    hook = (cur.get("discord_webhook") or "").strip()
    if hook and not hook.startswith(("https://discord.com/api/webhooks/", "https://discordapp.com/api/webhooks/")):
        raise ValueError("That is not a Discord webhook link (it starts with https://discord.com/api/webhooks/).")
    cur["discord_webhook"] = hook
    cur["ntfy_topic"] = "".join(ch for ch in (cur.get("ntfy_topic") or "") if ch.isalnum() or ch in "-_")[:64]
    db.set_meta(con, "alert_settings", json.dumps(cur))
    return cur


def watchlist(con):
    return [dict(r) for r in con.execute("SELECT kind, key, added FROM watchlist ORDER BY added")]


def watch(con, kind, key, on=True):
    if kind not in ("creator", "game"):
        raise ValueError("kind must be creator or game")
    if on:
        con.execute("INSERT OR IGNORE INTO watchlist(kind, key, added) VALUES(?,?,?)", (kind, key, db.now()))
        if kind == "game":
            con.execute("UPDATE games SET tracked=1 WHERE game_id=?", (key,))   # read it live every cycle
    else:
        con.execute("DELETE FROM watchlist WHERE kind=? AND key=?", (kind, key))


# ---------------------------------------------------------------- sending

def _windows_toast(title, body):
    if sys.platform != "win32":
        return
    t, b = escape(title), escape(body)
    script = f"""
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] > $null
$x = New-Object Windows.Data.Xml.Dom.XmlDocument
$x.LoadXml('<toast><visual><binding template="ToastGeneric"><text>{t.replace("'", "''")}</text><text>{b.replace("'", "''")}</text><text placement="attribution">Astrocade Tracker</text></binding></visual></toast>')
$n = [Windows.UI.Notifications.ToastNotification]::new($x)
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}}\\WindowsPowerShell\\v1.0\\powershell.exe').Show($n)
"""
    subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", script],
                   creationflags=0x08000000, timeout=20, capture_output=True)


def _post(url, data, headers):
    req = urllib.request.Request(url, data=data, headers={"User-Agent": scraper.USER_AGENT, **headers}, method="POST")
    with urllib.request.urlopen(req, timeout=15) as r:
        r.read()


def _discord(hook, title, body, color=0x2A78D6):
    payload = {"username": "Astrocade Tracker", "embeds": [{"title": title[:250], "description": body[:3900], "color": color}]}
    _post(hook, json.dumps(payload).encode(), {"Content-Type": "application/json"})


def _ntfy(topic, title, body):
    _post(f"https://ntfy.sh/{topic}", body.encode("utf-8"),
          {"Title": title.encode("ascii", "ignore").decode() or "Astrocade Tracker", "Tags": "video_game"})


def deliver(cfg, title, body, kind=None):
    """Send one alert to every configured channel (in the background)."""
    if kind and not cfg["kinds"].get(kind, True):
        return

    def run():
        for name, fn, on in (("windows", lambda: _windows_toast(title, body), cfg.get("windows")),
                             ("discord", lambda: _discord(cfg["discord_webhook"], title, body), cfg.get("discord_webhook")),
                             ("ntfy", lambda: _ntfy(cfg["ntfy_topic"], title, body), cfg.get("ntfy_topic"))):
            if not on:
                continue
            try:
                fn()
            except Exception as e:
                log.warning("alert via %s failed: %s", name, e)
    threading.Thread(target=run, daemon=True).start()


def add(con, kind, title, body, game_id=None, username=None, cfg=None, notify=True):
    con.execute("INSERT INTO alerts(ts, kind, title, body, game_id, username) VALUES(?,?,?,?,?,?)",
                (db.now(), kind, title, body, game_id, username))
    if notify:
        deliver(cfg or settings(con), title, body, kind)


# ---------------------------------------------------------------- detection

def _milestone(v):
    return max([m for m in MILESTONES if m <= (v or 0)], default=0)


def _fmt(n):
    n = float(n)
    for div, suf in ((1e9, "B"), (1e6, "M"), (1e3, "K")):
        if n >= div:
            s = f"{n / div:.2f}".rstrip("0").rstrip(".")
            return s + suf
    return f"{int(n):,}"


def check(con, lock, me):
    cfg = settings(con)
    raw = db.get_meta(con, "alert_state")
    first = raw is None
    st = json.loads(raw) if raw else {}
    now = time.time()
    found = []   # (kind, title, body, game_id, username)

    mine = {r[0]: dict(r) for r in con.execute(
        "SELECT game_id, title, plays, comments FROM games WHERE is_mine=1 AND gone=0 AND plays IS NOT NULL")}
    wl = watchlist(con)
    watched_games = {w["key"] for w in wl if w["kind"] == "game"}
    watched_creators = [w["key"] for w in wl if w["kind"] == "creator"]
    titles = {gid: g["title"] for gid, g in mine.items()}
    for gid in watched_games:
        r = con.execute("SELECT title FROM games WHERE game_id=?", (gid,)).fetchone()
        if r:
            titles[gid] = r[0]

    # categories: placements right now (latest snapshot of each category within the last 30 minutes)
    charts_now = {}
    for cat, ts in con.execute("SELECT category, MAX(ts) FROM chart_snapshots GROUP BY category"):
        if now - ts > 1800:
            continue
        for gid, rank in con.execute("SELECT game_id, rank FROM chart_snapshots WHERE category=? AND ts=?", (cat, ts)):
            if gid in titles:
                charts_now.setdefault(gid, {})[cat] = rank
    # Categories rotate a lot, so only real changes count: "entered" when it was not listed there
    # for 6 hours before, "left" once it has been gone for 3 hours.
    seen = st.get("cat_seen", {})      # gid -> cat -> last time listed
    on = st.get("cat_on", {})          # gid -> cat -> rank when the entry was announced
    if "cat_on" not in st:             # first run with this logic: learn, don't announce
        for gid, cats in charts_now.items():
            on[gid] = dict(cats)
            seen[gid] = {c: now for c in cats}
    else:
        for gid in titles:
            kind = "category" if gid in mine else "watch"
            now_cats = charts_now.get(gid, {})
            gs, go = seen.setdefault(gid, {}), on.setdefault(gid, {})
            for cat, rank in now_cats.items():
                last = gs.get(cat)
                if cat not in go:
                    if last is None or now - last >= 6 * 3600:
                        found.append((kind, f"{titles[gid]} is in {label(cat)}", f"Entered {label(cat)} at #{rank}.", gid, None))
                    go[cat] = rank
                gs[cat] = now
            for cat in list(go):
                if cat not in now_cats and now - gs.get(cat, 0) >= 3 * 3600:
                    found.append((kind, f"{titles[gid]} left {label(cat)}", f"Not listed in {label(cat)} for 3 hours.", gid, None))
                    del go[cat]
    st["cat_seen"], st["cat_on"] = seen, on
    st.pop("charts", None)

    # outlook flips: the new verdict must hold for 3 checks in a row, games with 50+ plays a day
    rows = con.execute(
        f"SELECT game_id, verdict, rate_3d FROM forecasts WHERE game_id IN ({','.join('?' * len(mine))})", list(mine)).fetchall() if mine else []
    told = st.get("told_verdicts", {})
    pend = st.get("verdict_pending", {})
    for gid, v, rate in rows:
        if v == "quiet" or (rate or 0) < 50:
            pend.pop(gid, None)
            continue
        if gid not in told:
            told[gid] = v
            continue
        if v == told[gid]:
            pend.pop(gid, None)
            continue
        p = pend.get(gid)
        n = p[1] + 1 if p and p[0] == v else 1
        pend[gid] = [v, n]
        if n >= 3:
            found.append(("outlook", f"Outlook changed: {titles[gid]}", f"{told[gid].title()} → {v.title()} for the next days.", gid, None))
            told[gid] = v
            pend.pop(gid, None)
    st["told_verdicts"], st["verdict_pending"] = told, pend
    st.pop("verdicts", None)

    # milestones (each game and your total)
    pm = st.get("milestones", {})
    total = con.execute("SELECT total_plays FROM creators WHERE username=? COLLATE NOCASE", (me,)).fetchone()
    values = {gid: g["plays"] for gid, g in mine.items()}
    if total and total[0]:
        values["__total__"] = total[0]
    for key, v in values.items():
        m = _milestone(v)
        if key in pm and m > pm[key] and m >= 1000:
            what = "Your games together" if key == "__total__" else titles[key]
            found.append(("milestone", f"{what} passed {_fmt(m)} plays", f"Now at {int(v):,} plays.", None if key == "__total__" else key, None))
        pm[key] = m
    st["milestones"] = pm

    # comment bursts (checked about once an hour)
    ch = st.get("comments", {})
    if now - st.get("comments_ts", 0) >= 3300:
        for gid, g in mine.items():
            hist = ch.get(gid, [])
            c = g["comments"] or 0
            if hist:
                delta = c - hist[-1]
                deltas = sorted(max(0, hist[i] - hist[i - 1]) for i in range(1, len(hist)))
                typical = deltas[len(deltas) // 2] if deltas else 0
                if delta >= max(5, 3 * typical) and len(hist) >= 3:
                    found.append(("comments", f"Comment burst on {titles[gid]}", f"{delta} new comments in the last hour (usually about {typical}).", gid, None))
            ch[gid] = (hist + [c])[-24:]
        st["comments"] = ch
        st["comments_ts"] = now

    # watched creators passing you / you passing them, and their new games
    my_total = total[0] if total else None
    ahead = st.get("ahead", {})
    seen = st.get("watch_games", {})
    for name in watched_creators:
        r = con.execute("SELECT username, total_plays FROM creators WHERE username=? COLLATE NOCASE", (name,)).fetchone()
        if not r:
            continue
        if my_total and r[1]:
            is_ahead = r[1] > my_total
            if name in ahead and ahead[name] != is_ahead:
                found.append(("competitor", f"@{r[0]} passed you" if is_ahead else f"You passed @{r[0]}",
                              f"@{r[0]}: {int(r[1]):,} plays · you: {int(my_total):,} plays.", None, r[0]))
            ahead[name] = is_ahead
        ids = {x[0]: x[1] for x in con.execute(
            "SELECT game_id, title FROM games WHERE username=? COLLATE NOCASE AND gone=0", (name,))}
        if name in seen:
            for gid in ids.keys() - set(seen[name]):
                found.append(("watch", f"@{r[0]} published a new game", ids[gid] or "Untitled", gid, r[0]))
        seen[name] = list(ids)
    st["ahead"] = ahead
    st["watch_games"] = seen

    # suspicious leaderboard scores
    flagged = st.get("cheaters", {})
    for gid in mine:
        names = [f"{x['username']}:{int(x['score'])}" for x in more_data.flagged_scores(con, gid, me)]
        new = [n for n in names if n not in flagged.get(gid, [])]
        if new and gid in flagged:
            who = ", ".join("@" + n.split(":")[0] for n in new[:3])
            found.append(("cheater", f"Suspicious scores on {titles[gid]}", f"{who} – scores far beyond what is possible.", gid, None))
        flagged[gid] = names
    st["cheaters"] = flagged

    with lock:
        if not first:   # the very first run only learns the current state
            for kind, title, body, gid, user in found[:20]:
                add(con, kind, title, body, gid, user, cfg)
        db.set_meta(con, "alert_state", json.dumps(st))
        con.commit()
    return len(found)


def recent(con, limit=50):
    return [dict(r) for r in con.execute("SELECT * FROM alerts ORDER BY id DESC LIMIT ?", (limit,))]
