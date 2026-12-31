CREATE TABLE comparison (
  comparison_id TEXT PRIMARY KEY,
  old_feed_id TEXT NOT NULL REFERENCES feed (feed_id),
  new_feed_id TEXT NOT NULL REFERENCES feed (feed_id),
  purpose TEXT NOT NULL CHECK (purpose IN ('consultation', 'annual_change', 'backtest')),
  pipeline_version TEXT NOT NULL,
  UNIQUE (old_feed_id, new_feed_id, pipeline_version),
  CHECK (old_feed_id <> new_feed_id)
);

CREATE TABLE day_type_member (
  feed_id TEXT NOT NULL REFERENCES feed (feed_id),
  canton TEXT NOT NULL,
  date DATE NOT NULL,
  day_type TEXT NOT NULL CHECK (day_type IN ('weekday', 'saturday', 'sunday', 'excluded')),
  exclusion TEXT,
  shown_as_example BOOLEAN NOT NULL,
  method TEXT NOT NULL,
  pipeline_version TEXT NOT NULL,
  PRIMARY KEY (feed_id, canton, date),
  CHECK ((day_type = 'excluded') = (exclusion IS NOT NULL)),
  CHECK (day_type <> 'excluded' OR NOT shown_as_example)
);

CREATE TABLE stop_match (
  comparison_id TEXT NOT NULL REFERENCES comparison (comparison_id),
  old_uid TEXT,
  new_uid TEXT,
  relation TEXT NOT NULL CHECK (relation IN ('same', 'renamed', 'moved', 'split', 'merged', 'only_old', 'only_new')),
  method TEXT NOT NULL CHECK (method IN ('sloid', 'stop_number', 'atlas_successor', 'similarity', 'manual', 'unmatched')),
  confidence DOUBLE NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  evidence_id TEXT NOT NULL,
  UNIQUE (comparison_id, old_uid, new_uid),
  CHECK ((old_uid IS NULL) = (relation = 'only_new')),
  CHECK ((new_uid IS NULL) = (relation = 'only_old')),
  CHECK ((method = 'unmatched') = (relation IN ('only_old', 'only_new')))
);

CREATE TABLE line_match (
  comparison_id TEXT NOT NULL REFERENCES comparison (comparison_id),
  old_uid TEXT,
  new_uid TEXT,
  relation TEXT NOT NULL CHECK (relation IN ('same', 'renumbered', 'split', 'merged', 'only_old', 'only_new')),
  method TEXT NOT NULL,
  confidence DOUBLE NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  evidence_id TEXT NOT NULL,
  UNIQUE (comparison_id, old_uid, new_uid),
  CHECK ((old_uid IS NULL) = (relation = 'only_new')),
  CHECK ((new_uid IS NULL) = (relation = 'only_old'))
);

CREATE TABLE pattern_match (
  comparison_id TEXT NOT NULL REFERENCES comparison (comparison_id),
  old_uid TEXT,
  new_uid TEXT,
  relation TEXT NOT NULL CHECK (relation IN ('same', 'extended', 'shortened', 'detoured', 'only_old', 'only_new')),
  method TEXT NOT NULL,
  confidence DOUBLE NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  evidence_id TEXT NOT NULL,
  UNIQUE (comparison_id, old_uid, new_uid),
  CHECK ((old_uid IS NULL) = (relation = 'only_new')),
  CHECK ((new_uid IS NULL) = (relation = 'only_old'))
);

CREATE TABLE trip_match (
  comparison_id TEXT NOT NULL REFERENCES comparison (comparison_id),
  old_date DATE NOT NULL,
  new_date DATE NOT NULL,
  old_uid TEXT,
  new_uid TEXT,
  relation TEXT NOT NULL CHECK (relation IN ('same', 'changed', 'only_old', 'only_new')),
  method TEXT NOT NULL,
  confidence DOUBLE NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  evidence_id TEXT NOT NULL,
  UNIQUE (comparison_id, old_date, new_date, old_uid),
  UNIQUE (comparison_id, old_date, new_date, new_uid),
  CHECK ((old_uid IS NULL) = (relation = 'only_new')),
  CHECK ((new_uid IS NULL) = (relation = 'only_old'))
);

CREATE TABLE evidence (
  evidence_id TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('old', 'new')),
  source_file_hash TEXT NOT NULL REFERENCES raw_file (file_hash),
  source_row_ref TEXT NOT NULL,
  PRIMARY KEY (evidence_id, side, source_file_hash, source_row_ref)
);
