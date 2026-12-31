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
  CHECK ((status = 'unchecked') = (checked_on IS NULL))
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
  AND (new_feed.kind = 'final' OR new_answer.timetable_year IS NOT NULL);
