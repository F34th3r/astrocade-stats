"""Outside signals about astrocade.com: site rank, app stores, Discord, news, and uptime checks.

Every source here is public and needs no key. Each collector has its own interval and fails
quietly (the result is recorded as an error for the Site traffic page instead of stopping the run).
"""
import email.utils
import html
import json
import logging
import re
import time
import urllib.error
import urllib.request

from . import api, db
from .scraper import USER_AGENT

log = logging.getLogger("external")

SCHEMA = """
CREATE TABLE IF NOT EXISTS ext_metrics(
  source TEXT, metric TEXT, ts INTEGER, value REAL, PRIMARY KEY(source, metric, ts)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS ext_info(source TEXT PRIMARY KEY, ts INTEGER, data TEXT, error TEXT);
CREATE TABLE IF NOT EXISTS news(
  id TEXT PRIMARY KEY, source TEXT, title TEXT, url TEXT, outlet TEXT, published INTEGER, first_seen INTEGER
);
CREATE TABLE IF NOT EXISTS health(
  ts INTEGER, target TEXT, status INTEGER, ms INTEGER, ok INTEGER, error TEXT, PRIMARY KEY(target, ts)
) WITHOUT ROWID;
"""

DISCORD_INVITE = "3q2jsPH8S3"
PLAY_ID = "com.astrocade.app"
IOS_BUNDLE = "com.astrocade.mobile"
# similar "make and play games" apps, for context on the app-store numbers
IOS_PEERS = ["Sekai: Create", "Castle - Make and Play", "Roam - Make Games"]

HEALTH_TARGETS = {
    "Website": "https://www.astrocade.com/",
    "Game page": "https://www.astrocade.com/games/steal-an-egg/01M6TFFBQ2MPBHZWT2KH2ZN01M",
    "Data API": "API:/users?username=featherr",
    "Image CDN": "https://d2oir5eh8rty2e.cloudfront.net/assets/images/8d6196c09ad046599a588027482c6b87.webp?width=64",
    "Sitemap": "https://www.astrocade.com/robots.txt",
}


def _get(url, timeout=20, headers=None):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept-Language": "en-US,en;q=0.9", **(headers or {})})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode("utf-8", "replace")


def ensure_schema(con):
    con.executescript(SCHEMA)
    con.commit()


def _metric(con, source, metric, ts, value):
    if value is not None:
        con.execute("INSERT OR REPLACE INTO ext_metrics(source, metric, ts, value) VALUES(?,?,?,?)",
                    (source, metric, int(ts), float(value)))


def _info(con, source, data=None, error=None):
    if data is None:
        con.execute("UPDATE ext_info SET error=? WHERE source=?", (error, source))
        if not con.execute("SELECT 1 FROM ext_info WHERE source=?", (source,)).fetchone():
            con.execute("INSERT INTO ext_info(source, ts, data, error) VALUES(?,?,?,?)", (source, db.now(), None, error))
    else:
        con.execute("INSERT OR REPLACE INTO ext_info(source, ts, data, error) VALUES(?,?,?,NULL)",
                    (source, db.now(), json.dumps(data)))


# ------------------------------------------------------------------ individual sources

def tranco(con):
    """Tranco research ranking of the most visited sites (daily; lower is better)."""
    j = json.loads(_get("https://tranco-list.eu/api/ranks/domain/astrocade.com"))
    for r in j.get("ranks", []):
        ts = int(time.mktime(time.strptime(r["date"], "%Y-%m-%d")))
        _metric(con, "tranco", "rank", ts, r["rank"])
    latest = max(j.get("ranks", []), key=lambda r: r["date"], default=None)
    _info(con, "tranco", {"rank": latest and latest["rank"], "date": latest and latest["date"], "days": len(j.get("ranks", []))})


def google_play(con):
    page = _get(f"https://play.google.com/store/apps/details?id={PLAY_ID}&hl=en&gl=US")
    data = {"url": f"https://play.google.com/store/apps/details?id={PLAY_ID}"}
    m = re.search(r'<script type="application/ld\+json"[^>]*>(.*?)</script>', page, re.S)
    if m:
        ld = json.loads(m.group(1))
        ar = ld.get("aggregateRating") or {}
        data["rating"] = float(ar["ratingValue"]) if ar.get("ratingValue") else None
        data["ratings"] = int(ar["ratingCount"]) if ar.get("ratingCount") else None
        data["name"] = ld.get("name")
    d = re.search(r'>([\d.,]+[KMB]?\+)<', page)
    data["installs"] = d.group(1) if d else None
    u = re.search(r'Updated on</div><div[^>]*>([^<]+)<', page)
    data["updated"] = u.group(1) if u else None
    v = re.search(r'\[\[\["(\d+\.\d+(?:\.\d+)?)"\]\]', page)
    data["version"] = v.group(1) if v else None
    ts = db.now()
    _metric(con, "play", "rating", ts, data.get("rating"))
    _metric(con, "play", "ratings", ts, data.get("ratings"))
    if data.get("installs"):
        n = data["installs"].rstrip("+").replace(",", "")
        mult = {"K": 1e3, "M": 1e6, "B": 1e9}.get(n[-1:], 1)
        _metric(con, "play", "installs", ts, float(n.rstrip("KMB")) * mult)
    _info(con, "play", data)


def app_store(con):
    j = json.loads(_get("https://itunes.apple.com/search?term=make+games&entity=software&limit=50&country=us"))
    mine = json.loads(_get(f"https://itunes.apple.com/lookup?bundleId={IOS_BUNDLE}&country=us"))
    results = mine.get("results", []) + j.get("results", [])
    app = next((r for r in results if r.get("bundleId") == IOS_BUNDLE), None)
    ts = db.now()
    data = {}
    if app:
        data = {"name": app.get("trackName"), "rating": app.get("averageUserRating"), "ratings": app.get("userRatingCount"),
                "version": app.get("version"), "released": app.get("currentVersionReleaseDate"),
                "notes": (app.get("releaseNotes") or "")[:400], "url": app.get("trackViewUrl")}
        _metric(con, "ios", "rating", ts, data["rating"])
        _metric(con, "ios", "ratings", ts, data["ratings"])
    peers = []
    for r in results:
        if any(r.get("trackName", "").startswith(p) for p in IOS_PEERS) and r.get("bundleId") != IOS_BUNDLE:
            if r["trackName"] not in [p["name"] for p in peers]:
                peers.append({"name": r["trackName"], "rating": r.get("averageUserRating"), "ratings": r.get("userRatingCount"),
                              "url": r.get("trackViewUrl")})
    data["peers"] = peers
    _info(con, "ios", data)


def discord(con):
    j = json.loads(_get(f"https://discord.com/api/v9/invites/{DISCORD_INVITE}?with_counts=true"))
    ts = db.now()
    _metric(con, "discord", "members", ts, j.get("approximate_member_count"))
    _metric(con, "discord", "online", ts, j.get("approximate_presence_count"))
    _info(con, "discord", {"name": (j.get("guild") or {}).get("name"), "members": j.get("approximate_member_count"),
                           "online": j.get("approximate_presence_count"), "url": f"https://discord.gg/{DISCORD_INVITE}"})


def _store_news(con, source, items):
    now = db.now()
    for it in items:
        con.execute("INSERT OR IGNORE INTO news(id, source, title, url, outlet, published, first_seen) VALUES(?,?,?,?,?,?,?)",
                    (it["id"], source, it["title"], it["url"], it.get("outlet"), it.get("published"), now))


def google_news(con):
    xml = _get("https://news.google.com/rss/search?q=%22Astrocade%22&hl=en-US&gl=US&ceid=US:en")
    items = []
    for m in re.finditer(r"<item>(.*?)</item>", xml, re.S):
        block = m.group(1)

        def tag(t):
            x = re.search(rf"<{t}[^>]*>(.*?)</{t}>", block, re.S)
            return html.unescape(x.group(1)).strip() if x else None
        title, link, guid, pub, src = tag("title"), tag("link"), tag("guid"), tag("pubDate"), tag("source")
        if not title or "astrocade" not in title.lower() and "astrocade" not in (tag("description") or "").lower():
            continue
        if src and title.endswith(" - " + src):
            title = title[: -len(src) - 3]
        published = int(email.utils.parsedate_to_datetime(pub).timestamp()) if pub else None
        items.append({"id": "gn:" + (guid or link), "title": title, "url": link, "outlet": src, "published": published})
    _store_news(con, "Google News", items)
    _info(con, "news", {"count": len(items)})


def hacker_news(con):
    j = json.loads(_get("https://hn.algolia.com/api/v1/search_by_date?query=astrocade&tags=story&hitsPerPage=30"))
    items = [{"id": "hn:" + h["objectID"], "title": h.get("title") or "", "outlet": "Hacker News",
              "url": h.get("url") or f"https://news.ycombinator.com/item?id={h['objectID']}",
              "published": h.get("created_at_i")} for h in j.get("hits", [])
             if "astrocade" in (h.get("title") or "").lower() or "astrocade.com" in (h.get("url") or "")]
    _store_news(con, "Hacker News", items)


def health_check(con):
    """Uptime and response time of Astrocade's main services, from this computer."""
    ts = db.now()
    for name, url in HEALTH_TARGETS.items():
        t0 = time.perf_counter()
        status, err = 0, None
        try:
            if url.startswith("API:"):
                path, _, q = url[4:].partition("?")
                api.get(path, dict(p.split("=", 1) for p in q.split("&")), retries=1, timeout=15)
                status = 200
            else:
                req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
                with urllib.request.urlopen(req, timeout=15) as r:
                    r.read(65536)
                    status = r.status
        except urllib.error.HTTPError as e:
            status, err = e.code, f"HTTP {e.code}"
        except Exception as e:
            status = getattr(e, "status", 0) or 0
            err = str(e)[:200]
        ms = int((time.perf_counter() - t0) * 1000)
        ok = 1 if 200 <= status < 400 else 0
        con.execute("INSERT OR REPLACE INTO health(ts, target, status, ms, ok, error) VALUES(?,?,?,?,?,?)",
                    (ts, name, status, ms, ok, err))


# ------------------------------------------------------------------ scheduler

SOURCES = [
    # name, function, minimum seconds between runs
    ("health", health_check, 0),
    ("discord", discord, 15 * 60),
    ("tranco", tranco, 12 * 3600),
    ("play", google_play, 6 * 3600),
    ("ios", app_store, 6 * 3600),
    ("news", google_news, 3 * 3600),
    ("hn", hacker_news, 6 * 3600),
]


def collect(con, lock, force=False):
    """Run every source that is due. Returns a short summary for the run log."""
    done, failed = [], []
    with lock:
        ensure_schema(con)
    for name, fn, every in SOURCES:
        key = f"ext_last_{name}"
        last = int(db.get_meta(con, key, 0) or 0)
        if not force and every and time.time() - last < every:
            continue
        try:
            _run(fn, con, lock)
            done.append(name)
        except Exception as e:
            failed.append(f"{name}: {str(e)[:80]}")
            log.warning("external source %s failed: %s", name, e)
            with lock:
                _info(con, name, error=str(e)[:300])
                con.commit()
            continue
        with lock:
            db.set_meta(con, key, db.now())
            con.commit()
    return done, failed


def _run(fn, con, lock):
    # the sources are small (one or two requests each); hold the DB lock while they write
    with lock:
        fn(con)
        con.commit()
