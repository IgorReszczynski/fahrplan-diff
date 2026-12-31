CREATE TABLE canton_procedure (
  canton TEXT NOT NULL,
  timetable_year INTEGER NOT NULL,
  line_scope TEXT NOT NULL CHECK (line_scope IN ('regional', 'long_distance')),
  accepts_comments BOOLEAN NOT NULL,
  opens_on DATE,
  closes_on DATE,
  channel_url TEXT,
  next_window TEXT,
  source_url TEXT NOT NULL,
  checked_on DATE NOT NULL,
  PRIMARY KEY (canton, timetable_year, line_scope),
  CHECK (opens_on <= closes_on),
  CHECK (NOT accepts_comments OR (opens_on IS NOT NULL AND closes_on IS NOT NULL AND channel_url IS NOT NULL)),
  CHECK (accepts_comments OR next_window IS NOT NULL)
);
