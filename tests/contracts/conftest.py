import datetime as dt
import shutil
from pathlib import Path

import duckdb
import pytest

CONTRACTS = Path(__file__).parents[2] / "contracts"
ORDER = ["l0_raw", "l2_canonical", "l3_identity", "l4_changes", "l5_municipal", "consultation", "outcomes"]
FILE_HASH = "a" * 64
LINEAGE = {"source_file_hash": FILE_HASH, "source_row_ref": "stop_times.txt:2", "pipeline_version": "test"}
REF_DATE = dt.date(2028, 1, 1)
ONE_THREAD = {"threads": 1}


def insert(con, table, row):
    columns = ", ".join(row)
    marks = ", ".join("?" for _ in row)
    con.execute(f"INSERT INTO {table} ({columns}) VALUES ({marks})", list(row.values()))


def feed(feed_id, year, kind):
    return {
        "feed_id": feed_id,
        "timetable_year": year,
        "kind": kind,
        "format": "gtfs",
        "format_version": "test",
        "published_on": dt.date(year - 1, 6, 1),
        "valid_from": dt.date(year - 1, 12, 13),
        "valid_to": dt.date(year, 12, 11),
        "source_file_hash": FILE_HASH,
        "pipeline_version": "test",
    }


def stop(uid):
    return {
        "feed_id": "old",
        "stop_uid": uid,
        "level": "station",
        "name": uid,
        "country": "CH",
        "e_lv95": 2_690_000.0,
        "n_lv95": 1_250_000.0,
        **LINEAGE,
    }


def trip(uid):
    return {"feed_id": "old", "trip_uid": uid, "pattern_uid": "p1", "service_uid": "s1", **LINEAGE}


def coverage(line_uid, status):
    return {
        "comparison_id": "c1",
        "old_line_uid": line_uid,
        "operator_id": "o1",
        "status": status,
        "basis": "test",
        "evidence_id": "ev1",
    }


def municipality(bfs_nr, name):
    return {
        "bfs_nr": bfs_nr,
        "ref_date": REF_DATE,
        "name": name,
        "canton": "TG",
        "geom_wkb": b"\x00",
        **LINEAGE,
    }


BASE = [
    ("raw_file", {"file_hash": FILE_HASH, "size_bytes": 10, "media_type": "application/zip"}),
    ("feed", feed("old", 2027, "final")),
    ("feed", feed("new", 2028, "draft")),
    ("operator", {"feed_id": "old", "operator_id": "o1", "name": "Test", **LINEAGE}),
    ("stop", stop("A")),
    ("stop", stop("B")),
    ("line", {"feed_id": "old", "line_uid": "bus", "operator_id": "o1", "public_name": "1", "mode": "bus", **LINEAGE}),
    (
        "pattern",
        {
            "feed_id": "old",
            "pattern_uid": "p1",
            "line_uid": "bus",
            "direction": "0",
            "stop_sequence": ["A", "B"],
            "pipeline_version": "test",
        },
    ),
    ("trip", trip("t1")),
    ("trip", trip("t2")),
    (
        "comparison",
        {
            "comparison_id": "c1",
            "old_feed_id": "old",
            "new_feed_id": "new",
            "purpose": "consultation",
            "pipeline_version": "test",
        },
    ),
    ("coverage", coverage("bus", "complete")),
    ("coverage", coverage("rail", "trips_may_be_missing")),
    ("coverage", coverage("gondola", "absent_voluntary")),
    ("coverage", coverage("renumbered", "line_match_uncertain")),
    ("municipality", municipality(1, "Testwil")),
    ("municipality", municipality(2, "Zentrum")),
]


@pytest.fixture(scope="session")
def prepared_file(tmp_path_factory):
    path = tmp_path_factory.mktemp("contracts") / "prepared.duckdb"
    connection = duckdb.connect(path, config={**ONE_THREAD, "default_block_size": 16_384})
    for name in ORDER:
        connection.execute((CONTRACTS / f"{name}.sql").read_text(encoding="utf-8"))
    for table, row in BASE:
        insert(connection, table, row)
    connection.close()
    return path


@pytest.fixture
def con(prepared_file, tmp_path):
    path = tmp_path / "test.duckdb"
    shutil.copyfile(prepared_file, path)
    connection = duckdb.connect(path, config=ONE_THREAD)
    yield connection
    connection.close()
    path.unlink()


@pytest.fixture
def rejects(con):
    def check(table, row, change):
        with pytest.raises(duckdb.ConstraintException):
            insert(con, table, {**row, **change})
        insert(con, table, row)

    return check
