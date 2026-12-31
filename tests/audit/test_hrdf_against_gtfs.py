import duckdb
import pytest
from small_feeds import A, B, C, D, gtfs_files, gtfs_trip, hrdf_files, hrdf_trip, load, packed, run

SERVICES = {"000001": "1111", "000002": "1000", "000003": "0100", "000004": "1100", "000005": "0011"}
WAY = [(A, None, 600), (B, 610, 611), (C, 620, None)]


@pytest.fixture
def compare(tmp_path):
    def measure(hrdf, gtfs, lines=(), frequencies=()):
        results = load(tmp_path, packed(hrdf_files(hrdf, SERVICES, lines=lines)), packed(gtfs_files(gtfs, SERVICES, frequencies=frequencies)))
        results.append(run("hrdf_against_gtfs.py", tmp_path / "work", "hrdf", "gtfs", "--examples"))
        for result in results:
            assert result.returncode == 0, result.stderr
        with duckdb.connect(str(tmp_path / "work" / "hrdf_gtfs.duckdb"), read_only=True) as con:
            total = con.execute("SELECT sum(h)::INT, sum(g)::INT, sum(equal)::INT FROM total").fetchone()
            content = con.execute("SELECT sum(h)::INT, sum(g)::INT, sum(equal)::INT FROM content").fetchone()
            causes = con.execute("SELECT only_in, cause, sum(departures)::INT FROM cause GROUP BY ALL ORDER BY ALL").fetchall()
        return total, content, causes

    return measure


def test_the_same_timetable_in_two_forms_is_equal(compare):
    after_midnight = [(A, None, 1450), (B, 1460, 1461), (C, 1470, None)]
    early = [(A, None, 10), (B, 20, 21), (C, 30, None)]
    hrdf = [
        hrdf_trip(1, after_midnight, "000002"),
        hrdf_trip(2, WAY, "000001", category="R", line="#0000000"),
        hrdf_trip(3, WAY, sections=[(A, B, "000004"), (B, C, "000005")], line="7"),
    ]
    gtfs = [
        gtfs_trip("a", "1", early, "000003"),
        gtfs_trip("b", "2", WAY, "000001", category="R", line="R56"),
        gtfs_trip("c", "3", [(A, None, 600), (B, 610, None)], "000004", line="7"),
        gtfs_trip("d", "3", [(B, None, 611), (C, 620, None)], "000005", line="7"),
    ]
    total, _, causes = compare(hrdf, gtfs, lines=[("0000000", "R56")])
    assert total == (14, 14, 14)
    assert causes == []


def test_only_stops_of_the_canton_and_real_departures_count(compare):
    way = [(D, None, 590), (A, 600, 600), (B, 610, 610, False, False), (C, 620, None)]
    seen = [(D, None, 590), (A, 600, 600), (C, 620, None)]
    total, content, causes = compare([hrdf_trip(1, way, "000002")], [gtfs_trip("a", "1", seen, "000002")])
    assert total == (1, 1, 1)
    assert content == (2, 2, 2)
    assert causes == []


def test_a_boarding_ban_is_explained_only_on_request(compare):
    banned = [(A, None, 600), (B, 610, 611, True, False), (C, 620, None)]
    hrdf = [hrdf_trip(1, banned, "000001", on_request=[B]), hrdf_trip(2, banned, "000001"), hrdf_trip(3, banned, "000001")]
    gtfs = [gtfs_trip("a", "1", WAY, "000001"), gtfs_trip("b", "2", banned, "000001"), gtfs_trip("c", "3", WAY, "000001")]
    total, content, causes = compare(hrdf, gtfs)
    assert total == (12, 20, 12)
    assert content == (36, 36, 28)
    assert causes == [
        ("gtfs", "HRDF: alighting only, on request. GTFS: boarding allowed", 4),
        ("gtfs", "boarding allowed in one file only", 4),
    ]


def test_every_other_difference_gets_its_own_name(compare):
    back = [(A, None, 159), (B, 128, 129), (C, 140, None)]
    late = [(A, None, 600), (B, 612, 613), (C, 620, None)]
    hrdf = [hrdf_trip(1, back, "000003"), hrdf_trip(2, WAY, "000002"), hrdf_trip(3, WAY, "000004"), hrdf_trip(4, WAY, "000002"), hrdf_trip(5, WAY, "000002", line="8")]
    gtfs = [gtfs_trip("a", "2", late, "000002"), gtfs_trip("b", "3", WAY, "000002"), gtfs_trip("c", "5", WAY, "000002", line="9")]
    _, _, causes = compare(hrdf, gtfs)
    assert causes == [
        ("gtfs", "same trip, other line or number of rows", 2),
        ("gtfs", "same trip, other minute", 1),
        ("hrdf", "HRDF: trip arrives before it leaves, the clock goes back. GTFS: no such trip", 2),
        ("hrdf", "same trip, other line or number of rows", 2),
        ("hrdf", "same trip, other minute", 1),
        ("hrdf", "trip not on this date or not at this stop", 2),
        ("hrdf", "trip number only in one file", 2),
    ]


def test_a_cycle_counts_the_first_trip_and_the_further_ones(compare):
    way = [(A, None, 540), (C, 550, None)]
    hrdf = [hrdf_trip(1, way, "000002", category="GB", cycle=("  3", " 10"))]
    gtfs = [gtfs_trip("a", "1", way, "000002", category="GB")]
    total, _, _ = compare(hrdf, gtfs, frequencies=[("a", "09:00:00", "09:30:00", 600, 0)])
    assert total == (4, 3, 3)
