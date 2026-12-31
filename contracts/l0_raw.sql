CREATE TABLE source (
  source_id TEXT PRIMARY KEY CHECK (regexp_full_match(source_id, '[a-z][a-z0-9_]*')),
  publisher TEXT NOT NULL,
  dataset_page TEXT NOT NULL CHECK (dataset_page LIKE 'https://%'),
  attribution TEXT NOT NULL CHECK (trim(attribution) <> ''),
  read_on DATE NOT NULL
);

CREATE TABLE raw_file (
  file_hash TEXT PRIMARY KEY CHECK (regexp_full_match(file_hash, '[0-9a-f]{64}')),
  size_bytes BIGINT NOT NULL CHECK (size_bytes > 0),
  media_type TEXT NOT NULL,
  UNIQUE (file_hash, size_bytes)
);

CREATE TABLE raw_file_copy (
  file_hash TEXT NOT NULL REFERENCES raw_file (file_hash),
  location TEXT NOT NULL CHECK (location IN ('primary', 'second')),
  hash_verified_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (file_hash, location)
);

CREATE TABLE terms_copy (
  terms_id TEXT PRIMARY KEY,
  url TEXT NOT NULL CHECK (url LIKE 'https://%'),
  retrieved_at TIMESTAMPTZ NOT NULL,
  file_hash TEXT NOT NULL REFERENCES raw_file (file_hash)
);

CREATE TABLE retrieval (
  retrieval_id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES source (source_id),
  url TEXT NOT NULL CHECK (url LIKE 'https://%' AND NOT contains(url, 'X-Amz-')),
  retrieved_at TIMESTAMPTZ NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('stored', 'not_modified', 'incomplete', 'failed')),
  http_status INTEGER CHECK (http_status BETWEEN 100 AND 599),
  expected_bytes BIGINT CHECK (expected_bytes >= 0),
  received_bytes BIGINT CHECK (received_bytes >= 0),
  archive_test_passed BOOLEAN,
  file_hash TEXT REFERENCES raw_file (file_hash),
  etag TEXT,
  last_modified TIMESTAMPTZ,
  licence TEXT NOT NULL,
  terms_id TEXT NOT NULL REFERENCES terms_copy (terms_id),
  declared_valid_from DATE,
  declared_valid_to DATE,
  FOREIGN KEY (file_hash, received_bytes) REFERENCES raw_file (file_hash, size_bytes),
  CHECK ((outcome IN ('stored', 'not_modified')) = (file_hash IS NOT NULL)),
  CHECK (outcome <> 'stored' OR received_bytes IS NOT NULL),
  CHECK (outcome <> 'stored' OR received_bytes = coalesce(expected_bytes, received_bytes)),
  CHECK (outcome <> 'stored' OR expected_bytes IS NOT NULL OR coalesce(archive_test_passed, false)),
  CHECK (outcome <> 'stored' OR coalesce(archive_test_passed, true)),
  CHECK (outcome <> 'not_modified' OR (coalesce(http_status, 0) = 304 AND received_bytes IS NULL)),
  CHECK (declared_valid_from <= declared_valid_to)
);

CREATE VIEW current_file AS
SELECT url, arg_max(file_hash, retrieved_at) AS file_hash, max(retrieved_at) AS last_seen_at
FROM retrieval
WHERE file_hash IS NOT NULL
GROUP BY url;

CREATE VIEW raw_file_without_two_copies AS
SELECT f.file_hash, f.size_bytes, count(c.location) AS copies
FROM raw_file f
LEFT JOIN raw_file_copy c USING (file_hash)
GROUP BY f.file_hash, f.size_bytes
HAVING count(c.location) < 2;

CREATE VIEW retrieval_without_current_terms AS
SELECT r.retrieval_id, r.retrieved_at, t.retrieved_at AS terms_retrieved_at
FROM retrieval r
JOIN terms_copy t USING (terms_id)
WHERE epoch(r.retrieved_at) - epoch(t.retrieved_at) NOT BETWEEN 0 AND 86400;
