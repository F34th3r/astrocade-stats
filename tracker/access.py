"""Access codes for the public dashboard, without a server.

How it works
- Every build encrypts the website data with a brand-new random key K.
- For every active access code the build writes a "slot": K encrypted with a key derived from
  that code (PBKDF2). The page tries the code against the slots and, if one opens, decrypts.
- Codes are stored in the repo only as sealed grants (access/grants/<id>.json): sealed to a
  public key whose private half is derived from the DATA_KEY secret, so only the workflow can
  open them. Anyone may read the repo; nothing in it unlocks the data.
- An expired or revoked code gets no slot in the next build, and K changes every build, so it
  stops opening new data. The page also locks itself at the expiry time.

Commands (run from the repo root; only need the public key, never DATA_KEY):
    python3 -m tracker.access grant --minutes 60 [--label "for Max"]
    python3 -m tracker.access list
    python3 -m tracker.access revoke <id>
Workflow-only (need DATA_KEY in the environment):
    python3 -m tracker.access pubkey              writes access/public_key.txt
    python3 -m tracker.access encrypt-raw FILE... writes FILE.enc next to each file
"""
import argparse
import base64
import gzip
import json
import os
import secrets
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ACCESS_DIR = os.path.join(ROOT, "access")
GRANTS_DIR = os.path.join(ACCESS_DIR, "grants")
PUBKEY_FILE = os.path.join(ACCESS_DIR, "public_key.txt")
SITE_URL = "https://f34th3r.github.io/astrocade-stats/"

CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"  # Crockford base32: no I, L, O, U
CODE_CHARS = 20                                       # 100 bits
PBKDF2_ITER = 200_000
GRANT_INFO = b"astrocade-stats grant v1"


def b64(b):
    return base64.b64encode(b).decode()


def unb64(s):
    return base64.b64decode(s)


# ---------------------------------------------------------------- keys from DATA_KEY
def _hkdf(secret, info, salt=None):
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF
    return HKDF(algorithm=hashes.SHA256(), length=32, salt=salt, info=info).derive(secret)


def _data_key():
    k = os.environ.get("DATA_KEY", "")
    if not k:
        raise SystemExit("DATA_KEY is not set")
    return k.encode()


def grant_private_key():
    from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey
    return X25519PrivateKey.from_private_bytes(_hkdf(_data_key(), b"astrocade-stats/grants/x25519"))


def raw_file_key(key_text=None):
    """Key for the raw collector files. The workflow uses the PC_KEY secret when it is set (you
    know its value, so your PC can read the files), otherwise DATA_KEY."""
    if key_text is None:
        pc = os.environ.get("PC_KEY", "").strip()
        key_text = pc.encode() if pc else _data_key()
    return _hkdf(key_text, b"astrocade-stats/raw-files")


def _raw_pub(pk):
    from cryptography.hazmat.primitives import serialization
    return pk.public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)


# ---------------------------------------------------------------- codes
def new_code():
    c = "".join(secrets.choice(CODE_ALPHABET) for _ in range(CODE_CHARS))
    return "-".join(c[i:i + 4] for i in range(0, CODE_CHARS, 4))


def normalize(code):
    """What the page also does: upper case, letters and digits only, O->0, I/L->1."""
    s = "".join(ch for ch in code.upper() if ch.isalnum())
    return s.replace("O", "0").replace("I", "1").replace("L", "1")


# ---------------------------------------------------------------- sealing grants
def _grant_key(shared, eph_pub, pub):
    return _hkdf(shared, GRANT_INFO, salt=eph_pub + pub)


def seal(pub_raw, payload, aad):
    from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    eph = X25519PrivateKey.generate()
    eph_pub = _raw_pub(eph.public_key())
    key = _grant_key(eph.exchange(X25519PublicKey.from_public_bytes(pub_raw)), eph_pub, pub_raw)
    nonce = os.urandom(12)
    return b64(eph_pub + nonce + AESGCM(key).encrypt(nonce, payload, aad))


def unseal(sk, sealed, aad):
    from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PublicKey
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    raw = unb64(sealed)
    eph_pub, nonce, ct = raw[:32], raw[32:44], raw[44:]
    pub = _raw_pub(sk.public_key())
    key = _grant_key(sk.exchange(X25519PublicKey.from_public_bytes(eph_pub)), eph_pub, pub)
    return AESGCM(key).decrypt(nonce, ct, aad)


def read_grants():
    out = []
    if not os.path.isdir(GRANTS_DIR):
        return out
    for name in sorted(os.listdir(GRANTS_DIR)):
        if name.endswith(".json"):
            try:
                with open(os.path.join(GRANTS_DIR, name), encoding="utf-8") as f:
                    g = json.load(f)
                g["_file"] = os.path.join(GRANTS_DIR, name)
                out.append(g)
            except (OSError, ValueError):
                pass
    return out


# ---------------------------------------------------------------- build side (workflow)
def active_codes(now=None):
    """Open every grant; return [(id, code, expires)] for live ones and remove expired files."""
    now = now or time.time()
    sk = grant_private_key()
    live, removed, bad = [], 0, 0
    for g in read_grants():
        try:
            p = json.loads(unseal(sk, g["sealed"], g["id"].encode()))
            if p.get("id") != g["id"]:
                raise ValueError("id mismatch")
        except Exception:
            bad += 1
            continue
        if p["expires"] <= now:
            os.remove(g["_file"])
            removed += 1
            continue
        live.append((g["id"], normalize(p["code"]), int(p["expires"])))
    return live, removed, bad


def lock_site(site_dir, now=None):
    """Encrypt snapshot.json / details.json in site_dir and write access.json with one slot per code."""
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC
    live, removed, bad = active_codes(now)
    build = secrets.token_hex(8)
    key = AESGCM.generate_key(bit_length=256)
    aes = AESGCM(key)
    os.makedirs(os.path.join(site_dir, "d", build), exist_ok=True)
    files = {}
    for name in ("snapshot.json", "details.json"):
        p = os.path.join(site_dir, name)
        with open(p, "rb") as f:
            data = gzip.compress(f.read(), 6)
        nonce = os.urandom(12)
        rel = f"d/{build}/{name.split('.')[0]}.bin"
        with open(os.path.join(site_dir, rel), "wb") as f:
            f.write(nonce + aes.encrypt(nonce, data, name.encode()))
        os.remove(p)
        files[name] = rel
    slots = []
    for gid, code, exp in live:
        salt, iv = os.urandom(16), os.urandom(12)
        kek = PBKDF2HMAC(algorithm=hashes.SHA256(), length=32, salt=salt, iterations=PBKDF2_ITER).derive(code.encode())
        slots.append({"id": gid, "exp": exp, "salt": b64(salt), "iv": b64(iv),
                      "key": b64(AESGCM(kek).encrypt(iv, key, f"{gid}|{exp}".encode()))})
    with open(os.path.join(site_dir, "access.json"), "w", encoding="utf-8") as f:
        json.dump({"v": 1, "built": int(time.time()), "iter": PBKDF2_ITER, "files": files, "slots": slots}, f)
    return f"{len(slots)} active code(s), {removed} expired removed" + (f", {bad} unreadable" if bad else "")


def write_pubkey():
    os.makedirs(ACCESS_DIR, exist_ok=True)
    pub = b64(_raw_pub(grant_private_key().public_key()))
    with open(PUBKEY_FILE, "w", encoding="utf-8") as f:
        f.write(pub + "\n")
    return pub


def encrypt_raw(paths):
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    aes = AESGCM(raw_file_key())
    for p in paths:
        with open(p, "rb") as f:
            data = f.read()
        nonce = os.urandom(12)
        with open(p + ".enc", "wb") as f:
            f.write(b"AST1" + nonce + aes.encrypt(nonce, data, os.path.basename(p).encode()))


def decrypt_raw(blob, name, data_key):
    """name = the file name without .enc. data_key = the PC_KEY text (or DATA_KEY if PC_KEY was never set)."""
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    if blob[:4] != b"AST1":
        raise ValueError("not an encrypted collector file")
    return AESGCM(raw_file_key(data_key.encode())).decrypt(blob[4:16], blob[16:], name.encode())


# ---------------------------------------------------------------- commands (Claude / you)
def _fmt_time(ts):
    try:
        from datetime import datetime
        from zoneinfo import ZoneInfo
        return datetime.fromtimestamp(ts, ZoneInfo("Europe/Berlin")).strftime("%a %d %b %H:%M")
    except Exception:
        return time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime(ts))


def cmd_grant(minutes, label):
    if not os.path.exists(PUBKEY_FILE):
        raise SystemExit("access/public_key.txt is missing: let the workflow run once first")
    with open(PUBKEY_FILE, encoding="utf-8") as f:
        pub = unb64(f.read().strip())
    gid = "".join(secrets.choice("abcdefghjkmnpqrstvwxyz23456789") for _ in range(6))
    code = new_code()
    now = int(time.time())
    exp = now + int(minutes * 60)
    payload = json.dumps({"id": gid, "code": code, "expires": exp}).encode()
    grant = {"id": gid, "label": label or "", "created": now, "expires": exp,
             "sealed": seal(pub, payload, gid.encode())}
    os.makedirs(GRANTS_DIR, exist_ok=True)
    path = os.path.join(GRANTS_DIR, f"{gid}.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(grant, f, indent=1)
        f.write("\n")
    print(json.dumps({"id": gid, "code": code, "link": f"{SITE_URL}#k={code}", "expires": exp,
                      "expires_berlin": _fmt_time(exp), "file": os.path.relpath(path, ROOT)}))


def cmd_list():
    now = time.time()
    rows = [{"id": g["id"], "label": g.get("label", ""), "expires_berlin": _fmt_time(g["expires"]),
             "minutes_left": max(0, round((g["expires"] - now) / 60)), "expired": g["expires"] <= now}
            for g in sorted(read_grants(), key=lambda g: g["expires"])]
    print(json.dumps(rows, indent=1))


def cmd_revoke(gid):
    p = os.path.join(GRANTS_DIR, f"{gid}.json")
    if not os.path.exists(p):
        raise SystemExit(f"no grant {gid}")
    os.remove(p)
    print(json.dumps({"revoked": gid, "file": os.path.relpath(p, ROOT)}))


def main(argv=None):
    ap = argparse.ArgumentParser(prog="tracker.access")
    sub = ap.add_subparsers(dest="cmd", required=True)
    g = sub.add_parser("grant")
    g.add_argument("--minutes", type=float, required=True)
    g.add_argument("--label", default="")
    sub.add_parser("list")
    r = sub.add_parser("revoke")
    r.add_argument("id")
    sub.add_parser("pubkey")
    e = sub.add_parser("encrypt-raw")
    e.add_argument("files", nargs="+")
    a = ap.parse_args(argv)
    if a.cmd == "grant":
        if not 1 <= a.minutes <= 60 * 24 * 366:
            raise SystemExit("minutes must be between 1 and 527040 (one year)")
        cmd_grant(a.minutes, a.label)
    elif a.cmd == "list":
        cmd_list()
    elif a.cmd == "revoke":
        cmd_revoke(a.id)
    elif a.cmd == "pubkey":
        write_pubkey()
        print("public key written")
    elif a.cmd == "encrypt-raw":
        encrypt_raw(a.files)
        print(f"encrypted {len(a.files)} file(s)")


if __name__ == "__main__":
    sys.path.insert(0, ROOT)
    main()
