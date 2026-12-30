-- FAA TFR snapshots & observed history
CREATE TABLE IF NOT EXISTS tfrs (
  notam_id TEXT PRIMARY KEY,
  state TEXT,
  facility TEXT,
  type TEXT,
  description TEXT,
  mod_date TEXT,
  mod_abs_time TEXT,
  starts_utc TEXT,
  ends_utc TEXT,
  location TEXT,
  areas_json TEXT,
  raw_text TEXT,
  faa_url TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expired_at TEXT,
  status TEXT NOT NULL,
  content_hash TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tfrs_status ON tfrs(status);
CREATE INDEX IF NOT EXISTS idx_tfrs_state ON tfrs(state);
CREATE INDEX IF NOT EXISTS idx_tfrs_type ON tfrs(type);
CREATE INDEX IF NOT EXISTS idx_tfrs_first_seen ON tfrs(first_seen_at);

CREATE TABLE IF NOT EXISTS tfr_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  notam_id TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  mod_date TEXT,
  content_hash TEXT NOT NULL,
  snapshot_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tfr_versions_notam ON tfr_versions(notam_id);

CREATE TABLE IF NOT EXISTS tfr_refresh_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fetched_at TEXT NOT NULL,
  ok INTEGER NOT NULL,
  active_count INTEGER,
  new_count INTEGER,
  changed_count INTEGER,
  expired_count INTEGER,
  error TEXT
);

CREATE INDEX IF NOT EXISTS idx_tfr_refresh_ok ON tfr_refresh_log(ok, fetched_at);
