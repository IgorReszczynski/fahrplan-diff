import argparse
import sys
from pathlib import Path

import duckdb

sys.path.insert(0, str(Path(__file__).parent))
from raw_store import quoted


def show(con, title, query, values=None):
    result = con.execute(query, values)
    print(f"\n{title}\n  {[column[0] for column in result.description]}")
    for row in result.fetchall():
        print(f"  {row}")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser()
    parser.add_argument("out", type=Path, help="folder with the output of municipality_by_location.py")
    parser.add_argument("feed", help="timetable whose stations count as served")
    parser.add_argument("edition", help="newest boundaries")
    arguments = parser.parse_args()
    folder = quoted(arguments.out / "boundaries")
    con = duckdb.connect(config={"memory_limit": "1GB", "threads": 3})
    for table in ("place", "region", "register"):
        con.execute(f"CREATE VIEW {table} AS FROM '{folder}/{table}.parquet'")
    con.execute(
        """
        CREATE TEMP TABLE pair AS
        SELECT edition, p.number, r.name, r.is_stop, r.country, r.bfs AS register_bfs, r.municipality AS register_name, p.bfs, p.municipality, p.kind, p.boundary_m
        FROM place p JOIN register r USING (number) WHERE source = 'register'
        """
    )
    show(
        con,
        "register and location, by edition: points of the register with a coordinate",
        """
        SELECT edition, kind, count(*) AS points, count(*) FILTER (is_stop) AS stops, count(register_bfs) AS with_a_number, count(*) FILTER (register_bfs = bfs) AS same,
               count(*) FILTER (register_bfs IS DISTINCT FROM bfs) AS different, count(*) FILTER (register_bfs IS DISTINCT FROM bfs AND is_stop) AS different_stops
        FROM pair GROUP BY ALL ORDER BY ALL
        """,
    )
    show(con, "register points without a coordinate", "SELECT country, count(*) AS n, count(bfs) AS with_a_number FROM register WHERE east IS NULL GROUP BY 1 ORDER BY n DESC")
    show(con, "country in the register against the kind of region, newest edition", "SELECT country, kind, count(*) AS n FROM pair WHERE edition = $edition AND (kind <> 'abroad' OR country IN ('CH', 'LI')) GROUP BY ALL ORDER BY n DESC", {"edition": arguments.edition})
    show(con, "points that the register places in Switzerland or Liechtenstein, and the boundaries abroad", "SELECT number, name, country, is_stop FROM pair WHERE edition = $edition AND kind = 'abroad' AND country IN ('CH', 'LI') ORDER BY number", {"edition": arguments.edition})
    show(
        con,
        "all differences, grouped: does the number of the register still exist in that edition?",
        """
        SELECT p.edition, register_bfs, register_name, p.bfs, p.municipality, count(*) AS points, count(*) FILTER (is_stop) AS stops, bool_or(r.bfs IS NOT NULL) AS number_still_exists
        FROM pair p LEFT JOIN region r ON r.edition = p.edition AND r.bfs = register_bfs WHERE register_bfs IS DISTINCT FROM p.bfs GROUP BY ALL ORDER BY number_still_exists DESC, points DESC, register_bfs
        """,
    )
    show(
        con,
        "differences that no merger explains",
        """
        SELECT p.edition, number, name, register_name, p.municipality, round(o.boundary_m, 1) AS metres_to_the_old_boundary
        FROM pair p JOIN region r ON r.edition = p.edition AND r.bfs = register_bfs JOIN (SELECT number, min(edition) AS first, arg_min(boundary_m, edition) AS boundary_m FROM pair GROUP BY 1) o USING (number)
        WHERE register_bfs IS DISTINCT FROM p.bfs ORDER BY number
        """,
    )
    show(
        con,
        "all differences, one row per point",
        "SELECT edition, number, name, is_stop, register_bfs, register_name, bfs, municipality FROM pair WHERE register_bfs IS DISTINCT FROM bfs ORDER BY edition, register_bfs, number",
    )
    show(
        con,
        "coordinates of the timetable files against coordinates of the register, same boundaries",
        """
        SELECT t.source, t.kind, count(*) AS stations, count(r.number) AS in_the_register, count(*) FILTER (r.number IS NOT NULL AND t.bfs IS DISTINCT FROM r.bfs) AS other_municipality
        FROM place t LEFT JOIN place r ON r.source = 'register' AND r.edition = t.edition AND r.number = t.number
        WHERE t.source <> 'register' AND t.edition = $edition GROUP BY ALL ORDER BY ALL
        """,
        {"edition": arguments.edition},
    )
    show(
        con,
        "stations whose two coordinates lie in different municipalities",
        """
        SELECT t.source, t.number, g.name, t.municipality AS timetable, r.municipality AS register, round(t.boundary_m, 1) AS metres_timetable, round(r.boundary_m, 1) AS metres_register
        FROM place t JOIN place r ON r.source = 'register' AND r.edition = t.edition AND r.number = t.number JOIN register g ON g.number = t.number
        WHERE t.source LIKE 'final%' AND t.edition = $edition AND t.bfs IS DISTINCT FROM r.bfs ORDER BY t.source DESC, t.number
        """,
        {"edition": arguments.edition},
    )
    show(
        con,
        f"stations of {arguments.feed} by the distance to the closest boundary of a municipality, lake or country",
        """
        SELECT limit_m, count(*) FILTER (kind = 'municipality') AS stations, count(*) FILTER (kind = 'municipality' AND boundary_m <= limit_m) AS closer, count(*) FILTER (kind = 'liechtenstein' AND boundary_m <= limit_m) AS liechtenstein,
               count(*) FILTER (kind = 'lake' AND boundary_m <= limit_m) AS lake
        FROM place, (VALUES (1), (5), (10), (20), (40), (100), (200)) v(limit_m) WHERE source = $feed AND edition = $edition GROUP BY 1 ORDER BY 1
        """,
        {"feed": arguments.feed, "edition": arguments.edition},
    )
    show(con, "stations in a lake or an enclave", "SELECT source, kind, number, g.name, p.municipality, round(boundary_m, 1) AS metres FROM place p JOIN register g USING (number) WHERE source = $feed AND edition = $edition AND kind IN ('lake', 'enclave', 'shared area') ORDER BY ALL", {"feed": arguments.feed, "edition": arguments.edition})
