CREATE TABLE comparison (
  comparison_id TEXT PRIMARY KEY,
  old_feed_id TEXT NOT NULL REFERENCES feed (feed_id),
  new_feed_id TEXT NOT NULL REFERENCES feed (feed_id),
  purpose TEXT NOT NULL CHECK (purpose IN ('consultation', 'annual_change', 'backtest')),
  pipeline_version TEXT NOT NULL,
  UNIQUE (old_feed_id, new_feed_id, pipeline_version),
  CHECK (old_feed_id <> new_feed_id)
);

CREATE TABLE timetable_snapshot (
  timetable_year INTEGER NOT NULL,
  format TEXT NOT NULL CHECK (format IN ('gtfs', 'hrdf', 'netex')),
  role TEXT NOT NULL CHECK (role IN ('draft', 'final_at_publication', 'final_at_change')),
  feed_id TEXT NOT NULL UNIQUE REFERENCES feed (feed_id),
  definitive_on DATE NOT NULL,
  starts_on DATE NOT NULL,
  PRIMARY KEY (timetable_year, format, role),
  CHECK (definitive_on < starts_on)
);

CREATE TABLE matching_rule (
  comparison_id TEXT PRIMARY KEY REFERENCES comparison (comparison_id),
  moved_over_m INTEGER NOT NULL CHECK (moved_over_m > 0),
  shift_limit_s INTEGER NOT NULL CHECK (shift_limit_s > 0),
  skipped_call_s INTEGER NOT NULL CHECK (skipped_call_s > 0),
  split_end_s INTEGER NOT NULL CHECK (split_end_s > 0),
  max_date_offset_weeks INTEGER NOT NULL CHECK (max_date_offset_weeks >= 0),
  min_line_overlap DOUBLE NOT NULL CHECK (min_line_overlap > 0 AND min_line_overlap <= 1),
  min_line_margin DOUBLE NOT NULL CHECK (min_line_margin > 0 AND min_line_margin <= 1),
  candidate_line_overlap DOUBLE NOT NULL CHECK (candidate_line_overlap > 0),
  basis TEXT NOT NULL,
  CHECK (candidate_line_overlap <= min_line_overlap)
);

CREATE TABLE calendar_canton (
  calendar_id TEXT NOT NULL,
  canton TEXT NOT NULL,
  PRIMARY KEY (calendar_id, canton)
);

CREATE TABLE day_type_member (
  feed_id TEXT NOT NULL REFERENCES feed (feed_id),
  calendar_id TEXT NOT NULL,
  date DATE NOT NULL,
  day_type TEXT NOT NULL CHECK (day_type IN ('weekday', 'saturday', 'sunday', 'excluded')),
  exclusion TEXT CHECK (exclusion IN ('public_holiday', 'cantons_disagree', 'outside_timetable_year')),
  shown_as_example BOOLEAN NOT NULL,
  method TEXT NOT NULL,
  pipeline_version TEXT NOT NULL,
  PRIMARY KEY (feed_id, calendar_id, date),
  CHECK ((day_type = 'excluded') = (exclusion IS NOT NULL)),
  CHECK (day_type <> 'excluded' OR NOT shown_as_example),
  CHECK (day_type <> 'weekday' OR isodow(date) <= 5),
  CHECK (day_type <> 'saturday' OR isodow(date) = 6),
  CHECK (day_type <> 'sunday' OR isodow(date) = 7)
);

CREATE TABLE evidence (
  evidence_id TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('old', 'new', 'reference')),
  source_file_hash TEXT NOT NULL REFERENCES raw_file (file_hash),
  source_row_ref TEXT NOT NULL,
  PRIMARY KEY (evidence_id, side, source_file_hash, source_row_ref)
);

CREATE TABLE stop_successor (
  from_number INTEGER NOT NULL,
  to_number INTEGER NOT NULL,
  source_file_hash TEXT NOT NULL REFERENCES raw_file (file_hash),
  source_row_ref TEXT NOT NULL,
  pipeline_version TEXT NOT NULL,
  PRIMARY KEY (from_number, to_number),
  CHECK (from_number <> to_number)
);

CREATE TABLE stop_match (
  comparison_id TEXT NOT NULL REFERENCES comparison (comparison_id),
  old_uid TEXT,
  new_uid TEXT,
  relation TEXT NOT NULL CHECK (relation IN ('same', 'renamed', 'moved', 'split', 'merged', 'only_old', 'only_new')),
  method TEXT NOT NULL CHECK (method IN ('stop_number', 'sloid', 'atlas_successor', 'similarity', 'manual', 'unmatched')),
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
  method TEXT NOT NULL CHECK (method IN ('slnid', 'similarity', 'manual', 'unmatched')),
  station_overlap DOUBLE CHECK (station_overlap > 0 AND station_overlap <= 1),
  runner_up_overlap DOUBLE NOT NULL CHECK (runner_up_overlap BETWEEN 0 AND 1),
  same_operator BOOLEAN,
  certain BOOLEAN NOT NULL,
  confidence DOUBLE NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  evidence_id TEXT NOT NULL,
  UNIQUE (comparison_id, old_uid, new_uid),
  CHECK ((old_uid IS NULL) = (relation = 'only_new')),
  CHECK ((new_uid IS NULL) = (relation = 'only_old')),
  CHECK ((method = 'unmatched') = (relation IN ('only_old', 'only_new'))),
  CHECK (relation NOT IN ('only_old', 'only_new') OR (station_overlap IS NULL AND same_operator IS NULL)),
  CHECK (relation IN ('only_old', 'only_new') OR (same_operator IS NOT NULL AND (NOT certain OR station_overlap IS NOT NULL)))
);

CREATE TABLE match_scope (
  comparison_id TEXT NOT NULL REFERENCES comparison (comparison_id),
  scope_id TEXT NOT NULL,
  calendar_id TEXT NOT NULL,
  PRIMARY KEY (comparison_id, scope_id)
);

CREATE TABLE scope_line (
  comparison_id TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('old', 'new')),
  line_uid TEXT NOT NULL,
  scope_id TEXT NOT NULL,
  PRIMARY KEY (comparison_id, side, line_uid),
  FOREIGN KEY (comparison_id, scope_id) REFERENCES match_scope (comparison_id, scope_id)
);

CREATE TABLE day_group (
  comparison_id TEXT NOT NULL,
  scope_id TEXT NOT NULL,
  day_group_id TEXT NOT NULL,
  day_type TEXT NOT NULL CHECK (day_type IN ('weekday', 'saturday', 'sunday')),
  PRIMARY KEY (comparison_id, day_group_id),
  UNIQUE (comparison_id, scope_id, day_group_id),
  FOREIGN KEY (comparison_id, scope_id) REFERENCES match_scope (comparison_id, scope_id)
);

CREATE TABLE date_pair (
  comparison_id TEXT NOT NULL,
  scope_id TEXT NOT NULL,
  old_date DATE,
  new_date DATE,
  day_group_id TEXT,
  unpaired_reason TEXT CHECK (unpaired_reason IN ('day_type_excluded', 'no_counterpart_date')),
  UNIQUE (comparison_id, scope_id, old_date),
  UNIQUE (comparison_id, scope_id, new_date),
  FOREIGN KEY (comparison_id, scope_id) REFERENCES match_scope (comparison_id, scope_id),
  FOREIGN KEY (comparison_id, scope_id, day_group_id) REFERENCES day_group (comparison_id, scope_id, day_group_id),
  CHECK (old_date IS NOT NULL OR new_date IS NOT NULL),
  CHECK ((old_date IS NOT NULL AND new_date IS NOT NULL) = (day_group_id IS NOT NULL)),
  CHECK ((day_group_id IS NULL) = (unpaired_reason IS NOT NULL)),
  CHECK (isodow(old_date) = isodow(new_date))
);

CREATE TABLE trip_match (
  comparison_id TEXT NOT NULL,
  match_id TEXT NOT NULL,
  day_group_id TEXT NOT NULL,
  old_uid TEXT,
  old_from_seq INTEGER,
  old_to_seq INTEGER,
  new_uid TEXT,
  new_from_seq INTEGER,
  new_to_seq INTEGER,
  relation TEXT NOT NULL CHECK (relation IN ('same', 'changed', 'only_old', 'only_new')),
  method TEXT NOT NULL CHECK (method IN ('assignment', 'replaced', 'interval', 'interval_in_one_feed', 'unmatched')),
  counterpart_certain BOOLEAN NOT NULL,
  confidence DOUBLE NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  evidence_id TEXT NOT NULL,
  PRIMARY KEY (comparison_id, match_id),
  UNIQUE (comparison_id, day_group_id, old_uid, old_from_seq),
  UNIQUE (comparison_id, day_group_id, new_uid, new_from_seq),
  FOREIGN KEY (comparison_id, day_group_id) REFERENCES day_group (comparison_id, day_group_id),
  CHECK ((old_uid IS NULL) = (relation = 'only_new')),
  CHECK ((new_uid IS NULL) = (relation = 'only_old')),
  CHECK ((old_uid IS NULL) = (old_from_seq IS NULL)),
  CHECK ((old_uid IS NULL) = (old_to_seq IS NULL)),
  CHECK ((new_uid IS NULL) = (new_from_seq IS NULL)),
  CHECK ((new_uid IS NULL) = (new_to_seq IS NULL)),
  CHECK (old_from_seq < old_to_seq),
  CHECK (new_from_seq < new_to_seq),
  CHECK ((method IN ('unmatched', 'interval_in_one_feed')) = (relation IN ('only_old', 'only_new'))),
  CHECK (method <> 'replaced' OR relation = 'changed')
);

CREATE TABLE skipped_call (
  comparison_id TEXT NOT NULL,
  match_id TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('old', 'new')),
  seq INTEGER NOT NULL,
  PRIMARY KEY (comparison_id, match_id, side, seq),
  FOREIGN KEY (comparison_id, match_id) REFERENCES trip_match (comparison_id, match_id)
);
