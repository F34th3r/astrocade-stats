"""SQLite storage for the Astrocade tracker."""
import os
import sqlite3
import time

DATA_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data")
DB_PATH = os.path.join(DATA_DIR, "astrocade.db")

SCHEMA = """
CREATE TABLE IF NOT EXISTS games(
  game_id TEXT PRIMARY KEY,
  slug TEXT,
  title TEXT,
  description TEXT,
  username TEXT,
  owner_id TEXT,
  thumbnail TEXT,
  created_at INTEGER,
  first_published INTEGER,
  last_published INTEGER,
  is_remix INTEGER,
  base_game_id TEXT,
  review_status TEXT,
  has_leaderboard INTEGER,
  plays INTEGER,
  shares INTEGER,
  remix_count INTEGER,
  likes INTEGER,
  comments INTEGER,
  data_ts INTEGER,
  in_sitemap INTEGER DEFAULT 0,
  sitemap_lastmod TEXT,
  tracked INTEGER DEFAULT 0,
  is_mine INTEGER DEFAULT 0,
  first_seen INTEGER,
  last_fetch INTEGER,
  fetch_errors INTEGER DEFAULT 0,
  gone INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ix_games_user ON games(username);
CREATE INDEX IF NOT EXISTS ix_games_plays ON games(plays);
CREATE INDEX IF NOT EXISTS ix_games_fetch ON games(last_fetch);

CREATE TABLE IF NOT EXISTS game_snapshots(
  game_id TEXT, ts INTEGER, plays INTEGER, shares INTEGER, remix_count INTEGER, likes INTEGER,
  PRIMARY KEY(game_id, ts)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS creators(
  username TEXT PRIMARY KEY,
  owner_id TEXT,
  avatar TEXT,
  total_plays INTEGER,
  followers INTEGER,
  followees INTEGER,
  friends INTEGER,
  data_ts INTEGER,
  snap_ts INTEGER,
  first_seen INTEGER
);
CREATE INDEX IF NOT EXISTS ix_creators_plays ON creators(total_plays);

CREATE TABLE IF NOT EXISTS creator_snapshots(
  username TEXT, ts INTEGER, total_plays INTEGER, followers INTEGER,
  PRIMARY KEY(username, ts)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS chart_snapshots(
  ts INTEGER, category TEXT, rank INTEGER, game_id TEXT, plays INTEGER,
  PRIMARY KEY(category, ts, rank)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS ix_chart_game ON chart_snapshots(game_id, ts);

CREATE TABLE IF NOT EXISTS platform_snapshots(
  ts INTEGER PRIMARY KEY, games INTEGER, creators INTEGER, total_plays INTEGER
);

CREATE TABLE IF NOT EXISTS runs(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started INTEGER, finished INTEGER, kind TEXT,
  ok INTEGER DEFAULT 0, failed INTEGER DEFAULT 0, new_games INTEGER DEFAULT 0,
  note TEXT
);

CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT);
"""


def connect(readonly=False):
    os.makedirs(DATA_DIR, exist_ok=True)
    con = sqlite3.connect(DB_PATH, timeout=30, check_same_thread=False)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA journal_mode=WAL")
    con.execute("PRAGMA synchronous=NORMAL")
    con.execute("PRAGMA busy_timeout=30000")
    if not readonly:
        con.executescript(SCHEMA)
        if "extra" not in {r[1] for r in con.execute("PRAGMA table_info(games)")}:
            con.execute("ALTER TABLE games ADD COLUMN extra TEXT")
        cols = {r[1] for r in con.execute("PRAGMA table_info(creators)")}
        for col in ("bio", "background", "user_id"):
            if col not in cols:
                con.execute(f"ALTER TABLE creators ADD COLUMN {col} TEXT")
        con.commit()
    return con


def get_meta(con, key, default=None):
    row = con.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
    return row["value"] if row else default


def set_meta(con, key, value):
    con.execute("INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                (key, str(value)))


def now():
    return int(time.time())
