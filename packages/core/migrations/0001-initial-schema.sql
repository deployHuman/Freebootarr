-- Freebootarr production baseline. One transaction, application id and SHA-256
-- ledger are owned by the migration runner. All persisted instants use Unix
-- milliseconds. Virtual columns are read projections, not a second stored clock.
-- Filesystem identity uses integer nanoseconds to retain fractional milliseconds.

CREATE TABLE subjects (
  id INTEGER PRIMARY KEY,
  catalog_key TEXT NOT NULL UNIQUE,
  media_type TEXT AS (substr(catalog_key, 1, instr(catalog_key, ':') - 1))
    CHECK (media_type IN ('music','movie','tv')),
  subject_kind TEXT AS (substr(catalog_key, length(media_type) + 2,
    instr(substr(catalog_key, length(media_type) + 2), ':') - 1))
    CHECK (length(subject_kind) > 0),
  subject_id TEXT AS (substr(catalog_key, length(media_type) + length(subject_kind) + 3))
    CHECK (length(subject_id) > 0),
  CHECK (catalog_key = media_type || ':' || subject_kind || ':' || subject_id),
  CHECK (media_type <> 'tv' OR subject_kind = 'series')
) STRICT;

CREATE TABLE metadata_write_kinds (code TEXT PRIMARY KEY) STRICT, WITHOUT ROWID;
INSERT INTO metadata_write_kinds(code) VALUES
  ('nfo'),
  ('poster'),
  ('backdrop'),
  ('cover'),
  ('json'),
  ('logo'),
  ('banner'),
  ('landscape'),
  ('clearart'),
  ('discart'),
  ('season-poster'),
  ('actor');

CREATE TABLE download_states (code TEXT PRIMARY KEY) STRICT, WITHOUT ROWID;
INSERT INTO download_states(code) VALUES
  ('sent'),
  ('queued'),
  ('downloading'),
  ('stalled'),
  ('paused'),
  ('finished'),
  ('failed'),
  ('vanished'),
  ('cleaned');

CREATE TABLE decision_gates (code TEXT PRIMARY KEY) STRICT, WITHOUT ROWID;
INSERT INTO decision_gates(code) VALUES
  ('already_owned'),
  ('release_type'),
  ('date_precision'),
  ('name_plausibility'),
  ('identity'),
  ('genre_relevance'),
  ('blocked_subject'),
  ('no_tags'),
  ('source_cap'),
  ('superseded'),
  ('not_wanted'),
  ('not_available'),
  ('quality_not_allowed'),
  ('quality_unknown'),
  ('release_rejected'),
  ('protocol_not_allowed'),
  ('indexer_blocked'),
  ('indexer_tag_not_allowed'),
  ('size_below_min'),
  ('size_above_max'),
  ('seeders_below_min'),
  ('language_not_allowed'),
  ('hardcoded_subs'),
  ('delay_not_elapsed'),
  ('blocklisted'),
  ('already_imported'),
  ('better_release_queued'),
  ('upgrade_denied'),
  ('revision_not_better'),
  ('format_score_below_min'),
  ('format_score_improvement_too_small'),
  ('format_cutoff_met'),
  ('cutoff_met'),
  ('no_free_space');

CREATE TABLE settings (
  key         TEXT PRIMARY KEY CHECK (length(key) > 0),
  value_json  TEXT NOT NULL CHECK (json_valid(value_json)),
  note        TEXT,
  updated_at_ms  INTEGER NOT NULL,
  updated_by  TEXT NOT NULL CHECK (length(updated_by) > 0),
  updated_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', updated_at_ms / 1000.0, 'unixepoch')),
  CHECK (updated_at_ms IS NULL OR updated_at_ms BETWEEN -62167219200000 AND 253402300799999)
) STRICT, WITHOUT ROWID;

CREATE TABLE events (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  at_ms            INTEGER NOT NULL,
  type          TEXT NOT NULL CHECK (length(type) > 0),
  actor         TEXT NOT NULL CHECK (length(actor) > 0),
  media_type    TEXT CHECK (media_type IS NULL OR media_type IN ('music','movie','tv')),
  subject_kind  TEXT,
  subject_id    TEXT,
  run_id        TEXT,
  payload_json  TEXT NOT NULL DEFAULT '{}'
                CHECK (json_valid(payload_json) AND json_type(payload_json) = 'object'),
  at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', at_ms / 1000.0, 'unixepoch')),
  catalog_key TEXT AS (catalog_key_of(media_type, subject_kind, subject_id)) STORED REFERENCES subjects(catalog_key),
  CHECK (at_ms IS NULL OR at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK ((subject_kind IS NULL) = (subject_id IS NULL))
) STRICT;

CREATE TABLE decisions (
  id              INTEGER PRIMARY KEY,
  at_ms              INTEGER    NOT NULL,
  media_type      TEXT    NOT NULL CHECK (media_type IN ('music','movie','tv')),
  subject_kind    TEXT    NOT NULL CHECK (length(subject_kind) > 0),
  subject_id      TEXT    NOT NULL CHECK (length(subject_id) > 0),
  subject_name    TEXT    NOT NULL DEFAULT '',
  action          TEXT    NOT NULL CHECK (action IN ('search','grab','request','monitor','ignore','import')),
  outcome         TEXT    NOT NULL CHECK (outcome IN ('published','below_floor','approved','deferred','rejected')),
  gate            TEXT    REFERENCES decision_gates(code),
  reasons_json    TEXT    CHECK (reasons_json IS NULL OR (json_valid(reasons_json) AND json_type(reasons_json) = 'array')),
  components_json TEXT    CHECK (components_json IS NULL OR (json_valid(components_json) AND json_type(components_json) = 'object')),
  score           REAL,
  reason          TEXT,
  run_id          TEXT,
  quality_json TEXT
  CHECK (quality_json IS NULL OR (json_valid(quality_json) AND json_type(quality_json) = 'object')),
  release_indexer_id TEXT,
  release_guid TEXT,
  release_info_hash TEXT,
  release_size_bytes INTEGER
  CHECK (release_size_bytes IS NULL OR release_size_bytes >= 0),
  release_identity TEXT
  CHECK (release_identity IS NULL OR length(release_identity) > 0),
  at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', at_ms / 1000.0, 'unixepoch')),
  catalog_key TEXT AS (catalog_key_of(media_type, subject_kind, subject_id)) STORED REFERENCES subjects(catalog_key),
  CHECK ((outcome IN ('deferred','rejected')) = (gate IS NOT NULL)),
  CHECK ((components_json IS NULL) = (score IS NULL)),
  CHECK (at_ms IS NULL OR at_ms BETWEEN -62167219200000 AND 253402300799999)
) STRICT;

CREATE TABLE logs (
  id           INTEGER PRIMARY KEY,
  at_ms           INTEGER    NOT NULL,
  level        TEXT    NOT NULL CHECK (level IN ('trace','debug','info','warn','error','fatal')),
  module       TEXT    NOT NULL CHECK (length(module) > 0),
  method       TEXT,
  file         TEXT,
  line         INTEGER CHECK (line IS NULL OR line > 0),
  message      TEXT    NOT NULL,
  context_json TEXT    CHECK (context_json IS NULL OR (json_valid(context_json) AND json_type(context_json) = 'object')),
  error_json   TEXT    CHECK (error_json IS NULL OR (json_valid(error_json) AND json_type(error_json) = 'object')),
  run_id       TEXT,
  media_type   TEXT    CHECK (media_type IS NULL OR media_type IN ('music','movie','tv')),
  subject_kind TEXT,
  subject_id   TEXT,
  at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', at_ms / 1000.0, 'unixepoch')),
  catalog_key TEXT AS (catalog_key_of(media_type, subject_kind, subject_id)) STORED REFERENCES subjects(catalog_key),
  CHECK (at_ms IS NULL OR at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK ((subject_kind IS NULL) = (subject_id IS NULL))
) STRICT;

CREATE TABLE api_tokens (
  id           TEXT NOT NULL PRIMARY KEY,
  name         TEXT NOT NULL CHECK (length(trim(name)) > 0),
  prefix       TEXT NOT NULL UNIQUE CHECK (length(prefix) > 0),
  hash         TEXT NOT NULL CHECK (length(hash) = 64),
  scopes_json  TEXT NOT NULL CHECK (json_valid(scopes_json) AND json_type(scopes_json) = 'array'),
  created_at_ms   INTEGER NOT NULL,
  expires_at_ms   INTEGER,
  revoked_at_ms   INTEGER,
  last_used_at_ms INTEGER,
  created_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', created_at_ms / 1000.0, 'unixepoch')),
  expires_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', expires_at_ms / 1000.0, 'unixepoch')),
  revoked_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', revoked_at_ms / 1000.0, 'unixepoch')),
  last_used_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', last_used_at_ms / 1000.0, 'unixepoch')),
  CHECK (created_at_ms IS NULL OR created_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (expires_at_ms IS NULL OR expires_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (revoked_at_ms IS NULL OR revoked_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (last_used_at_ms IS NULL OR last_used_at_ms BETWEEN -62167219200000 AND 253402300799999)
) STRICT;

CREATE TABLE grabs (
  id             TEXT    NOT NULL PRIMARY KEY CHECK (length(id) > 0),
  release_id     TEXT    NOT NULL CHECK (length(release_id) > 0),
  -- Human release name, so queue and history rows don't show only the opaque
  -- release reference; NULL until a decision or caller supplies one.
  title          TEXT,
  -- Empty string, not NULL: the manager writes '' when no send was attempted,
  -- and the store maps the record back exactly.
  intent_id      TEXT    NOT NULL DEFAULT '' CHECK (intent_id = '' OR length(intent_id) > 0),
  client_id      TEXT    NOT NULL DEFAULT '' CHECK (client_id = '' OR length(client_id) > 0),
  client_item_id TEXT    CHECK (client_item_id IS NULL OR length(client_item_id) > 0),
  state          TEXT    NOT NULL REFERENCES download_states(code),
  attempts       INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_seen_at_ms   INTEGER NOT NULL CHECK (last_seen_at_ms >= 0),
  created_at_ms     INTEGER NOT NULL CHECK (created_at_ms >= 0),
  end_reason     TEXT    CHECK (end_reason IS NULL OR length(end_reason) > 0),
  updated_at_ms     INTEGER NOT NULL CHECK (updated_at_ms >= 0),
  decision_id INTEGER REFERENCES decisions(id),
  last_seen_at INTEGER AS (last_seen_at_ms),
  created_at INTEGER AS (created_at_ms),
  updated_at INTEGER AS (updated_at_ms),
  CHECK (updated_at_ms >= created_at_ms)
) STRICT;

CREATE TABLE send_intents (
  id          TEXT    NOT NULL PRIMARY KEY CHECK (length(id) > 0),
  client_id   TEXT    NOT NULL CHECK (length(client_id) > 0),
  release_id  TEXT    NOT NULL CHECK (length(release_id) > 0),
  link TEXT NOT NULL CHECK (substr(link, 1, 15) = 'freebootarr:v2:'),
  category    TEXT,
  marker      TEXT    NOT NULL CHECK (length(marker) > 0),
  expected_id TEXT    CHECK (expected_id IS NULL OR length(expected_id) > 0),
  state       TEXT    NOT NULL CHECK (state IN ('pending','resolved','abandoned')),
  created_at_ms  INTEGER NOT NULL CHECK (created_at_ms >= 0),
  resolved_at_ms INTEGER CHECK (resolved_at_ms IS NULL OR resolved_at_ms >= 0),
  grab_id TEXT REFERENCES grabs(id),
  created_at INTEGER AS (created_at_ms),
  resolved_at INTEGER AS (resolved_at_ms),
  -- A pending intent has no resolution time; a settled one must have one.
  CHECK ((state = 'pending') = (resolved_at_ms IS NULL)),
  CHECK (resolved_at_ms >= created_at_ms)
) STRICT;

CREATE TABLE grab_attempts (
  id          INTEGER PRIMARY KEY,
  grab_id     TEXT    NOT NULL REFERENCES grabs(id),
  -- Ordinal within the grab, so the log reads in order even when two rows
  -- share a timestamp.
  attempt_no  INTEGER NOT NULL CHECK (attempt_no >= 1),
  from_state  TEXT    REFERENCES download_states(code),
  outcome     TEXT    NOT NULL REFERENCES download_states(code),
  client_id   TEXT    NOT NULL DEFAULT '',
  -- The stable token in front of the free text: `send-refused:auth` becomes
  -- code `send-refused` and reason `auth`. The vocabulary itself belongs to
  -- machine.ts / manager.ts, not to this immutable file, so only the shape is
  -- checked here.
  reason_code TEXT    CHECK (reason_code IS NULL OR (
                 reason_code NOT GLOB '*[^a-z0-9-]*'
                 AND substr(reason_code, 1, 1) BETWEEN 'a' AND 'z'
               )),
  reason      TEXT    CHECK (reason IS NULL OR length(reason) > 0),
  at_ms          INTEGER NOT NULL CHECK (at_ms >= 0),
  at INTEGER AS (at_ms),
  UNIQUE (grab_id, attempt_no)
) STRICT;

CREATE TABLE imports (
  id           TEXT    NOT NULL PRIMARY KEY CHECK (length(id) > 0),
  grab_id      TEXT    REFERENCES grabs(id),
  source       TEXT    NOT NULL DEFAULT 'grab' CHECK (source IN ('grab','manual')),
  decision_id  INTEGER REFERENCES decisions(id),
  state        TEXT    NOT NULL CHECK (state IN (
                 'placing','placed','committed','failed','refused'
               )),
  target_root  TEXT    NOT NULL CHECK (length(target_root) > 0),
  planned_json TEXT    NOT NULL CHECK (json_valid(planned_json) AND json_type(planned_json) = 'object'),
  result_json  TEXT    CHECK (result_json IS NULL OR (
                 json_valid(result_json) AND json_type(result_json) = 'object'
               )),
  reason       TEXT    CHECK (reason IS NULL OR length(reason) > 0),
  reason_code  TEXT    CHECK (reason_code IS NULL OR (
                 reason_code NOT GLOB '*[^a-z0-9-]*'
                 AND substr(reason_code, 1, 1) BETWEEN 'a' AND 'z'
               )),
  created_at_ms   INTEGER NOT NULL CHECK (created_at_ms >= 0),
  updated_at_ms   INTEGER NOT NULL CHECK (updated_at_ms >= 0),
  created_at INTEGER AS (created_at_ms),
  updated_at INTEGER AS (updated_at_ms),
  -- A grab row without its grab is a claim with no owner.
  CHECK (source <> 'grab' OR grab_id IS NOT NULL),
  CHECK (state <> 'failed' OR reason IS NOT NULL),
  CHECK (state NOT IN ('placed','committed','refused') OR result_json IS NOT NULL),
  CHECK (updated_at_ms >= created_at_ms)
) STRICT;

CREATE TABLE import_files (
  import_id   TEXT    NOT NULL REFERENCES imports(id),
  source_path TEXT    NOT NULL CHECK (length(source_path) > 0),
  target_path TEXT    NOT NULL CHECK (length(target_path) > 0),
  size_bytes  INTEGER CHECK (size_bytes IS NULL OR size_bytes >= 0),
  placed_as   TEXT    CHECK (placed_as IS NULL OR placed_as IN ('link','copy','move')),
  state       TEXT    NOT NULL CHECK (state IN ('planned','placed','refused','failed')),
  error       TEXT    CHECK (error IS NULL OR length(error) > 0),
  PRIMARY KEY (import_id, target_path),
  CHECK (state <> 'placed' OR (placed_as IS NOT NULL AND size_bytes IS NOT NULL)),
  CHECK (state <> 'refused' OR error IS NOT NULL)
) STRICT;

CREATE TABLE indexer_caps (
  cache_key     TEXT    PRIMARY KEY CHECK (length(cache_key) BETWEEN 1 AND 2048),
  indexer_id    TEXT    NOT NULL CHECK (length(indexer_id) BETWEEN 1 AND 64),
  endpoint      TEXT    NOT NULL CHECK (length(endpoint) BETWEEN 1 AND 2048),
  document_json TEXT    NOT NULL
                CHECK (json_valid(document_json) AND json_type(document_json) = 'object'),
  fetched_at_ms    INTEGER NOT NULL CHECK (fetched_at_ms >= 0),
  last_error    TEXT    CHECK (last_error IS NULL OR length(last_error) > 0),
  fetched_at INTEGER AS (fetched_at_ms)
) STRICT;

CREATE TABLE notification_cursor (
  singleton             INTEGER PRIMARY KEY CHECK (singleton = 1),
  last_event_id         INTEGER NOT NULL DEFAULT 0 CHECK (last_event_id >= 0),
  updated_at_ms            INTEGER NOT NULL DEFAULT 0 CHECK (updated_at_ms >= 0),
  delivered_count       INTEGER NOT NULL DEFAULT 0 CHECK (delivered_count >= 0),
  failed_count          INTEGER NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  last_failure_event_id INTEGER
                        CHECK (last_failure_event_id IS NULL OR last_failure_event_id >= 1),
  last_failure_at_ms       INTEGER
                        CHECK (last_failure_at_ms IS NULL OR last_failure_at_ms >= 0),
  last_failure_reason   TEXT
                        CHECK (last_failure_reason IS NULL
                               OR length(last_failure_reason) BETWEEN 1 AND 2000),
  updated_at INTEGER AS (updated_at_ms),
  last_failure_at INTEGER AS (last_failure_at_ms),
  CHECK (
    (last_failure_event_id IS NULL AND last_failure_at_ms IS NULL AND last_failure_reason IS NULL)
    OR
    (last_failure_event_id IS NOT NULL AND last_failure_at_ms IS NOT NULL
     AND last_failure_reason IS NOT NULL)
  )
) STRICT;

CREATE TABLE provider_blocks (
  provider_id   TEXT PRIMARY KEY,
  blocked_until_ms INTEGER NOT NULL,
  reason        TEXT NOT NULL CHECK (reason IN ('throttled', 'degraded', 'blocked')),
  status        INTEGER,
  observed_at_ms   INTEGER NOT NULL,
  -- The header's own value in milliseconds, when it sent one. Null means the
  -- wait is ours, which is exactly what `reason` distinguishes.
  retry_after_ms INTEGER,
  blocked_until INTEGER AS (blocked_until_ms),
  observed_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', observed_at_ms / 1000.0, 'unixepoch')),
  CHECK (observed_at_ms IS NULL OR observed_at_ms BETWEEN -62167219200000 AND 253402300799999)
) STRICT, WITHOUT ROWID;

CREATE TABLE storage_devices (
  id              TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  name            TEXT,              -- TRUENAS, DiskStation, truenas.local
  vendor          TEXT,              -- iXsystems, Synology
  product         TEXT,              -- TrueNAS SCALE, DSM
  model           TEXT,              -- only from an authenticated vendor API
  server_guid     TEXT,              -- SMB2 ServerGuid: identity, not trust
  host            TEXT NOT NULL,     -- last address
  addresses_json  TEXT NOT NULL DEFAULT '[]'
                  CHECK (json_valid(addresses_json) AND json_type(addresses_json) = 'array'),
  protocols_json  TEXT NOT NULL DEFAULT '[]'
                  CHECK (json_valid(protocols_json) AND json_type(protocols_json) = 'array'),
  shares_json     TEXT NOT NULL DEFAULT '[]'
                  CHECK (json_valid(shares_json) AND json_type(shares_json) = 'array'),
  evidence_json   TEXT NOT NULL DEFAULT '[]'
                  CHECK (json_valid(evidence_json) AND json_type(evidence_json) = 'array'),
  mount_json      TEXT
                  CHECK (mount_json IS NULL OR (json_valid(mount_json) AND json_type(mount_json) = 'object')),
  confidence      TEXT NOT NULL CHECK (confidence IN ('confirmed','possible')),
  discovered_at_ms   INTEGER NOT NULL,
  last_seen_at_ms    INTEGER NOT NULL,
  archived_at_ms     INTEGER,
  discovered_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', discovered_at_ms / 1000.0, 'unixepoch')),
  last_seen_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', last_seen_at_ms / 1000.0, 'unixepoch')),
  archived_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', archived_at_ms / 1000.0, 'unixepoch')),
  CHECK (discovered_at_ms IS NULL OR discovered_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (last_seen_at_ms IS NULL OR last_seen_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (archived_at_ms IS NULL OR archived_at_ms BETWEEN -62167219200000 AND 253402300799999)
) STRICT;

CREATE TABLE library_scans (
  id              TEXT    PRIMARY KEY CHECK (length(id) > 0),
  state           TEXT    NOT NULL CHECK (state IN ('running','done','failed','cancelled')),
  started_at_ms      INTEGER    NOT NULL,
  finished_at_ms     INTEGER,
  roots_json      TEXT    NOT NULL CHECK (json_valid(roots_json) AND json_type(roots_json) = 'array'),
  media_types_json TEXT   NOT NULL CHECK (json_valid(media_types_json) AND json_type(media_types_json) = 'array'),
  fingerprint     INTEGER NOT NULL DEFAULT 0 CHECK (fingerprint IN (0,1)),
  warnings_json   TEXT    NOT NULL DEFAULT '[]'
                  CHECK (json_valid(warnings_json) AND json_type(warnings_json) = 'array'),
  reason          TEXT    CHECK (reason IS NULL OR length(reason) > 0),
  started_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', started_at_ms / 1000.0, 'unixepoch')),
  finished_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', finished_at_ms / 1000.0, 'unixepoch')),
  -- A terminal row must say when it ended; a running row must not pretend it did.
  CHECK ((state = 'running') = (finished_at_ms IS NULL)),
  CHECK (state <> 'failed' OR reason IS NOT NULL),
  CHECK (started_at_ms IS NULL OR started_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (finished_at_ms IS NULL OR finished_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (finished_at_ms >= started_at_ms)
) STRICT;

CREATE TABLE library_scan_items (
  id                  INTEGER PRIMARY KEY,
  scan_id             TEXT    NOT NULL REFERENCES library_scans(id) ON DELETE CASCADE,
  path                TEXT    NOT NULL CHECK (length(path) > 0),
  media_type          TEXT    NOT NULL CHECK (media_type IN ('music','movie','tv')),
  size_bytes          INTEGER NOT NULL CHECK (size_bytes >= 0),
  dev                 INTEGER NOT NULL,
  ino                 INTEGER NOT NULL,
  mtime_ns INTEGER    NOT NULL,
  rung                INTEGER CHECK (rung BETWEEN 1 AND 5),
  confidence          TEXT    NOT NULL CHECK (confidence IN ('confirmed','possible','unmatched')),
  subject_kind        TEXT    CHECK (subject_kind IS NULL OR length(subject_kind) > 0),
  subject_id          TEXT    CHECK (subject_id IS NULL OR length(subject_id) > 0),
  subject_name        TEXT    CHECK (subject_name IS NULL OR length(subject_name) > 0),
  action              TEXT    NOT NULL CHECK (action IN ('adopt','none')),
  reason              TEXT    NOT NULL CHECK (length(reason) > 0),
  facts_json          TEXT    NOT NULL CHECK (json_valid(facts_json) AND json_type(facts_json) = 'object'),
  mtime_ms REAL AS (mtime_ns / 1000000 + (mtime_ns % 1000000) / 1000000.0),
  catalog_key TEXT AS (catalog_key_of(media_type, subject_kind, subject_id)) STORED REFERENCES subjects(catalog_key),
  -- A matched subject is three facts or none; a half-filled match is a bug.
  CHECK ((subject_kind IS NULL) = (subject_id IS NULL)),
  CHECK ((subject_kind IS NULL) = (subject_name IS NULL)),
  CHECK (confidence = 'unmatched' OR subject_id IS NOT NULL),
  CHECK (confidence <> 'unmatched' OR action = 'none'),
  UNIQUE (scan_id, path)
) STRICT;

CREATE TABLE library_entries (
  id            INTEGER PRIMARY KEY CHECK (id BETWEEN 1 AND 1000000000),
  recorded_at_ms   INTEGER    NOT NULL,
  decided_at_ms    INTEGER,
  decision_id   INTEGER REFERENCES decisions(id),
  origin        TEXT    NOT NULL DEFAULT 'import'
                CHECK (origin IN ('import','adopted','organised')),
  media_type    TEXT    NOT NULL CHECK (media_type IN ('music','movie','tv')),
  subject_kind  TEXT    NOT NULL CHECK (length(subject_kind) > 0),
  subject_id    TEXT    NOT NULL CHECK (length(subject_id) > 0),
  subject_name  TEXT    NOT NULL DEFAULT '',
  path          TEXT    NOT NULL CHECK (length(path) > 0),
  size_bytes    INTEGER NOT NULL CHECK (size_bytes >= 0),
  placed_how    TEXT    NOT NULL CHECK (placed_how IN ('link','copy','move','adopted')),
  quality_json  TEXT    CHECK (quality_json IS NULL OR
                               (json_valid(quality_json) AND json_type(quality_json) = 'object')),
  components_json TEXT  CHECK (components_json IS NULL OR
                               (json_valid(components_json) AND json_type(components_json) = 'object')),
  revision_json TEXT    CHECK (revision_json IS NULL OR
                               (json_valid(revision_json) AND json_type(revision_json) = 'object')),
  updated_at_ms    INTEGER,
  recorded_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', recorded_at_ms / 1000.0, 'unixepoch')),
  decided_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', decided_at_ms / 1000.0, 'unixepoch')),
  updated_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', updated_at_ms / 1000.0, 'unixepoch')),
  catalog_key TEXT AS (catalog_key_of(media_type, subject_kind, subject_id)) STORED REFERENCES subjects(catalog_key),
  UNIQUE (decision_id, path),
  -- An import is the decision's evidence; an adoption is not.
  CHECK (origin <> 'import' OR (decision_id IS NOT NULL AND decided_at_ms IS NOT NULL)),
  CHECK (origin <> 'adopted' OR (decision_id IS NULL AND placed_how = 'adopted')),
  CHECK (origin <> 'organised' OR placed_how IN ('link','copy','move')),
  CHECK (recorded_at_ms IS NULL OR recorded_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (decided_at_ms IS NULL OR decided_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (updated_at_ms IS NULL OR updated_at_ms BETWEEN -62167219200000 AND 253402300799999)
) STRICT;

CREATE TABLE library_fingerprints (
  dev              INTEGER NOT NULL,
  ino              INTEGER NOT NULL,
  size_bytes       INTEGER NOT NULL CHECK (size_bytes >= 0),
  mtime_ns INTEGER    NOT NULL,
  duration_seconds REAL    NOT NULL CHECK (duration_seconds >= 0),
  fingerprint      TEXT    NOT NULL CHECK (length(fingerprint) > 0),
  recording_id     TEXT    CHECK (recording_id IS NULL OR length(recording_id) > 0),
  score            REAL    CHECK (score IS NULL OR (score >= 0 AND score <= 1)),
  fetched_at_ms       INTEGER    NOT NULL,
  fetched_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', fetched_at_ms / 1000.0, 'unixepoch')),
  mtime_ms REAL AS (mtime_ns / 1000000 + (mtime_ns % 1000000) / 1000000.0),
  PRIMARY KEY (dev, ino, size_bytes, mtime_ns),
  CHECK (fetched_at_ms IS NULL OR fetched_at_ms BETWEEN -62167219200000 AND 253402300799999)
) STRICT;

CREATE TABLE library_moves (
  id          INTEGER PRIMARY KEY,
  run_id      TEXT    NOT NULL CHECK (length(run_id) > 0),
  scan_id     TEXT    REFERENCES library_scans(id),
  item_id     INTEGER REFERENCES library_scan_items(id),
  kind        TEXT    NOT NULL CHECK (kind IN ('hold','move')),
  direction   TEXT    NOT NULL CHECK (direction IN ('organise','undo')),
  reverses_id INTEGER REFERENCES library_moves(id),
  from_path   TEXT    NOT NULL CHECK (length(from_path) > 0),
  to_path     TEXT    NOT NULL CHECK (length(to_path) > 0),
  dev         INTEGER NOT NULL,
  ino         INTEGER NOT NULL,
  size_bytes  INTEGER NOT NULL CHECK (size_bytes >= 0),
  mtime_ns INTEGER    NOT NULL,
  mechanism   TEXT    CHECK (mechanism IS NULL OR mechanism IN ('link','copy')),
  origin_before TEXT  CHECK (origin_before IS NULL OR origin_before IN ('import','adopted','organised')),
  outcome     TEXT    NOT NULL CHECK (outcome IN (
                'planned','moved','held','refused','failed','undone'
              )),
  reason      TEXT,
  at_ms          INTEGER    NOT NULL,
  at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', at_ms / 1000.0, 'unixepoch')),
  mtime_ms REAL AS (mtime_ns / 1000000 + (mtime_ns % 1000000) / 1000000.0),
  CHECK (outcome NOT IN ('refused','failed') OR reason IS NOT NULL),
  CHECK (direction <> 'undo' OR reverses_id IS NOT NULL),
  CHECK (at_ms IS NULL OR at_ms BETWEEN -62167219200000 AND 253402300799999)
) STRICT;

CREATE TABLE subject_metadata (
  catalog_key      TEXT REFERENCES subjects(catalog_key)    PRIMARY KEY CHECK (length(catalog_key) > 0),
  media_type       TEXT    NOT NULL CHECK (media_type IN ('music','movie','tv')),
  subject_kind     TEXT    NOT NULL CHECK (length(subject_kind) > 0),
  subject_id       TEXT    NOT NULL CHECK (length(subject_id) > 0),
  name             TEXT    NOT NULL DEFAULT '',
  sort_name        TEXT,
  year             INTEGER CHECK (year IS NULL OR (year BETWEEN 1800 AND 2200)),
  overview         TEXT,
  provider         TEXT    CHECK (provider IS NULL OR length(provider) > 0),
  provider_id      TEXT    CHECK (provider_id IS NULL OR length(provider_id) > 0),
  poster_ref_json  TEXT    CHECK (poster_ref_json IS NULL OR
                                 (json_valid(poster_ref_json) AND json_type(poster_ref_json) = 'object')),
  backdrop_ref_json TEXT   CHECK (backdrop_ref_json IS NULL OR
                                 (json_valid(backdrop_ref_json) AND json_type(backdrop_ref_json) = 'object')),
  local_nfo_path   TEXT    CHECK (local_nfo_path IS NULL OR length(local_nfo_path) > 0),
  local_art_json   TEXT    NOT NULL DEFAULT '[]'
                   CHECK (json_valid(local_art_json) AND json_type(local_art_json) = 'array'),
  provenance_json  TEXT    NOT NULL DEFAULT '{}'
                   CHECK (json_valid(provenance_json) AND json_type(provenance_json) = 'object'),
  state            TEXT    NOT NULL DEFAULT 'local'
                   CHECK (state IN ('local','online','partial','stale','missing','review')),
  fetched_at_ms       INTEGER,
  updated_at_ms       INTEGER    NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}'
  CHECK (json_valid(details_json) AND json_type(details_json) = 'object'),
  artwork_refs_json TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(artwork_refs_json) AND json_type(artwork_refs_json) = 'array'),
  fetched_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', fetched_at_ms / 1000.0, 'unixepoch')),
  updated_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', updated_at_ms / 1000.0, 'unixepoch')),
  UNIQUE (media_type, subject_kind, subject_id),
  CHECK (fetched_at_ms IS NULL OR fetched_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (updated_at_ms IS NULL OR updated_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (catalog_key = media_type || ':' || subject_kind || ':' || subject_id)
) STRICT;

CREATE TABLE subject_aliases (
  catalog_key TEXT NOT NULL REFERENCES subject_metadata(catalog_key) ON DELETE CASCADE,
  provider    TEXT NOT NULL CHECK (length(provider) > 0),
  provider_id TEXT NOT NULL CHECK (length(provider_id) > 0),
  kind        TEXT NOT NULL CHECK (length(kind) > 0),
  PRIMARY KEY (catalog_key, provider, provider_id, kind),
  -- One provider identity names one catalog title. A provider merge that
  -- silently re-points an id would rewrite history; the unique constraint makes
  -- that a decision instead of an accident.
  UNIQUE (provider, provider_id, kind)
) STRICT, WITHOUT ROWID;

CREATE TABLE subject_policies (
  catalog_key  TEXT REFERENCES subjects(catalog_key)    PRIMARY KEY CHECK (length(catalog_key) > 0),
  media_type   TEXT    NOT NULL CHECK (media_type IN ('music','movie','tv')),
  subject_kind TEXT    NOT NULL CHECK (length(subject_kind) > 0),
  subject_id   TEXT    NOT NULL CHECK (length(subject_id) > 0),
  tracking     TEXT    NOT NULL DEFAULT 'owned'
               CHECK (tracking IN ('never','owned','future','all')),
  favourite    INTEGER NOT NULL DEFAULT 0 CHECK (favourite IN (0,1)),
  priority     INTEGER NOT NULL DEFAULT 0,
  origin       TEXT    NOT NULL DEFAULT 'manual'
               CHECK (origin IN ('manual','import-list','delete','migration')),
  reason       TEXT,
  created_at_ms   INTEGER    NOT NULL,
  updated_at_ms   INTEGER    NOT NULL,
  updated_by   TEXT,
  created_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', created_at_ms / 1000.0, 'unixepoch')),
  updated_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', updated_at_ms / 1000.0, 'unixepoch')),
  UNIQUE (media_type, subject_kind, subject_id),
  CHECK (created_at_ms IS NULL OR created_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (updated_at_ms IS NULL OR updated_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (updated_at_ms >= created_at_ms),
  CHECK (catalog_key = media_type || ':' || subject_kind || ':' || subject_id)
) STRICT;

CREATE TABLE metadata_candidates (
  id          INTEGER PRIMARY KEY,
  catalog_key TEXT REFERENCES subjects(catalog_key)    NOT NULL CHECK (length(catalog_key) > 0),
  media_type  TEXT    NOT NULL CHECK (media_type IN ('music','movie','tv')),
  subject_name TEXT   NOT NULL DEFAULT '',
  provider    TEXT    NOT NULL CHECK (length(provider) > 0),
  provider_id TEXT    NOT NULL CHECK (length(provider_id) > 0),
  kind        TEXT    NOT NULL CHECK (length(kind) > 0),
  name        TEXT    NOT NULL DEFAULT '',
  year        INTEGER CHECK (year IS NULL OR (year BETWEEN 1800 AND 2200)),
  score       REAL    CHECK (score IS NULL OR (score >= 0 AND score <= 1)),
  source      TEXT    NOT NULL CHECK (source IN ('local','online','manual')),
  evidence_json TEXT  NOT NULL DEFAULT '{}'
               CHECK (json_valid(evidence_json) AND json_type(evidence_json) = 'object'),
  state       TEXT    NOT NULL DEFAULT 'pending'
               CHECK (state IN ('pending','accepted','rejected','never')),
  created_at_ms  INTEGER    NOT NULL,
  decided_at_ms  INTEGER,
  decided_by  TEXT,
  reason      TEXT,
  original_title TEXT
  CHECK (original_title IS NULL OR length(original_title) > 0),
  overview TEXT
  CHECK (overview IS NULL OR length(overview) > 0),
  poster_path TEXT
  CHECK (poster_path IS NULL OR length(poster_path) > 0),
  created_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', created_at_ms / 1000.0, 'unixepoch')),
  decided_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', decided_at_ms / 1000.0, 'unixepoch')),
  UNIQUE (catalog_key, provider, provider_id, kind),
  CHECK (created_at_ms IS NULL OR created_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (decided_at_ms IS NULL OR decided_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (substr(catalog_key, 1, length(media_type) + 1) = media_type || ':')
) STRICT;

CREATE TABLE metadata_refresh_runs (
  id           TEXT    PRIMARY KEY CHECK (length(id) > 0),
  state        TEXT    NOT NULL CHECK (state IN ('running','done','failed','cancelled')),
  started_at_ms   INTEGER    NOT NULL,
  finished_at_ms  INTEGER,
  scope_json   TEXT    NOT NULL DEFAULT '{}'
               CHECK (json_valid(scope_json) AND json_type(scope_json) = 'object'),
  counts_json  TEXT    NOT NULL DEFAULT '{}'
               CHECK (json_valid(counts_json) AND json_type(counts_json) = 'object'),
  report_json  TEXT    NOT NULL DEFAULT '{}'
               CHECK (json_valid(report_json) AND json_type(report_json) = 'object'),
  reason       TEXT,
  started_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', started_at_ms / 1000.0, 'unixepoch')),
  finished_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', finished_at_ms / 1000.0, 'unixepoch')),
  CHECK ((state = 'running') = (finished_at_ms IS NULL)),
  CHECK (state <> 'failed' OR reason IS NOT NULL),
  CHECK (started_at_ms IS NULL OR started_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (finished_at_ms IS NULL OR finished_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (finished_at_ms >= started_at_ms)
) STRICT;

CREATE TABLE catalog_titles (
  catalog_key    TEXT REFERENCES subjects(catalog_key)    PRIMARY KEY CHECK (length(catalog_key) > 0),
  media_type     TEXT    NOT NULL CHECK (media_type IN ('music','movie','tv')),
  subject_kind   TEXT    NOT NULL CHECK (length(subject_kind) > 0),
  subject_id     TEXT    NOT NULL CHECK (length(subject_id) > 0),
  name           TEXT    NOT NULL CHECK (length(name) > 0),
  -- Folded by JavaScript at rebuild time. The text filter compares with
  -- `instr`, not `LIKE` (a search term is a value, not a pattern) and SQLite's
  -- `lower()` folds ASCII only, while the in-memory path folds full Unicode.
  name_fold      TEXT    NOT NULL,
  subject_id_fold TEXT   NOT NULL,
  status         TEXT    NOT NULL
                 CHECK (status IN ('owned','partial','wanted','missing','never')),
  tracking       TEXT    NOT NULL CHECK (tracking IN ('never','owned','future','all')),
  priority       INTEGER NOT NULL DEFAULT 0,
  file_count     INTEGER NOT NULL DEFAULT 0 CHECK (file_count >= 0),
  total_bytes    INTEGER NOT NULL DEFAULT 0 CHECK (total_bytes >= 0),
  wanted_count   INTEGER NOT NULL DEFAULT 0 CHECK (wanted_count >= 0),
  -- The quality labels `buildCatalog` already derived from the placement rows.
  -- They are display data, not a filter, but they are stored here rather than
  -- re-aggregated per page: a page of 100 TV series would otherwise read every
  -- episode row to rebuild the label union (measured 45–282 ms on 35 276 rows,
  -- against 0.7 ms for the whole projected page). Computing them in a trigger is
  -- still forbidden: that costs 313 µs per file on the write path.
  quality_labels_json TEXT NOT NULL DEFAULT '[]'
                 CHECK (json_valid(quality_labels_json) AND json_type(quality_labels_json) = 'array'),
  metadata_state TEXT    NOT NULL
                 CHECK (metadata_state IN ('local','online','partial','stale','missing','review')),
  year           INTEGER CHECK (year IS NULL OR (year BETWEEN 1800 AND 2200)),
  last_added_at_ms  INTEGER,
  -- Position in each supported order; 0 is first. One per `CATALOG_SORTS`.
  rank_recent    INTEGER NOT NULL,
  rank_title     INTEGER NOT NULL,
  rank_year      INTEGER NOT NULL,
  rank_priority  INTEGER NOT NULL,
  rank_size      INTEGER NOT NULL,
  last_added_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', last_added_at_ms / 1000.0, 'unixepoch')),
  CHECK (last_added_at_ms IS NULL OR last_added_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (catalog_key = media_type || ':' || subject_kind || ':' || subject_id)
) STRICT;

CREATE TABLE catalog_state (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  version        INTEGER NOT NULL CHECK (version >= 0),
  built_version  INTEGER NOT NULL,
  wanted_revision TEXT,
  built_at_ms       INTEGER,
  built_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', built_at_ms / 1000.0, 'unixepoch')),
  CHECK (built_at_ms IS NULL OR built_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (built_version BETWEEN -1 AND version)
) STRICT;

CREATE TABLE taste_artists (
  mbid           TEXT    PRIMARY KEY
                 CHECK (length(mbid) = 36 AND mbid = lower(mbid)),
  role           TEXT    NOT NULL CHECK (role IN ('seed','blocked')),
  name           TEXT,
  disambiguation TEXT,
  added_at_ms       INTEGER    NOT NULL,
  added_by       TEXT    NOT NULL,
  added_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', added_at_ms / 1000.0, 'unixepoch')),
  CHECK (added_at_ms IS NULL OR added_at_ms BETWEEN -62167219200000 AND 253402300799999)
) STRICT;

CREATE TABLE providers (
  id              TEXT    PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  kind            TEXT    NOT NULL CHECK (kind IN ('download-client','site')),
  implementation  TEXT    NOT NULL CHECK (length(implementation) BETWEEN 1 AND 64),
  name            TEXT    NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  enabled         INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  settings_json   TEXT    NOT NULL DEFAULT '{}'
                  CHECK (json_valid(settings_json) AND json_type(settings_json) = 'object'),
  secret_envelope TEXT    CHECK (
                    secret_envelope IS NULL
                    OR substr(secret_envelope, 1, 3) = 'v1:'
                    OR substr(secret_envelope, 1, 15) = 'freebootarr:v2:'
                  ),
  secret_hint_json TEXT   CHECK (secret_hint_json IS NULL OR (json_valid(secret_hint_json) AND json_type(secret_hint_json) = 'object')),
  created_at_ms      INTEGER    NOT NULL,
  updated_at_ms      INTEGER    NOT NULL,
  archived_at_ms     INTEGER,
  created_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', created_at_ms / 1000.0, 'unixepoch')),
  updated_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', updated_at_ms / 1000.0, 'unixepoch')),
  archived_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', archived_at_ms / 1000.0, 'unixepoch')),
  CHECK (archived_at_ms IS NULL OR enabled = 0),
  CHECK ((secret_envelope IS NULL) = (secret_hint_json IS NULL)),
  CHECK (created_at_ms IS NULL OR created_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (updated_at_ms IS NULL OR updated_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (archived_at_ms IS NULL OR archived_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (updated_at_ms >= created_at_ms)
) STRICT;

CREATE TABLE recovery_actions (
  id        INTEGER PRIMARY KEY,
  at_ms        INTEGER    NOT NULL,
  actor     TEXT    NOT NULL CHECK (length(actor) > 0),
  action    TEXT    NOT NULL CHECK (action IN ('restore','prune')),
  kind      TEXT    NOT NULL CHECK (kind IN ('tag-repair','import-hold')),
  item_id   TEXT    NOT NULL CHECK (length(item_id) > 0),
  from_path TEXT    CHECK (from_path IS NULL OR length(from_path) > 0),
  to_path   TEXT    CHECK (to_path IS NULL OR length(to_path) > 0),
  outcome   TEXT    NOT NULL CHECK (outcome IN ('restored','pruned','refused','failed')),
  detail    TEXT,
  at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', at_ms / 1000.0, 'unixepoch')),
  CHECK (at_ms IS NULL OR at_ms BETWEEN -62167219200000 AND 253402300799999)
) STRICT;

CREATE TABLE taste_candidates (
  id             INTEGER PRIMARY KEY,
  source         TEXT    NOT NULL CHECK (source IN ('jellyfin','emby','plex')),
  instance_id    TEXT    NOT NULL CHECK (length(instance_id) BETWEEN 1 AND 128),
  media_type     TEXT    NOT NULL CHECK (media_type IN ('music','movie','tv')),
  subject_kind   TEXT    NOT NULL CHECK (subject_kind IN ('artist','movie','series')),
  provider       TEXT    NOT NULL CHECK (provider IN ('musicbrainz','tmdb','imdb','tvdb')),
  subject_id     TEXT    NOT NULL CHECK (length(subject_id) BETWEEN 1 AND 128),
  name           TEXT,
  disambiguation TEXT,
  status         TEXT    NOT NULL CHECK (status IN ('pending','accepted','rejected','ignored')),
  reason         TEXT,
  created_at_ms     INTEGER    NOT NULL,
  updated_at_ms     INTEGER    NOT NULL,
  decided_at_ms     INTEGER,
  decided_by     TEXT,
  created_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', created_at_ms / 1000.0, 'unixepoch')),
  updated_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', updated_at_ms / 1000.0, 'unixepoch')),
  decided_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', decided_at_ms / 1000.0, 'unixepoch')),
  catalog_key TEXT AS (catalog_key_of(media_type, subject_kind, subject_id)) STORED REFERENCES subjects(catalog_key),
  UNIQUE (source, instance_id, media_type, subject_kind, provider, subject_id),
  CHECK ((status IN ('accepted','rejected')) = (decided_at_ms IS NOT NULL)),
  CHECK ((status IN ('accepted','rejected')) = (decided_by IS NOT NULL)),
  CHECK (status != 'ignored' OR reason IS NOT NULL),
  CHECK (created_at_ms IS NULL OR created_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (updated_at_ms IS NULL OR updated_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (decided_at_ms IS NULL OR decided_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (updated_at_ms >= created_at_ms)
) STRICT;

CREATE TABLE taste_candidate_evidence (
  candidate_id INTEGER NOT NULL REFERENCES taste_candidates(id) ON DELETE CASCADE,
  user_id      TEXT    NOT NULL CHECK (length(user_id) BETWEEN 1 AND 128),
  item_id      TEXT    NOT NULL CHECK (length(item_id) BETWEEN 1 AND 256),
  item_type    TEXT    NOT NULL
               CHECK (item_type IN ('track','album','artist','movie','series')),
  item_name    TEXT    NOT NULL CHECK (length(item_name) BETWEEN 1 AND 512),
  album_name   TEXT,
  observed_at_ms  INTEGER    NOT NULL,
  observed_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', observed_at_ms / 1000.0, 'unixepoch')),
  PRIMARY KEY (candidate_id, user_id, item_id),
  CHECK (observed_at_ms IS NULL OR observed_at_ms BETWEEN -62167219200000 AND 253402300799999)
) STRICT;

CREATE TABLE compat_titles (
  id                 INTEGER PRIMARY KEY CHECK (id > 1000000000),
  catalog_key        TEXT REFERENCES subjects(catalog_key)    NOT NULL UNIQUE CHECK (length(catalog_key) > 0),
  media_type         TEXT    NOT NULL CHECK (media_type IN ('tv','movie')),
  subject_kind       TEXT    NOT NULL CHECK (length(subject_kind) > 0),
  subject_id         TEXT    NOT NULL CHECK (length(subject_id) > 0),
  title              TEXT    NOT NULL CHECK (length(title) > 0),
  monitored          INTEGER NOT NULL DEFAULT 1 CHECK (monitored IN (0,1)),
  quality_profile_id INTEGER CHECK (quality_profile_id IS NULL OR quality_profile_id > 0),
  root_folder_path   TEXT    NOT NULL DEFAULT '',
  added_at_ms           INTEGER    NOT NULL,
  updated_at_ms         INTEGER    NOT NULL,
  added_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', added_at_ms / 1000.0, 'unixepoch')),
  updated_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', updated_at_ms / 1000.0, 'unixepoch')),
  UNIQUE (media_type, subject_kind, subject_id),
  CHECK (added_at_ms IS NULL OR added_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (updated_at_ms IS NULL OR updated_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (updated_at_ms >= added_at_ms),
  CHECK (catalog_key = media_type || ':' || subject_kind || ':' || subject_id)
) STRICT;

CREATE TABLE compat_episode_monitors (
  series_key   TEXT    NOT NULL CHECK (length(series_key) > 0),
  episode_key  TEXT    NOT NULL CHECK (length(episode_key) > 0),
  monitored    INTEGER NOT NULL CHECK (monitored IN (0,1)),
  updated_at_ms   INTEGER    NOT NULL,
  updated_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', updated_at_ms / 1000.0, 'unixepoch')),
  PRIMARY KEY (series_key, episode_key),
  CHECK (updated_at_ms IS NULL OR updated_at_ms BETWEEN -62167219200000 AND 253402300799999)
) STRICT, WITHOUT ROWID;

CREATE TABLE wanted_acquire_attempts (
  id               INTEGER PRIMARY KEY,
  wanted_id        TEXT    NOT NULL CHECK (length(wanted_id) > 0),
  subject_id       TEXT    NOT NULL CHECK (length(subject_id) > 0),
  media_type       TEXT    NOT NULL CHECK (media_type IN ('music','movie','tv')),
  at_ms               INTEGER    NOT NULL,
  outcome          TEXT    NOT NULL CHECK (outcome IN ('grabbed','no_match','refused','error','skipped')),
  decision_id      INTEGER REFERENCES decisions(id),
  grab_id          TEXT,
  release_identity TEXT,
  detail           TEXT,
  run_id           TEXT,
  at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', at_ms / 1000.0, 'unixepoch')),
  CHECK (at_ms IS NULL OR at_ms BETWEEN -62167219200000 AND 253402300799999)
) STRICT;

-- Downloads that sit in a configured client but have no approved grab.
--
-- The import poll matches finished client items against active wanted items
-- (by release name, or by an info hash a decision recorded) and records each
-- match here, so the match is logged once per item and wanted pair and the
-- wanted card can say a copy is already downloaded outside Freebootarr.
CREATE TABLE outside_matches (
  client_id        TEXT    NOT NULL CHECK (length(client_id) > 0),
  item_id          TEXT    NOT NULL CHECK (length(item_id) > 0),
  item_name        TEXT    NOT NULL,
  wanted_id        TEXT    NOT NULL CHECK (length(wanted_id) > 0),
  media_type       TEXT    NOT NULL CHECK (media_type IN ('music','movie','tv')),
  subject_id       TEXT    NOT NULL CHECK (length(subject_id) > 0),
  matched_by       TEXT    NOT NULL CHECK (matched_by IN ('hash','name')),
  first_seen_at_ms INTEGER NOT NULL,
  last_seen_at_ms  INTEGER NOT NULL,
  CHECK (last_seen_at_ms >= first_seen_at_ms),
  PRIMARY KEY (client_id, item_id, wanted_id)
) STRICT;

CREATE TABLE music_enrichment (
  catalog_key     TEXT REFERENCES subjects(catalog_key)    PRIMARY KEY CHECK (length(catalog_key) > 0),
  media_type      TEXT    NOT NULL CHECK (media_type = 'music'),
  subject_id      TEXT    NOT NULL CHECK (length(subject_id) > 0),
  root            TEXT    NOT NULL CHECK (length(root) > 0),
  decision_id     INTEGER REFERENCES decisions(id),
  wanted_id       TEXT,
  status          TEXT    NOT NULL CHECK (status IN ('pending','running','review','done','failed','skipped')),
  attempts        INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at_ms INTEGER,
  release_mbid    TEXT,
  last_error      TEXT,
  enqueued_at_ms     INTEGER    NOT NULL,
  updated_at_ms      INTEGER    NOT NULL,
  processed_at_ms    INTEGER,
  run_id          TEXT,
  detail_json     TEXT    CHECK (detail_json IS NULL OR (json_valid(detail_json) AND json_type(detail_json) = 'object')),
  next_attempt_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', next_attempt_at_ms / 1000.0, 'unixepoch')),
  enqueued_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', enqueued_at_ms / 1000.0, 'unixepoch')),
  updated_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', updated_at_ms / 1000.0, 'unixepoch')),
  processed_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', processed_at_ms / 1000.0, 'unixepoch')),
  CHECK (status <> 'failed' OR last_error IS NOT NULL),
  CHECK (next_attempt_at_ms IS NULL OR next_attempt_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (enqueued_at_ms IS NULL OR enqueued_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (updated_at_ms IS NULL OR updated_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (processed_at_ms IS NULL OR processed_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (substr(catalog_key, 1, length(media_type) + 1) = media_type || ':')
) STRICT;

CREATE TABLE library_tag_writes (
  id          INTEGER PRIMARY KEY,
  run_id      TEXT    NOT NULL CHECK (length(run_id) > 0),
  scan_id     TEXT    REFERENCES library_scans(id),
  item_id     INTEGER REFERENCES library_scan_items(id),
  catalog_key TEXT REFERENCES subjects(catalog_key),
  path        TEXT    NOT NULL CHECK (length(path) > 0),
  backup_path TEXT    CHECK (backup_path IS NULL OR length(backup_path) > 0),
  changes_json TEXT   NOT NULL CHECK (json_valid(changes_json) AND json_type(changes_json) = 'array'),
  outcome     TEXT    NOT NULL CHECK (outcome IN ('planned','written','refused','failed')),
  reason      TEXT,
  at_ms          INTEGER    NOT NULL,
  at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', at_ms / 1000.0, 'unixepoch')),
  CHECK (outcome <> 'written' OR backup_path IS NOT NULL),
  CHECK (outcome NOT IN ('refused','failed') OR reason IS NOT NULL),
  CHECK (at_ms IS NULL OR at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK ((scan_id IS NULL) = (item_id IS NULL))
) STRICT;

CREATE TABLE music_discovery_additions (
  decision_id      INTEGER PRIMARY KEY REFERENCES decisions(id),
  wanted_id        TEXT,
  subject_id       TEXT    NOT NULL CHECK (length(subject_id) > 0),
  discovery_run_id TEXT,
  imported_at_ms      INTEGER    NOT NULL,
  imported_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', imported_at_ms / 1000.0, 'unixepoch')),
  CHECK (imported_at_ms IS NULL OR imported_at_ms BETWEEN -62167219200000 AND 253402300799999)
) STRICT;

CREATE TABLE media_playlists (
  id                 INTEGER PRIMARY KEY,
  integration_id     TEXT    NOT NULL CHECK (length(integration_id) > 0),
  kind               TEXT    NOT NULL CHECK (kind IN ('new_this_month','discovery_month')),
  period             TEXT    NOT NULL CHECK (length(period) > 0),
  name               TEXT    NOT NULL CHECK (length(name) > 0),
  remote_playlist_id TEXT,
  owner_user_id      TEXT,
  item_count         INTEGER NOT NULL DEFAULT 0 CHECK (item_count >= 0),
  last_synced_at_ms     INTEGER,
  last_error         TEXT,
  created_at_ms         INTEGER    NOT NULL,
  updated_at_ms         INTEGER    NOT NULL,
  last_synced_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', last_synced_at_ms / 1000.0, 'unixepoch')),
  created_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', created_at_ms / 1000.0, 'unixepoch')),
  updated_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', updated_at_ms / 1000.0, 'unixepoch')),
  UNIQUE (integration_id, kind, period),
  CHECK (last_synced_at_ms IS NULL OR last_synced_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (created_at_ms IS NULL OR created_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (updated_at_ms IS NULL OR updated_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (updated_at_ms >= created_at_ms),
  CHECK ((kind = 'new_this_month' AND period = 'rolling') OR
         (kind = 'discovery_month' AND period GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]'
          AND substr(period, 6) BETWEEN '01' AND '12'))
) STRICT;

CREATE TABLE metadata_payload_cache (
  provider      TEXT    NOT NULL CHECK (length(provider) > 0),
  cache_key     TEXT    NOT NULL CHECK (length(cache_key) > 0),
  payload_json  TEXT    NOT NULL CHECK (json_valid(payload_json)),
  fetched_at_ms INTEGER NOT NULL CHECK (fetched_at_ms >= 0),
  expires_at_ms INTEGER NOT NULL CHECK (expires_at_ms >= 0),
  bytes         INTEGER NOT NULL CHECK (bytes >= 0),
  PRIMARY KEY (provider, cache_key),
  CHECK (expires_at_ms >= fetched_at_ms)
) STRICT, WITHOUT ROWID;

CREATE TABLE library_metadata_writes (
  id          INTEGER PRIMARY KEY,
  run_id      TEXT    NOT NULL CHECK (length(run_id) > 0),
  catalog_key TEXT REFERENCES subjects(catalog_key)    NOT NULL CHECK (length(catalog_key) > 0),
  media_type  TEXT    NOT NULL CHECK (media_type IN ('music','movie','tv')),
  kind        TEXT    NOT NULL REFERENCES metadata_write_kinds(code),
  target_path TEXT    NOT NULL CHECK (length(target_path) > 0),
  backup_path TEXT    CHECK (backup_path IS NULL OR length(backup_path) > 0),
  sha256      TEXT    NOT NULL CHECK (length(sha256) > 0),
  bytes       INTEGER NOT NULL CHECK (bytes >= 0),
  outcome     TEXT    NOT NULL CHECK (outcome IN ('planned','written','failed','undone')),
  reason      TEXT,
  at_ms          INTEGER    NOT NULL,
  at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', at_ms / 1000.0, 'unixepoch')),
  CHECK (outcome <> 'failed' OR reason IS NOT NULL),
  CHECK (at_ms IS NULL OR at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (sha256 IS NULL OR (length(sha256) = 64 AND sha256 NOT GLOB '*[^a-f0-9]*')),
  CHECK (substr(catalog_key, 1, length(media_type) + 1) = media_type || ':')
) STRICT;

CREATE TABLE subtitle_runs (
  id          TEXT PRIMARY KEY CHECK (length(id) > 0),
  actor       TEXT NOT NULL CHECK (length(actor) > 0),
  dry_run     INTEGER NOT NULL CHECK (dry_run IN (0, 1)),
  started_at_ms  INTEGER NOT NULL,
  finished_at_ms INTEGER,
  summary_json TEXT NOT NULL DEFAULT '{}'
               CHECK (json_valid(summary_json) AND json_type(summary_json) = 'object'),
  started_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', started_at_ms / 1000.0, 'unixepoch')),
  finished_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', finished_at_ms / 1000.0, 'unixepoch')),
  state TEXT NOT NULL DEFAULT 'running' CHECK (state IN ('running','done','failed','cancelled')),
  reason TEXT,
  CHECK (started_at_ms IS NULL OR started_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (finished_at_ms IS NULL OR finished_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (finished_at_ms >= started_at_ms),
  CHECK ((state = 'running') = (finished_at_ms IS NULL)),
  CHECK (state <> 'failed' OR reason IS NOT NULL)
) STRICT;

CREATE TABLE subtitle_writes (
  id                INTEGER PRIMARY KEY,
  run_id            TEXT NOT NULL REFERENCES subtitle_runs(id),
  catalog_key       TEXT REFERENCES subjects(catalog_key) NOT NULL CHECK (length(catalog_key) > 0),
  media_type        TEXT NOT NULL CHECK (media_type IN ('movie', 'tv')),
  media_path        TEXT NOT NULL CHECK (length(media_path) > 0),
  language          TEXT NOT NULL CHECK (length(language) > 0),
  flags             TEXT NOT NULL DEFAULT '',
  provider          TEXT,
  provider_file_id  TEXT,
  target_path       TEXT NOT NULL CHECK (length(target_path) > 0),
  backup_path       TEXT CHECK (backup_path IS NULL OR length(backup_path) > 0),
  sha256            TEXT,
  bytes             INTEGER CHECK (bytes IS NULL OR bytes >= 0),
  outcome           TEXT NOT NULL CHECK (outcome IN (
                      'planned', 'written', 'refused', 'failed', 'undone'
                    )),
  code              TEXT,
  reason            TEXT,
  at_ms                INTEGER NOT NULL,
  at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', at_ms / 1000.0, 'unixepoch')),
  CHECK (outcome NOT IN ('refused', 'failed') OR code IS NOT NULL),
  CHECK (at_ms IS NULL OR at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (outcome NOT IN ('written','undone') OR (sha256 IS NOT NULL AND bytes IS NOT NULL)),
  CHECK (outcome NOT IN ('refused','failed') OR length(trim(coalesce(reason,''))) > 0),
  CHECK (sha256 IS NULL OR (length(sha256) = 64 AND sha256 NOT GLOB '*[^a-f0-9]*')),
  CHECK (substr(catalog_key, 1, length(media_type) + 1) = media_type || ':')
) STRICT;

-- Indexes

CREATE INDEX idx_events_type    ON events(type, id);

CREATE INDEX idx_events_subject ON events(media_type, subject_kind, subject_id, id);

CREATE INDEX idx_events_run     ON events(run_id, id);

CREATE INDEX idx_events_at      ON events(at_ms);

CREATE INDEX idx_events_catalog ON events(catalog_key) WHERE catalog_key IS NOT NULL;

CREATE INDEX idx_decisions_subject ON decisions(media_type, subject_kind, subject_id, id);

CREATE INDEX idx_decisions_catalog ON decisions(catalog_key);

CREATE INDEX idx_decisions_gate ON decisions(gate) WHERE gate IS NOT NULL;

CREATE INDEX idx_decisions_outcome ON decisions(outcome, gate, id);

CREATE INDEX idx_decisions_run     ON decisions(run_id, id);

CREATE INDEX idx_decisions_at      ON decisions(at_ms);

CREATE INDEX idx_logs_level   ON logs(level, id);

CREATE INDEX idx_logs_module  ON logs(module, id);

CREATE INDEX idx_logs_run     ON logs(run_id, id);

CREATE INDEX idx_logs_subject ON logs(media_type, subject_kind, subject_id);

CREATE INDEX idx_logs_at      ON logs(at_ms);

CREATE INDEX idx_logs_catalog ON logs(catalog_key) WHERE catalog_key IS NOT NULL;

CREATE INDEX idx_api_tokens_created ON api_tokens(created_at_ms);

CREATE INDEX idx_grabs_state ON grabs(state, created_at_ms);

CREATE INDEX idx_grabs_release ON grabs(release_id, created_at_ms);

CREATE INDEX idx_grabs_created ON grabs(created_at_ms);

CREATE INDEX idx_grabs_intent ON grabs(intent_id) WHERE intent_id <> '';

CREATE INDEX idx_grabs_client_item ON grabs(client_item_id) WHERE client_item_id IS NOT NULL;

CREATE INDEX idx_send_intents_state ON send_intents(state, created_at_ms);

CREATE INDEX idx_send_intents_release ON send_intents(release_id, client_id, created_at_ms);

CREATE INDEX idx_send_intents_client ON send_intents(client_id, created_at_ms);

CREATE INDEX idx_grab_attempts_outcome ON grab_attempts(outcome, at_ms);

CREATE INDEX idx_grab_attempts_from ON grab_attempts(from_state) WHERE from_state IS NOT NULL;

CREATE INDEX idx_grabs_decision ON grabs(decision_id) WHERE decision_id IS NOT NULL;

CREATE INDEX idx_imports_grab ON imports(grab_id);

CREATE INDEX idx_imports_state ON imports(state, updated_at_ms);

CREATE INDEX idx_imports_created ON imports(created_at_ms);

CREATE INDEX idx_imports_source ON imports(source, created_at_ms);

CREATE INDEX idx_import_files_state ON import_files(import_id, state);

CREATE INDEX idx_decisions_release_identity
  ON decisions(release_identity)
  WHERE release_identity IS NOT NULL;

CREATE INDEX idx_send_intents_grab
  ON send_intents(grab_id, created_at_ms)
  WHERE grab_id IS NOT NULL;

CREATE UNIQUE INDEX idx_storage_devices_guid
  ON storage_devices(server_guid)
  WHERE server_guid IS NOT NULL AND archived_at_ms IS NULL;

CREATE INDEX idx_storage_devices_host
  ON storage_devices(host)
  WHERE archived_at_ms IS NULL;

CREATE INDEX idx_library_scans_started ON library_scans(started_at_ms DESC, id);

CREATE INDEX idx_library_scan_items_confidence ON library_scan_items(scan_id, confidence, id);

CREATE INDEX idx_library_scan_items_action ON library_scan_items(scan_id, action, id);

CREATE INDEX idx_library_scan_items_media ON library_scan_items(scan_id, media_type, id);

CREATE INDEX idx_library_scan_items_catalog ON library_scan_items(catalog_key) WHERE catalog_key IS NOT NULL;

CREATE INDEX idx_library_media ON library_entries(media_type, id);

CREATE INDEX idx_library_recorded ON library_entries(recorded_at_ms);

CREATE INDEX idx_library_subject ON library_entries(media_type, subject_kind, subject_id, id);

CREATE INDEX idx_library_quality
  ON library_entries(lower(json_extract(quality_json, '$.label')));

CREATE INDEX idx_library_path ON library_entries(path, id);

CREATE UNIQUE INDEX idx_library_owned_path
  ON library_entries(path) WHERE origin <> 'import';

CREATE INDEX idx_library_fingerprints_value ON library_fingerprints(fingerprint);

CREATE INDEX idx_library_moves_run ON library_moves(run_id, id);

CREATE INDEX idx_library_moves_scan ON library_moves(scan_id, id);

CREATE INDEX idx_library_moves_state ON library_moves(outcome, id);

CREATE INDEX idx_subject_metadata_media ON subject_metadata(media_type, name, catalog_key);

CREATE INDEX idx_subject_metadata_state ON subject_metadata(state, updated_at_ms DESC, catalog_key);

CREATE INDEX idx_subject_policies_tracking ON subject_policies(tracking, updated_at_ms DESC, catalog_key);

CREATE INDEX idx_metadata_candidates_state ON metadata_candidates(state, id);

CREATE INDEX idx_metadata_candidates_catalog ON metadata_candidates(catalog_key, state, id);

CREATE INDEX idx_metadata_candidates_media ON metadata_candidates(media_type, state, id);

CREATE INDEX idx_metadata_refresh_runs_started ON metadata_refresh_runs(started_at_ms DESC, id);

CREATE INDEX idx_catalog_titles_media ON catalog_titles(media_type, status, catalog_key);

CREATE INDEX idx_catalog_titles_recent ON catalog_titles(rank_recent);

CREATE INDEX idx_catalog_titles_title ON catalog_titles(rank_title);

CREATE INDEX idx_catalog_titles_year ON catalog_titles(rank_year);

CREATE INDEX idx_catalog_titles_priority ON catalog_titles(rank_priority);

CREATE INDEX idx_catalog_titles_size ON catalog_titles(rank_size);

CREATE INDEX idx_taste_artists_role ON taste_artists(role);

CREATE INDEX idx_providers_kind ON providers(kind, enabled, id);

CREATE INDEX idx_recovery_actions_at ON recovery_actions(at_ms DESC, id DESC);

CREATE INDEX idx_taste_candidates_status ON taste_candidates(status, updated_at_ms);

CREATE INDEX idx_taste_candidates_media ON taste_candidates(media_type, status, updated_at_ms);

CREATE INDEX idx_taste_candidates_catalog ON taste_candidates(catalog_key);

CREATE INDEX idx_taste_candidate_evidence_user
  ON taste_candidate_evidence(user_id, observed_at_ms);

CREATE INDEX idx_wanted_acquire_attempts_wanted ON wanted_acquire_attempts(wanted_id, at_ms DESC, id DESC);

CREATE INDEX idx_outside_matches_wanted ON outside_matches(wanted_id);

CREATE INDEX idx_music_enrichment_pending ON music_enrichment(status, next_attempt_at_ms, enqueued_at_ms);

CREATE INDEX idx_library_tag_writes_scan ON library_tag_writes(scan_id, id);

CREATE INDEX idx_library_tag_writes_run ON library_tag_writes(run_id, id);

CREATE INDEX idx_library_tag_writes_catalog ON library_tag_writes(catalog_key, id);

CREATE INDEX idx_music_discovery_additions_imported
  ON music_discovery_additions(imported_at_ms, subject_id);

CREATE INDEX idx_metadata_payload_cache_expiry
  ON metadata_payload_cache(provider, expires_at_ms);

CREATE INDEX idx_metadata_payload_cache_fetched
  ON metadata_payload_cache(provider, fetched_at_ms);

CREATE INDEX idx_library_metadata_writes_run ON library_metadata_writes(run_id, id);

CREATE INDEX idx_library_metadata_writes_catalog ON library_metadata_writes(catalog_key, id);

CREATE INDEX idx_library_metadata_writes_kind ON library_metadata_writes(kind);

CREATE INDEX idx_subtitle_writes_run ON subtitle_writes (run_id, id);

CREATE INDEX idx_subtitle_writes_catalog ON subtitle_writes(catalog_key);

CREATE INDEX idx_subtitle_writes_media ON subtitle_writes (media_path, language, flags);

CREATE INDEX idx_imports_decision_id ON imports(decision_id) WHERE decision_id IS NOT NULL;

CREATE INDEX idx_library_moves_item_id ON library_moves(item_id) WHERE item_id IS NOT NULL;

CREATE INDEX idx_library_moves_reverses_id ON library_moves(reverses_id) WHERE reverses_id IS NOT NULL;

CREATE INDEX idx_wanted_acquire_attempts_decision_id ON wanted_acquire_attempts(decision_id) WHERE decision_id IS NOT NULL;

CREATE INDEX idx_music_enrichment_decision_id ON music_enrichment(decision_id) WHERE decision_id IS NOT NULL;

CREATE INDEX idx_library_tag_writes_item_id ON library_tag_writes(item_id) WHERE item_id IS NOT NULL;

CREATE INDEX idx_library_catalog ON library_entries(catalog_key);

CREATE INDEX idx_wanted_acquire_attempts_at ON wanted_acquire_attempts(at_ms, id);

CREATE INDEX idx_subtitle_runs_started ON subtitle_runs(started_at_ms DESC, id DESC);

INSERT INTO catalog_state (singleton, version, built_version) VALUES (1, 0, -1);
INSERT INTO notification_cursor (singleton) VALUES (1);

CREATE TRIGGER events_append_only_update BEFORE UPDATE ON events
BEGIN SELECT RAISE(ABORT, 'events is append-only'); END;

CREATE TRIGGER events_append_only_delete BEFORE DELETE ON events
BEGIN SELECT RAISE(ABORT, 'events is append-only'); END;

CREATE TRIGGER logs_immutable_update BEFORE UPDATE ON logs
BEGIN SELECT RAISE(ABORT, 'logs is diagnostic and immutable; delete and re-insert instead'); END;

CREATE TRIGGER api_tokens_identity_immutable
BEFORE UPDATE OF id, prefix, hash, scopes_json, created_at_ms, expires_at_ms ON api_tokens
BEGIN
  SELECT RAISE(ABORT, 'api_tokens identity columns are immutable; revoke and mint a new token');
END;

CREATE TRIGGER api_tokens_revocation_one_way
BEFORE UPDATE OF revoked_at_ms ON api_tokens
WHEN OLD.revoked_at_ms IS NOT NULL AND NEW.revoked_at_ms IS NOT OLD.revoked_at_ms
BEGIN
  SELECT RAISE(ABORT, 'api_tokens.revoked_at_ms is one-way');
END;

CREATE TRIGGER imports_commit_requires_file_rows
BEFORE UPDATE OF state ON imports
WHEN NEW.state = 'committed'
  AND NOT EXISTS (
    SELECT 1 FROM import_files
    WHERE import_id = NEW.id AND state = 'placed'
  )
BEGIN
  SELECT RAISE(ABORT, 'an import cannot commit without a placed file row');
END;

CREATE TRIGGER imports_committed_is_final
BEFORE UPDATE OF state ON imports
WHEN OLD.state = 'committed' AND NEW.state <> 'committed'
BEGIN
  SELECT RAISE(ABORT, 'a committed import is final');
END;

CREATE TRIGGER notification_cursor_forward_only
BEFORE UPDATE ON notification_cursor
WHEN NEW.last_event_id < OLD.last_event_id
BEGIN
  SELECT RAISE(ABORT, 'notification cursor never moves backwards');
END;

CREATE TRIGGER catalog_version_library_entries_insert
AFTER INSERT ON library_entries
BEGIN
  UPDATE catalog_state SET version = version + 1 WHERE singleton = 1;
END;

CREATE TRIGGER catalog_version_library_entries_update
AFTER UPDATE ON library_entries
BEGIN
  UPDATE catalog_state SET version = version + 1 WHERE singleton = 1;
END;

CREATE TRIGGER catalog_version_library_entries_delete
AFTER DELETE ON library_entries
BEGIN
  UPDATE catalog_state SET version = version + 1 WHERE singleton = 1;
END;

CREATE TRIGGER catalog_version_subject_policies_insert
AFTER INSERT ON subject_policies
BEGIN
  UPDATE catalog_state SET version = version + 1 WHERE singleton = 1;
END;

CREATE TRIGGER catalog_version_subject_policies_update
AFTER UPDATE ON subject_policies
BEGIN
  UPDATE catalog_state SET version = version + 1 WHERE singleton = 1;
END;

CREATE TRIGGER catalog_version_subject_policies_delete
AFTER DELETE ON subject_policies
BEGIN
  UPDATE catalog_state SET version = version + 1 WHERE singleton = 1;
END;

CREATE TRIGGER catalog_version_subject_metadata_insert
AFTER INSERT ON subject_metadata
BEGIN
  UPDATE catalog_state SET version = version + 1 WHERE singleton = 1;
END;

CREATE TRIGGER catalog_version_subject_metadata_update
AFTER UPDATE ON subject_metadata
BEGIN
  UPDATE catalog_state SET version = version + 1 WHERE singleton = 1;
END;

CREATE TRIGGER catalog_version_subject_metadata_delete
AFTER DELETE ON subject_metadata
BEGIN
  UPDATE catalog_state SET version = version + 1 WHERE singleton = 1;
END;

CREATE TRIGGER decisions_append_only_update BEFORE UPDATE ON decisions
BEGIN SELECT RAISE(ABORT, 'decisions is append-only'); END;

CREATE TRIGGER decisions_append_only_delete BEFORE DELETE ON decisions
BEGIN SELECT RAISE(ABORT, 'decisions is append-only'); END;

CREATE TRIGGER catalog_state_required BEFORE DELETE ON catalog_state
BEGIN SELECT RAISE(ABORT, 'catalog_state is required'); END;

CREATE TRIGGER imports_start_uncommitted BEFORE INSERT ON imports
WHEN NEW.state = 'committed'
BEGIN SELECT RAISE(ABORT, 'an import cannot commit without a placed file row'); END;

-- Register identities in the inserting transaction, including before metadata exists.

CREATE TRIGGER events_subject BEFORE INSERT ON events
WHEN NEW.catalog_key IS NOT NULL
BEGIN
  INSERT INTO subjects(catalog_key) VALUES (NEW.catalog_key) ON CONFLICT(catalog_key) DO NOTHING;
END;

CREATE TRIGGER decisions_subject BEFORE INSERT ON decisions
WHEN NEW.catalog_key IS NOT NULL
BEGIN
  INSERT INTO subjects(catalog_key) VALUES (NEW.catalog_key) ON CONFLICT(catalog_key) DO NOTHING;
END;

CREATE TRIGGER logs_subject BEFORE INSERT ON logs
WHEN NEW.catalog_key IS NOT NULL
BEGIN
  INSERT INTO subjects(catalog_key) VALUES (NEW.catalog_key) ON CONFLICT(catalog_key) DO NOTHING;
END;

CREATE TRIGGER library_scan_items_subject BEFORE INSERT ON library_scan_items
WHEN NEW.catalog_key IS NOT NULL
BEGIN
  INSERT INTO subjects(catalog_key) VALUES (NEW.catalog_key) ON CONFLICT(catalog_key) DO NOTHING;
END;

CREATE TRIGGER library_entries_subject BEFORE INSERT ON library_entries
WHEN NEW.catalog_key IS NOT NULL
BEGIN
  INSERT INTO subjects(catalog_key) VALUES (NEW.catalog_key) ON CONFLICT(catalog_key) DO NOTHING;
END;

CREATE TRIGGER subject_metadata_subject BEFORE INSERT ON subject_metadata
WHEN NEW.catalog_key IS NOT NULL
BEGIN
  INSERT INTO subjects(catalog_key) VALUES (NEW.catalog_key) ON CONFLICT(catalog_key) DO NOTHING;
END;

CREATE TRIGGER subject_policies_subject BEFORE INSERT ON subject_policies
WHEN NEW.catalog_key IS NOT NULL
BEGIN
  INSERT INTO subjects(catalog_key) VALUES (NEW.catalog_key) ON CONFLICT(catalog_key) DO NOTHING;
END;

CREATE TRIGGER metadata_candidates_subject BEFORE INSERT ON metadata_candidates
WHEN NEW.catalog_key IS NOT NULL
BEGIN
  INSERT INTO subjects(catalog_key) VALUES (NEW.catalog_key) ON CONFLICT(catalog_key) DO NOTHING;
END;

CREATE TRIGGER catalog_titles_subject BEFORE INSERT ON catalog_titles
WHEN NEW.catalog_key IS NOT NULL
BEGIN
  INSERT INTO subjects(catalog_key) VALUES (NEW.catalog_key) ON CONFLICT(catalog_key) DO NOTHING;
END;

CREATE TRIGGER taste_candidates_subject BEFORE INSERT ON taste_candidates
WHEN NEW.catalog_key IS NOT NULL
BEGIN
  INSERT INTO subjects(catalog_key) VALUES (NEW.catalog_key) ON CONFLICT(catalog_key) DO NOTHING;
END;

CREATE TRIGGER compat_titles_subject BEFORE INSERT ON compat_titles
WHEN NEW.catalog_key IS NOT NULL
BEGIN
  INSERT INTO subjects(catalog_key) VALUES (NEW.catalog_key) ON CONFLICT(catalog_key) DO NOTHING;
END;

CREATE TRIGGER music_enrichment_subject BEFORE INSERT ON music_enrichment
WHEN NEW.catalog_key IS NOT NULL
BEGIN
  INSERT INTO subjects(catalog_key) VALUES (NEW.catalog_key) ON CONFLICT(catalog_key) DO NOTHING;
END;

CREATE TRIGGER library_tag_writes_subject BEFORE INSERT ON library_tag_writes
WHEN NEW.catalog_key IS NOT NULL
BEGIN
  INSERT INTO subjects(catalog_key) VALUES (NEW.catalog_key) ON CONFLICT(catalog_key) DO NOTHING;
END;

CREATE TRIGGER library_metadata_writes_subject BEFORE INSERT ON library_metadata_writes
WHEN NEW.catalog_key IS NOT NULL
BEGIN
  INSERT INTO subjects(catalog_key) VALUES (NEW.catalog_key) ON CONFLICT(catalog_key) DO NOTHING;
END;

CREATE TRIGGER subtitle_writes_subject BEFORE INSERT ON subtitle_writes
WHEN NEW.catalog_key IS NOT NULL
BEGIN
  INSERT INTO subjects(catalog_key) VALUES (NEW.catalog_key) ON CONFLICT(catalog_key) DO NOTHING;
END;

-- Typed journals retain their own lifecycle constraints. These read models
-- expose a single timeline without duplicating any file or run records.
CREATE VIEW runs AS
SELECT 'scan' AS kind, id, state, started_at_ms, finished_at_ms, reason FROM library_scans
UNION ALL SELECT 'metadata', id, state, started_at_ms, finished_at_ms, reason FROM metadata_refresh_runs
UNION ALL SELECT 'subtitle', id, state, started_at_ms, finished_at_ms, reason FROM subtitle_runs;

CREATE VIEW file_writes AS
SELECT 'metadata' AS journal, id, run_id, kind, target_path, backup_path, sha256, bytes,
       outcome, NULL AS code, reason, at_ms FROM library_metadata_writes
UNION ALL SELECT 'subtitle', id, run_id, 'subtitle', target_path, backup_path, sha256, bytes,
       outcome, code, reason, at_ms FROM subtitle_writes
UNION ALL SELECT 'tag', id, run_id, 'tag', path, backup_path, NULL, NULL,
       outcome, NULL, reason, at_ms FROM library_tag_writes
UNION ALL SELECT 'move', id, run_id, kind, to_path, from_path, NULL, size_bytes,
       outcome, NULL, reason, at_ms FROM library_moves
UNION ALL SELECT 'recovery', id, NULL, kind, to_path, from_path, NULL, NULL,
       outcome, NULL, detail, at_ms FROM recovery_actions;

-- Media-server integrations live beside the rest of the record, with their
-- single credential sealed like provider secrets. The legacy JSON file is
-- imported by IntegrationConfigStore on first use.
CREATE TABLE integrations (
  id               TEXT    PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
  kind             TEXT    NOT NULL CHECK (kind IN ('jellyfin','emby','plex','kodi','qbittorrent')),
  name             TEXT    NOT NULL CHECK (length(name) > 0),
  base_url         TEXT    NOT NULL CHECK (length(base_url) > 0),
  username         TEXT,
  category         TEXT,
  playlist_user_id TEXT,
  enabled          INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  secret_envelope  TEXT    NOT NULL CHECK (
                     substr(secret_envelope, 1, 3) = 'v1:'
                     OR substr(secret_envelope, 1, 15) = 'freebootarr:v2:'
                   ),
  created_at_ms    INTEGER NOT NULL,
  updated_at_ms    INTEGER NOT NULL,
  created_by       TEXT    NOT NULL CHECK (length(created_by) > 0),
  created_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', created_at_ms / 1000.0, 'unixepoch')),
  updated_at TEXT AS (strftime('%Y-%m-%dT%H:%M:%fZ', updated_at_ms / 1000.0, 'unixepoch')),
  CHECK (created_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (updated_at_ms BETWEEN -62167219200000 AND 253402300799999),
  CHECK (updated_at_ms >= created_at_ms)
) STRICT;
