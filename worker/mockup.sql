-- Free-mockup uploads (/mockup/, 2026-12-11). Files live in the private R2 bucket hk-mockups under sub/<id>/.
-- Apply: npx wrangler d1 execute hk-forms --remote --file worker/mockup.sql
CREATE TABLE IF NOT EXISTS mockup_submissions (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  ip TEXT,
  ig_id TEXT,                              -- from the signed link (Instagram-scoped id); null without one
  username TEXT,                           -- from the link, else the handle they typed
  src TEXT,                                -- 'comment' | 'dm' | null (no link)
  reel TEXT,
  vibe TEXT, email TEXT, reel_links TEXT,
  files TEXT NOT NULL DEFAULT '[]',        -- [{n, key, kind, name, type, bytes}]
  status TEXT NOT NULL DEFAULT 'open',     -- open | sent
  emailed INTEGER NOT NULL DEFAULT 0,
  email_attempts INTEGER NOT NULL DEFAULT 0,
  sent_at TEXT,
  unpressed INTEGER NOT NULL DEFAULT 0,    -- finished by the daily sweep, not by them
  next_n INTEGER NOT NULL DEFAULT 0,       -- upload slots: reserved before the bytes arrive, released on failure
  photos INTEGER NOT NULL DEFAULT 0,
  videos INTEGER NOT NULL DEFAULT 0,
  resumes INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS mockup_ip_created ON mockup_submissions (ip, created_at);
CREATE INDEX IF NOT EXISTS mockup_status_created ON mockup_submissions (status, created_at);
-- Video uploads over 95 MB go to R2 in 50 MB parts; one row per upload in progress.
CREATE TABLE IF NOT EXISTS mockup_uploads (
  upload_id TEXT PRIMARY KEY,
  sid TEXT NOT NULL,
  key TEXT NOT NULL,
  n INTEGER NOT NULL,
  name TEXT NOT NULL,
  size INTEGER NOT NULL
);
