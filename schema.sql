-- FXDM D1 / SQLite Schema (All queries strictly parameterized)
CREATE TABLE IF NOT EXISTS ig_accounts (
  ig_business_id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  name TEXT DEFAULT '',
  followers_count INTEGER DEFAULT 0,
  media_count INTEGER DEFAULT 0,
  encrypted_token TEXT NOT NULL,
  token_iv TEXT NOT NULL,
  token_tag TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS autodm_rules (
  id TEXT PRIMARY KEY,
  ig_business_id TEXT NOT NULL,
  reel_id TEXT NOT NULL DEFAULT 'all',
  trigger_keyword TEXT NOT NULL,
  follow_gate_mode TEXT NOT NULL DEFAULT 'followers_only',
  follow_check_prompt TEXT NOT NULL DEFAULT '',
  primary_message TEXT NOT NULL,
  variation_message TEXT NOT NULL DEFAULT '',
  resource_type TEXT NOT NULL DEFAULT 'link',
  resource_label TEXT NOT NULL DEFAULT '',
  resource_url TEXT NOT NULL DEFAULT '',
  attachment_name TEXT NOT NULL DEFAULT '',
  human_typing_delay_sec INTEGER NOT NULL DEFAULT 8,
  anti_spam_rotation INTEGER NOT NULL DEFAULT 1,
  story_mention_trigger INTEGER NOT NULL DEFAULT 0,
  comment_auto_reply INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS dm_dispatch_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ig_business_id TEXT NOT NULL,
  comment_id TEXT NOT NULL,
  commenter_username TEXT NOT NULL,
  matched_keyword TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
