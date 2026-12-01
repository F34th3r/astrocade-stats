"""Who "me" is, even after an Astrocade username change.

config.json holds the username and, since Dec 2026, the account's owner_id (it never changes).
Every build looks up which username that owner_id has now. If it differs, the old name's history
(creator readings, games, comments, leaderboard and alert rows) is moved to the new name and
config.json is updated, so the collector asks Astrocade for the right name from then on and no
chart starts over."""
import json
import os

CONFIG_PATH = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "config.json")


def _current_name(con, owner_id):
    best = None
    for table in ("games", "creators"):
        row = con.execute(f"SELECT username, data_ts FROM {table} WHERE owner_id=? AND username IS NOT NULL "
                          f"ORDER BY data_ts DESC LIMIT 1", (owner_id,)).fetchone()
        if row and row[0] and (best is None or (row[1] or 0) > (best[1] or 0)):
            best = (row[0], row[1])
    return best[0] if best else None


def merge(con, old, new):
    """Move everything recorded under the old username to the new one."""
    if not old or old == new:
        return
    con.execute("INSERT OR IGNORE INTO creator_snapshots(username, ts, total_plays, followers) "
                "SELECT ?, ts, total_plays, followers FROM creator_snapshots WHERE username=?", (new, old))
    con.execute("DELETE FROM creator_snapshots WHERE username=?", (old,))
    old_row = con.execute("SELECT * FROM creators WHERE username=?", (old,)).fetchone()
    new_row = con.execute("SELECT username FROM creators WHERE username=?", (new,)).fetchone()
    if old_row is not None:
        if new_row is None:
            con.execute("UPDATE creators SET username=? WHERE username=?", (new, old))
        else:
            con.execute("UPDATE creators SET first_seen=MIN(COALESCE(first_seen, ?), ?) WHERE username=?",
                        (old_row["first_seen"], old_row["first_seen"], new))
            con.execute("DELETE FROM creators WHERE username=?", (old,))
    con.execute("UPDATE games SET username=? WHERE username=?", (new, old))
    for table in ("comments", "lb_snapshots", "alerts"):
        try:
            con.execute(f"UPDATE {table} SET username=? WHERE username=?", (new, old))
        except Exception:  # noqa: BLE001  (table may not exist yet)
            pass


def resolve(con, cfg):
    """Return the current username; merge and save config.json if it changed."""
    me = cfg["username"]
    owner = cfg.get("owner_id")
    if not owner:
        row = con.execute("SELECT owner_id FROM creators WHERE username=? COLLATE NOCASE", (me,)).fetchone()
        owner = row[0] if row and row[0] else None
        if not owner:
            return me
        cfg["owner_id"] = owner
    now = _current_name(con, owner) or me
    olds = {r[0] for r in con.execute("SELECT username FROM creators WHERE owner_id=? AND username<>?", (owner, now))}
    if me != now:
        olds.add(me)
    for old in sorted(olds):
        merge(con, old, now)
        print(f"identity: merged '{old}' into '{now}'", flush=True)
    # every game of this account is mine, whatever name it was read under
    con.execute("UPDATE games SET is_mine=1, tracked=1 WHERE owner_id=? AND (is_mine=0 OR tracked=0)", (owner,))
    con.commit()
    if me != now or not _saved_owner():
        _save(now, owner, me)
    cfg["username"] = now
    return now


def _saved_owner():
    try:
        with open(CONFIG_PATH, encoding="utf-8") as f:
            return json.load(f).get("owner_id")
    except Exception:  # noqa: BLE001
        return None


def _save(name, owner, old):
    try:
        with open(CONFIG_PATH, encoding="utf-8") as f:
            c = json.load(f)
    except Exception:  # noqa: BLE001
        return
    c["username"] = name
    c["owner_id"] = owner
    prev = [p for p in c.get("previous_usernames", []) if p != name]
    if old != name and old not in prev:
        prev.append(old)
    if prev:
        c["previous_usernames"] = prev
    with open(CONFIG_PATH, "w", encoding="utf-8") as f:
        json.dump(c, f, indent=2)
        f.write("\n")
