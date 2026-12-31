CREATE TABLE request_outcome (
  canton TEXT NOT NULL,
  timetable_year INTEGER NOT NULL,
  request_no TEXT NOT NULL,
  topic TEXT NOT NULL,
  line_text TEXT,
  decision TEXT NOT NULL,
  reason_class TEXT NOT NULL,
  labelled_by TEXT NOT NULL CHECK (labelled_by IN ('human', 'rule', 'model')),
  source_file_hash TEXT NOT NULL REFERENCES raw_file (file_hash),
  source_page INTEGER NOT NULL CHECK (source_page >= 1),
  pipeline_version TEXT NOT NULL,
  PRIMARY KEY (canton, timetable_year, request_no, topic)
);
