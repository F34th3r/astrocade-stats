"""Build the artifact version of the dashboard: the same page, reading a snapshot of the data.

    py -3 -m tracker.export_artifact          (writes data/artifact/)

data/artifact/index.html is the dashboard with its CSS and JS inlined and a small layer that
answers the page's /api/... requests from snapshot.json and details.json next to it. Everything
that needs this PC (refresh, Quick look, playing locally, code, editing, alerts settings) is
hidden in the snapshot."""
import json
import os
import re
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from tracker import lockpage  # noqa: E402
from tracker import money  # noqa: E402
from tracker import alerts, categories, db, forecast, insights, stats, traffic  # noqa: E402
from tracker.collector import load_config  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATIC = os.path.join(ROOT, "static")
OUT = os.path.join(db.DATA_DIR, "artifact")
CHART_JS = "https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js"


def _thin(points, n=320):
    """Keep at most n points of a time series (first and last always kept)."""
    if not points or len(points) <= n:
        return points
    step = (len(points) - 1) / (n - 1)
    return [points[round(i * step)] for i in range(n)]


def _thin_detail(d):
    if not d:
        return d
    for k in ("series", "followers_series"):
        if isinstance(d.get(k), list):
            d[k] = _thin(d[k])
    return d


def build_data(con, cfg):
    me = cfg["username"]
    cyc = cfg.get("cycle_minutes", 10)
    t0 = time.time()
    snap = {"generated": int(time.time()), "username": me}
    snap["overview"] = stats.overview(con, me, {"running": False, "phase": "snapshot", "progress": 0, "total": 0,
                                                "last_cycle": None, "next_cycle": None, "last_error": None})
    snap["status"] = snap["overview"]["status"]
    snap["categories"] = categories.overview(con, me, cyc)
    _, crows, cwin = stats.creators_ranking(con, sort="plays", limit=1000000)
    snap["traffic"] = traffic.overview(con, (crows, cwin))
    snap["outlook"] = stats.outlook(con, me)
    snap["watchlist"] = stats.watch_overview(con, me)
    snap["alerts"] = {"alerts": alerts.recent(con, 60), "settings": None, "kinds": alerts.KINDS, "watchlist": alerts.watchlist(con), "unseen": 0}
    try:  # your whole account incl. private games and drafts (tracker/private.py); never blocks the build
        from tracker import private
        snap["account"] = private.load(con) if os.environ.get("DATA_KEY") else None
    except Exception as e:  # noqa: BLE001
        print(f"account: skipped ({type(e).__name__}: {e})", flush=True)
        snap["account"] = None
    try:  # the Money tab must never stop the rest of the site from building
        snap["money"] = money.build(con, me, cfg)
    except Exception as e:  # noqa: BLE001
        print(f"money: skipped ({type(e).__name__}: {e})", flush=True)
        snap["money"] = {"ready": False, "error": True, "settings": money.settings(cfg)}
    snap["insights"] = {
        "launches": insights.launches(con, me), "categories": insights.category_boost(con, me),
        "trends": insights.trends(con), "gaps": insights.gaps(con), "timing": insights.timing(con),
        "updates": insights.updates(con, me), "comments": insights.comment_insights(con, me),
        "audience": insights.audience(con, me),
    }
    # games: everything of yours plus the top of each ranking (the full catalogue is too big)
    total_games, rows, gwin = stats.games_ranking(con, sort="plays", limit=1500)
    pool = {r["game_id"]: r for r in rows}
    for sort in ("gain", "gain_h1", "gain_d7", "outlook", "newest", "likes", "shares", "comments", "remixes"):
        for r in stats.games_ranking(con, sort=sort, limit=400)[1]:
            pool.setdefault(r["game_id"], r)
    for r in stats.games_ranking(con, mine=True, limit=1000)[1]:
        pool[r["game_id"]] = r
    snap["games"] = {"total": total_games, "rows": list(pool.values()), "windows": gwin}
    total_cr, crows2, cwin2 = stats.creators_ranking(con, sort="plays", limit=1500)
    cpool = {r["username"]: r for r in crows2}
    for sort in ("gain", "gain_d7", "followers", "games"):
        for r in stats.creators_ranking(con, sort=sort, limit=300)[1]:
            cpool.setdefault(r["username"], r)
    snap["creators"] = {"total": total_cr, "rows": list(cpool.values()), "windows": cwin2}

    # details: your games, the biggest games, you and the creators you watch
    details = {"games": {}, "creators": {}}
    ids = [r["game_id"] for r in snap["games"]["rows"] if r.get("is_mine")]
    ids += [r["game_id"] for r in rows[:60]]
    ids += [r["game_id"] for r in stats.games_ranking(con, sort="gain", limit=40)[1]]
    for gid in dict.fromkeys(ids):
        d = stats.game_detail(con, gid)
        if d:
            details["games"][gid] = _thin_detail(d)
    for name in [me] + [w["key"] for w in alerts.watchlist(con) if w["kind"] == "creator"] + [r["username"] for r in crows2[:25]]:
        u = stats.find_creator(con, name)
        if u and u not in details["creators"]:
            c = stats.creator_detail(con, u)
            if c:
                c["games"] = c["games"][:150]
                details["creators"][u] = _thin_detail(c)
    snap["build_seconds"] = round(time.time() - t0, 1)
    return snap, details


SHIM = r"""
<script>
/* Snapshot mode: answer the dashboard's /api requests from the files published next to this page. */
(() => {
  const DATA = window.__astroData || Promise.all([fetch("snapshot.json").then((r) => r.json()), fetch("details.json").then((r) => r.json())]);
  const realFetch = window.fetch.bind(window);
  const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });
  const NOT_HERE = "This works in the tracker app on your PC, not in the snapshot.";
  const num = (v) => (v === null || v === undefined ? -Infinity : v);
  const sorters = {
    plays: (a, b) => num(b.plays) - num(a.plays), gain: (a, b) => num(b.d1) - num(a.d1), gain_d1: (a, b) => num(b.d1) - num(a.d1),
    rate: (a, b) => num(b.d1) - num(a.d1), gain_h1: (a, b) => num(b.h1) - num(a.h1), gain_d7: (a, b) => num(b.d7) - num(a.d7),
    shares: (a, b) => num(b.shares) - num(a.shares), likes: (a, b) => num(b.likes) - num(a.likes), comments: (a, b) => num(b.comments) - num(a.comments),
    remixes: (a, b) => num(b.remix_count) - num(a.remix_count), title: (a, b) => String(a.title || "").localeCompare(String(b.title || "")),
    newest: (a, b) => num(b.first_published || b.created_at) - num(a.first_published || a.created_at),
    outlook: (a, b) => num(b.outlook && b.outlook.verdict !== "quiet" ? b.outlook.change : null) - num(a.outlook && a.outlook.verdict !== "quiet" ? a.outlook.change : null),
  };
  const csort = {
    plays: (a, b) => num(b.total_plays) - num(a.total_plays), gain: (a, b) => num(b.d1) - num(a.d1), gain_d7: (a, b) => num(b.d7) - num(a.d7),
    followers: (a, b) => num(b.followers) - num(a.followers), games: (a, b) => num(b.games) - num(a.games),
    name: (a, b) => String(a.username).localeCompare(String(b.username)),
  };
  async function answer(path, q, method) {
    const [S, D] = await DATA;
    if (method !== "GET") return json({ error: NOT_HERE }, 403);
    if (path === "/api/overview") return json(S.overview);
    if (path === "/api/status") return json(S.status);
    if (path === "/api/categories") return json(S.categories);
    if (path === "/api/traffic") return json(S.traffic);
    if (path === "/api/outlook") return json(S.outlook);
    if (path === "/api/money") return json(S.money || { ready: false });
    if (path === "/api/account") return json(S.account || null);
    if (path === "/api/watchlist") return json(S.watchlist);
    if (path === "/api/alerts") return json(S.alerts);
    if (path === "/api/me") return json({ username: S.username, overlay: false });
    if (path === "/api/projects") return json({ projects: [] });
    if (path.startsWith("/api/insights/")) { const k = path.split("/")[3]; return S.insights[k] ? json(S.insights[k]) : json({ error: "unknown" }, 404); }
    if (path === "/api/games") {
      let rows = S.games.rows.slice();
      if (q.get("mine") === "1") rows = rows.filter((r) => r.is_mine);
      const term = (q.get("q") || "").toLowerCase();
      if (term) rows = rows.filter((r) => (r.title || "").toLowerCase().includes(term) || (r.username || "").toLowerCase().includes(term));
      rows.sort(sorters[q.get("sort")] || sorters.plays);
      const off = +q.get("offset") || 0, lim = +q.get("limit") || 50;
      const total = q.get("mine") === "1" || term ? rows.length : S.games.total;
      return json({ total, rows: rows.slice(off, off + lim), windows: S.games.windows });
    }
    if (path === "/api/creators") {
      let rows = S.creators.rows.slice();
      const term = (q.get("q") || "").toLowerCase();
      if (term) rows = rows.filter((r) => (r.username || "").toLowerCase().includes(term));
      rows.sort(csort[q.get("sort")] || csort.plays);
      const off = +q.get("offset") || 0, lim = +q.get("limit") || 50;
      return json({ total: term ? rows.length : S.creators.total, rows: rows.slice(off, off + lim), windows: S.creators.windows });
    }
    let m;
    if ((m = path.match(/^\/api\/game\/([A-Z0-9]+)$/))) {
      const d = D.games[m[1]];
      if (d) return json(d);
      const r = S.games.rows.find((x) => x.game_id === m[1]);
      if (r) return json(Object.assign({ series: [], hourly: [], charts: [], windows: S.games.windows, extra: {}, remix: {}, forecast: null }, r));
      return json({ error: "This game is not in the snapshot." }, 404);
    }
    if ((m = path.match(/^\/api\/creator\/([^/]+)$/))) {
      const name = decodeURIComponent(m[1]);
      const d = D.creators[name] || Object.values(D.creators).find((c) => c.username.toLowerCase() === name.toLowerCase());
      return d ? json(d) : json({ error: "This creator's details are not in the snapshot." }, 404);
    }
    return json({ error: NOT_HERE }, 404);
  }
  window.fetch = (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    const u = new URL(url, location.href);
    if (u.pathname.startsWith("/api/") || url.startsWith("/api/")) {
      const path = url.startsWith("/api/") ? url.split("?")[0] : u.pathname;
      const q = new URLSearchParams(url.includes("?") ? url.split("?")[1] : "");
      return answer(path, q, ((init && init.method) || "GET").toUpperCase());
    }
    return realFetch(input, init);
  };
  window.__SNAPSHOT__ = DATA;
  document.documentElement.classList.add("snapshot");
  DATA.then(([S]) => {
    const el = document.getElementById("snapNote");
    if (el) el.textContent = "Updated " + new Date(S.generated * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  });
})();
</script>
"""

SNAP_CSS = """
/* snapshot: hide everything that needs the tracker on the PC */
.snapshot #refreshBtn, .snapshot #quickBtn, .snapshot #alertBtn, .snapshot #weeklyNow, .snapshot a[href="/weekly.html"],
.snapshot a[href^="/play/"], .snapshot a[href*="download.zip"], .snapshot .watch-btn, .snapshot [data-unwatch],
.snapshot #tabs a[data-tab="code"], .snapshot #tabs a[data-tab="collector"], .snapshot #watchForm, .snapshot #trackForm,
.snapshot .card:has(#crTabs), .snapshot .card:has(#cmSort), .snapshot .follow-btns, .snapshot #statusDot { display: none !important; }
.snap-note { font-size: 12px; color: var(--muted); white-space: nowrap; }
"""


def build_page(locked=False):
    with open(os.path.join(STATIC, "index.html"), encoding="utf-8") as f:
        html = f.read()
    with open(os.path.join(STATIC, "style.css"), encoding="utf-8") as f:
        css = f.read()
    with open(os.path.join(STATIC, "app.js"), encoding="utf-8") as f:
        app = f.read()
    body = html[html.index("<body>") + 6: html.index('<script src="/app.js"></script>')]
    body = body.replace('<span id="statusText">Loading…</span>', '<span id="statusText" hidden></span><span class="snap-note" id="snapNote">Snapshot</span>')
    head = ('<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>Astrocade Tracker</title>\n'
            '<link rel="preconnect" href="https://fonts.googleapis.com">\n'
            '<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">\n'
            f"<style>\n{css}\n{SNAP_CSS}\n{lockpage.CSS if locked else ''}\n</style>\n")
    # inline JS must not contain a closing script tag
    app = app.replace("</script", "<\\/script")
    lock = (lockpage.HTML + lockpage.JS) if locked else ""
    return (head + body + lock + f'<script src="{CHART_JS}"></script>\n' + SHIM + f"<script>\n{app}\n</script>\n")


def main(out=None, con=None, locked=False):
    cfg = load_config()
    con = con or db.connect(readonly=True)
    OUT_DIR = out or OUT
    os.makedirs(OUT_DIR, exist_ok=True)
    snap, details = build_data(con, cfg)
    for name, obj in (("snapshot.json", snap), ("details.json", details)):
        with open(os.path.join(OUT_DIR, name), "w", encoding="utf-8") as f:
            json.dump(obj, f, default=str, separators=(",", ":"))
    with open(os.path.join(OUT_DIR, "index.html"), "w", encoding="utf-8") as f:
        f.write(build_page(locked))
    sizes = {n: round(os.path.getsize(os.path.join(OUT_DIR, n)) / 1e6, 2) for n in ("index.html", "snapshot.json", "details.json")}
    print(json.dumps({"out": OUT_DIR, "sizes_mb": sizes, "games": len(snap["games"]["rows"]),
                      "game_details": len(details["games"]), "creator_details": len(details["creators"]),
                      "seconds": snap["build_seconds"]}))


if __name__ == "__main__":
    main()
