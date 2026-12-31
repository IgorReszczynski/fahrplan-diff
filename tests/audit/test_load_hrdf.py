import duckdb
import pytest
from small_feeds import A, B, C, D, hrdf_files, hrdf_trip, load, packed, pad

EVERY = {"000001": "1111", "000002": "0100"}
SIMPLE = hrdf_trip(7, [(A, None, 600), (B, 610, 611), (C, 620, None)], "000001")


def rows(folder, table, columns="*"):
    return duckdb.sql(f"SELECT {columns} FROM '{(folder / 'work' / 'hrdf' / table).as_posix()}.parquet' ORDER BY ALL").fetchall()


def test_many_trips_survive_the_split_into_parts(tmp_path):
    trips = [hrdf_trip(number, [(A, None, 600), (B, 610, 611), (C, 620, None)], "000001") for number in range(1, 301)]
    result, = load(tmp_path, packed(hrdf_files(trips, EVERY)), options=["--part-bytes", "1009"])
    assert result.returncode == 0, result.stderr
    assert rows(tmp_path, "trip", "number") == [(f"{number:06d}",) for number in range(1, 301)]
    assert rows(tmp_path, "call", "count(*)") == [(900,)]


def test_fields_signs_and_codes_are_read(tmp_path):
    trips = [
        hrdf_trip(1, [(A, None, 1500), (B, 1510, 1510, True, False), (C, 1520, None)], "000002", on_request=[B]),
        hrdf_trip(2, [(A, None, 600), (B, 0, 0, False, False), (C, 620, None)], cycle=("480", "001")),
        hrdf_trip(3, [(D, None, 600), (D, 700, None)], "000001"),
    ]
    result, = load(tmp_path, packed(hrdf_files(trips, EVERY)))
    assert result.returncode == 0, result.stderr
    calls = duckdb.sql(f"SELECT number, seq, stop, arr_min, dep_min, board, alight, passes, on_request FROM '{(tmp_path / 'work/hrdf/call.parquet').as_posix()}' JOIN '{(tmp_path / 'work/hrdf/trip.parquet').as_posix()}' USING (trip_id) WHERE stop = {B} ORDER BY number").fetchall()
    assert calls == [("000001", 1, B, 1510, 1510, False, True, False, True), ("000002", 1, B, 0, 0, False, False, True, False)]
    assert rows(tmp_path, "trip", "number, further, interval_min") == [("000001", None, None), ("000002", 480, 1), ("000003", None, None)]
    assert ("starts after 24:00", 1) in rows(tmp_path, "code", "code, n")


def test_a_stop_named_twice_is_found_by_its_time(tmp_path):
    calls = [(A, None, 600), (B, 610, 611), (A, 620, 621), (C, 630, None)]
    trip = hrdf_trip(1, calls, sections=[(A, A, "000001"), (A, C, "000002")])
    trip[2] = pad(f"*A VE {A} {A} 000001  01000  01020")
    trip[3] = pad(f"*A VE {A} {C} 000002  01021  01030")
    result, = load(tmp_path, packed(hrdf_files([trip], EVERY)))
    assert result.returncode == 0, result.stderr
    assert rows(tmp_path, "trip_dates", "service, begin_at, end_at") == [("000001", 0, 2), ("000002", 2, 3)]


@pytest.mark.parametrize(
    "break_it, message",
    [
        (lambda files: files["FPLAN"].insert(3, pad("*KW 000001")), "unknown line"),
        (lambda files: files["FPLAN"].__setitem__(2, pad(f"*A VE {A} {C} 00001")), "calendar number"),
        (lambda files: files["FPLAN"].__setitem__(2, pad(f"*A VE {A} {D} 000001")), "is not on the trip"),
        (lambda files: files["BITFELD"].append("000003 FF800000"), "does not frame 4 days"),
        (lambda files: files["DURCHBI"].append("000001 000801 8500001 000002 000801 8500001    %"), "through row"),
    ],
)
def test_a_line_nobody_understands_stops_the_import(tmp_path, break_it, message):
    files = hrdf_files([SIMPLE], EVERY)
    break_it(files)
    result, = load(tmp_path, packed(files))
    assert result.returncode != 0
    assert message in result.stderr


def test_a_character_that_is_not_utf8_stops_the_import(tmp_path):
    result, = load(tmp_path, packed(hrdf_files([SIMPLE], EVERY), encoding="latin-1"))
    assert result.returncode != 0
    assert "UnicodeDecodeError" in result.stderr
