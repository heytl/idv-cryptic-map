CREATE TABLE IF NOT EXISTS changelogs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  version TEXT NOT NULL,
  tag TEXT NOT NULL DEFAULT 'release'
    CHECK (tag IN ('release', 'map', 'fix', 'notice')),
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'published')),
  notify_popup INTEGER NOT NULL DEFAULT 1
    CHECK (notify_popup IN (0, 1)),
  published_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS changelogs_pub_order
  ON changelogs(status, published_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS feedback_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category TEXT NOT NULL
    CHECK (category IN ('map_error', 'entrance_error', 'bug', 'suggestion', 'other')),
  content TEXT NOT NULL,
  contact TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'in_progress', 'resolved', 'ignored')),
  admin_note TEXT NOT NULL DEFAULT '',
  game_map_id TEXT,
  layout_id INTEGER,
  mode TEXT,
  page_type TEXT NOT NULL DEFAULT 'unknown',
  context_json TEXT NOT NULL DEFAULT '{}',
  client_meta_json TEXT NOT NULL DEFAULT '{}',
  content_hash TEXT NOT NULL DEFAULT '',
  client_token_hash TEXT NOT NULL DEFAULT '',
  ip_hash TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  handled_at TEXT
);

CREATE INDEX IF NOT EXISTS feedback_status_created
  ON feedback_items(status, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS feedback_category_created
  ON feedback_items(category, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS feedback_map_created
  ON feedback_items(game_map_id, created_at DESC)
  WHERE game_map_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS feedback_dedupe_lookup
  ON feedback_items(content_hash, created_at DESC);

CREATE INDEX IF NOT EXISTS feedback_token_lookup
  ON feedback_items(client_token_hash, created_at DESC);

CREATE INDEX IF NOT EXISTS feedback_ip_lookup
  ON feedback_items(ip_hash, created_at DESC);
