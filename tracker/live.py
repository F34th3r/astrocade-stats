"""Live values of the Astrocade game open in the browser (via the tracker's browser extension).

feathersgames.txt lists every game of the configured account (rebuilt from Astrocade each time the
values window opens and every collection cycle). A game can only be edited when it is in that file
AND Astrocade confirms the account owns it, so adding another game to the file by hand does not
unlock it. Every other game is shown read-only."""
import os
import threading
import time

from . import api, scraper

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GAMES_FILE = os.path.join(ROOT, "feathersgames.txt")

_lock = threading.Lock()
_live = {"state": None, "config": None, "game_id": None, "tab_url": None, "user_id": None, "updated": 0,
         "saved_by_game": 0, "hello": 0, "tick": 0, "result": None}
_commands = []
_owner_cache = {}


def write_games_file(con, me):
    """Rebuild feathersgames.txt from the account's games (id, title, plays)."""
    rows = con.execute("""SELECT game_id, title, plays FROM games WHERE username=? COLLATE NOCASE AND gone=0
                          ORDER BY COALESCE(first_published, created_at, 0) DESC""", (me,)).fetchall()
    lines = [f"# Games of @{me} – written by Astrocade Tracker {time.strftime('%Y-%m-%d %H:%M')}",
             "# game id\ttitle\tplays"]
    lines += [f"{r[0]}\t{r[1] or ''}\t{r[2] or 0}" for r in rows]
    tmp = GAMES_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    os.replace(tmp, GAMES_FILE)
    return len(rows)


def games_in_file():
    try:
        with open(GAMES_FILE, encoding="utf-8") as f:
            return {ln.split("\t", 1)[0].strip() for ln in f if ln.strip() and not ln.startswith("#")}
    except OSError:
        return set()


def owner_of(game_id):
    """Who owns the game, straight from Astrocade (cached for 10 minutes)."""
    hit = _owner_cache.get(game_id)
    if hit and time.time() - hit[0] < 600:
        return hit[1]
    try:
        owner = (api.game_raw(game_id).get("username") or "")
    except scraper.FetchError:
        owner = None
    _owner_cache[game_id] = (time.time(), owner)
    return owner


def can_edit(game_id, me):
    if not game_id:
        return False, "No game detected."
    if game_id not in games_in_file():
        return False, "Not in feathersgames.txt: not one of your games."
    owner = owner_of(game_id)
    if owner is None:
        return False, "Could not confirm the owner with Astrocade right now."
    if owner.lower() != me.lower():
        return False, f"Astrocade says this game belongs to @{owner}."
    return True, "Your game."


# ---------------------------------------------------------------- extension side

def hello(tab_url):
    with _lock:
        _live["hello"] = _live["tick"] = time.time()
        _live["tab_url"] = tab_url
        _live["game_id"] = scraper.parse_game_input(tab_url or "") or _live["game_id"]


def set_state(body):
    with _lock:
        gid = body.get("gameId") or scraper.parse_game_input(body.get("tabUrl") or "")
        if gid and gid != _live["game_id"]:
            _live["result"] = None
        _live.update(state=body.get("state"), game_id=gid or _live["game_id"], tab_url=body.get("tabUrl"),
                     user_id=body.get("userId"), updated=time.time())
        if body.get("config") is not None:
            _live["config"] = body["config"]
        if body.get("kind") == "saved":
            _live["saved_by_game"] = time.time()


def next_command(tab_url):
    with _lock:
        _live["tick"] = time.time()
        if tab_url:
            gid = scraper.parse_game_input(tab_url)
            if gid and gid != _live["game_id"]:     # the tab moved to another game: read it
                _live.update(game_id=gid, state=None, config=None, result=None, tab_url=tab_url)
                return {"type": "read"}
        return _commands.pop(0) if _commands else {}


def set_result(ok, message):
    with _lock:
        _live["result"] = {"ok": bool(ok), "message": message, "at": time.time()}


# ---------------------------------------------------------------- values window side

def request_read():
    with _lock:
        if not any(c.get("type") == "read" for c in _commands):
            _commands.append({"type": "read"})


def request_write(game_id, state, me):
    ok, why = can_edit(game_id, me)
    if not ok:
        return False, why
    with _lock:
        if game_id != _live["game_id"]:
            return False, "That game is no longer open in the browser."
        _commands.append({"type": "write", "data": {"state": state}})
        _live["result"] = {"ok": None, "message": "Sending to the game…", "at": time.time()}
    return True, "queued"


def current(con, me):
    with _lock:
        snap = dict(_live)
    now = time.time()
    gid = snap["game_id"]
    info = None
    if gid:
        r = con.execute("SELECT title, username, thumbnail, plays FROM games WHERE game_id=?", (gid,)).fetchone()
        info = {"game_id": gid, "title": r[0] if r else None, "username": r[1] if r else None,
                "thumbnail": r[2] if r else None, "plays": r[3] if r else None}
    editable, why = can_edit(gid, me) if gid else (False, "No game open.")
    return {
        "connected": now - snap["tick"] < 6, "seen": snap["hello"] > 0, "last_tick": snap["tick"],
        "game": info, "state": snap["state"], "config": snap["config"], "updated": snap["updated"],
        "saved_by_game": snap["saved_by_game"], "editable": editable, "why": why, "result": snap["result"],
        "games_file": GAMES_FILE, "extension_dir": os.path.join(ROOT, "extension"), "me": me,
    }
