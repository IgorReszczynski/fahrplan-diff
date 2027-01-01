import argparse
import json
import math
import struct
import sys
import zlib
from pathlib import Path

FEWER, MORE, SAME, STRAIGHT = (217, 72, 15), (21, 96, 212), (120, 124, 130), (170, 172, 176)
TRACK, MAIN, SMALL, PAPER, STOP = (205, 207, 210), (226, 226, 222), (238, 238, 235), (252, 252, 250), (60, 62, 66)


class Picture:
    def __init__(self, box, width):
        self.left, self.bottom, self.right, self.top = box
        self.scale = width / (self.right - self.left)
        self.width, self.height = width, round((self.top - self.bottom) * self.scale)
        self.rows = [bytearray(bytes(PAPER) * self.width) for _ in range(self.height)]

    def place(self, x, y):
        return (x - self.left) * self.scale, (self.top - y) * self.scale

    def dab(self, x, y, radius, colour):
        for row in range(max(0, math.floor(y - radius)), min(self.height, math.ceil(y + radius) + 1)):
            for column in range(max(0, math.floor(x - radius)), min(self.width, math.ceil(x + radius) + 1)):
                cover = min(1, max(0, radius + 0.5 - math.hypot(column + 0.5 - x, row + 0.5 - y)))
                if cover:
                    at = 3 * column
                    old = self.rows[row]
                    for i in range(3):
                        old[at + i] = round(old[at + i] + (colour[i] - old[at + i]) * cover)

    def line(self, points, width, colour, dash=0):
        step, passed = max(0.5, width / 4), 0
        for (x1, y1), (x2, y2) in zip(points, points[1:]):
            length = math.hypot(x2 - x1, y2 - y1)
            if max(x1, x2) < -9 or min(x1, x2) > self.width + 9 or max(y1, y2) < -9 or min(y1, y2) > self.height + 9:
                continue
            for i in range(int(length / step) + 1):
                part = min(1, i * step / length) if length else 0
                if not dash or (passed + part * length) % (2 * dash) < dash:
                    self.dab(x1 + part * (x2 - x1), y1 + part * (y2 - y1), width / 2, colour)
            passed += length

    def save(self, path):
        def chunk(kind, data):
            return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

        pixels = zlib.compress(b"".join(b"\0" + bytes(row) for row in self.rows), 9)
        head = struct.pack(">IIBBBBB", self.width, self.height, 8, 2, 0, 0, 0)
        path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", head) + chunk(b"IDAT", pixels) + chunk(b"IEND", b""))


def decode(path):
    points = [tuple(path[:2])]
    for dx, dy in zip(path[2::2], path[3::2]):
        points.append((points[-1][0] + dx, points[-1][1] + dy))
    return points


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def draw(folder, box, width, cantons, day_type, thickest, full, target, stops=None):
    picture = Picture(box, width)

    def shape(path):
        return [picture.place(*point) for point in decode(path)]

    for canton in cantons:
        roads = read(folder / f"roads/{canton}.json")
        for path in roads["small"]:
            picture.line(shape(path), 1, SMALL)
        for path in roads["main"]:
            picture.line(shape(path), 2, MAIN)
    for path in read(folder / "tracks.json")["path"]:
        picture.line(shape(path), 0.6, TRACK)
    rows = []
    for name in ["rail.json", *(f"local/{canton}.json" for canton in cantons)]:
        found = read(folder / name)["sections"]
        rows += zip(found["path"], found["straight"], found["old"][day_type], found["new"][day_type], found["uneven"][day_type])
    for path, straight, old, new, uneven in sorted(rows, key=lambda row: (not row[4] and row[2] != row[3], abs(row[3] - row[2]))):
        colour = SAME if uneven or old == new else MORE if new > old else FEWER
        size = max(0.6, thickest * math.sqrt(min(full, max(old, new)) / full))
        picture.line(shape(path), min(size, 1) if straight else size, STRAIGHT if straight and colour == SAME else colour, 4 if straight else 0)
    for x, y in zip(stops["x"], stops["y"]) if stops else ():
        if box[0] < x < box[2] and box[1] < y < box[3]:
            picture.dab(*picture.place(x, y), 2, STOP)
    picture.save(target)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser()
    parser.add_argument("network", type=Path, help="folder written by map_network.py")
    parser.add_argument("stops", type=Path, help="stops.json of map_data.py")
    parser.add_argument("target", type=Path)
    parser.add_argument("name")
    parser.add_argument("box", help="west,south,east,north in LV95")
    parser.add_argument("--cantons", nargs="*", default=[])
    parser.add_argument("--width", type=int, default=1400)
    parser.add_argument("--thickest", type=float, default=9)
    parser.add_argument("--full", type=int, default=800, help="trips a day drawn with the thickest line")
    parser.add_argument("--day-type", default="weekday")
    arguments = parser.parse_args()
    arguments.target.mkdir(parents=True, exist_ok=True)
    shown = read(arguments.stops) if arguments.cantons else None
    box = tuple(map(int, arguments.box.split(",")))
    draw(arguments.network, box, arguments.width, arguments.cantons, arguments.day_type, arguments.thickest, arguments.full, arguments.target / f"{arguments.name}.png", shown)
