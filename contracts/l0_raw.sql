CREATE TABLE raw_file (
  file_hash TEXT PRIMARY KEY CHECK (regexp_full_match(file_hash, '[0-9a-f]{64}')),
  size_bytes BIGINT NOT NULL CHECK (size_bytes > 0),
  media_type TEXT NOT NULL
);

CREATE TABLE retrieval (
  retrieval_id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL,
  url TEXT NOT NULL,
  retrieved_at TIMESTAMPTZ NOT NULL,
  file_hash TEXT NOT NULL REFERENCES raw_file (file_hash),
  etag TEXT,
  licence TEXT NOT NULL,
  declared_valid_from DATE,
  declared_valid_to DATE,
  CHECK (declared_valid_from <= declared_valid_to)
);
