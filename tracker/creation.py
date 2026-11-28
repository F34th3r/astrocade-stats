"""How a game was made: wishes (prompts and replies), assets, code files and config.

Astrocade publishes a build-context file for every published game (contextCdnUrl in the game
API). The tracker reads it for one game at a time, only when you open that game, keeps it in
memory for a few minutes and never stores it.
"""
import ast
import json
import threading
import time

from . import api

_cache = {}
_lock = threading.Lock()
TTL = 600


def _load(game_id):
    with _lock:
        hit = _cache.get(game_id)
        if hit and time.time() - hit[0] < TTL:
            return hit[1]
    raw = api.game_raw(game_id)
    url = raw.get("contextCdnUrl")
    if not url:
        return None
    ctx = api.context(url)
    with _lock:
        _cache[game_id] = (time.time(), ctx)
        if len(_cache) > 20:
            del _cache[min(_cache, key=lambda k: _cache[k][0])]
    return ctx


def _text(content):
    """Wish messages hold a dict (sometimes as a Python-style string) with text and attachments."""
    value = content
    if isinstance(value, str):
        s = value.strip()
        if s.startswith("{"):
            for parse in (json.loads, ast.literal_eval):
                try:
                    value = parse(s)
                    break
                except (ValueError, SyntaxError):
                    continue
    if isinstance(value, dict):
        text = value.get("text") or value.get("content") or ""
        atts = []
        for key in ("images", "attachments", "files"):
            for a in value.get(key) or []:
                if isinstance(a, dict):
                    atts.append({"url": a.get("url") or a.get("src"), "name": a.get("name") or a.get("filename")})
                elif isinstance(a, str):
                    atts.append({"url": a, "name": None})
        return str(text), [a for a in atts if a["url"]]
    return str(value or ""), []


def summary(game_id):
    ctx = _load(game_id)
    if not ctx:
        return None
    wishes = []
    for m in (ctx.get("chat_history") or {}).get("messages") or []:
        text, atts = _text(m.get("content"))
        try:
            ts = int(float(m.get("timestamp") or 0) / 1000)
        except ValueError:
            ts = None
        wishes.append({"role": "you" if m.get("role") == "user" else "astra", "text": text, "attachments": atts, "ts": ts})
    assets = []
    for key, a in (ctx.get("asset_map") or {}).items():
        if isinstance(a, dict):
            assets.append({"key": key, "type": a.get("type"), "subtype": a.get("subtype"), "url": a.get("url"),
                           "description": a.get("description"), "prompt": a.get("prompt"),
                           "duration": a.get("duration_secs"), "loop": a.get("loop")})
    files = [{"path": p, "size": len(c) if isinstance(c, str) else len(json.dumps(c))}
             for p, c in sorted(((ctx.get("workspace") or {}).get("files") or {}).items())]
    if not files and ctx.get("game_code"):
        files = [{"path": "game_code.html", "size": len(ctx["game_code"])}]
    return {
        "game_id": game_id,
        "metadata": ctx.get("game_metadata") or {},
        "wishes": wishes,
        "assets": assets,
        "files": files,
        "config": ctx.get("game_config") or "",
        "design_document": ctx.get("game_design_document") or "",
        "storage": ctx.get("persistent_storage_config") or {},
    }


def file(game_id, path):
    ctx = _load(game_id)
    if not ctx:
        return None
    files = (ctx.get("workspace") or {}).get("files") or {}
    if path in files:
        c = files[path]
        return c if isinstance(c, str) else json.dumps(c, indent=2)
    if path == "game_code.html":
        return ctx.get("game_code")
    return None
