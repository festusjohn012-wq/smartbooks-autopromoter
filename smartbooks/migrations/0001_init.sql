-- SmartBooks AutoPromoter - initial schema
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS books (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  title            TEXT NOT NULL,
  description      TEXT NOT NULL,
  audience         TEXT,
  category         TEXT,
  amazon_url       TEXT NOT NULL,
  cover_key        TEXT,
  cover_type       TEXT,
  status           TEXT NOT NULL DEFAULT 'active',   -- active | paused
  last_promoted_at INTEGER,
  promote_count    INTEGER NOT NULL DEFAULT 0,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_books_user ON books(user_id, status);

CREATE TABLE IF NOT EXISTS settings (
  user_id             TEXT PRIMARY KEY,
  auto_promote        INTEGER NOT NULL DEFAULT 0,
  interval_hours      INTEGER NOT NULL DEFAULT 24,
  posting_hours       TEXT NOT NULL DEFAULT '9,13,18',
  posting_days        TEXT NOT NULL DEFAULT '1,2,3,4,5,6,0',
  timezone_offset     INTEGER NOT NULL DEFAULT 0,     -- minutes east of UTC
  ai_model            TEXT NOT NULL DEFAULT '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  fb_page_id          TEXT,
  fb_page_name        TEXT,
  fb_token            TEXT,                            -- server-side only, never sent to the browser
  fb_user_token       TEXT,
  fb_needs_reconnect  INTEGER NOT NULL DEFAULT 0,
  fb_connected_at     INTEGER,
  updated_at          INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS posts (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  book_id       TEXT,
  book_title    TEXT NOT NULL,
  caption       TEXT NOT NULL DEFAULT '',
  angle         TEXT,
  scheduled_for INTEGER NOT NULL,
  status        TEXT NOT NULL,   -- scheduled | publishing | published | failed | cancelled
  fb_post_id    TEXT,
  error         TEXT,
  published_at  INTEGER,
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_posts_user_time ON posts(user_id, scheduled_for);
CREATE INDEX IF NOT EXISTS idx_posts_status ON posts(status, scheduled_for);
