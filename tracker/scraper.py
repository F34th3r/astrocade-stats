"""Fetch and parse public astrocade.com pages.

Astrocade is a Next.js app. Game data is embedded in the server-rendered page as
React Server Component "flight" chunks (self.__next_f.push([1,"..."])). We decode
those chunks and pull out the JSON game objects. No login or API token is used.
"""
import gzip
import json
import re
import time
import urllib.error
import urllib.request
import zlib

BASE = "https://www.astrocade.com"
USER_AGENT = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
              "(KHTML, like Gecko) Chrome/130.0 Safari/537.36 AstrocadeStatsTracker/1.0")

PUSH_RE = re.compile(r'self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)')
GAME_DATA_RE = re.compile(r'"dehydratedAt":(\d+),"state":\{"data":(?=\{"gameId")')
GAME_OBJ_RE = re.compile(r'\{"gameId":"[0-9A-Z]{26}","title"')
SITEMAP_GAME_RE = re.compile(
    r"<loc>https://www\.astrocade\.com/games/([^/<]+)/([0-9A-Z]{26})</loc>\s*(?:<lastmod>([^<]+)</lastmod>)?")
SITEMAP_PROFILE_RE = re.compile(r"<loc>https://www\.astrocade\.com/profile/([^<]+)</loc>")
GAME_ID_RE = re.compile(r"\b([0-9A-HJKMNP-TV-Z]{26})\b")

_decoder = json.JSONDecoder()

# Category slugs Astrocade has used. The collector probes these once a day and keeps the ones
# that currently return games (genre rows on the homepage rotate).
CATEGORY_CANDIDATES = """trending top_picks beta local_multiplayer survival creative sports horror platformer chat
farm merge tactics action puzzle simulation adventure arcade cooking educational rhythm racing shooter
tycoon idle clicker casual rpg strategy multiplayer obby io brainrot pets fashion music kids retro
halloween christmas holiday physics card board word trivia quiz dress_up makeover building sandbox
fighting battle zombie space animals cars drawing runner tower_defense roguelike game_jam
test_game_jam simulator escape parkour driving football soccer basketball anime cozy social party
coop pvp story mystery fishing mining crafting voxel pixel winter summer seasonal featured""".split()

CATEGORY_LABELS = {
    "trending": "Discover More",
    "top_picks": "Players' Choice",
    "beta": "Community Playtests",
    "local_multiplayer": "Multiple Players",
    "recommended_for_you": "Recommended For You",
    "featured": "For You",
    "test_game_jam": "Game Jam",
    "rpg": "RPG",
    "io": ".io",
}


def category_label(slug):
    return CATEGORY_LABELS.get(slug) or slug.replace("_", " ").title()


class FetchError(Exception):
    def __init__(self, msg, status=None):
        super().__init__(msg)
        self.status = status


def fetch(url, timeout=30, retries=3):
    """GET a URL. Returns (text, headers). Retries on network errors / 429 / 5xx."""
    last = None
    for attempt in range(retries):
        req = urllib.request.Request(url, headers={
            "User-Agent": USER_AGENT,
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Encoding": "gzip, deflate",
            "Accept-Language": "en-US,en;q=0.9",
        })
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read()
                enc = (resp.headers.get("Content-Encoding") or "").lower()
                if enc == "gzip":
                    raw = gzip.decompress(raw)
                elif enc == "deflate":
                    raw = zlib.decompress(raw)
                return raw.decode("utf-8", errors="replace"), resp.headers
        except urllib.error.HTTPError as e:
            if e.code == 404:
                raise FetchError("not found", 404)
            last = FetchError(f"HTTP {e.code}", e.code)
            if e.code not in (429, 500, 502, 503, 504):
                raise last
            time.sleep(2 * (attempt + 1) * (3 if e.code == 429 else 1))
        except Exception as e:  # network error, timeout
            last = FetchError(str(e))
            time.sleep(2 * (attempt + 1))
    raise last


def flight_payload(html):
    """Concatenate the decoded RSC flight chunks of a Next.js page."""
    parts = []
    for m in PUSH_RE.finditer(html):
        try:
            parts.append(json.loads(m.group(1)))
        except ValueError:
            pass
    return "".join(parts)


def _int(v):
    try:
        return int(v) if v is not None else None
    except (TypeError, ValueError):
        return None


def normalize_game(d, data_ts):
    """Map a raw Astrocade game object to our flat record."""
    return {
        "game_id": d.get("gameId"),
        "title": d.get("title"),
        "description": d.get("description"),
        "username": d.get("username"),
        "owner_id": d.get("ownerId"),
        "thumbnail": d.get("thumbnailUrl"),
        "created_at": _int(d.get("createdAt")),
        "first_published": _int(d.get("firstPublishedTimestamp")),
        "last_published": _int(d.get("lastPublishedTimestamp")),
        "is_remix": 1 if d.get("isRemix") else 0,
        "base_game_id": d.get("baseGameId"),
        "review_status": d.get("reviewStatus"),
        "has_leaderboard": 1 if d.get("hasLeaderboard") else 0,
        "is_public": d.get("isPublic"),
        "plays": _int(d.get("plays")),
        "shares": _int(d.get("shares")),
        "remix_count": _int(d.get("remixCount")),
        "likes": _int(d.get("likeCount")),
        "comments": _int(d.get("commentsCount")),
        "data_ts": int(data_ts),
        # extra details only the API (and newer pages) carry
        "extra": {k: v for k, v in {
            "remix_root_game_id": d.get("remixRootGameId"),
            "disable_remix": d.get("disableRemix"),
            "remix_locked": d.get("remixLocked"),
            "video_preview": d.get("videoPreviewUrl"),
            "animated_thumbnail": d.get("animatedThumbnailUrl"),
            "is_pinned": d.get("isPinned"),
            "card_badges": d.get("cardBadges"),
            "has_draft_changes": d.get("draft"),
            "last_updated": _int(d.get("lastUpdatedAt")),
            "draft_version_id": d.get("latestDraftVersionId"),
            "published_version_id": d.get("publishedVersionId"),
        }.items() if v not in (None, [], {})},
        "creator": {
            "username": d.get("username"),
            "owner_id": d.get("ownerId"),
            "avatar": d.get("avatarHeadshotUrl"),
            "total_plays": _int(d.get("ownerTotalPlays")),
            "followers": _int(d.get("ownerFollowerCount")),
            "followees": _int(d.get("ownerFolloweeCount")),
            "friends": _int(d.get("ownerFriendCount")),
        },
    }


def _age_seconds(headers):
    try:
        return int(headers.get("Age") or 0)
    except ValueError:
        return 0


def fetch_game(game_id, slug=None, fresh=False):
    """Fetch one game page.

    fresh=False uses the canonical URL, which Astrocade's CDN caches for hours (cheap).
    fresh=True uses a unique non-canonical slug, which forces a new render, so the data is live.
    The returned record's data_ts is the moment Astrocade generated the data, so cached
    pages are still placed correctly on the timeline.
    """
    path_slug = f"live-{time.time_ns() // 1000000}" if fresh or not slug else slug
    html, headers = fetch(f"{BASE}/games/{path_slug}/{game_id}")
    payload = flight_payload(html)
    if '"ssrGameNotFound":true' in payload:
        raise FetchError("game not found", 404)
    m = GAME_DATA_RE.search(payload)
    if not m:
        raise FetchError("game data missing from page")
    obj, _ = _decoder.raw_decode(payload, m.end())
    data_ts = int(m.group(1)) // 1000
    return normalize_game(obj, data_ts)


def fetch_category(category):
    """Fetch a category page (e.g. trending). Returns ranked list of game records."""
    html, headers = fetch(f"{BASE}/category/{category}")
    payload = flight_payload(html)
    data_ts = int(time.time()) - _age_seconds(headers)
    seen, games = set(), []
    for m in GAME_OBJ_RE.finditer(payload):
        try:
            obj, _ = _decoder.raw_decode(payload, m.start())
        except ValueError:
            continue
        gid = obj.get("gameId")
        if gid in seen or "plays" not in obj:
            continue
        seen.add(gid)
        games.append(normalize_game(obj, data_ts))
    return games


def fetch_sitemap():
    """Return ({game_id: (slug, lastmod)}, [profile usernames]) from the public sitemap."""
    xml, _ = fetch(f"{BASE}/sitemap.xml", timeout=60)
    games = {gid: (slug, lastmod) for slug, gid, lastmod in SITEMAP_GAME_RE.findall(xml)}
    profiles = SITEMAP_PROFILE_RE.findall(xml)
    return games, profiles


def parse_game_input(text):
    """Extract a game id from a pasted URL or raw id."""
    m = GAME_ID_RE.search((text or "").upper())
    return m.group(1) if m else None
