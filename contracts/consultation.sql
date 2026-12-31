CREATE TABLE canton_procedure (
  canton TEXT NOT NULL CHECK (canton IN (
    'AG', 'AI', 'AR', 'BE', 'BL', 'BS', 'FR', 'GE', 'GL', 'GR', 'JU', 'LU', 'NE',
    'NW', 'OW', 'SG', 'SH', 'SO', 'SZ', 'TG', 'TI', 'UR', 'VD', 'VS', 'ZG', 'ZH'
  )),
  timetable_year INTEGER NOT NULL,
  line_scope TEXT NOT NULL CHECK (line_scope IN ('regional', 'long_distance')),
  status TEXT NOT NULL CHECK (status IN ('accepts', 'does_not_accept', 'unchecked')),
  opens_on DATE,
  closes_on DATE,
  channel_url TEXT,
  next_window TEXT,
  source_url TEXT,
  checked_on DATE,
  PRIMARY KEY (canton, timetable_year, line_scope),
  CHECK (opens_on <= closes_on),
  CHECK ((status = 'accepts') = (opens_on IS NOT NULL)),
  CHECK ((status = 'accepts') = (closes_on IS NOT NULL)),
  CHECK ((status = 'accepts') = (channel_url IS NOT NULL)),
  CHECK ((status = 'does_not_accept') = (next_window IS NOT NULL)),
  CHECK ((status = 'unchecked') = (source_url IS NULL)),
  CHECK ((status = 'unchecked') = (checked_on IS NULL)),
  CHECK (year(opens_on) = timetable_year - 1),
  CHECK (year(closes_on) = timetable_year - 1),
  CHECK (year(checked_on) >= timetable_year - 2)
);

CREATE TABLE draft_usage_answer (
  timetable_year INTEGER PRIMARY KEY,
  answer TEXT NOT NULL CHECK (answer IN ('unanswered', 'allowed', 'officially_released', 'refused')),
  usable_from DATE,
  answered_on DATE,
  reference TEXT,
  CHECK ((answer IN ('allowed', 'officially_released')) = (usable_from IS NOT NULL)),
  CHECK ((answer = 'unanswered') = (answered_on IS NULL)),
  CHECK ((answer = 'unanswered') = (reference IS NULL))
);

CREATE TABLE data_release (
  data_version TEXT PRIMARY KEY,
  published_on DATE NOT NULL,
  pipeline_version TEXT NOT NULL
);

CREATE VIEW superseded_draft AS
WITH seen AS (
  SELECT url, file_hash, max(retrieved_at) AS last_seen_at
  FROM retrieval
  WHERE file_hash IS NOT NULL
  GROUP BY url, file_hash
),
replaced AS (
  SELECT d.feed_id, n.published_on AS superseded_on
  FROM feed d
  JOIN feed n USING (timetable_year, kind, format)
  WHERE d.kind = 'draft' AND n.published_on > d.published_on
  UNION ALL
  SELECT d.feed_id, CAST(r.retrieved_at AT TIME ZONE 'Europe/Zurich' AS DATE)
  FROM feed d
  JOIN seen s ON s.file_hash = d.source_file_hash
  JOIN retrieval r ON r.url = s.url AND r.file_hash <> s.file_hash AND r.retrieved_at > s.last_seen_at
  ANTI JOIN feed other ON other.source_file_hash = r.file_hash AND other.timetable_year <> d.timetable_year
  WHERE d.kind = 'draft'
)
SELECT feed_id, min(superseded_on) AS superseded_on
FROM replaced
GROUP BY feed_id;

CREATE VIEW publishable_comparison AS
SELECT r.data_version, r.published_on, c.comparison_id
FROM data_release r
CROSS JOIN comparison c
JOIN feed old_feed ON old_feed.feed_id = c.old_feed_id
JOIN feed new_feed ON new_feed.feed_id = c.new_feed_id
LEFT JOIN draft_usage_answer old_answer
  ON old_answer.timetable_year = old_feed.timetable_year
  AND old_answer.answer IN ('allowed', 'officially_released')
  AND old_answer.usable_from <= r.published_on
LEFT JOIN draft_usage_answer new_answer
  ON new_answer.timetable_year = new_feed.timetable_year
  AND new_answer.answer IN ('allowed', 'officially_released')
  AND new_answer.usable_from <= r.published_on
WHERE (old_feed.kind = 'final' OR old_answer.timetable_year IS NOT NULL)
  AND (new_feed.kind = 'final' OR new_answer.timetable_year IS NOT NULL)
  AND NOT EXISTS (
    FROM superseded_draft s
    WHERE c.purpose = 'consultation' AND s.feed_id = c.new_feed_id AND s.superseded_on <= r.published_on
  );
