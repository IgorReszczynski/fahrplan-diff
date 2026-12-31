CREATE TABLE coverage (
  comparison_id TEXT NOT NULL REFERENCES comparison (comparison_id),
  old_line_uid TEXT NOT NULL,
  operator_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN (
    'complete', 'trips_may_be_missing', 'absent_voluntary', 'absent_unexplained', 'line_match_uncertain'
  )),
  basis TEXT NOT NULL,
  evidence_id TEXT NOT NULL,
  PRIMARY KEY (comparison_id, old_line_uid),
  UNIQUE (comparison_id, old_line_uid, status)
);

CREATE TABLE change_event (
  event_id TEXT PRIMARY KEY,
  comparison_id TEXT NOT NULL REFERENCES comparison (comparison_id),
  type TEXT NOT NULL CHECK (type IN (
    'trip_removed', 'trip_added', 'trip_shifted', 'trip_faster', 'trip_slower',
    'trip_extended', 'trip_shortened', 'call_removed', 'call_added',
    'line_removed', 'line_added', 'line_renumbered',
    'stop_closed', 'stop_opened', 'stop_moved', 'stop_renamed',
    'not_in_draft'
  )),
  day_type TEXT NOT NULL CHECK (day_type IN ('weekday', 'saturday', 'sunday')),
  old_line_uid TEXT,
  old_ref TEXT,
  new_ref TEXT,
  magnitude DOUBLE,
  magnitude_unit TEXT CHECK (magnitude_unit IN ('seconds', 'trips', 'calls', 'metres')),
  coverage_status TEXT,
  confidence DOUBLE NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  evidence_id TEXT NOT NULL,
  pipeline_version TEXT NOT NULL,
  FOREIGN KEY (comparison_id, old_line_uid, coverage_status) REFERENCES coverage (comparison_id, old_line_uid, status),
  CHECK (old_ref IS NOT NULL OR new_ref IS NOT NULL),
  CHECK ((old_line_uid IS NULL) = (coverage_status IS NULL)),
  CHECK (type NOT IN ('trip_removed', 'trip_shortened', 'call_removed', 'line_removed') OR (coverage_status IS NOT NULL AND coverage_status = 'complete')),
  CHECK ((magnitude IS NULL) = (magnitude_unit IS NULL)),
  CHECK (type <> 'not_in_draft' OR (coverage_status IS NOT NULL AND coverage_status <> 'complete'))
);

CREATE TABLE residual (
  comparison_id TEXT NOT NULL REFERENCES comparison (comparison_id),
  day_type TEXT NOT NULL CHECK (day_type IN ('weekday', 'saturday', 'sunday')),
  side TEXT NOT NULL CHECK (side IN ('old', 'new')),
  trip_uid TEXT NOT NULL,
  seq INTEGER NOT NULL,
  stage TEXT NOT NULL,
  evidence_id TEXT NOT NULL,
  PRIMARY KEY (comparison_id, day_type, side, trip_uid, seq)
);
