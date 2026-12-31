CREATE TABLE municipality (
  bfs_nr INTEGER NOT NULL,
  ref_date DATE NOT NULL,
  name TEXT NOT NULL,
  canton TEXT NOT NULL,
  geom_wkb BLOB NOT NULL,
  source_file_hash TEXT NOT NULL REFERENCES raw_file (file_hash),
  source_row_ref TEXT NOT NULL,
  pipeline_version TEXT NOT NULL,
  PRIMARY KEY (bfs_nr, ref_date)
);

CREATE TABLE municipality_crosswalk (
  old_bfs INTEGER NOT NULL,
  new_bfs INTEGER NOT NULL,
  valid_from DATE NOT NULL,
  relation TEXT NOT NULL CHECK (relation IN ('renumbered', 'merged_into', 'split_into', 'boundary_change')),
  source_file_hash TEXT NOT NULL REFERENCES raw_file (file_hash),
  source_row_ref TEXT NOT NULL,
  pipeline_version TEXT NOT NULL,
  PRIMARY KEY (old_bfs, new_bfs, valid_from)
);

CREATE TABLE regional_centre (
  bfs_nr INTEGER NOT NULL,
  centre_bfs_nr INTEGER NOT NULL,
  ref_date DATE NOT NULL,
  list_version TEXT NOT NULL,
  basis TEXT NOT NULL,
  PRIMARY KEY (bfs_nr, centre_bfs_nr, list_version),
  FOREIGN KEY (bfs_nr, ref_date) REFERENCES municipality (bfs_nr, ref_date),
  FOREIGN KEY (centre_bfs_nr, ref_date) REFERENCES municipality (bfs_nr, ref_date)
);

CREATE TABLE stop_municipality (
  feed_id TEXT NOT NULL,
  stop_uid TEXT NOT NULL,
  bfs_nr INTEGER NOT NULL,
  ref_date DATE NOT NULL,
  relation TEXT NOT NULL CHECK (relation IN ('inside', 'walkable')),
  walk_s INTEGER CHECK (walk_s >= 0),
  pipeline_version TEXT NOT NULL,
  PRIMARY KEY (feed_id, stop_uid, bfs_nr, ref_date),
  FOREIGN KEY (feed_id, stop_uid) REFERENCES stop (feed_id, stop_uid),
  FOREIGN KEY (bfs_nr, ref_date) REFERENCES municipality (bfs_nr, ref_date),
  CHECK ((relation = 'walkable') = (walk_s IS NOT NULL))
);

CREATE TABLE municipality_metric (
  comparison_id TEXT NOT NULL REFERENCES comparison (comparison_id),
  bfs_nr INTEGER NOT NULL,
  ref_date DATE NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('inside', 'reachable')),
  day_type TEXT NOT NULL CHECK (day_type IN ('weekday', 'saturday', 'sunday')),
  metric TEXT NOT NULL CHECK (metric IN (
    'journeys_serving', 'stop_departures', 'first_departure', 'last_departure',
    'last_direct_from_centre', 'median_headway', 'longest_gap', 'operating_hours'
  )),
  qualifier TEXT NOT NULL,
  old_state TEXT NOT NULL CHECK (old_state IN ('value', 'no_service', 'unknown')),
  old_value DOUBLE,
  new_state TEXT NOT NULL CHECK (new_state IN ('value', 'no_service', 'unknown')),
  new_value DOUBLE,
  comparable BOOLEAN NOT NULL,
  reason TEXT CHECK (reason IN (
    'outside_draft_coverage', 'trips_may_be_missing', 'low_match_confidence',
    'municipal_status_changed', 'differs_between_dates', 'source_missing'
  )),
  evidence_id TEXT NOT NULL,
  pipeline_version TEXT NOT NULL,
  PRIMARY KEY (comparison_id, bfs_nr, scope, day_type, metric, qualifier),
  FOREIGN KEY (bfs_nr, ref_date) REFERENCES municipality (bfs_nr, ref_date),
  CHECK ((old_state = 'value') = (old_value IS NOT NULL)),
  CHECK ((new_state = 'value') = (new_value IS NOT NULL)),
  CHECK (comparable = (reason IS NULL)),
  CHECK (NOT comparable OR (old_state <> 'unknown' AND new_state <> 'unknown'))
);

CREATE TABLE direct_destination (
  comparison_id TEXT NOT NULL REFERENCES comparison (comparison_id),
  bfs_nr INTEGER NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('inside', 'reachable')),
  day_type TEXT NOT NULL CHECK (day_type IN ('weekday', 'saturday', 'sunday')),
  destination_kind TEXT NOT NULL CHECK (destination_kind IN ('municipality', 'foreign_place')),
  destination_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('gained', 'lost', 'kept', 'not_comparable')),
  evidence_id TEXT NOT NULL,
  pipeline_version TEXT NOT NULL,
  PRIMARY KEY (comparison_id, bfs_nr, scope, day_type, destination_kind, destination_id)
);
