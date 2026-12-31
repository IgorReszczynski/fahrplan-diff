CREATE TYPE change_type AS ENUM (
  'trip_removed', 'trip_replaced', 'trip_added', 'trip_shifted', 'trip_faster', 'trip_slower',
  'trip_dates_moved', 'trip_extended', 'trip_shortened', 'call_removed', 'call_added', 'call_use_changed', 'nearest_trip_differs',
  'through_running_added', 'through_running_removed',
  'line_removed', 'line_added', 'line_renumbered',
  'stop_closed', 'stop_opened', 'stop_moved', 'stop_renamed',
  'not_in_draft'
);

CREATE TABLE coverage_rule (
  comparison_id TEXT PRIMARY KEY REFERENCES comparison (comparison_id),
  min_absent_years INTEGER NOT NULL CHECK (min_absent_years >= 2),
  min_checked_departures BIGINT NOT NULL CHECK (min_checked_departures > 0),
  max_missing_share DOUBLE NOT NULL CHECK (max_missing_share >= 0 AND max_missing_share < 1),
  basis TEXT NOT NULL
);

CREATE TABLE draft_presence (
  timetable_year INTEGER NOT NULL,
  operator_key TEXT NOT NULL,
  in_draft BOOLEAN NOT NULL,
  in_final BOOLEAN NOT NULL,
  evidence_id TEXT NOT NULL,
  PRIMARY KEY (timetable_year, operator_key),
  CHECK (in_draft OR in_final)
);

CREATE TABLE line_confirmation (
  old_feed_id TEXT NOT NULL,
  old_line_uid TEXT NOT NULL,
  draft_feed_id TEXT NOT NULL REFERENCES feed (feed_id),
  confirmed_by TEXT NOT NULL CHECK (confirmed_by IN (
    'operator',
    'AG', 'AI', 'AR', 'BE', 'BL', 'BS', 'FR', 'GE', 'GL', 'GR', 'JU', 'LU', 'NE',
    'NW', 'OW', 'SG', 'SH', 'SO', 'SZ', 'TG', 'TI', 'UR', 'VD', 'VS', 'ZG', 'ZH'
  )),
  operator_id TEXT,
  confirmed_on DATE NOT NULL,
  answer TEXT NOT NULL CHECK (answer IN ('as_drafted', 'draft_incomplete')),
  has_replacement BOOLEAN NOT NULL,
  evidence_id TEXT NOT NULL,
  PRIMARY KEY (old_feed_id, old_line_uid, draft_feed_id, confirmed_by, confirmed_on),
  FOREIGN KEY (old_feed_id, old_line_uid) REFERENCES line (feed_id, line_uid),
  FOREIGN KEY (old_feed_id, operator_id) REFERENCES operator (feed_id, operator_id),
  CHECK ((confirmed_by = 'operator') = (operator_id IS NOT NULL))
);

CREATE TABLE line_replacement (
  old_feed_id TEXT NOT NULL,
  old_line_uid TEXT NOT NULL,
  draft_feed_id TEXT NOT NULL,
  confirmed_by TEXT NOT NULL,
  confirmed_on DATE NOT NULL,
  public_name TEXT NOT NULL,
  draft_line_uid TEXT,
  PRIMARY KEY (old_feed_id, old_line_uid, draft_feed_id, confirmed_by, confirmed_on, public_name),
  FOREIGN KEY (old_feed_id, old_line_uid, draft_feed_id, confirmed_by, confirmed_on)
    REFERENCES line_confirmation (old_feed_id, old_line_uid, draft_feed_id, confirmed_by, confirmed_on),
  FOREIGN KEY (draft_feed_id, draft_line_uid) REFERENCES line (feed_id, line_uid)
);

CREATE TABLE coverage (
  comparison_id TEXT NOT NULL REFERENCES comparison (comparison_id),
  old_line_uid TEXT NOT NULL,
  operator_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN (
    'complete', 'unconfirmed', 'replacement_not_in_draft', 'trips_may_be_missing', 'absent_voluntary', 'absent_unexplained', 'line_match_uncertain'
  )),
  basis TEXT NOT NULL,
  evidence_id TEXT NOT NULL,
  PRIMARY KEY (comparison_id, old_line_uid),
  UNIQUE (comparison_id, old_line_uid, status)
);

CREATE TABLE stop_coverage (
  comparison_id TEXT NOT NULL REFERENCES comparison (comparison_id),
  old_stop_uid TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('complete', 'incomplete')),
  evidence_id TEXT NOT NULL,
  PRIMARY KEY (comparison_id, old_stop_uid),
  UNIQUE (comparison_id, old_stop_uid, status)
);

CREATE TABLE change_event (
  event_id TEXT PRIMARY KEY,
  comparison_id TEXT NOT NULL REFERENCES comparison (comparison_id),
  type change_type NOT NULL,
  day_type TEXT NOT NULL CHECK (day_type IN ('weekday', 'saturday', 'sunday')),
  dates_affected INTEGER NOT NULL CHECK (dates_affected > 0),
  dates_compared INTEGER NOT NULL,
  old_line_uid TEXT,
  coverage_status TEXT,
  old_stop_uid TEXT,
  stop_coverage_status TEXT,
  old_ref TEXT,
  new_ref TEXT,
  magnitude DOUBLE,
  magnitude_unit TEXT CHECK (magnitude_unit IN ('seconds', 'trips', 'calls', 'dates', 'metres')),
  confidence DOUBLE NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  evidence_id TEXT NOT NULL,
  pipeline_version TEXT NOT NULL,
  UNIQUE (comparison_id, event_id),
  FOREIGN KEY (comparison_id, old_line_uid, coverage_status) REFERENCES coverage (comparison_id, old_line_uid, status),
  FOREIGN KEY (comparison_id, old_stop_uid, stop_coverage_status) REFERENCES stop_coverage (comparison_id, old_stop_uid, status),
  CHECK (dates_affected <= dates_compared),
  CHECK (old_ref IS NOT NULL OR new_ref IS NOT NULL),
  CHECK ((old_line_uid IS NULL) = (coverage_status IS NULL)),
  CHECK ((old_stop_uid IS NULL) = (stop_coverage_status IS NULL)),
  CHECK ((magnitude IS NULL) = (magnitude_unit IS NULL)),
  CHECK (coalesce(coverage_status, '') <> 'line_match_uncertain'),
  CHECK (
    CASE
      WHEN type IN (
        'trip_added', 'trip_extended', 'call_added', 'line_added', 'line_renumbered', 'through_running_added',
        'stop_opened', 'stop_moved', 'stop_renamed'
      ) THEN true
      WHEN type = 'nearest_trip_differs'
        THEN coalesce(coverage_status IN ('unconfirmed', 'replacement_not_in_draft', 'trips_may_be_missing'), false)
      WHEN type = 'not_in_draft' THEN coalesce(coverage_status <> 'complete', false)
      WHEN type = 'stop_closed' THEN coalesce(stop_coverage_status = 'complete', false)
      ELSE coalesce(coverage_status = 'complete', false)
    END
  )
);

CREATE TABLE event_match (
  comparison_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  match_id TEXT NOT NULL,
  PRIMARY KEY (comparison_id, event_id, match_id),
  FOREIGN KEY (comparison_id, event_id) REFERENCES change_event (comparison_id, event_id),
  FOREIGN KEY (comparison_id, match_id) REFERENCES trip_match (comparison_id, match_id)
);

CREATE TABLE residual (
  comparison_id TEXT NOT NULL,
  match_id TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('line_match_uncertain', 'interval_in_one_feed', 'no_rule')),
  PRIMARY KEY (comparison_id, match_id),
  FOREIGN KEY (comparison_id, match_id) REFERENCES trip_match (comparison_id, match_id)
);

CREATE TABLE draft_outcome (
  claim_comparison_id TEXT NOT NULL,
  truth_comparison_id TEXT NOT NULL REFERENCES comparison (comparison_id),
  old_line_uid TEXT NOT NULL,
  day_type TEXT NOT NULL CHECK (day_type IN ('weekday', 'saturday', 'sunday')),
  in_draft BOOLEAN NOT NULL,
  in_final BOOLEAN NOT NULL,
  departures BIGINT NOT NULL CHECK (departures > 0),
  PRIMARY KEY (claim_comparison_id, truth_comparison_id, old_line_uid, day_type, in_draft, in_final),
  FOREIGN KEY (claim_comparison_id, old_line_uid) REFERENCES coverage (comparison_id, old_line_uid),
  CHECK (claim_comparison_id <> truth_comparison_id)
);

CREATE VIEW draft_cut_count AS
SELECT
  o.claim_comparison_id,
  o.truth_comparison_id,
  o.day_type,
  coalesce(sum(o.departures) FILTER (NOT o.in_draft AND c.status = 'complete'), 0) AS stated_cuts,
  coalesce(sum(o.departures) FILTER (NOT o.in_draft AND c.status = 'complete' AND o.in_final), 0) AS false_cuts,
  coalesce(sum(o.departures) FILTER (NOT o.in_draft), 0) AS cuts_without_mask,
  coalesce(sum(o.departures) FILTER (NOT o.in_draft AND o.in_final), 0) AS false_cuts_without_mask,
  coalesce(sum(o.departures) FILTER (NOT o.in_final AND (o.in_draft OR c.status <> 'complete')), 0) AS missed_cuts
FROM draft_outcome o
JOIN coverage c ON c.comparison_id = o.claim_comparison_id AND c.old_line_uid = o.old_line_uid
GROUP BY ALL;
