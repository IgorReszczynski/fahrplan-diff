CREATE TABLE municipality (
  bfs_nr INTEGER NOT NULL CHECK (bfs_nr BETWEEN 1 AND 6999),
  ref_date DATE NOT NULL,
  name TEXT NOT NULL,
  canton TEXT NOT NULL CHECK (canton IN (
    'AG', 'AI', 'AR', 'BE', 'BL', 'BS', 'FR', 'GE', 'GL', 'GR', 'JU', 'LU', 'NE',
    'NW', 'OW', 'SG', 'SH', 'SO', 'SZ', 'TG', 'TI', 'UR', 'VD', 'VS', 'ZG', 'ZH'
  )),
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

CREATE TABLE municipal_status (
  comparison_id TEXT NOT NULL REFERENCES comparison (comparison_id),
  ref_date DATE NOT NULL,
  as_of DATE NOT NULL,
  boundary_file_hash TEXT NOT NULL REFERENCES raw_file (file_hash),
  joint_stop_shift_m INTEGER NOT NULL CHECK (joint_stop_shift_m >= 0),
  day_cut_s INTEGER NOT NULL CHECK (day_cut_s BETWEEN 0 AND 86399),
  min_date_share DOUBLE NOT NULL CHECK (min_date_share > 0.5 AND min_date_share <= 1),
  pipeline_version TEXT NOT NULL,
  PRIMARY KEY (comparison_id, ref_date),
  CHECK (ref_date <= as_of)
);

CREATE TABLE place (
  ref_date DATE NOT NULL,
  place_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('municipality', 'foreign')),
  bfs_nr INTEGER,
  name TEXT NOT NULL,
  country TEXT NOT NULL,
  source_file_hash TEXT NOT NULL REFERENCES raw_file (file_hash),
  source_row_ref TEXT NOT NULL,
  pipeline_version TEXT NOT NULL,
  PRIMARY KEY (ref_date, place_id),
  UNIQUE (ref_date, country, name),
  FOREIGN KEY (bfs_nr, ref_date) REFERENCES municipality (bfs_nr, ref_date),
  CHECK ((kind = 'municipality') = (bfs_nr IS NOT NULL)),
  CHECK ((kind = 'municipality') = (country = 'CH')),
  CHECK (kind = 'foreign' OR place_id = 'bfs:' || bfs_nr),
  CHECK (kind = 'municipality' OR place_id NOT LIKE 'bfs:%')
);

CREATE TABLE stop_place (
  comparison_id TEXT NOT NULL,
  ref_date DATE NOT NULL,
  feed_id TEXT NOT NULL,
  stop_uid TEXT NOT NULL,
  place_id TEXT NOT NULL,
  basis TEXT NOT NULL CHECK (basis IN ('inside_polygon', 'joint_with_matched_stop', 'lake_shore', 'manual')),
  pipeline_version TEXT NOT NULL,
  PRIMARY KEY (comparison_id, ref_date, feed_id, stop_uid),
  FOREIGN KEY (comparison_id, ref_date) REFERENCES municipal_status (comparison_id, ref_date),
  FOREIGN KEY (feed_id, stop_uid) REFERENCES stop (feed_id, stop_uid),
  FOREIGN KEY (ref_date, place_id) REFERENCES place (ref_date, place_id)
);

CREATE TABLE regional_centre (
  list_id TEXT NOT NULL,
  ref_date DATE NOT NULL,
  bfs_nr INTEGER NOT NULL,
  centre_place_id TEXT NOT NULL,
  source_url TEXT NOT NULL,
  PRIMARY KEY (list_id, ref_date, bfs_nr, centre_place_id),
  FOREIGN KEY (bfs_nr, ref_date) REFERENCES municipality (bfs_nr, ref_date),
  FOREIGN KEY (ref_date, centre_place_id) REFERENCES place (ref_date, place_id),
  CHECK (centre_place_id <> 'bfs:' || bfs_nr)
);

CREATE TABLE time_band (
  band TEXT PRIMARY KEY,
  start_s INTEGER NOT NULL CHECK (start_s >= 0),
  end_s INTEGER NOT NULL,
  CHECK (start_s < end_s)
);

CREATE TABLE municipality_line (
  comparison_id TEXT NOT NULL,
  ref_date DATE NOT NULL,
  bfs_nr INTEGER NOT NULL,
  scope TEXT NOT NULL CHECK (scope = 'inside'),
  line_side TEXT NOT NULL CHECK (line_side IN ('old', 'new')),
  line_uid TEXT NOT NULL,
  pipeline_version TEXT NOT NULL,
  PRIMARY KEY (comparison_id, ref_date, bfs_nr, scope, line_side, line_uid),
  FOREIGN KEY (comparison_id, ref_date) REFERENCES municipal_status (comparison_id, ref_date),
  FOREIGN KEY (bfs_nr, ref_date) REFERENCES municipality (bfs_nr, ref_date)
);

CREATE TABLE municipality_metric (
  comparison_id TEXT NOT NULL,
  ref_date DATE NOT NULL,
  bfs_nr INTEGER NOT NULL,
  scope TEXT NOT NULL CHECK (scope = 'inside'),
  day_type TEXT NOT NULL CHECK (day_type IN ('weekday', 'saturday', 'sunday')),
  metric TEXT NOT NULL CHECK (metric IN ('stop_departures', 'first_departure', 'last_departure')),
  old_state TEXT NOT NULL CHECK (old_state IN ('value', 'no_service', 'unknown')),
  old_value BIGINT CHECK (old_value >= 0),
  old_dates_holding INTEGER,
  old_dates_total INTEGER,
  new_state TEXT NOT NULL CHECK (new_state IN ('value', 'no_service', 'unknown')),
  new_value BIGINT CHECK (new_value >= 0),
  new_dates_holding INTEGER,
  new_dates_total INTEGER,
  comparable BOOLEAN NOT NULL,
  reason TEXT CHECK (reason IN (
    'source_missing', 'outside_draft_coverage', 'trips_may_be_missing', 'replacement_not_in_draft', 'unconfirmed',
    'low_match_confidence', 'differs_between_dates'
  )),
  confirmation TEXT NOT NULL CHECK (confirmation IN ('final', 'not_confirmed', 'confirmed')),
  evidence_id TEXT NOT NULL,
  pipeline_version TEXT NOT NULL,
  PRIMARY KEY (comparison_id, ref_date, bfs_nr, scope, day_type, metric),
  FOREIGN KEY (comparison_id, ref_date) REFERENCES municipal_status (comparison_id, ref_date),
  FOREIGN KEY (bfs_nr, ref_date) REFERENCES municipality (bfs_nr, ref_date),
  CHECK (metric <> 'stop_departures' OR old_value >= 1),
  CHECK (metric <> 'stop_departures' OR new_value >= 1),
  CHECK ((old_state = 'value') = (old_value IS NOT NULL)),
  CHECK ((new_state = 'value') = (new_value IS NOT NULL)),
  CHECK ((old_state = 'unknown') = (old_dates_total IS NULL)),
  CHECK ((new_state = 'unknown') = (new_dates_total IS NULL)),
  CHECK ((old_dates_holding IS NULL) = (old_dates_total IS NULL OR metric = 'stop_departures')),
  CHECK (old_dates_total >= 1),
  CHECK ((new_dates_holding IS NULL) = (new_dates_total IS NULL OR metric = 'stop_departures')),
  CHECK (new_dates_total >= 1),
  CHECK (old_dates_holding BETWEEN 1 AND old_dates_total),
  CHECK (new_dates_holding BETWEEN 1 AND new_dates_total),
  CHECK (comparable = (reason IS NULL)),
  CHECK (NOT comparable OR confirmation <> 'not_confirmed'),
  CHECK (NOT comparable OR (old_state <> 'unknown' AND new_state <> 'unknown'))
);

CREATE TABLE place_metric (
  comparison_id TEXT NOT NULL,
  ref_date DATE NOT NULL,
  bfs_nr INTEGER NOT NULL,
  scope TEXT NOT NULL CHECK (scope = 'inside'),
  day_type TEXT NOT NULL CHECK (day_type IN ('weekday', 'saturday', 'sunday')),
  place_id TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('to_place', 'from_place')),
  metric TEXT NOT NULL CHECK (metric IN ('direct_journeys', 'first_direct', 'last_direct')),
  old_state TEXT NOT NULL CHECK (old_state IN ('value', 'no_service', 'unknown')),
  old_value BIGINT CHECK (old_value >= 0),
  old_dates_holding INTEGER,
  old_dates_total INTEGER,
  new_state TEXT NOT NULL CHECK (new_state IN ('value', 'no_service', 'unknown')),
  new_value BIGINT CHECK (new_value >= 0),
  new_dates_holding INTEGER,
  new_dates_total INTEGER,
  comparable BOOLEAN NOT NULL,
  reason TEXT CHECK (reason IN (
    'source_missing', 'outside_draft_coverage', 'trips_may_be_missing', 'replacement_not_in_draft', 'unconfirmed',
    'low_match_confidence', 'differs_between_dates'
  )),
  confirmation TEXT NOT NULL CHECK (confirmation IN ('final', 'not_confirmed', 'confirmed')),
  evidence_id TEXT NOT NULL,
  pipeline_version TEXT NOT NULL,
  PRIMARY KEY (comparison_id, ref_date, bfs_nr, scope, day_type, place_id, direction, metric),
  FOREIGN KEY (comparison_id, ref_date) REFERENCES municipal_status (comparison_id, ref_date),
  FOREIGN KEY (bfs_nr, ref_date) REFERENCES municipality (bfs_nr, ref_date),
  FOREIGN KEY (ref_date, place_id) REFERENCES place (ref_date, place_id),
  CHECK (place_id <> 'bfs:' || bfs_nr),
  CHECK (metric <> 'direct_journeys' OR old_value >= 1),
  CHECK (metric <> 'direct_journeys' OR new_value >= 1),
  CHECK ((old_state = 'value') = (old_value IS NOT NULL)),
  CHECK ((new_state = 'value') = (new_value IS NOT NULL)),
  CHECK ((old_state = 'unknown') = (old_dates_total IS NULL)),
  CHECK ((new_state = 'unknown') = (new_dates_total IS NULL)),
  CHECK ((old_dates_holding IS NULL) = (old_dates_total IS NULL OR metric = 'direct_journeys')),
  CHECK (old_dates_total >= 1),
  CHECK ((new_dates_holding IS NULL) = (new_dates_total IS NULL OR metric = 'direct_journeys')),
  CHECK (new_dates_total >= 1),
  CHECK (old_dates_holding BETWEEN 1 AND old_dates_total),
  CHECK (new_dates_holding BETWEEN 1 AND new_dates_total),
  CHECK (comparable = (reason IS NULL)),
  CHECK (NOT comparable OR confirmation <> 'not_confirmed'),
  CHECK (NOT comparable OR (old_state <> 'unknown' AND new_state <> 'unknown'))
);

CREATE TABLE place_wait (
  comparison_id TEXT NOT NULL,
  ref_date DATE NOT NULL,
  bfs_nr INTEGER NOT NULL,
  scope TEXT NOT NULL CHECK (scope = 'inside'),
  day_type TEXT NOT NULL CHECK (day_type IN ('weekday', 'saturday', 'sunday')),
  place_id TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('to_place', 'from_place')),
  band TEXT NOT NULL REFERENCES time_band (band),
  old_state TEXT NOT NULL CHECK (old_state IN ('value', 'no_service', 'unknown')),
  old_value BIGINT CHECK (old_value >= 0),
  old_dates_holding INTEGER,
  old_dates_total INTEGER,
  new_state TEXT NOT NULL CHECK (new_state IN ('value', 'no_service', 'unknown')),
  new_value BIGINT CHECK (new_value >= 0),
  new_dates_holding INTEGER,
  new_dates_total INTEGER,
  comparable BOOLEAN NOT NULL,
  reason TEXT CHECK (reason IN (
    'source_missing', 'outside_draft_coverage', 'trips_may_be_missing', 'replacement_not_in_draft', 'unconfirmed',
    'low_match_confidence', 'differs_between_dates'
  )),
  confirmation TEXT NOT NULL CHECK (confirmation IN ('final', 'not_confirmed', 'confirmed')),
  evidence_id TEXT NOT NULL,
  pipeline_version TEXT NOT NULL,
  PRIMARY KEY (comparison_id, ref_date, bfs_nr, scope, day_type, place_id, direction, band),
  FOREIGN KEY (comparison_id, ref_date) REFERENCES municipal_status (comparison_id, ref_date),
  FOREIGN KEY (bfs_nr, ref_date) REFERENCES municipality (bfs_nr, ref_date),
  FOREIGN KEY (ref_date, place_id) REFERENCES place (ref_date, place_id),
  CHECK (place_id <> 'bfs:' || bfs_nr),
  CHECK ((old_state = 'value') = (old_value IS NOT NULL)),
  CHECK ((new_state = 'value') = (new_value IS NOT NULL)),
  CHECK ((old_state = 'unknown') = (old_dates_total IS NULL)),
  CHECK ((new_state = 'unknown') = (new_dates_total IS NULL)),
  CHECK ((old_dates_holding IS NULL) = (old_dates_total IS NULL)),
  CHECK ((new_dates_holding IS NULL) = (new_dates_total IS NULL)),
  CHECK (old_dates_holding BETWEEN 1 AND old_dates_total),
  CHECK (new_dates_holding BETWEEN 1 AND new_dates_total),
  CHECK (comparable = (reason IS NULL)),
  CHECK (NOT comparable OR confirmation <> 'not_confirmed'),
  CHECK (NOT comparable OR (old_state <> 'unknown' AND new_state <> 'unknown'))
);

CREATE TABLE interval_service (
  comparison_id TEXT NOT NULL,
  ref_date DATE NOT NULL,
  bfs_nr INTEGER NOT NULL,
  scope TEXT NOT NULL CHECK (scope = 'inside'),
  day_type TEXT NOT NULL CHECK (day_type IN ('weekday', 'saturday', 'sunday')),
  line_side TEXT NOT NULL CHECK (line_side IN ('old', 'new')),
  line_uid TEXT NOT NULL,
  metric TEXT NOT NULL CHECK (metric IN ('operating_start', 'operating_end', 'interval')),
  old_state TEXT NOT NULL CHECK (old_state IN ('value', 'no_service', 'unknown')),
  old_value BIGINT CHECK (old_value >= 0),
  old_dates_holding INTEGER,
  old_dates_total INTEGER,
  new_state TEXT NOT NULL CHECK (new_state IN ('value', 'no_service', 'unknown')),
  new_value BIGINT CHECK (new_value >= 0),
  new_dates_holding INTEGER,
  new_dates_total INTEGER,
  comparable BOOLEAN NOT NULL,
  reason TEXT CHECK (reason IN (
    'source_missing', 'outside_draft_coverage', 'trips_may_be_missing', 'replacement_not_in_draft', 'unconfirmed',
    'low_match_confidence', 'interval_only_in_one_feed', 'differs_between_dates'
  )),
  confirmation TEXT NOT NULL CHECK (confirmation IN ('final', 'not_confirmed', 'confirmed')),
  evidence_id TEXT NOT NULL,
  pipeline_version TEXT NOT NULL,
  PRIMARY KEY (comparison_id, ref_date, bfs_nr, scope, day_type, line_side, line_uid, metric),
  FOREIGN KEY (comparison_id, ref_date, bfs_nr, scope, line_side, line_uid)
    REFERENCES municipality_line (comparison_id, ref_date, bfs_nr, scope, line_side, line_uid),
  CHECK ((old_state = 'value') = (old_value IS NOT NULL)),
  CHECK ((new_state = 'value') = (new_value IS NOT NULL)),
  CHECK ((old_state = 'unknown') = (old_dates_total IS NULL)),
  CHECK ((new_state = 'unknown') = (new_dates_total IS NULL)),
  CHECK ((old_dates_holding IS NULL) = (old_dates_total IS NULL)),
  CHECK ((new_dates_holding IS NULL) = (new_dates_total IS NULL)),
  CHECK (old_dates_holding BETWEEN 1 AND old_dates_total),
  CHECK (new_dates_holding BETWEEN 1 AND new_dates_total),
  CHECK (comparable = (reason IS NULL)),
  CHECK (NOT comparable OR confirmation <> 'not_confirmed'),
  CHECK (NOT comparable OR (old_state <> 'unknown' AND new_state <> 'unknown'))
);

CREATE TABLE direct_destination (
  comparison_id TEXT NOT NULL,
  ref_date DATE NOT NULL,
  bfs_nr INTEGER NOT NULL,
  scope TEXT NOT NULL CHECK (scope = 'inside'),
  day_type TEXT NOT NULL CHECK (day_type IN ('weekday', 'saturday', 'sunday')),
  place_id TEXT NOT NULL,
  old_dates_served INTEGER CHECK (old_dates_served >= 0),
  old_dates_total INTEGER,
  old_trips BIGINT,
  old_linked_trips BIGINT,
  new_dates_served INTEGER CHECK (new_dates_served >= 0),
  new_dates_total INTEGER,
  new_trips BIGINT,
  new_linked_trips BIGINT,
  status TEXT NOT NULL CHECK (status IN ('gained', 'lost', 'kept', 'not_comparable')),
  reason TEXT CHECK (reason IN (
    'source_missing', 'outside_draft_coverage', 'trips_may_be_missing', 'replacement_not_in_draft', 'unconfirmed',
    'low_match_confidence', 'link_only_in_one_feed'
  )),
  confirmation TEXT NOT NULL CHECK (confirmation IN ('final', 'not_confirmed', 'confirmed')),
  evidence_id TEXT NOT NULL,
  pipeline_version TEXT NOT NULL,
  PRIMARY KEY (comparison_id, ref_date, bfs_nr, scope, day_type, place_id),
  FOREIGN KEY (comparison_id, ref_date) REFERENCES municipal_status (comparison_id, ref_date),
  FOREIGN KEY (bfs_nr, ref_date) REFERENCES municipality (bfs_nr, ref_date),
  FOREIGN KEY (ref_date, place_id) REFERENCES place (ref_date, place_id),
  CHECK (place_id <> 'bfs:' || bfs_nr),
  CHECK ((old_dates_served IS NULL) = (old_dates_total IS NULL)),
  CHECK ((new_dates_served IS NULL) = (new_dates_total IS NULL)),
  CHECK (old_dates_served <= old_dates_total),
  CHECK (new_dates_served <= new_dates_total),
  CHECK ((old_dates_served IS NULL) = (old_trips IS NULL)),
  CHECK ((new_dates_served IS NULL) = (new_trips IS NULL)),
  CHECK ((old_dates_served = 0) = (old_trips = 0)),
  CHECK ((new_dates_served = 0) = (new_trips = 0)),
  CHECK (old_trips >= old_dates_served),
  CHECK (new_trips >= new_dates_served),
  CHECK ((old_trips IS NULL) = (old_linked_trips IS NULL)),
  CHECK ((new_trips IS NULL) = (new_linked_trips IS NULL)),
  CHECK (old_linked_trips BETWEEN 0 AND old_trips),
  CHECK (new_linked_trips BETWEEN 0 AND new_trips),
  CHECK (old_dates_total > 0),
  CHECK (new_dates_total > 0),
  CHECK ((status = 'not_comparable') = (reason IS NOT NULL)),
  CHECK (status = 'not_comparable' OR confirmation <> 'not_confirmed'),
  CHECK (status = 'not_comparable' OR (old_dates_total IS NOT NULL AND new_dates_total IS NOT NULL)),
  CHECK (status <> 'gained' OR (old_dates_served = 0 AND new_dates_served > 0)),
  CHECK (status <> 'lost' OR (old_dates_served > 0 AND new_dates_served = 0)),
  CHECK (status <> 'kept' OR (old_dates_served > 0 AND new_dates_served > 0)),
  CHECK (coalesce(reason, '') <> 'link_only_in_one_feed' OR coalesce((old_dates_served = 0) <> (new_dates_served = 0), false))
);

CREATE VIEW interval_line AS
WITH timed AS (
  SELECT DISTINCT f.feed_id, p.line_uid
  FROM trip_frequency f
  JOIN trip t USING (feed_id, trip_uid)
  JOIN pattern p USING (feed_id, pattern_uid)
)
SELECT c.comparison_id, 'old' AS line_side, t.line_uid
FROM comparison c
JOIN timed t ON t.feed_id = c.old_feed_id
UNION
SELECT c.comparison_id, 'new', t.line_uid
FROM comparison c
JOIN timed t ON t.feed_id = c.new_feed_id
UNION
SELECT m.comparison_id, 'old', m.old_uid
FROM line_match m
JOIN comparison c USING (comparison_id)
JOIN timed t ON t.feed_id = c.new_feed_id AND t.line_uid = m.new_uid
WHERE m.old_uid IS NOT NULL
UNION
SELECT m.comparison_id, 'new', m.new_uid
FROM line_match m
JOIN comparison c USING (comparison_id)
JOIN timed t ON t.feed_id = c.old_feed_id AND t.line_uid = m.old_uid
WHERE m.new_uid IS NOT NULL;

CREATE VIEW municipality_line_coverage AS
SELECT
  l.comparison_id,
  l.ref_date,
  l.bfs_nr,
  l.scope,
  l.line_uid,
  coalesce(v.status, 'no_coverage_row') AS status,
  NOT EXISTS (
    FROM interval_line i WHERE i.comparison_id = l.comparison_id AND i.line_side = 'old' AND i.line_uid = l.line_uid
  ) AS in_totals
FROM municipality_line l
LEFT JOIN coverage v ON v.comparison_id = l.comparison_id AND v.old_line_uid = l.line_uid
WHERE l.line_side = 'old';

CREATE VIEW match_place AS
SELECT DISTINCT m.comparison_id, p.ref_date, m.match_id, p.place_id
FROM trip_match m
JOIN comparison c USING (comparison_id)
JOIN call k
  ON (k.feed_id = c.old_feed_id AND k.trip_uid = m.old_uid AND k.seq BETWEEN m.old_from_seq AND m.old_to_seq)
  OR (k.feed_id = c.new_feed_id AND k.trip_uid = m.new_uid AND k.seq BETWEEN m.new_from_seq AND m.new_to_seq)
JOIN stop_place p ON p.comparison_id = m.comparison_id AND p.feed_id = k.feed_id AND p.stop_uid = k.stop_uid;

CREATE VIEW event_place AS
WITH line_stop AS (
  SELECT DISTINCT p.feed_id, p.line_uid, unnest(p.stop_sequence) AS stop_uid FROM pattern p
),
named AS (
  SELECT e.comparison_id, e.event_id, c.old_feed_id AS feed_id, e.old_stop_uid AS stop_uid
  FROM change_event e
  JOIN comparison c USING (comparison_id)
  WHERE e.old_stop_uid IS NOT NULL
  UNION
  SELECT e.comparison_id, e.event_id, c.new_feed_id, e.new_ref
  FROM change_event e
  JOIN comparison c USING (comparison_id)
  WHERE e.type IN ('stop_opened', 'stop_moved', 'stop_renamed') AND e.new_ref IS NOT NULL
  UNION
  SELECT e.comparison_id, e.event_id, s.feed_id, s.stop_uid
  FROM change_event e
  JOIN comparison c USING (comparison_id)
  JOIN line_stop s ON s.feed_id = c.old_feed_id AND s.line_uid = e.old_line_uid
  WHERE e.type IN ('line_removed', 'line_renumbered')
  UNION
  SELECT e.comparison_id, e.event_id, s.feed_id, s.stop_uid
  FROM change_event e
  JOIN comparison c USING (comparison_id)
  JOIN line_stop s ON s.feed_id = c.new_feed_id AND s.line_uid = e.new_ref
  WHERE e.type IN ('line_added', 'line_renumbered')
  UNION
  SELECT e.comparison_id, e.event_id, k.feed_id, k.stop_uid
  FROM change_event e
  JOIN comparison c USING (comparison_id)
  JOIN call k
    ON (k.feed_id = c.old_feed_id AND k.trip_uid = e.old_ref)
    OR (k.feed_id = c.new_feed_id AND k.trip_uid = e.new_ref)
  WHERE e.type IN ('through_running_removed', 'through_running_added')
)
SELECT DISTINCT n.comparison_id, p.ref_date, n.event_id, p.place_id
FROM named n
JOIN stop_place p USING (comparison_id, feed_id, stop_uid)
UNION
SELECT x.comparison_id, m.ref_date, x.event_id, m.place_id
FROM event_match x
JOIN match_place m USING (comparison_id, match_id);
