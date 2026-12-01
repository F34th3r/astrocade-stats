"""Astrocade stats collector (runs on GitHub Actions).

Reads public Astrocade data and writes one gzip JSON-lines file per run:

  --mode quick   the configured creator's games, the category charts
  --mode full    every creator from the sitemap and creators.txt: all their public games

Each line is one record: {"k": "game"|"chart", "t": unix time, ...}. Nothing else is stored.
Only the Python standard library is used.
"""
import argparse
import concurrent.futures as cf
import gzip
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

API = "https://astrocade-api-prod.com/v3"
GUEST = "guest-00000000-0000-0000-0000-000000000000"   # the header every logged-out visitor sends
SITE = "https://www.astrocade.com"
UA = "Mozilla/5.0 (compatible; AstroStatsCollector/1.0)"
GAME_KEYS = ("gameId", "title", "username", "ownerId", "thumbnailUrl", "createdAt", "firstPublishedTimestamp",
             "lastPublishedTimestamp", "isRemix", "baseGameId", "remixRootGameId", "reviewStatus", "hasLeaderboard",
             "plays", "shares", "remixCount", "likeCount", "commentsCount", "disableRemix", "remixLocked",
             "videoPreviewUrl", "isPinned", "draft", "latestDraftVersionId", "publishedVersionId",
             "ownerTotalPlays", "ownerFollowerCount", "ownerFolloweeCount", "ownerFriendCount", "isPublic")
CATEGORIES = ["trending", "top_picks", "beta", "local_multiplayer", "survival", "creative", "sports", "horror", "platformer",
              "chat", "farm", "merge", "tactics", "action", "puzzle", "simulation", "adventure", "arcade", "cooking",
              "educational", "rhythm"]
PUSH_RE = re.compile(r'self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)')
GAME_OBJ_RE = re.compile(r'\{"gameId":"[0-9A-Z]{26}","title"')
PROFILE_RE = re.compile(r"<loc>https://www\.astrocade\.com/profile/([^<]+)</loc>")
_dec = json.JSONDecoder()


def http(url, headers=None, timeout=40, tries=4):
    last = None
    for i in range(tries):
        req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Encoding": "gzip", **(headers or {})})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                raw = r.read()
                if (r.headers.get("Content-Encoding") or "").lower() == "gzip":
                    raw = gzip.decompress(raw)
                return raw.decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            if e.code in (400, 401, 403, 404):
                return None
            last = e
            time.sleep(3 * (i + 1) * (4 if e.code == 429 else 1))
        except Exception as e:
            last = e
            time.sleep(3 * (i + 1))
    print(f"giving up on {url}: {last}", file=sys.stderr)
    return None


def api(path, params):
    text = http(f"{API}{path}?{urllib.parse.urlencode(params)}",
                {"Authorization": GUEST, "Accept": "application/json", "Origin": SITE, "Referer": SITE + "/"})
    return json.loads(text) if text else None


def creator_games(username):
    r = api("/games", {"pageSize": 1000, "returnDraftGameData": "false", "sortBy": "popular", "view": "profile", "username": username})
    if not r:
        return []
    return [{k: g.get(k) for k in GAME_KEYS if g.get(k) is not None} for g in r.get("games", []) if g.get("isPublic")]


def category(slug):
    html = http(f"{SITE}/category/{slug}", {"Accept": "text/html"})
    if not html:
        return []
    payload = "".join(json.loads(m.group(1)) for m in PUSH_RE.finditer(html))
    seen, out = set(), []
    for m in GAME_OBJ_RE.finditer(payload):
        try:
            obj, _ = _dec.raw_decode(payload, m.start())
        except ValueError:
            continue
        if obj.get("gameId") in seen or "plays" not in obj:
            continue
        seen.add(obj["gameId"])
        out.append({"gameId": obj["gameId"], "plays": obj.get("plays")})
    return out


def creators_list(path):
    names = set()
    xml = http(f"{SITE}/sitemap.xml", {"Accept": "application/xml"}, timeout=90)
    if xml:
        names |= {urllib.parse.unquote(n).strip() for n in PROFILE_RE.findall(xml)}
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            names |= {ln.strip() for ln in f if ln.strip() and not ln.startswith("#")}
    return sorted(n for n in names if n)


def _config_username():
    """The username in config.json (kept current by the build if it changes on Astrocade)."""
    try:
        with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "config.json"), encoding="utf-8") as f:
            return json.load(f).get("username")
    except Exception:  # noqa: BLE001
        return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", choices=("quick", "full"), default="quick")
    ap.add_argument("--me", default=os.environ.get("ASTRO_USER") or _config_username() or "featherr")
    ap.add_argument("--out", default="out")
    ap.add_argument("--workers", type=int, default=5)
    ap.add_argument("--creators", default="creators.txt")
    ap.add_argument("--limit", type=int, default=0, help="test runs: read only this many creators")
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    start = int(time.time())
    name = time.strftime("%Y%m%d-%H%M", time.gmtime(start)) + f"-{a.mode}.jsonl.gz"
    path = os.path.join(a.out, name)
    n_games = n_chart = 0
    found_creators = set()
    with gzip.open(path, "wt", encoding="utf-8") as out:
        def write_games(games):
            nonlocal n_games
            t = int(time.time())
            for g in games:
                out.write(json.dumps({"k": "game", "t": t, **g}, separators=(",", ":")) + "\n")
                n_games += 1
        # the category charts (both modes)
        t = int(time.time())
        with cf.ThreadPoolExecutor(4) as pool:
            for slug, items in zip(CATEGORIES, pool.map(category, CATEGORIES)):
                for rank, it in enumerate(items, 1):
                    out.write(json.dumps({"k": "chart", "t": t, "cat": slug, "rank": rank, **it}, separators=(",", ":")) + "\n")
                    n_chart += 1
        if a.mode == "quick":
            write_games(creator_games(a.me))
        else:
            names = creators_list(a.creators)
            if a.limit:
                names = names[:a.limit]
            done = 0
            with cf.ThreadPoolExecutor(a.workers) as pool:
                for games in pool.map(creator_games, names):
                    write_games(games)
                    found_creators.update(g.get("username") for g in games if g.get("username"))
                    done += 1
                    if done % 500 == 0:
                        print(f"{done}/{len(names)} creators, {n_games} games, {int(time.time() - start)} s", flush=True)
    # remember creators the sitemap does not list (found through the charts and earlier runs)
    if a.mode == "full" and found_creators:
        old = set()
        if os.path.exists(a.creators):
            with open(a.creators, encoding="utf-8") as f:
                old = {ln.strip() for ln in f if ln.strip() and not ln.startswith("#")}
        merged = sorted(old | found_creators)
        with open(a.creators, "w", encoding="utf-8") as f:
            f.write("# creators to read every full run (the sitemap adds new ones)\n" + "\n".join(merged) + "\n")
    print(json.dumps({"file": name, "games": n_games, "chart_rows": n_chart, "seconds": int(time.time() - start)}))


if __name__ == "__main__":
    main()
