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
    """Encrypt the website's data (AES-256-GCM, key in the DATA_KEY secret); only the Cloudflare
    gatekeeper can decrypt it. The bare GitHub Pages address only redirects to the gatekeeper."""
    import base64
    key = os.environ.get("DATA_KEY")
    site = os.path.join(ROOT, "site")
    gate = os.environ.get("WORKER_URL", "").strip()
    with open(os.path.join(site, "index.html"), "w", encoding="utf-8") as f:
        f.write(f'<!doctype html><meta charset="utf-8"><title>Astrocade Tracker</title>'
                f'<meta http-equiv="refresh" content="0;url={gate or "about:blank"}">'
                f'<p style="font-family:system-ui">This site needs an access code: <a href="{gate}">{gate}</a></p>')
    if not key:
        return "no DATA_KEY: data left unencrypted (local test)"
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    aes = AESGCM(base64.b64decode(key))
    for name in ("snapshot.json", "details.json"):
        p = os.path.join(site, "app", name)
        with open(p, "rb") as f:
            data = f.read()
        nonce = os.urandom(12)
        with open(p + ".enc", "wb") as f:
            f.write(nonce + aes.encrypt(nonce, data, None))
        os.remove(p)
    return "data encrypted"


def main(files):
    cfg = load_config()
    me = cfg["username"]
    con = db.connect()
    external.ensure_schema(con)
    con.executescript(traffic.SCHEMA)
    forecast.ensure_schema(con)
    more_data.ensure_schema(con)
    alerts.ensure_schema(con)
    con.commit()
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
    step("outside signals", lambda: external.collect(con, lock))

    def daily():
        if time.time() - int(db.get_meta(con, "daily_ts", 0) or 0) > 3600:
            traffic.compute_daily(con)
            db.set_meta(con, "daily_ts", db.now())
            con.commit()
    step("site-wide plays per day", daily)
    step("comments, leaderboards, search", lambda: more_data.collect(con, lock, me))
    step("outlook model", lambda: forecast.refresh(con, lock))

    def platform():
        row = con.execute("SELECT COUNT(*), COALESCE(SUM(plays),0) FROM games WHERE plays IS NOT NULL AND gone=0").fetchone()
        cr = con.execute("SELECT COUNT(*) FROM creators").fetchone()[0]
        con.execute("INSERT OR REPLACE INTO platform_snapshots(ts, games, creators, total_plays) VALUES(?,?,?,?)",
                    (db.now(), row[0], cr, row[1]))
        con.execute("INSERT INTO runs(started, finished, kind, ok, note) VALUES(?,?,?,?,?)",
                    (db.now(), db.now(), "cloud", 1, ", ".join(os.path.basename(f) for f in files)))
        con.commit()
    step("platform totals", platform)
    if os.environ.get("WORKER_URL", "").strip() and os.environ.get("DATA_KEY"):
        # access codes are switched on: encrypted data behind the Cloudflare gatekeeper
        step("website", lambda: export_artifact.main(os.path.join(ROOT, "site", "app"), con))
        step("encrypt website data", protect)
    else:
        step("website", lambda: export_artifact.main(os.path.join(ROOT, "site"), con))
    con.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    con.close()


if __name__ == "__main__":
    main(sys.argv[1:])
