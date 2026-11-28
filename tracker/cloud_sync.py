"""Import the data the GitHub collector gathered while this PC was off.

config.json: "cloud": {"repo": "<github user>/<repo>"}. The collector stores one gzip JSON-lines
file per run in the repo's "data" release; this downloads the ones not imported yet and merges
them: snapshots are added at their own time (older ones fill gaps, nothing is overwritten), and a
game's current numbers are updated only when the cloud record is newer.

The files are encrypted (.jsonl.gz.enc). To read them, put the PC_KEY secret's value in
data/pc_key.txt (data/ is never committed) or in the PC_KEY environment variable."""
import gzip
import json
import logging
import os
import urllib.request

from . import db, scraper
from .collector import store_creator, store_game

log = logging.getLogger("cloud")
KEEP_NAMES = 3000


def _get(url, accept="application/json"):
    req = urllib.request.Request(url, headers={"User-Agent": scraper.USER_AGENT, "Accept": accept})
    with urllib.request.urlopen(req, timeout=120) as r:
        return r.read()


def list_files(repo):
    rel = json.loads(_get(f"https://api.github.com/repos/{repo}/releases/tags/data", "application/vnd.github+json"))
    return sorted(({"name": a["name"], "url": a["browser_download_url"]} for a in rel.get("assets", [])
                   if a["name"].endswith((".jsonl.gz", ".jsonl.gz.enc"))), key=lambda a: a["name"])


def _data_key():
    k = os.environ.get("PC_KEY", "").strip()
    for name in ("pc_key.txt", "data_key.txt"):
        p = os.path.join(db.DATA_DIR, name)
        if not k and os.path.exists(p):
            with open(p, encoding="utf-8") as f:
                k = f.read().strip()
    return k


def import_file(con, raw_gz, me):
    games = charts = 0
    owners = {}
    for line in gzip.decompress(raw_gz).decode("utf-8").splitlines():
        try:
            r = json.loads(line)
        except ValueError:
            continue
        t = r.get("t")
        if r.get("k") == "chart":
            con.execute("INSERT OR IGNORE INTO chart_snapshots(ts, category, rank, game_id, plays) VALUES(?,?,?,?,?)",
                        (t, r["cat"], r["rank"], r["gameId"], r.get("plays")))
            charts += 1
            continue
        if r.get("k") != "game" or not r.get("gameId") or r.get("plays") is None:
            continue
        rec = scraper.normalize_game(r, t)
        row = con.execute("SELECT data_ts, plays, description FROM games WHERE game_id=?", (rec["game_id"],)).fetchone()
        if row is not None and not rec.get("description"):
            rec["description"] = row["description"]     # the cloud files leave descriptions out
        if row is None or row["data_ts"] is None or (t > row["data_ts"] and rec["plays"] >= (row["plays"] or 0)):
            store_game(con, rec, me, t)              # newer than what we have: becomes current
        con.execute("""INSERT OR IGNORE INTO game_snapshots(game_id, ts, plays, shares, remix_count, likes, comments)
                       VALUES(?,?,?,?,?,?,?)""",
                    (rec["game_id"], t, rec["plays"], rec["shares"], rec["remix_count"], rec["likes"], rec["comments"]))
        c = rec["creator"]
        if c.get("username") and c.get("total_plays") is not None:
            owners[c["username"]] = (t, c)
        games += 1
    for name, (t, c) in owners.items():
        row = con.execute("SELECT data_ts FROM creators WHERE username=?", (name,)).fetchone()
        if row is None or (row["data_ts"] or 0) < t:
            store_creator(con, c, t, t)
        con.execute("INSERT OR IGNORE INTO creator_snapshots(username, ts, total_plays, followers) VALUES(?,?,?,?)",
                    (name, t, c.get("total_plays"), c.get("followers")))
    return games, charts


def sync(con, lock, cfg):
    repo = ((cfg.get("cloud") or {}).get("repo") or "").strip()
    if not repo:
        return None
    done = set(json.loads(db.get_meta(con, "cloud_imported", "[]") or "[]"))
    key = _data_key()
    files = [f for f in list_files(repo) if f["name"] not in done]
    if not key and any(f["name"].endswith(".enc") for f in files):
        log.warning("cloud files are encrypted: put the PC_KEY value in data/pc_key.txt to import them")
        files = [f for f in files if not f["name"].endswith(".enc")]
    total_g = total_c = 0
    for f in files:
        try:
            raw = _get(f["url"], "application/octet-stream")
            if f["name"].endswith(".enc"):
                from .access import decrypt_raw
                raw = decrypt_raw(raw, f["name"][:-4], key)
        except Exception as e:
            log.warning("cloud file %s: %s", f["name"], e)
            continue
        with lock:
            g, c = import_file(con, raw, cfg["username"])
            done.add(f["name"])
            db.set_meta(con, "cloud_imported", json.dumps(sorted(done)[-KEEP_NAMES:]))
            db.set_meta(con, "cloud_ts", db.now())
            con.commit()
        total_g += g
        total_c += c
        log.info("imported %s: %s games, %s chart rows", f["name"], g, c)
    return {"files": len(files), "games": total_g, "charts": total_c}
