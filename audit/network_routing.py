import heapq
import math
from collections import defaultdict

CELL = 250


def length_of(xs, ys):
    return sum(math.hypot(xs[i + 1] - xs[i], ys[i + 1] - ys[i]) for i in range(len(xs) - 1))


def project(xs, ys, x, y):
    best, passed = (math.inf, 0, 0, 0), 0
    for i in range(len(xs) - 1):
        dx, dy = xs[i + 1] - xs[i], ys[i + 1] - ys[i]
        length = math.hypot(dx, dy)
        part = max(0, min(1, ((x - xs[i]) * dx + (y - ys[i]) * dy) / (length * length))) if length else 0
        east, north = xs[i] + part * dx, ys[i] + part * dy
        distance = math.hypot(x - east, y - north)
        if distance < best[0]:
            best = (distance, passed + part * length, east, north)
        passed += length
    return best


def cut(xs, ys, offsets):
    parts, points, passed, wanted = [], [(xs[0], ys[0])], 0, list(offsets)
    for i in range(len(xs) - 1):
        length = math.hypot(xs[i + 1] - xs[i], ys[i + 1] - ys[i])
        while wanted and wanted[0] <= passed + length:
            part = (wanted.pop(0) - passed) / length
            point = round(xs[i] + part * (xs[i + 1] - xs[i])), round(ys[i] + part * (ys[i + 1] - ys[i]))
            parts.append(points + [point])
            points = [point]
        passed += length
        points.append((xs[i + 1], ys[i + 1]))
    return parts + [points]


class Lines:
    def __init__(self, lines):
        self.lines = [line for line in lines if length_of(*line[1:]) > 0]
        self.cells = defaultdict(list)
        for number, (_, xs, ys) in enumerate(self.lines):
            touched = set()
            for i in range(len(xs) - 1):
                for a in range(int(min(xs[i], xs[i + 1]) // CELL), int(max(xs[i], xs[i + 1]) // CELL) + 1):
                    for b in range(int(min(ys[i], ys[i + 1]) // CELL), int(max(ys[i], ys[i + 1]) // CELL) + 1):
                        touched.add((a, b))
            for cell in touched:
                self.cells[cell].append(number)

    def near(self, x, y, radius, most):
        reach = range(-math.ceil(radius / CELL), math.ceil(radius / CELL) + 1)
        numbers = {number for a in reach for b in reach for number in self.cells.get((int(x // CELL) + a, int(y // CELL) + b), ())}
        found = sorted((*project(*self.lines[number][1:], x, y)[:2], number) for number in numbers)
        return [(distance, number, round(offset)) for distance, offset, number in found if distance <= radius][:most]


class Graph:
    def __init__(self, lines, places):
        self.nodes, self.positions, self.pieces, self.neighbours = {}, [], [], []
        self.at = {}
        offsets = defaultdict(set)
        for number, offset in places:
            offsets[number].add(offset)
        for number, ((factor, fast_factor), xs, ys) in enumerate(lines):
            whole = length_of(xs, ys)
            inner = sorted(offset for offset in offsets.get(number, ()) if 1 <= offset <= whole - 1)
            parts = cut(xs, ys, inner) if inner else [list(zip(xs, ys))]
            ends = [self.node((xs[0], ys[0]))]
            ends += [self.node((number, offset), part[-1]) for offset, part in zip(inner, parts)]
            ends.append(self.node((xs[-1], ys[-1])))
            for begin, end, part in zip(ends, ends[1:], parts):
                length = sum(math.dist(a, b) for a, b in zip(part, part[1:]))
                self.neighbours[begin].append((end, len(self.pieces), length * factor, length * fast_factor))
                self.neighbours[end].append((begin, len(self.pieces), length * factor, length * fast_factor))
                self.pieces.append((begin, end, part, length, number))
            for offset in offsets.get(number, ()):
                self.at[number, offset] = ends[0] if offset < 1 else ends[-1] if offset > whole - 1 else self.nodes[number, offset]

    def node(self, key, position=None):
        if key not in self.nodes:
            self.nodes[key] = len(self.positions)
            self.positions.append(position or key)
            self.neighbours.append([])
        return self.nodes[key]

    def way(self, sources, targets, limit, fast=False, avoided=(), avoided_price=1):
        positions, neighbours = self.positions, self.neighbours
        east = sum(positions[node][0] for node in targets) / len(targets)
        north = sum(positions[node][1] for node in targets) / len(targets)
        spread = max(math.hypot(positions[node][0] - east, positions[node][1] - north) for node in targets)

        def ahead(node):
            return max(0, math.hypot(positions[node][0] - east, positions[node][1] - north) - spread)

        cost = dict(sources)
        before = {}
        waiting = [(value + ahead(node), node) for node, value in cost.items()]
        heapq.heapify(waiting)
        done, best = set(), (limit, None)
        while waiting and waiting[0][0] < best[0]:
            _, node = heapq.heappop(waiting)
            if node in done:
                continue
            done.add(node)
            here = cost[node]
            if node in targets and here + targets[node] < best[0]:
                best = (here + targets[node], node)
            for other, piece, slow_step, fast_step in neighbours[node]:
                step = fast_step if fast else slow_step
                value = here + (step * avoided_price if piece in avoided else step)
                if other not in done and value < cost.get(other, limit):
                    cost[other] = value
                    before[other] = (node, piece)
                    heapq.heappush(waiting, (value + ahead(other), other))
        if best[1] is None:
            return None
        node, pieces = best[1], []
        while node in before:
            earlier, piece = before[node]
            pieces.append((piece, self.pieces[piece][0] == earlier))
            node = earlier
        return best[0], node, best[1], pieces[::-1]


def find_ways(graph, lines, links, points, rules, fast=(), place=lambda stop: stop):
    candidates = {stop: [(distance * rules["snap_price"], graph.at[number, offset]) for distance, number, offset in lines.near(*point, rules["radius"], rules["candidates"])] for stop, point in points.items()}

    def search(link, prices):
        a, b = link
        sources, targets = {}, {}
        for stop, found in ((a, sources), (b, targets)):
            for price, node in prices(stop):
                found[node] = min(price, found.get(node, math.inf))
        if not sources or not targets:
            return None
        return graph.way(sources, targets, rules["detour_searched"] * math.dist(points[a], points[b]) + rules["search_extra"], link in fast)

    votes = defaultdict(lambda: defaultdict(int))
    for link, trips in links.items():
        found = search(link, candidates.get)
        if found:
            for stop, node in zip(link, found[1:3]):
                votes[place(stop)][node] += trips + 1
    usual = {stop: max(found, key=lambda node: (found[node], -node)) for stop, found in votes.items()}

    def prices(stop):
        chosen = usual.get(place(stop))
        others = [(price + rules["other_point"], node) for price, node in candidates[stop] if node != chosen]
        return others if chosen is None else [(0, chosen), *others]

    return {link: search(link, prices) for link in links}


def metres(graph, pieces):
    return sum(graph.pieces[piece][3] for piece, _ in pieces)


def line_speeds(graph, ways, seconds, longest):
    speeds = {}
    for link, way in ways.items():
        length = metres(graph, way[3]) if way else 0
        if 0 < length <= longest:
            for piece, _ in way[3]:
                speeds[piece] = max(speeds.get(piece, 0), length / seconds[link])
    return speeds


def expected_seconds(graph, pieces, speeds, unknown):
    return sum(graph.pieces[piece][3] / speeds.get(piece, unknown) for piece, _ in pieces)


def compare_lines(graph, way, speeds, rules):
    cost, begin, end, pieces = way
    length = metres(graph, pieces)
    used = {piece for piece, _ in pieces}
    other = graph.way({begin: 0}, {end: 0}, length * rules["price"] + 1, avoided=used, avoided_price=rules["price"])
    if other is None or metres(graph, other[3]) > rules["longer"] * length or sum(graph.pieces[piece][3] for piece, _ in other[3] if piece in used) > rules["shared"] * length:
        return way, "only way"
    unknown = sorted(speeds.values())[len(speeds) // 2] if speeds else 1
    chosen_s, other_s = (expected_seconds(graph, found, speeds, unknown) for found in (pieces, other[3]))
    if other_s < (1 - rules["faster"]) * chosen_s:
        return (cost, begin, end, other[3]), "faster line"
    return way, "fastest line" if chosen_s < (1 - rules["faster"]) * other_s else "open"


def group_pieces(ways):
    used = defaultdict(list)
    for link, pieces in ways.items():
        for piece, _ in pieces:
            used[piece].append(link)
    return {piece: tuple(sorted(links)) for piece, links in used.items()}


def join_pieces(ways, ends):
    groups = group_pieces(ways)
    at_node = defaultdict(list)
    for piece, group in groups.items():
        for node in ends[piece]:
            at_node[node, group].append(piece)
    section_of, sections = {}, []
    for link in sorted(ways):
        run = []
        for step, (piece, forward) in enumerate(ways[link]):
            begin = ends[piece][0 if forward else 1]
            if run and (groups[piece] != groups[run[-1][0]] or len(at_node[begin, groups[piece]]) != 2):
                add_section(run, section_of, sections)
                run = []
            run.append((piece, forward))
        add_section(run, section_of, sections)
    routes = {}
    for link, pieces in ways.items():
        route = []
        for piece, forward in pieces:
            section, along = section_of[piece]
            step = section if along == forward else -section - 1
            if not route or route[-1] != step:
                route.append(step)
        routes[link] = route
    return sections, [groups[section[0][0]] for section in sections], routes


def add_section(run, section_of, sections):
    if run and run[0][0] not in section_of:
        for piece, forward in run:
            section_of[piece] = (len(sections), forward)
        sections.append(run)


def outline(run, geometry):
    points = []
    for piece, forward in run:
        part = geometry(piece)
        part = part if forward else part[::-1]
        if points and points[-1] != part[0]:
            raise SystemExit(f"two pieces of one section do not touch: {points[-1]} and {part[0]}")
        points += part[1:] if points else part
    return points


def simplify(points, tolerance, fixed=()):
    keep = {0, len(points) - 1} | {i for i, point in enumerate(points) if point in fixed}
    order = sorted(keep)
    waiting = list(zip(order, order[1:]))
    while waiting:
        first, last = waiting.pop()
        if last - first < 2:
            continue
        xs, ys = (points[first][0], points[last][0]), (points[first][1], points[last][1])
        distance, middle = max((project(xs, ys, *points[i])[0], i) for i in range(first + 1, last))
        if distance > tolerance:
            keep.add(middle)
            waiting += [(first, middle), (middle, last)]
    return [points[i] for i in sorted(keep)]
