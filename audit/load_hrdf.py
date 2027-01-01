import argparse
import collections
import csv
import json
import multiprocessing
import sys
import time
import zipfile
from pathlib import Path

import duckdb

sys.path.insert(0, str(Path(__file__).parent))
from raw_store import MB, checked_members

FILES = ["ECKDATEN", "FPLAN", "BITFELD", "DURCHBI", "LINIE", "BETRIEB_DE", "INFOTEXT_DE", "BAHNHOF"]
SECTION = {"*G": (4, 7, 8, 24), "*L": (4, 12, 13, 29), "*A": (4, 6, 7, 30), "*I": (4, 6, 7, 40)}
DATES = {"*A": (22, 28), "*I": (22, 28)}
KNOWN = {"*Z", "*G", "*A", "*I", "*L", "*R", "*C"}
WORKERS = 5


def stored_file(store, name):
    for line in (store / "manifest.jsonl").read_text(encoding="utf-8").splitlines():
        entry = json.loads(line)
        if entry["name"] == name:
            return store / entry["file_hash"][:2] / entry["file_hash"]
    raise SystemExit(f"{name} is not in {store}")


def canton_stops(register, canton, date):
    with open(register, encoding="utf-8-sig", newline="") as rows:
        return {
            row["number"]
            for row in csv.DictReader(rows, delimiter=";")
            if row["cantonAbbreviation"] == canton and row["validFrom"] <= date <= row["validTo"]
        }


def clock(text):
    if not text.strip():
        return None, None
    if text[0] not in " -" or not text[1:].isdigit():
        raise ValueError(f"time {text!r}")
    return int(text[1:4]) * 60 + int(text[4:6]), text[0] == " "


def section(line):
    kind = line[:2]
    start, end, first, index = SECTION[kind]
    leave, _ = clock(line[index - 1:index + 5])
    reach, _ = clock(line[index + 6:index + 12])
    own_dates = line[slice(*DATES[kind])].strip() if kind in DATES else ""
    if own_dates and not (len(own_dates) == 6 and own_dates.isdigit()):
        raise ValueError(f"calendar number {line!r}")
    return line[start - 1:end].strip(), line[first - 1:first + 6].strip(), line[first + 7:first + 14].strip(), own_dates, leave, reach


def call(line):
    if line[58:].strip() != "%" or line[42:58].strip():
        raise ValueError(f"call with more fields: {line!r}")
    arrival, alight = clock(line[29:35])
    departure, board = clock(line[36:42])
    passes = alight is False and board is False and arrival == departure
    return line[:7], arrival, departure, bool(board), bool(alight), passes


def place(calls, stop, column, minute, default):
    if not stop:
        return default
    found = [at for at, row in enumerate(calls) if row[0] == stop and (minute is None or row[column] == minute)]
    if not found:
        raise ValueError(f"stop {stop} at minute {minute} is not on the trip")
    return found[0] if default == 0 else found[-1]


def covered(calls, row):
    _, first, last, _, leave, reach = row
    return place(calls, first, 2, leave, 0), place(calls, last, 1, reach, len(calls) - 1)


def ambiguous(stops, row):
    _, first, last, _, leave, reach = row
    return leave is None and stops.count(first) > 1 or reach is None and stops.count(last) > 1


def read_trip(position, lines, wanted, out, codes):
    head = lines[0]
    number, operator, variant = head[3:9], head[10:16], head[19:22]
    further, interval = head[23:26].strip(), head[27:30].strip()
    if head[30:58].strip() or bool(further) != bool(interval) or not (number + variant).isdigit() or not operator.strip():
        raise ValueError(f"trip head {head!r}")
    found = collections.defaultdict(list)
    calls = []
    for line in lines[1:]:
        kind = line[:2]
        if kind[0] != "*":
            calls.append(line)
            continue
        if kind not in KNOWN:
            raise ValueError(f"unknown line {line!r}")
        codes[operator, kind, ""] += 1
        if kind in SECTION:
            found[kind].append(section(line))
    if len(calls) < 2 or not found["*G"]:
        raise ValueError(f"trip without calls or category: {head!r}")
    calls = [call(line) for line in calls]
    stops = [row[0] for row in calls]
    valid = [row for row in found["*A"] if row[0] == "VE"]
    for kind, rows in found.items():
        codes[operator, kind, "stop named twice without a time"] += sum(ambiguous(stops, row) for row in rows)
    for kind in ("*A", "*I"):
        seen = collections.defaultdict(list)
        for row in found[kind]:
            seen[row[0]].append(row)
        for code, rows in seen.items():
            whole = any(covered(calls, row) == (0, len(calls) - 1) for row in rows)
            part_dates = any(row[3] and all(row[3] != other[3] for other in valid) for row in rows)
            codes[operator, kind, code] += 1
            codes[operator, kind, code + " part of the way"] += not whole
            codes[operator, kind, code + " own dates"] += part_dates
    codes[operator, "*Z", ""] += 1
    codes[operator, "*Z", "cycle"] += bool(further)
    codes[operator, "*Z", "several dates"] += len(valid) > 1
    codes[operator, "*Z", "several lines"] += len({row[0] for row in found["*L"]}) > 1
    codes[operator, "*Z", "several categories"] += len({row[0] for row in found["*G"]}) > 1
    codes[operator, "*Z", "no line"] += not found["*L"]
    first, last = calls[0], calls[-1]
    if first[2] is None or last[1] is None or not valid:
        raise ValueError(f"trip without a start, an end or dates: {head!r}")
    codes[operator, "*Z", "starts after 24:00"] += first[2] >= 1440
    codes[operator, "*Z", "ends after 24:00"] += last[1] >= 1440
    category = found["*G"][0][0]
    line = found["*L"][0][0] if found["*L"] else ""
    sjyid = next((row for row in lines if row[:5] == "*I JY"), "")[29:38]
    out["trip"].writerow([position, number, operator, variant, further, interval, category, line, sjyid, first[0], first[2], last[0], last[1], len(calls)])
    for row in valid:
        out["trip_dates"].writerow([position, row[3] or "000000", *covered(calls, row)])
    if wanted.isdisjoint(stops):
        return
    spans = {kind: [(row[0], *covered(calls, row)) for row in found[kind]] for kind in ("*G", "*L")}
    on_request = {at for row in found["*A"] if row[0] in ("X", "XR") for at in range(covered(calls, row)[0], covered(calls, row)[1] + 1)}
    for at, row in enumerate(calls):
        names = [next((name for name, begin, stop in spans[kind] if begin <= at < stop), spans[kind][-1][0] if spans[kind] else "") for kind in ("*G", "*L")]
        out["call"].writerow([position, at, *row, *names, at in on_request])


def trip_blocks(path, begin, end):
    with open(path, "rb") as source:
        source.seek(max(begin - 1, 0))
        parts = [source.read(end - max(begin - 1, 0))]
        for line in source:
            if line.startswith(b"*Z") and parts[-1].endswith(b"\n"):
                break
            parts.append(line)
    text = b"".join(parts)
    at = max(begin - 1, 0)
    if begin == 0:
        if not text.startswith(b"*Z"):
            raise ValueError(f"line before the first trip: {text[:60]!r}")
        text, at = b"\n" + text, -1
    first = text.find(b"\n*Z")
    if first < 0:
        return
    at += first + 1
    for block in text[first + 1:].split(b"\n*Z"):
        block = block if block.startswith(b"*Z") else b"*Z" + block
        yield at, block
        at += len(block) + 1


def read_part(task):
    path, begin, end, work, part, wanted = task
    codes = collections.Counter()
    names = ["trip", "trip_dates", "call"]
    handles = {name: open(work / f"{name}.{part}.tsv", "w", encoding="utf-8", newline="") for name in names}
    out = {name: csv.writer(handle, delimiter="\t", lineterminator="\n") for name, handle in handles.items()}
    for position, block in trip_blocks(path, begin, end):
        read_trip(position, block.decode("utf-8").replace("\r\n", "\n").rstrip("\n").split("\n"), wanted, out, codes)
    for handle in handles.values():
        handle.close()
    return codes


def text_rows(path):
    with open(path, encoding="utf-8", newline="") as rows:
        for row in rows:
            yield row.rstrip("\r\n")


def service_days(folder):
    header = list(text_rows(folder / "ECKDATEN"))
    first, last = (time.strptime(row.strip(), "%d.%m.%Y") for row in header[:2])
    days = round((time.mktime(last) - time.mktime(first)) / 86400) + 1
    yield "000000", time.strftime("%Y-%m-%d", first), "1" * days
    for row in text_rows(folder / "BITFELD"):
        number, bits = row[:6], "".join(f"{int(digit, 16):04b}" for digit in row[7:].strip())
        if bits[:2] != "11" or bits[2 + days:4 + days] != "11" or "1" in bits[4 + days:]:
            raise ValueError(f"calendar {number} does not frame {days} days")
        yield number, time.strftime("%Y-%m-%d", first), bits[2:2 + days]


def line_names(folder):
    for row in text_rows(folder / "LINIE"):
        if row[8:9] == "N":
            yield "#" + row[:7], row[12:].strip()


def links(folder):
    for row in text_rows(folder / "DURCHBI"):
        body, _, note = row.partition("%")
        fields = body.split()
        if len(fields) != 7:
            raise ValueError(f"through row {row!r}")
        yield [*fields, note.strip()]


def operators(folder):
    names, pending = {}, {}
    for row in text_rows(folder / "BETRIEB_DE"):
        if row[6:7] == "K":
            pending[row[:5]] = row.split('"')[1]
        elif row[6:7] == ":":
            for code in row[7:].split():
                names[code] = pending[row[:5]]
    return names.items()


def load(store, work, name, feed, canton, date, register, part_bytes):
    folder, target = work / f"{feed}-files", work / feed
    folder.mkdir(parents=True, exist_ok=True)
    target.mkdir(exist_ok=True)
    with zipfile.ZipFile(stored_file(store, name)) as archive:
        for member in checked_members(archive, FILES, 6000 * MB):
            archive.extract(member, folder)
    wanted = canton_stops(stored_file(store, register), canton, date)
    size = (folder / "FPLAN").stat().st_size
    edges = [*range(0, size, part_bytes), size]
    tasks = [(folder / "FPLAN", edges[part], edges[part + 1], target, part, wanted) for part in range(len(edges) - 1)]
    codes = collections.Counter()
    if len(tasks) == 1:
        codes += read_part(tasks[0])
    else:
        with multiprocessing.Pool(WORKERS) as pool:
            for part in pool.imap_unordered(read_part, tasks):
                codes += part
    small = {
        "code": ((*key, count) for key, count in sorted(codes.items())),
        "service": service_days(folder),
        "line_name": line_names(folder),
        "link": links(folder),
        "operator": operators(folder),
        "canton_stop": ((number,) for number in sorted(wanted)),
        "infotext": ((row[:9], row[10:].strip()) for row in text_rows(folder / "INFOTEXT_DE")),
    }
    for table, rows in small.items():
        with open(target / f"{table}.0.tsv", "w", encoding="utf-8", newline="") as handle:
            csv.writer(handle, delimiter="\t", lineterminator="\n").writerows(rows)
    columns = {
        "trip": "trip_id BIGINT, number TEXT, operator TEXT, variant TEXT, further INT, interval_min INT, category TEXT, line TEXT, sjyid TEXT, first_stop INT, first_min INT, last_stop INT, last_min INT, calls INT",
        "trip_dates": "trip_id BIGINT, service TEXT, begin_at INT, end_at INT",
        "call": "trip_id BIGINT, seq INT, stop INT, arr_min INT, dep_min INT, board BOOL, alight BOOL, passes BOOL, category TEXT, line TEXT, on_request BOOL",
        "code": "operator TEXT, kind TEXT, code TEXT, n INT",
        "service": "service TEXT, first_date DATE, bits TEXT",
        "line_name": "line TEXT, name TEXT",
        "link": "number_1 TEXT, operator_1 TEXT, stop_1 INT, number_2 TEXT, operator_2 TEXT, service TEXT, stop_2 INT, note TEXT",
        "operator": "operator TEXT, name TEXT",
        "canton_stop": "stop INT",
        "infotext": "id TEXT, text TEXT",
    }
    con = duckdb.connect(config={"memory_limit": "1GB", "threads": 3, "temp_directory": str(work / "spill")})
    con.execute("SET preserve_insertion_order = false")
    counts = {}
    for table, layout in columns.items():
        shape = ", ".join(f"'{part.rsplit(' ', 1)[0]}': '{part.rsplit(' ', 1)[1]}'" for part in layout.split(", "))
        files = f"{(target / table).as_posix()}.*.tsv"
        con.execute(
            f"COPY (SELECT * FROM read_csv('{files}', delim = '\t', quote = '\"', escape = '\"', header = false, auto_detect = false, columns = {{{shape}}})) "
            f"TO '{(target / table).as_posix()}.parquet' (FORMAT parquet, COMPRESSION zstd)"
        )
        counts[table] = con.execute(f"SELECT count(*) FROM '{(target / table).as_posix()}.parquet'").fetchone()[0]
        for path in target.glob(f"{table}.*.tsv"):
            path.unlink()
    con.close()
    for member in FILES:
        (folder / member).unlink()
    folder.rmdir()
    return counts


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("store", type=Path)
    parser.add_argument("work", type=Path)
    parser.add_argument("feeds", nargs="+", help="feed=file name")
    parser.add_argument("--canton", default="TG")
    parser.add_argument("--date", default="2027-03-09")
    parser.add_argument("--register", default="full-swiss-service-point.csv")
    parser.add_argument("--part-bytes", type=int, default=20_000_000)
    arguments = parser.parse_args()
    for feed in arguments.feeds:
        feed, name = feed.split("=", 1)
        started = time.perf_counter()
        counts = load(arguments.store, arguments.work, name, feed, arguments.canton, arguments.date, arguments.register, arguments.part_bytes)
        print(feed, counts, f"{time.perf_counter() - started:.0f}s", flush=True)
