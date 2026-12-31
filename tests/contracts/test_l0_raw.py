import datetime as dt
import json
from fnmatch import fnmatchcase
from urllib.parse import urlsplit

import duckdb
import pytest
from conftest import CONTRACTS, FILE_HASH, insert

REGISTER = json.loads((CONTRACTS.parent / "sources" / "register.json").read_text(encoding="utf-8"))
SOURCES = REGISTER["sources"]
FIELDS = {
    "source_id",
    "publisher",
    "dataset_page",
    "format",
    "licence_tags",
    "attribution",
    "terms_url",
    "key_needed",
    "robots",
    "newest_file",
    "update_rhythm",
    "traps",
    "read_on",
}
NOON = dt.datetime(2026, 12, 31, 12, tzinfo=dt.UTC)
NEXT_DAY = NOON + dt.timedelta(days=1)
TERMS_HASH = "b" * 64
NEW_HASH = "c" * 64
SOURCE = {
    "source_id": "test_source",
    "publisher": "Test",
    "dataset_page": "https://example.org/dataset",
    "attribution": "Test",
    "read_on": NOON.date(),
}
TERMS = {
    "terms_id": "terms1",
    "url": "https://example.org/terms",
    "retrieved_at": NOON,
    "file_hash": TERMS_HASH,
}
RETRIEVAL = {
    "retrieval_id": "r1",
    "source_id": "test_source",
    "url": "https://example.org/file.zip",
    "retrieved_at": NOON,
    "outcome": "stored",
    "http_status": 200,
    "expected_bytes": 10,
    "received_bytes": 10,
    "archive_test_passed": True,
    "file_hash": FILE_HASH,
    "licence": "terms_by",
    "terms_id": "terms1",
}
NOT_MODIFIED = {
    **RETRIEVAL,
    "outcome": "not_modified",
    "http_status": 304,
    "expected_bytes": None,
    "received_bytes": None,
    "archive_test_passed": None,
}


@pytest.fixture
def store(con):
    insert(con, "raw_file", {"file_hash": TERMS_HASH, "size_bytes": 20, "media_type": "text/html"})
    insert(con, "source", SOURCE)
    insert(con, "terms_copy", TERMS)
    return con


REJECTED = {
    "file from a source that is not registered": (RETRIEVAL, {"source_id": "unknown"}),
    "download without a copy of the terms": (RETRIEVAL, {"terms_id": None}),
    "signed address that expires after a minute": (RETRIEVAL, {"url": "https://example.org/f?X-Amz-Expires=60"}),
    "stored although the end is missing": (RETRIEVAL, {"expected_bytes": 11}),
    "stored although the archive test failed": (RETRIEVAL, {"archive_test_passed": False}),
    "stored with neither a length nor an archive test": (
        RETRIEVAL,
        {"expected_bytes": None, "archive_test_passed": None},
    ),
    "stored without counting the bytes": (RETRIEVAL, {"received_bytes": None}),
    "size that differs from the stored file": (RETRIEVAL, {"expected_bytes": 9, "received_bytes": 9}),
    "stored without a file": (RETRIEVAL, {"file_hash": None}),
    "cut download that points to a file": (RETRIEVAL, {"outcome": "incomplete"}),
    "unchanged without the answer 304": (NOT_MODIFIED, {"http_status": 200}),
    "unchanged without a status": (NOT_MODIFIED, {"http_status": None}),
    "unchanged without naming the known file": (NOT_MODIFIED, {"file_hash": None}),
    "unchanged, but the known file is unknown": (NOT_MODIFIED, {"file_hash": "d" * 64}),
    "terms that were never stored": (RETRIEVAL, {"terms_id": "terms2"}),
    "address without encryption": (RETRIEVAL, {"url": "http://example.org/file.zip"}),
    "status that does not exist": (RETRIEVAL, {"http_status": 0}),
    "validity that ends before it starts": (
        {**RETRIEVAL, "declared_valid_from": NOON.date(), "declared_valid_to": NEXT_DAY.date()},
        {"declared_valid_to": dt.date(2020, 1, 1)},
    ),
}


@pytest.mark.parametrize("case", REJECTED)
def test_rejects_the_false_retrieval(store, case):
    row, change = REJECTED[case]
    with pytest.raises(duckdb.ConstraintException):
        insert(store, "retrieval", {**row, **change})
    insert(store, "retrieval", row)


@pytest.mark.parametrize(
    "change", [{"source_id": "Two Words"}, {"dataset_page": "example.org"}, {"attribution": " "}]
)
def test_rejects_an_unusable_source(store, change):
    row = {**SOURCE, "source_id": "second"}
    with pytest.raises(duckdb.ConstraintException):
        insert(store, "source", {**row, **change})
    insert(store, "source", row)


@pytest.mark.parametrize("change", [{"expected_bytes": -1}, {"received_bytes": -1}, {"outcome": "lost"}])
def test_rejects_an_impossible_failure(store, change):
    failed = {**RETRIEVAL, "outcome": "failed", "file_hash": None, "expected_bytes": None, "received_bytes": None}
    with pytest.raises(duckdb.ConstraintException):
        insert(store, "retrieval", {**failed, **change})
    insert(store, "retrieval", failed)


@pytest.mark.parametrize(
    ("table", "row", "change"),
    [
        ("raw_file", {"file_hash": NEW_HASH, "size_bytes": 1, "media_type": "text/csv"}, {"file_hash": "C" * 64}),
        ("raw_file", {"file_hash": NEW_HASH, "size_bytes": 1, "media_type": "text/csv"}, {"size_bytes": 0}),
        ("raw_file_copy", {"file_hash": FILE_HASH, "location": "second", "hash_verified_at": NOON}, {"location": "third"}),
        ("raw_file_copy", {"file_hash": FILE_HASH, "location": "second", "hash_verified_at": NOON}, {"file_hash": NEW_HASH}),
        ("terms_copy", {**TERMS, "terms_id": "terms2"}, {"file_hash": NEW_HASH}),
        ("terms_copy", {**TERMS, "terms_id": "terms2"}, {"url": "example.org"}),
    ],
)
def test_rejects_a_false_file_row(store, table, row, change):
    with pytest.raises(duckdb.ConstraintException):
        insert(store, table, {**row, **change})
    insert(store, table, row)


def test_a_cut_download_is_logged_and_leaves_no_file(store):
    cut = {"outcome": "incomplete", "received_bytes": 4, "archive_test_passed": None, "file_hash": None}
    insert(store, "retrieval", {**RETRIEVAL, **cut})
    assert store.execute("SELECT count(*) FROM current_file").fetchone() == (0,)


def test_the_same_url_with_new_content_keeps_both_files(store):
    insert(store, "retrieval", RETRIEVAL)
    insert(store, "raw_file", {"file_hash": NEW_HASH, "size_bytes": 12, "media_type": "application/zip"})
    new = {"retrieval_id": "r2", "retrieved_at": NEXT_DAY, "file_hash": NEW_HASH, "expected_bytes": 12, "received_bytes": 12}
    insert(store, "retrieval", {**RETRIEVAL, **new})
    assert store.execute("SELECT file_hash FROM current_file").fetchall() == [(NEW_HASH,)]
    kept = store.execute("SELECT file_hash FROM retrieval ORDER BY retrieved_at").fetchall()
    assert kept == [(FILE_HASH,), (NEW_HASH,)]


def test_a_file_needs_two_copies(store):
    query = "SELECT copies FROM raw_file_without_two_copies WHERE file_hash = ?"
    assert store.execute(query, [FILE_HASH]).fetchall() == [(0,)]
    copy = {"file_hash": FILE_HASH, "location": "primary", "hash_verified_at": NOON}
    insert(store, "raw_file_copy", copy)
    assert store.execute(query, [FILE_HASH]).fetchall() == [(1,)]
    insert(store, "raw_file_copy", {**copy, "location": "second"})
    assert store.execute(query, [FILE_HASH]).fetchall() == []


@pytest.mark.parametrize(
    ("hours", "reported"), [(-1, True), (0, False), (24, False), (25, True)]
)
def test_old_or_later_terms_are_reported(store, hours, reported):
    insert(store, "retrieval", {**RETRIEVAL, "retrieved_at": NOON + dt.timedelta(hours=hours)})
    found = store.execute("SELECT count(*) FROM retrieval_without_current_terms").fetchone()[0]
    assert bool(found) == reported


def test_register_ids_are_unique_and_fields_complete():
    ids = [entry["source_id"] for entry in SOURCES]
    assert len(ids) == len(set(ids))
    for entry in SOURCES:
        assert set(entry) == FIELDS, entry["source_id"]
        empty = [field for field in FIELDS if entry[field] in (None, "", [], {})]
        assert empty == [], entry["source_id"]
        assert set(entry["newest_file"]) == {"method", "url", "rule"}
        assert type(entry["key_needed"]) is bool


def test_every_registered_source_can_be_used_in_a_retrieval(store):
    for entry in SOURCES:
        insert(store, "source", {column: entry[column] for column in SOURCE})
        for tag in entry["licence_tags"]:
            row = {"retrieval_id": f"{entry['source_id']} {tag}", "source_id": entry["source_id"], "licence": tag}
            insert(store, "retrieval", {**RETRIEVAL, **row})


@pytest.mark.parametrize("entry", SOURCES, ids=lambda entry: entry["source_id"])
def test_robots_status_follows_from_the_rules_of_the_host(entry):
    def forbidden(url):
        parts = urlsplit(url)
        rules = REGISTER["hosts"][parts.netloc]["disallow"]
        return any(fnmatchcase(parts.path, rule + "*") for rule in rules)

    assert not forbidden(entry["dataset_page"])
    assert not forbidden(entry["terms_url"])
    url = entry["newest_file"]["url"]
    host = REGISTER["hosts"][urlsplit(url).netloc]
    if not host["robots_file"]:
        expected = "no_robots_file"
    elif not forbidden(url):
        expected = "allowed"
    else:
        expected = "named_client_only" if "allowed_client" in host else "forbidden"
    assert entry["robots"] == expected
    assert expected != "forbidden"


def test_the_corpus_lists_the_measured_bytes_in_fetch_order():
    corpus = REGISTER["corpus"]
    assert [item["order"] for item in corpus] == list(range(1, len(corpus) + 1))
    assert {item["source_id"] for item in corpus} <= {entry["source_id"] for entry in SOURCES}
    names = [(item["source_id"], item["file"]) for item in corpus]
    assert len(names) == len(set(names))
    assert sum(item["bytes"] for item in corpus if item["audit_set"]) == 1_109_497_419
    assert sum(item["bytes"] for item in corpus) == 3_821_280_386
    annual = [item for item in corpus if item["source_id"] in ("timetable_gtfs", "timetable_hrdf")]
    first = [item for item in annual if "FP2026" in item["file"] or "_2026_" in item["file"]]
    assert corpus[: len(first)] == first
    assert len(first) == 6
