"""Category (chart) statistics: who is in which Astrocade category, and who has the most."""
import time

from .scraper import category_label

DAY = 86400


def _cycle_hours(cycle_minutes):
    return max(1, cycle_minutes) / 60.0


def current_charts(con, cycle_minutes=10):
    """Latest snapshot of every category, with each game's details."""
    now = int(time.time())
    out = []
    rows = con.execute("SELECT category, MAX(ts) FROM chart_snapshots GROUP BY category").fetchall()
    for cat, ts in rows:
        # categories that disappeared from Astrocade a while ago are not "current"
        if now - ts > 6 * 3600:
            continue
        items = [dict(r) for r in con.execute(
            """SELECT c.rank, c.game_id, c.plays, g.title, g.slug, g.username, g.thumbnail, g.is_mine
               FROM chart_snapshots c LEFT JOIN games g ON g.game_id=c.game_id
               WHERE c.category=? AND c.ts=? ORDER BY c.rank""", (cat, ts))]
        counts = {}
        for it in items:
            counts[it["username"]] = counts.get(it["username"], 0) + 1
        top = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0] or ""))
        out.append({
            "slug": cat, "label": category_label(cat), "ts": ts, "items": items,
            "top_creator": {"username": top[0][0], "games": top[0][1]} if top and top[0][1] > 1 else None,
            "mine": sum(1 for it in items if it["is_mine"]),
        })
    order = ["trending", "top_picks", "beta", "local_multiplayer"]
    out.sort(key=lambda c: (order.index(c["slug"]) if c["slug"] in order else len(order), c["label"]))
    return out


def placements_for(con, username, charts=None, days=7, cycle_minutes=10):
    """Where a creator's games are right now, and their category history over `days`."""
    charts = charts if charts is not None else current_charts(con, cycle_minutes)
    now_list = []
    for c in charts:
        for it in c["items"]:
            if (it["username"] or "").lower() == username.lower():
                now_list.append({"category": c["slug"], "label": c["label"], "rank": it["rank"],
                                 "game_id": it["game_id"], "title": it["title"], "thumbnail": it["thumbnail"],
                                 "size": len(c["items"])})
    now_list.sort(key=lambda x: (x["rank"], x["label"]))
    since = int(time.time()) - days * DAY
    hist = [dict(r) for r in con.execute(
        """SELECT c.game_id, g.title, g.thumbnail, c.category, MIN(c.rank) best_rank, COUNT(*) samples,
                  MIN(c.ts) first_ts, MAX(c.ts) last_ts
           FROM chart_snapshots c JOIN games g ON g.game_id=c.game_id
           WHERE g.username = ? COLLATE NOCASE AND c.ts >= ?
           GROUP BY c.game_id, c.category ORDER BY best_rank, samples DESC""", (username, since))]
    for h in hist:
        h["label"] = category_label(h["category"])
        h["hours"] = round(h.pop("samples") * _cycle_hours(cycle_minutes), 1)
    best = [dict(r) for r in con.execute(
        """SELECT c.category, MIN(c.rank) best_rank, MIN(c.ts) first_ts
           FROM chart_snapshots c JOIN games g ON g.game_id=c.game_id
           WHERE g.username = ? COLLATE NOCASE GROUP BY c.category ORDER BY best_rank""", (username,))]
    for b in best:
        b["label"] = category_label(b["category"])
    return {"now": now_list, "history": hist, "best_ever": best,
            "hours": round(sum(h["hours"] for h in hist), 1), "days": days}


def leaders(con, charts=None, days=7, cycle_minutes=10, limit=50):
    """Creators ranked by how many of their games are in categories right now, then by time in charts."""
    charts = charts if charts is not None else current_charts(con, cycle_minutes)
    cur = {}
    for c in charts:
        for it in c["items"]:
            u = it["username"]
            if not u:
                continue
            d = cur.setdefault(u, {"now": 0, "games_now": set(), "cats_now": set(), "best_now": None})
            d["now"] += 1
            d["games_now"].add(it["game_id"])
            d["cats_now"].add(c["label"])
            d["best_now"] = it["rank"] if d["best_now"] is None else min(d["best_now"], it["rank"])
    since = int(time.time()) - days * DAY
    week = {r[0]: {"samples": r[1], "games": r[2], "best": r[3], "cats": r[4]} for r in con.execute(
        """SELECT g.username, COUNT(*), COUNT(DISTINCT c.game_id), MIN(c.rank), COUNT(DISTINCT c.category)
           FROM chart_snapshots c JOIN games g ON g.game_id=c.game_id
           WHERE c.ts >= ? AND g.username IS NOT NULL GROUP BY g.username""", (since,))}
    avatars = {r[0]: (r[1], r[2]) for r in con.execute("SELECT username, avatar, total_plays FROM creators")}
    rows = []
    for u in set(cur) | set(week):
        c, w = cur.get(u), week.get(u, {})
        rows.append({
            "username": u,
            "avatar": avatars.get(u, (None, None))[0],
            "total_plays": avatars.get(u, (None, None))[1],
            "placements_now": c["now"] if c else 0,
            "games_now": len(c["games_now"]) if c else 0,
            "categories_now": sorted(c["cats_now"]) if c else [],
            "best_rank_now": c["best_now"] if c else None,
            "hours_week": round(w.get("samples", 0) * _cycle_hours(cycle_minutes), 1),
            "games_week": w.get("games", 0),
            "categories_week": w.get("cats", 0),
            "best_rank_week": w.get("best"),
        })
    rows.sort(key=lambda r: (-r["placements_now"], -r["hours_week"], r["username"].lower()))
    for i, r in enumerate(rows, 1):
        r["position"] = i
    return rows if limit is None else rows[:limit], rows


def overview(con, me, cycle_minutes=10):
    charts = current_charts(con, cycle_minutes)
    top, every = leaders(con, charts, cycle_minutes=cycle_minutes)
    my_row = next((r for r in every if r["username"].lower() == me.lower()), None)
    return {
        "categories": charts,
        "mine": placements_for(con, me, charts, cycle_minutes=cycle_minutes),
        "leaders": top,
        "leaders_total": len(every),
        "my_leader_row": my_row,
        "cycle_minutes": cycle_minutes,
    }
