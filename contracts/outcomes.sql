CREATE TABLE answer_document (
  file_hash TEXT PRIMARY KEY CHECK (regexp_full_match(file_hash, '[0-9a-f]{64}')),
  canton TEXT NOT NULL CHECK (regexp_full_match(canton, '[A-Z]{2}')),
  timetable_year INTEGER NOT NULL,
  consultation_year INTEGER NOT NULL,
  url TEXT NOT NULL CHECK (regexp_full_match(url, 'https://[a-z0-9.-]+\.ch/[A-Za-z0-9._%/+-]+\.pdf(\?[a-z]+=[0-9]+)?')),
  retrieved_on DATE NOT NULL,
  page_count INTEGER NOT NULL CHECK (page_count >= 1),
  completeness TEXT NOT NULL CHECK (completeness IN ('all_requests', 'selection', 'long_distance_only', 'not_stated')),
  delete_copy_by DATE NOT NULL,
  copy_deleted_on DATE,
  UNIQUE (file_hash, canton, timetable_year),
  CHECK (consultation_year BETWEEN timetable_year - 2 AND timetable_year - 1),
  CHECK (delete_copy_by > retrieved_on),
  CHECK (copy_deleted_on >= retrieved_on)
);

CREATE TABLE past_request (
  canton TEXT NOT NULL,
  timetable_year INTEGER NOT NULL,
  request_no TEXT NOT NULL CHECK (regexp_full_match(request_no, '[0-9]{1,6}[a-z]?')),
  number_origin TEXT NOT NULL CHECK (number_origin IN ('printed', 'assigned')),
  file_hash TEXT NOT NULL,
  source_page INTEGER NOT NULL CHECK (source_page >= 1),
  submissions INTEGER NOT NULL CHECK (submissions >= 1),
  sender_type TEXT CHECK (sender_type IN ('municipality', 'association', 'school_or_company', 'private_person')),
  sender_page INTEGER CHECK (sender_page >= 1),
  shared_request_id TEXT CHECK (regexp_full_match(shared_request_id, 's[0-9]{1,6}')),
  PRIMARY KEY (canton, timetable_year, request_no),
  FOREIGN KEY (file_hash, canton, timetable_year) REFERENCES answer_document (file_hash, canton, timetable_year),
  CHECK ((sender_type IS NULL) = (sender_page IS NULL))
);

CREATE TABLE request_part (
  canton TEXT NOT NULL,
  timetable_year INTEGER NOT NULL,
  request_no TEXT NOT NULL,
  part_no INTEGER NOT NULL CHECK (part_no >= 1),
  PRIMARY KEY (canton, timetable_year, request_no, part_no),
  FOREIGN KEY (canton, timetable_year, request_no) REFERENCES past_request (canton, timetable_year, request_no)
);

CREATE TABLE request_line (
  canton TEXT NOT NULL,
  timetable_year INTEGER NOT NULL,
  request_no TEXT NOT NULL,
  part_no INTEGER NOT NULL,
  line_ref TEXT NOT NULL CHECK (regexp_full_match(line_ref, '[A-Z]{0,4}[0-9]{1,4}(\.[A-Z]?[0-9]{1,3})?')),
  feed_id TEXT,
  line_uid TEXT,
  match_method TEXT CHECK (match_method IN ('fahrplanfeld', 'public_name', 'manual')),
  PRIMARY KEY (canton, timetable_year, request_no, part_no, line_ref),
  FOREIGN KEY (canton, timetable_year, request_no, part_no) REFERENCES request_part (canton, timetable_year, request_no, part_no),
  FOREIGN KEY (feed_id, line_uid) REFERENCES line (feed_id, line_uid),
  CHECK ((feed_id IS NULL) = (line_uid IS NULL)),
  CHECK ((line_uid IS NULL) = (match_method IS NULL))
);

CREATE TABLE outcome_label (
  canton TEXT NOT NULL,
  timetable_year INTEGER NOT NULL,
  request_no TEXT NOT NULL,
  part_no INTEGER NOT NULL,
  codebook_version INTEGER NOT NULL CHECK (codebook_version >= 1),
  labelled_by TEXT NOT NULL CHECK (labelled_by IN ('human', 'rule', 'model', 'canton')),
  labeller_no INTEGER NOT NULL CHECK (labeller_no >= 1),
  saw_other_label BOOLEAN NOT NULL,
  topic TEXT NOT NULL CHECK (topic IN ('time_shift', 'extra_trip', 'route', 'stop', 'connection', 'other', 'unclear')),
  decision TEXT NOT NULL CHECK (decision IN ('accepted', 'partly_accepted', 'already_met', 'later', 'under_review', 'rejected', 'noted', 'unclear')),
  earliest_year INTEGER,
  reason_class TEXT NOT NULL CHECK (reason_class IN ('cost', 'capacity', 'timetable_structure', 'low_benefit', 'other_authority', 'out_of_scope', 'none_stated', 'not_applicable', 'unclear')),
  pipeline_version TEXT NOT NULL CHECK (regexp_full_match(pipeline_version, '[0-9]+\.[0-9]+\.[0-9]+(\+[0-9a-f]{7,40})?')),
  PRIMARY KEY (canton, timetable_year, request_no, part_no, codebook_version, labelled_by, labeller_no),
  FOREIGN KEY (canton, timetable_year, request_no, part_no) REFERENCES request_part (canton, timetable_year, request_no, part_no),
  CHECK (earliest_year IS NULL OR (decision IN ('later', 'under_review') AND earliest_year > timetable_year)),
  CHECK ((reason_class = 'not_applicable') = (decision IN ('accepted', 'already_met')))
);

CREATE VIEW independent_label_pair AS
SELECT
  canton,
  timetable_year,
  request_no,
  part_no,
  codebook_version,
  a.labeller_no AS first_labeller,
  b.labeller_no AS second_labeller,
  a.topic = b.topic AS same_topic,
  a.decision = b.decision AS same_decision,
  a.reason_class = b.reason_class AS same_reason
FROM outcome_label AS a
JOIN outcome_label AS b USING (canton, timetable_year, request_no, part_no, codebook_version)
WHERE a.labelled_by = 'human'
  AND b.labelled_by = 'human'
  AND NOT a.saw_other_label
  AND NOT b.saw_other_label
  AND a.labeller_no < b.labeller_no;

CREATE VIEW answer_document_in_raw_store AS
SELECT file_hash
FROM answer_document
JOIN raw_file USING (file_hash);
