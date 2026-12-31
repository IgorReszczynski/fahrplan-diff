CREATE TABLE feed (
  feed_id TEXT PRIMARY KEY,
  timetable_year INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('final', 'draft')),
  format TEXT NOT NULL CHECK (format IN ('gtfs', 'hrdf', 'netex')),
  format_version TEXT NOT NULL,
  schema_date DATE,
  published_on DATE NOT NULL,
  valid_from DATE NOT NULL,
  valid_to DATE NOT NULL,
  source_file_hash TEXT NOT NULL REFERENCES raw_file (file_hash),
  pipeline_version TEXT NOT NULL,
  CHECK (valid_from <= valid_to)
);

CREATE TABLE operator (
  feed_id TEXT NOT NULL REFERENCES feed (feed_id),
  operator_id TEXT NOT NULL,
  name TEXT NOT NULL,
  sboid TEXT CHECK (regexp_full_match(sboid, 'ch:[1-9][0-9]*:sboid:[0-9A-Za-z_]+')),
  source_file_hash TEXT NOT NULL,
  source_row_ref TEXT NOT NULL,
  pipeline_version TEXT NOT NULL,
  PRIMARY KEY (feed_id, operator_id)
);

CREATE TABLE stop (
  feed_id TEXT NOT NULL REFERENCES feed (feed_id),
  stop_uid TEXT NOT NULL,
  level TEXT NOT NULL CHECK (level IN ('station', 'platform')),
  parent_uid TEXT,
  stop_number INTEGER CHECK (stop_number BETWEEN 1000000 AND 9999999),
  station_sloid TEXT CHECK (regexp_full_match(station_sloid, 'ch:1:sloid:[1-9][0-9]*')),
  platform_sloid TEXT CHECK (regexp_full_match(platform_sloid, 'ch:1:sloid:[1-9][0-9]*:([0-9]+:[0-9A-Z]*|:[0-9A-Z]+)')),
  name TEXT NOT NULL,
  platform TEXT,
  country TEXT NOT NULL CHECK (regexp_full_match(country, '[A-Z]{2}')),
  e_lv95 DOUBLE NOT NULL,
  n_lv95 DOUBLE NOT NULL,
  source_file_hash TEXT NOT NULL,
  source_row_ref TEXT NOT NULL,
  pipeline_version TEXT NOT NULL,
  PRIMARY KEY (feed_id, stop_uid),
  FOREIGN KEY (feed_id, parent_uid) REFERENCES stop (feed_id, stop_uid),
  CHECK ((level = 'platform') = (parent_uid IS NOT NULL)),
  CHECK (level = 'platform' OR platform_sloid IS NULL)
);

CREATE TABLE line (
  feed_id TEXT NOT NULL,
  line_uid TEXT NOT NULL,
  operator_id TEXT NOT NULL,
  public_name TEXT NOT NULL,
  mode TEXT NOT NULL,
  slnid TEXT CHECK (regexp_full_match(slnid, 'ch:1:slnid:[0-9]+(:[0-9]+)*')),
  source_file_hash TEXT NOT NULL,
  source_row_ref TEXT NOT NULL,
  pipeline_version TEXT NOT NULL,
  PRIMARY KEY (feed_id, line_uid),
  FOREIGN KEY (feed_id, operator_id) REFERENCES operator (feed_id, operator_id)
);

CREATE TABLE line_fahrplanfeld (
  feed_id TEXT NOT NULL,
  line_uid TEXT NOT NULL,
  fahrplanfeld TEXT NOT NULL,
  source_file_hash TEXT NOT NULL REFERENCES raw_file (file_hash),
  source_row_ref TEXT NOT NULL,
  pipeline_version TEXT NOT NULL,
  PRIMARY KEY (feed_id, line_uid, fahrplanfeld),
  FOREIGN KEY (feed_id, line_uid) REFERENCES line (feed_id, line_uid)
);

CREATE TABLE pattern (
  feed_id TEXT NOT NULL,
  pattern_uid TEXT NOT NULL,
  line_uid TEXT NOT NULL,
  direction TEXT NOT NULL,
  stop_sequence TEXT[] NOT NULL CHECK (len(stop_sequence) >= 2),
  pipeline_version TEXT NOT NULL,
  PRIMARY KEY (feed_id, pattern_uid),
  FOREIGN KEY (feed_id, line_uid) REFERENCES line (feed_id, line_uid)
);

CREATE TABLE trip (
  feed_id TEXT NOT NULL,
  trip_uid TEXT NOT NULL,
  pattern_uid TEXT NOT NULL,
  service_uid TEXT NOT NULL,
  sjyid TEXT CHECK (regexp_full_match(sjyid, '(ch|CH):1:sjyid:[^:]+:.+')),
  source_file_hash TEXT NOT NULL,
  source_row_ref TEXT NOT NULL,
  pipeline_version TEXT NOT NULL,
  PRIMARY KEY (feed_id, trip_uid),
  FOREIGN KEY (feed_id, pattern_uid) REFERENCES pattern (feed_id, pattern_uid)
);

CREATE TABLE trip_frequency (
  feed_id TEXT NOT NULL,
  trip_uid TEXT NOT NULL,
  start_s INTEGER NOT NULL CHECK (start_s >= 0),
  end_s INTEGER NOT NULL,
  headway_s INTEGER NOT NULL CHECK (headway_s > 0),
  exact BOOLEAN NOT NULL,
  source_file_hash TEXT NOT NULL,
  source_row_ref TEXT NOT NULL,
  pipeline_version TEXT NOT NULL,
  PRIMARY KEY (feed_id, trip_uid, start_s),
  FOREIGN KEY (feed_id, trip_uid) REFERENCES trip (feed_id, trip_uid),
  CHECK (start_s < end_s)
);

CREATE TABLE trip_link (
  feed_id TEXT NOT NULL,
  from_trip_uid TEXT NOT NULL,
  to_trip_uid TEXT NOT NULL,
  at_stop_uid TEXT NOT NULL,
  service_uid TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('through', 'split', 'join')),
  source_file_hash TEXT NOT NULL,
  source_row_ref TEXT NOT NULL,
  pipeline_version TEXT NOT NULL,
  PRIMARY KEY (feed_id, from_trip_uid, to_trip_uid, service_uid),
  FOREIGN KEY (feed_id, from_trip_uid) REFERENCES trip (feed_id, trip_uid),
  FOREIGN KEY (feed_id, to_trip_uid) REFERENCES trip (feed_id, trip_uid),
  FOREIGN KEY (feed_id, at_stop_uid) REFERENCES stop (feed_id, stop_uid),
  CHECK (from_trip_uid <> to_trip_uid)
);

CREATE TABLE call (
  feed_id TEXT NOT NULL,
  trip_uid TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK (seq >= 0),
  stop_uid TEXT NOT NULL,
  arr_s INTEGER CHECK (arr_s >= 0),
  dep_s INTEGER CHECK (dep_s >= 0),
  can_board BOOLEAN NOT NULL,
  can_alight BOOLEAN NOT NULL,
  on_request TEXT NOT NULL CHECK (on_request IN ('yes', 'booking_required', 'no', 'unknown')),
  source_file_hash TEXT NOT NULL,
  source_row_ref TEXT NOT NULL,
  pipeline_version TEXT NOT NULL,
  PRIMARY KEY (feed_id, trip_uid, seq),
  FOREIGN KEY (feed_id, trip_uid) REFERENCES trip (feed_id, trip_uid),
  FOREIGN KEY (feed_id, stop_uid) REFERENCES stop (feed_id, stop_uid),
  CHECK (arr_s <= dep_s),
  CHECK (NOT can_board OR dep_s IS NOT NULL),
  CHECK (NOT can_alight OR arr_s IS NOT NULL)
);

CREATE TABLE service_day (
  feed_id TEXT NOT NULL REFERENCES feed (feed_id),
  service_uid TEXT NOT NULL,
  date DATE NOT NULL,
  source_file_hash TEXT NOT NULL,
  source_row_ref TEXT NOT NULL,
  pipeline_version TEXT NOT NULL,
  PRIMARY KEY (feed_id, service_uid, date)
);

CREATE TABLE call_platform (
  feed_id TEXT NOT NULL,
  trip_uid TEXT NOT NULL,
  seq INTEGER NOT NULL,
  service_uid TEXT NOT NULL,
  platform_uid TEXT NOT NULL,
  source_file_hash TEXT NOT NULL,
  source_row_ref TEXT NOT NULL,
  pipeline_version TEXT NOT NULL,
  PRIMARY KEY (feed_id, trip_uid, seq, service_uid),
  FOREIGN KEY (feed_id, trip_uid, seq) REFERENCES call (feed_id, trip_uid, seq),
  FOREIGN KEY (feed_id, platform_uid) REFERENCES stop (feed_id, stop_uid)
);

CREATE TABLE same_timetable (
  feed_a TEXT NOT NULL REFERENCES feed (feed_id),
  feed_b TEXT NOT NULL REFERENCES feed (feed_id),
  basis TEXT NOT NULL,
  PRIMARY KEY (feed_a, feed_b),
  CHECK (feed_a < feed_b)
);

CREATE VIEW trip_content AS
WITH calls AS (
  SELECT
    c.feed_id,
    c.trip_uid,
    string_agg(
      concat_ws(
        ',',
        coalesce(s.stop_number::TEXT, 'no stop number: ' || c.stop_uid),
        coalesce(c.arr_s::TEXT, '-'),
        coalesce(c.dep_s::TEXT, '-'),
        c.can_board::TEXT,
        c.can_alight::TEXT
      ),
      ';' ORDER BY c.seq
    ) AS text
  FROM call c
  JOIN stop s USING (feed_id, stop_uid)
  GROUP BY c.feed_id, c.trip_uid
),
frequencies AS (
  SELECT
    feed_id,
    trip_uid,
    string_agg(concat_ws(',', start_s::TEXT, end_s::TEXT, headway_s::TEXT, exact::TEXT), ';' ORDER BY start_s) AS text
  FROM trip_frequency
  GROUP BY feed_id, trip_uid
)
SELECT
  t.feed_id,
  t.trip_uid,
  t.service_uid,
  sha256(concat_ws('|', l.operator_id, l.mode, l.public_name, c.text, coalesce(f.text, '-'))) AS content_key
FROM trip t
JOIN pattern p USING (feed_id, pattern_uid)
JOIN line l USING (feed_id, line_uid)
JOIN calls c USING (feed_id, trip_uid)
LEFT JOIN frequencies f USING (feed_id, trip_uid);

CREATE VIEW journey_day AS
SELECT t.feed_id, d.date, t.content_key, count(*) AS journeys
FROM trip_content t
JOIN service_day d USING (feed_id, service_uid)
GROUP BY t.feed_id, d.date, t.content_key;
