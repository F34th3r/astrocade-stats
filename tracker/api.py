"""Astrocade's public JSON API (the one the website itself uses for logged-out visitors).

Requests carry the anonymous guest header that every logged-out visitor uses; no account is
involved. If the API is unavailable the collector falls back to reading the public pages.
"""
import json
import time
import urllib.error
import urllib.parse
import urllib.request

from .scraper import FetchError, USER_AGENT, normalize_game

API = "https://astrocade-api-prod.com/v3"
GUEST = "guest-00000000-0000-0000-0000-000000000000"


def get(path, params=None, timeout=20, retries=3):
    url = f"{API}{path}" + ("?" + urllib.parse.urlencode(params) if params else "")
    last = None
    for attempt in range(retries):
        req = urllib.request.Request(url, headers={
            "Authorization": GUEST, "User-Agent": USER_AGENT, "Accept": "application/json",
            "Origin": "https://www.astrocade.com", "Referer": "https://www.astrocade.com/",
        })
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.loads(r.read())
        except urllib.error.HTTPError as e:
            if e.code in (400, 401, 403, 404):
                raise FetchError(f"API {e.code}", e.code)
            last = FetchError(f"API {e.code}", e.code)
        except Exception as e:
            last = FetchError(f"API {e}")
        time.sleep(1.5 * (attempt + 1))
    raise last


def user(username):
    """Profile of a creator, or None if the username does not exist."""
    try:
        return get("/users", {"username": username.strip().lstrip("@")})
    except FetchError as e:
        if e.status == 404:
            return None
        raise


def user_games(user_id, limit=2000):
    """All public games of a creator (raw API objects) - usually ONE request (pageSize 1000)."""
    games, token = [], None
    while len(games) < limit:
        params = {"pageSize": 1000, "returnDraftGameData": "false", "sortBy": "popular", "view": "profile", "userId": user_id}
        if token:
            params["paginationToken"] = token
        page = get("/games", params)
        games.extend(page.get("games", []))
        token = page.get("paginationToken")
        if not token or not page.get("games"):
            break
    return [g for g in games if g.get("isPublic")][:limit]


def game_raw(game_id):
    raw = get("/games", {"gameId": game_id}).get("game")
    if not raw or raw.get("isPublic") is False:
        raise FetchError("game not found", 404)
    return raw


def comments(game_id, sort="top", parent_id=None, page_size=50):
    """Comments of a game (top or newest), or the replies to one comment."""
    params = {"gameId": game_id, "pageSize": page_size}
    if parent_id:
        params["parentId"] = parent_id
    else:
        params["sortBy"] = "newest" if sort == "newest" else "top"
    return get("/comments", params)


FOLLOW_TYPES = {"followers": "followers", "following": "following", "friends": "friends"}


def follows(user_id, kind, page_size=1000):
    """Followers / following / friends of a user."""
    return get("/user-follow", {"requestType": FOLLOW_TYPES[kind], "userId": user_id, "pageSize": page_size}).get("users", [])


SUGGEST = "https://dstpt0i8yrnxz.cloudfront.net/v3/suggest/p/"


def suggest(query):
    """Astrocade's own search suggestions (games and creators) for a typed text."""
    q = (query or "").strip().lower()
    if not q:
        return []
    req = urllib.request.Request(SUGGEST + urllib.parse.quote(q), headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=10) as r:
        return json.loads(r.read()).get("suggestions", [])


def context(url):
    """A published game's build context (wishes, code files, config, assets). gzip JSON on the CDN."""
    import gzip
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=30) as r:
        raw = r.read()
    try:
        raw = gzip.decompress(raw)
    except OSError:
        pass
    return json.loads(raw)


def game(game_id):
    """One game as our normalized record (live numbers)."""
    raw = get("/games", {"gameId": game_id}).get("game")
    if not raw:
        raise FetchError("game not found", 404)
    if raw.get("isPublic") is False:
        raise FetchError("game is private", 404)
    return normalize_game(raw, int(time.time()))


def leaderboard(game_id, n=10):
    return get("/leaderboard", {"gameId": game_id, "numEntries": n}).get("entries", [])


def creator_record(u):
    """Map a /users response to the creator fields we store."""
    return {
        "username": u.get("username"),
        "owner_id": u.get("userId"),
        "avatar": u.get("profilePicture"),
        "total_plays": u.get("totalPlays"),
        "followers": u.get("followerCount"),
        "followees": u.get("followeeCount"),
        "friends": u.get("friendCount"),
        "bio": u.get("bio"),
        "background": u.get("backgroundImage"),
    }
