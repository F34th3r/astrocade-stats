"""Your whole Astrocade account on the locked website: private games, games never submitted,
rejected ones and unpublished changes. Astrocade's public data never shows these; Claude reads
them with your Astrocade connection and stores them here sealed (access/account.json), so the
public repo holds nothing readable. Only the workflow (DATA_KEY) can open the file.

    python3 -m tracker.private seal games.json   # games.json: the list from list_my_games
"""
import json
import os
import sys
import time

from . import access

PATH = os.path.join(access.ACCESS_DIR, "account.json")
FIELDS = ("game_id", "title", "visibility", "unpublished_edits", "review_status", "plays")


def seal(src):
    with open(src, encoding="utf-8") as f:
        games = json.load(f)
    if isinstance(games, dict):
        games = games.get("games", [])
    rows = [{k: g.get(k) for k in FIELDS} for g in games if g.get("game_id")]
    if not rows:
        raise SystemExit("no games in the file")
    with open(access.PUBKEY_FILE, encoding="utf-8") as f:
        pub = access.unb64(f.read().strip())
    at = int(time.time())
    blob = access.seal(pub, json.dumps({"at": at, "games": rows}).encode(), b"account")
    with open(PATH, "w", encoding="utf-8") as f:
        json.dump({"sealed": blob, "at": at}, f)
        f.write("\n")
    pub_n = sum(1 for r in rows if r["visibility"] == "public")
    print(json.dumps({"games": len(rows), "public": pub_n, "private": len(rows) - pub_n,
                      "file": os.path.relpath(PATH, access.ROOT)}))


def load(con):
    """The account list for the website (needs DATA_KEY), joined with what the tracker knows."""
    if not os.path.exists(PATH):
        return None
    with open(PATH, encoding="utf-8") as f:
        sealed = json.load(f)["sealed"]
    data = json.loads(access.unseal(access.grant_private_key(), sealed, b"account"))
    known = {r[0]: r for r in con.execute("SELECT game_id, plays, slug, first_published FROM games WHERE game_id IN (%s)"
                                          % ",".join("?" * len(data["games"])), [g["game_id"] for g in data["games"]])} \
        if data["games"] else {}
    out = []
    for g in data["games"]:
        k = known.get(g["game_id"])
        out.append({**g, "tracked": k is not None, "plays_now": (k[1] if k and k[1] is not None else g.get("plays")),
                    "slug": k[2] if k else None, "first_published": k[3] if k else None})
    return {"at": data["at"], "games": out}


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "seal":
        seal(sys.argv[2])
    else:
        raise SystemExit(__doc__)
