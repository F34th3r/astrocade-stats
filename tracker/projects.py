"""Your projects' code and a local player.

Drafts (the newest saved version, published or not) are only available with your Astrocade login,
so the tracker does not fetch them itself: Claude pulls them through the Astrocade connection into
data/drafts/<game id>/ (files plus _pull.json). Any other game can be played from its published
build file. The local player serves the files and adds a small stand-in for Astrocade's `lib`
(saves go to this browser, the leaderboard stays local)."""
import calendar
import io
import json
import zipfile
import mimetypes
import os
import posixpath
import time

from . import creation, db

DRAFTS = os.path.join(db.DATA_DIR, "drafts")
HIDDEN = {"_pull.json"}


def _dir(game_id):
    if not game_id.isalnum():
        return None
    d = os.path.join(DRAFTS, game_id)
    return d if os.path.isdir(d) else None


def _meta(d):
    try:
        with open(os.path.join(d, "_pull.json"), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def _files(d):
    out = []
    for root, _dirs, names in os.walk(d):
        for n in names:
            full = os.path.join(root, n)
            rel = os.path.relpath(full, d).replace(os.sep, "/")
            if rel in HIDDEN:
                continue
            out.append({"path": rel, "size": os.path.getsize(full)})
    return sorted(out, key=lambda f: (f["path"].count("/"), f["path"]))


def list_projects(con):
    out = []
    if not os.path.isdir(DRAFTS):
        return out
    for gid in os.listdir(DRAFTS):
        d = _dir(gid)
        if not d:
            continue
        m = _meta(d)
        g = con.execute("SELECT title, thumbnail, plays, last_published FROM games WHERE game_id=?", (gid,)).fetchone()
        out.append({"game_id": gid, "title": m.get("title") or (g[0] if g else gid), "thumbnail": g[1] if g else None,
                    "plays": g[2] if g else None, "pulled": m.get("pulled"), "draft_play_url": m.get("draft_play_url"),
                    "unpublished_edits": m.get("unpublished_edits"), "files": _files(d)})
    out.sort(key=lambda p: p.get("pulled") or "", reverse=True)
    return out


def _safe(d, path):
    path = posixpath.normpath("/" + (path or "")).lstrip("/")
    full = os.path.normpath(os.path.join(d, path))
    if not full.startswith(os.path.normpath(d) + os.sep) or os.path.basename(full) in HIDDEN:
        return None
    return full


def read_file(game_id, path):
    d = _dir(game_id)
    if not d:
        return None
    full = _safe(d, path)
    if not full or not os.path.isfile(full):
        return None
    with open(full, "rb") as f:
        return f.read()


# ---------------------------------------------------------------- local player

def _published_files(game_id):
    """Files of the published version, from Astrocade's build file."""
    ctx = creation._load(game_id)
    if not ctx:
        return None
    files = dict((ctx.get("workspace") or {}).get("files") or {})
    if "index.html" not in files and ctx.get("game_code"):
        files["index.html"] = ctx["game_code"]
    if ctx.get("asset_map") is not None:
        files.setdefault("asset_map.json", json.dumps(ctx["asset_map"]))
    if ctx.get("game_config"):
        files.setdefault("game_config.json", ctx["game_config"] if isinstance(ctx["game_config"], str) else json.dumps(ctx["game_config"]))
    return {k: (v if isinstance(v, str) else json.dumps(v)) for k, v in files.items()}


def source(game_id, prefer="draft"):
    """('draft' | 'published', reader(path) -> bytes | None)."""
    d = _dir(game_id)
    if d and prefer != "published":
        return "draft", lambda p: read_file(game_id, p)
    files = _published_files(game_id)
    if files is None:
        return None, None
    return "published", lambda p: files[p].encode("utf-8") if p in files else None


def _json_or(raw, default):
    try:
        v = json.loads(raw) if raw else default
        while isinstance(v, str):
            v = json.loads(v)
        return v
    except ValueError:
        return default


def play_page(game_id, reader, kind, mine=False):
    """The game's page with the stand-in for Astrocade's lib injected."""
    entry = next((p for p in ("index.html", "game_code.html") if reader(p) is not None), None)
    if not entry:
        return None
    html = reader(entry).decode("utf-8", "replace")
    cfg = _json_or((reader("game_config.json") or b"").decode("utf-8", "replace"), {})
    assets = _json_or((reader("asset_map.json") or b"").decode("utf-8", "replace"), {})
    # the value editor is only offered for your own games
    boot = {"gameId": game_id, "config": cfg, "assets": assets, "kind": kind, "editable": bool(mine)}
    head = (f'<script>window.__ASTRO_LOCAL__={json.dumps(boot)};</script>'
            '<script src="/play-shim.js"></script>'
            + ('<script src="/play-editor.js" defer></script>' if mine else ''))
    tail = ('<script type="module">window.__astroStart && window.__astroStart();'
            'const t = () => { if (!/\\(local\\)$/.test(document.title)) document.title = (document.title || "Game") + " (local)"; };'
            't(); new MutationObserver(t).observe(document.querySelector("title") || document.head, { childList: true, subtree: true });</script>')
    low = html.lower()
    i = low.find("<head>")
    html = html[:i + 6] + head + html[i + 6:] if i >= 0 else head + html
    j = html.lower().rfind("</body>")
    html = html[:j] + tail + html[j:] if j >= 0 else html + tail
    return html.encode("utf-8")


def serve(game_id, path, prefer, mine=False):
    """(status, content_type, body) for /play/<game_id>/<path>."""
    kind, reader = source(game_id, prefer)
    if not reader:
        return 404, "text/plain", b"This game has no playable files."
    if path in ("", "index.html", "game_code.html"):
        body = play_page(game_id, reader, kind, mine)
        return (200, "text/html; charset=utf-8", body) if body else (404, "text/plain", b"No index.html in this game.")
    body = reader(posixpath.normpath(path).lstrip("/"))
    if body is None:
        return 404, "text/plain", b"not found"
    ctype = mimetypes.guess_type(path)[0] or "application/octet-stream"
    if ctype.startswith("text/") or ctype in ("application/javascript", "application/json"):
        ctype += "; charset=utf-8"
    return 200, ctype, body


def pulled_info(game_id):
    d = _dir(game_id)
    if not d:
        return None
    m = _meta(d)
    return {"pulled": m.get("pulled"), "draft_play_url": m.get("draft_play_url"), "unpublished_edits": m.get("unpublished_edits"),
            "version_id": m.get("version_id") or (m.get("draft_play_url") or "").rsplit("/v/", 1)[-1] or None,
            "age_hours": None if not m.get("pulled") else round((time.time() - calendar.timegm(time.strptime(m["pulled"], "%Y-%m-%dT%H:%M:%SZ"))) / 3600, 1)}


# ---------------------------------------------------------------- versions & downloads

def draft_status(con, game_id):
    """Live check: does the game have unpublished changes, and do we have them locally?"""
    from . import api
    raw = api.game_raw(game_id)
    g = con.execute("SELECT slug, is_mine FROM games WHERE game_id=?", (game_id,)).fetchone()
    slug = (g[0] if g else None) or "game"
    upd = raw.get("lastUpdatedAt")
    upd = int(upd / 1000) if isinstance(upd, (int, float)) and upd > 1e11 else upd
    pub = raw.get("lastPublishedTimestamp")
    draft_id, pub_id = raw.get("latestDraftVersionId"), raw.get("publishedVersionId")
    has_draft = bool(raw.get("draft")) and draft_id and draft_id != pub_id
    local = pulled_info(game_id)
    local_is_current = bool(local and local.get("version_id") and local["version_id"] == draft_id)
    return {
        "game_id": game_id, "is_mine": bool(g and g[1]), "has_draft": has_draft,
        "draft_saved": upd, "published": pub, "draft_version_id": draft_id, "published_version_id": pub_id,
        "draft_play_url": f"https://www.astrocade.com/games/{slug}/{game_id}/v/{draft_id}" if has_draft else None,
        "local": local, "local_is_current": local_is_current,
        "local_outdated": bool(has_draft and local and not local_is_current),
    }


def _all_files(game_id, kind):
    if kind == "draft":
        d = _dir(game_id)
        if not d:
            return None
        return {f["path"]: read_file(game_id, f["path"]) for f in _files(d)}
    files = _published_files(game_id)
    return None if files is None else {k: v.encode("utf-8") for k, v in files.items()}


def file_list(game_id, kind):
    files = _all_files(game_id, kind)
    if files is None:
        return None
    return sorted(({"path": p, "size": len(b)} for p, b in files.items()), key=lambda f: (f["path"].count("/"), f["path"]))


def file_text(game_id, kind, path):
    files = _all_files(game_id, kind)
    if not files or path not in files:
        return None
    return files[path].decode("utf-8", "replace")


def zip_bytes(game_id, kind, title=None):
    files = _all_files(game_id, kind)
    if not files:
        return None
    buf = io.BytesIO()
    root = "".join(ch if ch.isalnum() or ch in " -_" else "-" for ch in (title or game_id)).strip() or game_id
    root = f"{root} ({kind})"
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for path, body in files.items():
            z.writestr(f"{root}/{path}", body)
        z.writestr(f"{root}/HOW-TO-PLAY.txt",
                   "Open index.html through a local web server (for example: python -m http.server) to run the game.\n"
                   "Astrocade features (saves, leaderboard) need astrocade.com or the Astrocade Tracker's local player.\n")
    return buf.getvalue()
