"""Cloud build (GitHub Actions): add this run's data to the database, run the tracker's analyses
and write the dashboard website into ./site.

    python3 build_site.py out/*.jsonl.gz
"""
import json
import os
import sys
import threading
import time

ROOT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, ROOT)

from tracker import alerts, cloud_sync, db, export_artifact, external, forecast, more_data, traffic  # noqa: E402
from tracker.collector import load_config  # noqa: E402


def step(name, fn):
    t = time.time()
    try:
        r = fn()
        print(f"{name}: ok {round(time.time() - t, 1)} s {r if r is not None else ''}", flush=True)
    except Exception as e:  # one failing part must not stop the website
        print(f"{name}: FAILED {e}", flush=True)


def protect():
    """Lock the website: encrypt its data with a new key and add one slot per active access code
    (tracker/access.py). Without DATA_KEY (a local test) the data stays readable."""
    if not os.environ.get("DATA_KEY"):
        return "no DATA_KEY: data left unencrypted (local test)"
    from tracker import access
    access.write_pubkey()
    return access.lock_site(os.path.join(ROOT, "site"))


def main(files):
    REBUILD = os.environ.get("REBUILD_ONLY") == "1"  # a new access code: only rebuild the website
    cfg = load_config()
    con = db.connect()
    external.ensure_schema(con)
    con.executescript(traffic.SCHEMA)
    forecast.ensure_schema(con)
    more_data.ensure_schema(con)
    alerts.ensure_schema(con)
    con.commit()
    try:  # follow an Astrocade username change (tracker/identity.py)
        from tracker import identity
        identity.resolve(con, cfg)
    except Exception as e:  # noqa: BLE001
        print(f"identity: skipped ({type(e).__name__}: {e})", flush=True)
    me = cfg["username"]
    lock = threading.Lock()

    def imp():
        n = 0
        for f in files:
            with open(f, "rb") as fh:
                g, c = cloud_sync.import_file(con, fh.read(), me)
            n += g
        con.commit()
        return f"{n} game readings from {len(files)} file(s)"
    step("import", imp)
    if not REBUILD:
        step("outside signals", lambda: external.collect(con, lock))

    def daily():
        if time.time() - int(db.get_meta(con, "daily_ts", 0) or 0) > 3600:
            traffic.compute_daily(con)
            db.set_meta(con, "daily_ts", db.now())
            con.commit()
    if not REBUILD:
        step("site-wide plays per day", daily)
    if not REBUILD:
        step("comments, leaderboards, search", lambda: more_data.collect(con, lock, me))
    if not REBUILD:
        step("outlook model", lambda: forecast.refresh(con, lock))

    def platform():
        row = con.execute("SELECT COUNT(*), COALESCE(SUM(plays),0) FROM games WHERE plays IS NOT NULL AND gone=0").fetchone()
        cr = con.execute("SELECT COUNT(*) FROM creators").fetchone()[0]
        con.execute("INSERT OR REPLACE INTO platform_snapshots(ts, games, creators, total_plays) VALUES(?,?,?,?)",
                    (db.now(), row[0], cr, row[1]))
        con.execute("INSERT INTO runs(started, finished, kind, ok, note) VALUES(?,?,?,?,?)",
                    (db.now(), db.now(), "cloud", 1, ", ".join(os.path.basename(f) for f in files)))
        con.commit()
    if not REBUILD:
        step("platform totals", platform)
    step("website", lambda: export_artifact.main(os.path.join(ROOT, "site"), con, locked=bool(os.environ.get("DATA_KEY"))))
    step("lock website data", protect)
    con.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    con.close()
    if os.environ.get("DATA_KEY"):
        leaks = [n for n in ("snapshot.json", "details.json") if os.path.exists(os.path.join(ROOT, "site", n))]
        if leaks or not os.path.exists(os.path.join(ROOT, "site", "access.json")):
            # fail closed: never publish readable data
            print(f"locking failed, not publishing (readable: {leaks})", flush=True)
            sys.exit(1)


if __name__ == "__main__":
    main(sys.argv[1:])
