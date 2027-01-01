import { CANTON, DAY_TYPES } from "../src/lib/labels.ts";
import type { CantonFile, Geometry, MapFile, Pattern, PerDay, Period, PlaceFile, PlaceStop, SearchFile, StopColumns, Topology } from "../src/lib/map-types.ts";
import type { LinkFile, LinkKind, RoadFile, SectionFile, TrackFile } from "../src/lib/network.ts";
import type { Canton, DayType } from "../src/lib/types.ts";
import { FEEDS, NOTICE, PLACES, VERSION } from "./invented.ts";

type Days = [number, number, number];

interface Halt {
  bfs: number;
  name: string;
  at: [number, number];
  old: Days;
  new: Days;
  moved?: Days;
  year?: NonNullable<CantonFile["stops"][number]["year"]>;
}

const CELL = 5000;
const ORIGIN = 100000;
const COLUMNS = 5;
const ROWS = 3;
const NEAR = 120;
const GRID = [
  [9004, 9006, 9051, 9050],
  [9008, 9003, 9007, 9009, 9012],
  [9005, 9001, 9002, 9010, 9011],
];
const OTHERS: { bfs_nr: number; name: string; canton: Canton }[] = [
  { bfs_nr: 9050, name: "Weitwil", canton: "ZH" },
  { bfs_nr: 9051, name: "Ohnehalt", canton: "GR" },
];
export const WITHOUT_STOPS = [9006, 9051];
export const MUNICIPALITIES = [...PLACES, ...OTHERS];

const same: Days = [20, 10, 5];
const quiet = (bfs: number, name: string, x: number, y: number): Halt => ({ bfs, name, at: [x, y], old: same, new: same });

export const HALTS: Halt[] = [
  { bfs: 9001, name: "Testwil, Post", at: [2500, 2500], old: [40, 10, 5], new: [20, 10, 5] },
  { bfs: 9001, name: "Testwil, Kirche", at: [3200, 2600], old: [10, 10, 5], new: [30, 10, 5] },
  { bfs: 9001, name: "Testwil, Alte Halde", at: [1500, 1500], old: [121, 60, 40], new: [0, 0, 0], moved: [-121, -60, -40] },
  { bfs: 9001, name: "Testwil, Neue Halde", at: [1580, 1500], old: [0, 0, 0], new: [121, 60, 40], moved: [121, 60, 40] },
  quiet(9002, "Gleichwil, Mitte", 1500, 2500),
  { bfs: 9002, name: "Gleichwil, Ende", at: [3500, 2500], old: [12, 0, 0], new: [0, 0, 0] },
  quiet(9002, "Gleichwil, Schloss", 2500, 2900),
  quiet(9003, "Übungen, Bahnhof", 2500, 2500),
  quiet(9004, "Offenberg, Dorf", 2500, 2500),
  quiet(9005, "Flächenau, Dorf", 2500, 2500),
  quiet(9007, "Entwurfingen, Dorf", 2500, 2500),
  quiet(9008, "Zeitlosen, Dorf", 2500, 2500),
  quiet(9009, "Rätselwil, Dorf", 2500, 2500),
  quiet(9010, "Freitagen, Dorf", 2500, 2500),
  quiet(9011, "Grosshalten, Dorf", 2500, 2500),
  quiet(9012, "Fünfhalten, Dorf", 2500, 2500),
  { bfs: 9050, name: "Weitwil, Dorf", at: [2500, 2500], old: [0, 0, 0], new: [18, 50, 0] },
  { bfs: 9050, name: "Weitwil, Badi", at: [1200, 1200], old: [14, 14, 14], new: [0, 14, 14], year: { weekday: [7.1, 6.6] } },
];

const cellOf = (bfs: number): [number, number] => {
  const row = GRID.findIndex((cells) => cells.includes(bfs));
  return [GRID[row]!.indexOf(bfs), row];
};
const corner = (bfs: number): [number, number] => cellOf(bfs).map((step) => ORIGIN + step * CELL) as [number, number];
const indexOf = (name: string) => {
  const index = HALTS.findIndex((one) => one.name === name);
  if (index < 0) throw new Error(`Unbekannte Haltestelle ${name}`);
  return index;
};
const perDay = <T>(value: (position: number) => T): Record<DayType, T> => ({ weekday: value(0), saturday: value(1), sunday: value(2) });

function topology(cells: number[][], lake: boolean): Topology {
  const arcs: [number, number][][] = [];
  const known = new Map<string, number>();
  const edge = (x: number, y: number, nextX: number, nextY: number): number => {
    const forward = nextX > x || nextY > y;
    const [fromX, fromY] = forward ? [x, y] : [nextX, nextY];
    const key = `${fromX} ${fromY} ${Math.abs(nextX - x)}`;
    const arc = known.get(key) ?? arcs.length;
    if (!known.has(key)) {
      known.set(key, arc);
      arcs.push([[fromX, fromY], [Math.abs(nextX - x), Math.abs(nextY - y)]]);
    }
    return forward ? arc : ~arc;
  };
  const corners = (x: number, y: number): [number, number][] => [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]];
  const around = (x: number, y: number) => corners(x, y).map((from, position, all) => [from, all[(position + 1) % 4]!] as const);
  const ring = (sides: (readonly [[number, number], [number, number]])[]) => sides.map(([from, to]) => edge(...from, ...to));
  const dissolved = (some: number[]): number[][] => {
    const open = new Map<string, readonly [[number, number], [number, number]]>();
    for (const side of some.flatMap((bfs) => around(...cellOf(bfs)))) {
      if (!open.delete(`${side[1]}>${side[0]}`)) open.set(`${side[0]}>${side[1]}`, side);
    }
    const rings: number[][] = [];
    while (open.size > 0) {
      const sides = [[...open.values()][0]!];
      open.delete(`${sides[0]![0]}>${sides[0]![1]}`);
      while (String(sides.at(-1)![1]) !== String(sides[0]![0])) {
        const next = [...open.values()].find(([from]) => String(from) === String(sides.at(-1)![1]))!;
        sides.push(next);
        open.delete(`${next[0]}>${next[1]}`);
      }
      rings.push(ring(sides));
    }
    return rings;
  };
  const all = cells.flat();
  const municipalities: Geometry[] = all.map((bfs) => ({ type: "Polygon", id: bfs, arcs: [ring(around(...cellOf(bfs)))] }));
  const byCanton = Map.groupBy(all, (bfs) => MUNICIPALITIES.find((one) => one.bfs_nr === bfs)!.canton);
  const cantons: Geometry[] = [...byCanton].map(([id, some]) => ({ type: "MultiPolygon", id, arcs: dissolved(some).map((one) => [one]) }));
  const lakes: Geometry[] = lake ? [{ type: "Polygon", arcs: [ring(around(COLUMNS - 1, 0))] }] : [];
  return {
    type: "Topology",
    transform: { scale: [CELL, CELL], translate: [ORIGIN, ORIGIN] },
    arcs,
    objects: {
      municipalities: { type: "GeometryCollection", geometries: municipalities },
      cantons: { type: "GeometryCollection", geometries: cantons },
      lakes: { type: "GeometryCollection", geometries: lakes },
    },
  };
}

interface Trip {
  line: number;
  old?: string[];
  new?: string[];
  at: [number[], number[], number[]];
}

const LINES: PlaceFile["lines"] = [
  { name: "1", operator: "Erfunden AG", mode: "bus" },
  { name: "781", operator: "Erfunden AG", mode: "bus" },
  { name: "S2", operator: "Bahn Erfunden", mode: "rail" },
  { name: "9", operator: "Erfunden AG", mode: "bus" },
];
const ABROAD = "Fernstadt";
const every = (count: number, from: number, step: number) => Array.from({ length: count }, (_, position) => from + position * step);

const DAYS: PlaceFile["days"] = perDay((position) => ({ old: ["2026-03-10", "2026-03-14", "2026-03-15"][position]!, new: ["2027-03-09", "2027-03-13", "2027-03-14"][position]! }));

const OTHER_DATES: Record<number, [string, DayType, number, number][]> = { 9050: [["Rätselwil, Dorf", "weekday", 140, 120]] };

const TRIPS: Record<number, Trip[]> = {
  9050: [
    { line: 0, old: ["Weitwil, Dorf", "Testwil, Post"], new: ["Weitwil, Dorf", "Testwil, Post"], at: [[480, 540], [480], []] },
    { line: 3, old: ["Weitwil, Dorf", "Rätselwil, Dorf"], at: [[600], [], []] },
  ],
  9001: [
    {
      line: 0,
      old: ["Testwil, Post", "Testwil, Kirche", "Gleichwil, Mitte", "Gleichwil, Schloss", "Gleichwil, Ende"],
      new: ["Testwil, Post", "Testwil, Kirche", "Gleichwil, Mitte"],
      at: [every(12, 360, 60), every(6, 480, 60), []],
    },
    { line: 1, old: ["Testwil, Alte Halde", "Übungen, Bahnhof"], new: ["Testwil, Neue Halde", "Übungen, Bahnhof"], at: [every(40, 300, 30), every(20, 300, 60), every(10, 480, 60)] },
    { line: 2, old: ["Testwil, Post", "Freitagen, Dorf", ABROAD], new: ["Testwil, Post", "Freitagen, Dorf", ABROAD], at: [every(18, 300, 60), every(18, 300, 60), every(9, 480, 60)] },
    { line: 3, new: ["Testwil, Kirche", "Weitwil, Dorf"], at: [[1290, 1350, 1410], [], []] },
  ],
};

function placeFile(bfs: number): PlaceFile {
  const own = HALTS.filter((one) => one.bfs === bfs).map(({ name }) => name);
  const neighbour = HALTS.find((one) => one.bfs !== bfs)!.name;
  const way = [own[0]!, neighbour];
  const trips = TRIPS[bfs] ?? [{ line: 0, old: way, new: way, at: [every(6, 360, 120), every(3, 360, 120), []] }];
  const names = [...new Set(trips.flatMap((trip) => [...(trip.old ?? []), ...(trip.new ?? [])]))];
  const stops = names.map((name): PlaceStop => {
    if (name === ABROAD) return [null, ABROAD, null, ORIGIN + 40000, ORIGIN + 12500];
    const index = indexOf(name);
    return [index, name, HALTS[index]!.bfs];
  });
  const patterns = trips.flatMap((trip) =>
    (["old", "new"] as const).flatMap((side): Pattern[] => {
      const calls = trip[side];
      if (!calls) return [];
      return [
        {
          side,
          line: trip.line,
          calls: calls.map((name) => names.indexOf(name)),
          minutes: calls.map((_, position) => position * 4),
          board: calls.flatMap((name, position) => (own.includes(name) && position < calls.length - 1 ? [position] : [])),
          departures: perDay((position) => trip.at[position]!),
        },
      ];
    }),
  );
  return {
    bfs_nr: bfs,
    days: DAYS,
    stops,
    lines: LINES,
    patterns,
    other_dates: (OTHER_DATES[bfs] ?? []).map(([name, ...others]) => [names.indexOf(name), ...others]),
    moved: [],
  };
}

const KINDS: Partial<Record<PlaceFile["lines"][number]["mode"], LinkKind>> = { bus: "bus", rail: "rail" };
export const WITHOUT_WAY = ["Weitwil, Dorf", "Rätselwil, Dorf"];
const FORK: [number, number] = [ORIGIN + 8000, ORIGIN + 1500];
const OVER_FORK: [string, string][] = [["Weitwil, Dorf", "Testwil, Post"], ["Testwil, Kirche", "Weitwil, Dorf"]];
export const SHARED_WAY = { from: FORK, to: "Weitwil, Dorf" };
export const STRAIGHT_WAY = ["Gleichwil, Schloss", "Gleichwil, Ende"];

function positionOf(name: string): [number, number] {
  if (name === ABROAD) return [ORIGIN + 40000, ORIGIN + 12500];
  const halt = HALTS[indexOf(name)]!;
  return corner(halt.bfs).map((value, axis) => value + halt.at[axis]!) as [number, number];
}

interface Section {
  file: string;
  points: [number, number][];
  kind: LinkKind;
  straight: boolean;
  trips: Record<"old" | "new", Days>;
}

function network(cantons: Canton[], places: PlaceFile[]): Map<string, unknown> {
  const sections = new Map<string, Section>();
  const links = new Map<string, { file: string; kind: LinkKind; names: [string, string]; way: [string, boolean][] }>();
  const use = (key: string, section: Omit<Section, "trips">, side: "old" | "new", trips: Days) => {
    const known = sections.get(key) ?? { ...section, trips: { old: [0, 0, 0], new: [0, 0, 0] } };
    known.trips[side] = known.trips[side].map((value, day) => value + trips[day]!) as Days;
    sections.set(key, known);
  };
  for (const { stops, lines, patterns } of places) {
    for (const { side, line, calls, departures } of patterns) {
      const kind = KINDS[lines[line]!.mode]!;
      const trips = DAY_TYPES.map((dayType) => departures[dayType].length) as Days;
      for (let at = 1; at < calls.length; at++) {
        const names = [stops[calls[at - 1]!]![1], stops[calls[at]!]![1]].sort() as [string, string];
        if (names.every((name) => WITHOUT_WAY.includes(name))) continue;
        const [from, to] = names.map(positionOf) as [[number, number], [number, number]];
        const file = kind === "rail" ? "rail" : MUNICIPALITIES.find(({ bfs_nr }) => bfs_nr === HALTS[indexOf(names[0])]!.bfs)!.canton;
        const key = `${kind} ${names.join(" > ")}`;
        if (OVER_FORK.some((pair) => pair.every((name) => names.includes(name)))) {
          const other = names.find((name) => name !== SHARED_WAY.to)!;
          use(`${other} > fork`, { file: "TG", points: [positionOf(other), FORK], kind, straight: false }, side, trips);
          use("fork", { file: "ZH", points: [FORK, positionOf(SHARED_WAY.to)], kind, straight: false }, side, trips);
          links.set(key, { file, kind, names, way: names[0] === SHARED_WAY.to ? [["fork", true], [`${other} > fork`, true]] : [[`${other} > fork`, false], ["fork", false]] });
          continue;
        }
        const straight = names.every((name) => STRAIGHT_WAY.includes(name)) || names.includes(ABROAD);
        const bend: [number, number] = [from[0], Math.round((from[1] + to[1]) / 2)];
        use(key, { file, points: straight ? [from, to] : [from, bend, to], kind, straight }, side, trips);
        links.set(key, { file, kind, names, way: [[key, false]] });
      }
    }
  }
  const files = new Map<string, unknown>();
  const numbers = new Map<string, number>();
  for (const file of ["rail", ...cantons]) {
    const own = [...sections].filter(([, section]) => section.file === file);
    const first = numbers.size;
    for (const [key] of own) numbers.set(key, numbers.size);
    const column = (side: "old" | "new") => perDay((day) => own.map(([, { trips }]) => trips[side][day]!));
    files.set(file === "rail" ? "network/rail.json" : `network/local/${file}.json`, {
      schema_version: 1,
      first,
      sections: {
        path: own.map(([, { points }]) => points.flatMap((point, position) => (position === 0 ? point : point.map((value, axis) => value - points[position - 1]![axis]!)))),
        kind: own.map(([, { kind }]) => kind),
        straight: own.map(([, { straight }]) => (straight ? 1 : 0)),
        old: column("old"),
        new: column("new"),
        uneven: perDay(() => own.map(() => 0 as const)),
      },
    } satisfies SectionFile);
    if (file !== "rail") files.set(`network/roads/${file}.json`, { main: [[...FORK, 3000, 1000]], small: [[...FORK, -2000, 500]] } satisfies RoadFile);
  }
  const numberOf = (name: string) => (name === ABROAD ? null : indexOf(name));
  for (const file of ["rail", ...cantons]) {
    const rows = [...links.values()].filter((link) => link.file === file);
    files.set(`network/links/${file}.json`, {
      links: rows.map(({ kind, names, way }) => [numberOf(names[0]), numberOf(names[1]), kind, way.map(([key, back]) => (back ? -numbers.get(key)! - 1 : numbers.get(key)!)), ...names.filter((name) => name === ABROAD)]),
    } satisfies LinkFile);
  }
  files.set("network/tracks.json", { path: [[ORIGIN + 1000, ORIGIN + 14000, 9000, -500]] } satisfies TrackFile);
  return files;
}

export function inventedMap(): Map<string, unknown> {
  const cantons = [...new Set(MUNICIPALITIES.map(({ canton }) => canton))].sort();
  const position = (halt: Halt) => corner(halt.bfs).map((value, axis) => value + halt.at[axis]!) as [number, number];
  const uneven = (halt: Halt, day: number) => Number(halt.year?.[DAY_TYPES[day]!] !== undefined);
  const change = (halt: Halt, day: number) => uneven(halt, day) ? 0 : halt.new[day]! - halt.old[day]! - (halt.moved?.[day] ?? 0);
  const count = (bfs: number, sign: 1 | -1) => perDay((day) => HALTS.filter((halt) => halt.bfs === bfs && change(halt, day) * sign >= 1).length);
  const total = (sign: 1 | -1) => perDay((day) => HALTS.filter((halt) => change(halt, day) * sign >= 1).length);
  const box = (some: number[]): [number, number, number, number] => {
    const corners = some.map(corner);
    return [Math.min(...corners.map(([x]) => x)), Math.min(...corners.map(([, y]) => y)), Math.max(...corners.map(([x]) => x)) + CELL, Math.max(...corners.map(([, y]) => y)) + CELL];
  };
  const inCanton = (code: Canton) => MUNICIPALITIES.filter(({ canton }) => canton === code).map(({ bfs_nr }) => bfs_nr);
  const map: MapFile = {
    schema_version: "1",
    notice: NOTICE,
    data_version: VERSION,
    comparison_id: "alt-definitiv",
    timetables: FEEDS,
    boundaries: { edition: "erfunden", credit: "©swisstopo" },
    sources: [{ id: "erfunden", attribution: "Quelle: erfunden", url: "https://data.example", terms_url: "https://data.example/terms" }],
    checked_by_hand: 0,
    near_m: NEAR,
    lines_differ: perDay(() => 0),
    no_normal_day: perDay(() => 0),
    days: DAYS,
    unusual: perDay(() => 0),
    fewer: total(-1),
    more: total(1),
    incomplete: perDay(() => 0),
    not_compared: 0,
    on_demand: 0,
    incomplete_operators: [],
    links_left_out: { old: 0, new: 0 },
    extent: [ORIGIN, ORIGIN, ORIGIN + COLUMNS * CELL, ORIGIN + ROWS * CELL],
    uneven: perDay((day) => HALTS.filter((halt) => uneven(halt, day)).length),
    cantons: cantons.map((code) => ({ code, name: CANTON[code], bbox: box(inCanton(code)) })),
    municipalities: MUNICIPALITIES.map(({ bfs_nr, name, canton }) => {
      const [x, y] = corner(bfs_nr);
      return {
        bfs_nr,
        name,
        canton,
        bbox: box([bfs_nr]),
        at: [x + CELL / 2, y + CELL / 2],
        stops: HALTS.filter((halt) => halt.bfs === bfs_nr).length,
        fewer: count(bfs_nr, -1),
        more: count(bfs_nr, 1),
        uneven: perDay((day) => HALTS.filter((halt) => halt.bfs === bfs_nr && uneven(halt, day)).length),
        incomplete: perDay(() => 0),
        not_compared: 0,
        on_demand: 0,
      };
    }),
  };
  const column = (value: (halt: Halt, day: number) => number) => perDay((day) => HALTS.map((halt) => value(halt, day)));
  const stops: StopColumns = {
    x: HALTS.map((halt) => position(halt)[0]),
    y: HALTS.map((halt) => position(halt)[1]),
    bfs: HALTS.map(({ bfs }) => bfs),
    old: column((halt, day) => halt.old[day]!),
    new: column((halt, day) => halt.new[day]!),
    moved: column((halt, day) => halt.moved?.[day] ?? 0),
    uneven: column(uneven),
    incomplete: HALTS.map(() => 0),
    not_compared: HALTS.map(() => 0),
    on_demand: HALTS.map(() => 0),
  };
  const search: SearchFile = HALTS.map(({ name }, index) => [name, index]);
  const files = new Map<string, unknown>([["map.json", map], ["stops.json", stops], ["search.json", search], ["borders.topojson", topology(GRID, true)]]);
  for (const code of cantons) {
    const own = inCanton(code);
    const halts = HALTS.map((halt, i) => ({ halt, i })).filter(({ halt }) => own.includes(halt.bfs));
    files.set(`stops/${code}.json`, {
      stops: halts.map(({ halt, i }) => {
        const other = halt.moved ? indexOf(halt.moved[0] < 0 ? "Testwil, Neue Halde" : "Testwil, Alte Halde") : null;
        const move = other === null ? [] : [{ i: other, metres: 80, ...perDay((day) => Math.abs(halt.moved![day]!)) }];
        return {
          i,
          stop_number: 9900000 + i,
          name: halt.name,
          ...(halt.year ? { year: halt.year } : {}),
          lines: [
            {
              name: halt.moved ? "781" : "1",
              operator: "Erfunden AG",
              old: perDay((day) => halt.old[day]!),
              new: perDay((day) => halt.new[day]!),
              ...(halt.moved && halt.moved[0] < 0 ? { moved_to: move } : {}),
              ...(halt.moved && halt.moved[0] > 0 ? { moved_from: move } : {}),
            },
          ],
        };
      }),
    } satisfies CantonFile);
    files.set(`borders/${code}.topojson`, topology([own], false));
  }
  for (const { bfs_nr } of MUNICIPALITIES) if (!WITHOUT_STOPS.includes(bfs_nr)) files.set(`places/${bfs_nr}.json`, placeFile(bfs_nr));
  const places = MUNICIPALITIES.filter(({ bfs_nr }) => !WITHOUT_STOPS.includes(bfs_nr)).map(({ bfs_nr }) => placeFile(bfs_nr));
  for (const [name, content] of network(cantons, places)) files.set(name, content);
  return files;
}

const PERIODS: Record<string, Partial<PerDay<Period>>> = {
  "Testwil, Post": { weekday: { holds: [150, 250], side: "new", from: "2027-03-15", to: "2027-10-19", outside_until: "2027-03-12", outside_from: "2027-10-20", outside: 38 } },
  "Testwil, Kirche": { weekday: { holds: [190, 250], side: "old", from: null, to: "2026-09-25", outside_until: null, outside_from: "2026-09-28", outside: 29 } },
  "Gleichwil, Ende": { weekday: { holds: [160, 250] } },
  "Weitwil, Dorf": { weekday: { holds: [200, 250] }, saturday: { holds: [37, 52], side: "new", from: "2027-04-03", to: null, outside_until: "2027-03-27", outside_from: null, outside: 2 } },
};
export const PARTLY = { weekday: ["Testwil, Post", "Testwil, Kirche"], saturday: ["Weitwil, Dorf"], sunday: [] };

export function withDates(files = inventedMap()): Map<string, unknown> {
  for (const [name, content] of files) {
    if (!name.startsWith("stops/")) continue;
    files.set(name, { stops: (content as CantonFile).stops.map((stop) => (PERIODS[stop.name] ? { ...stop, period: PERIODS[stop.name]! } : stop)) } satisfies CantonFile);
  }
  return files;
}

export const LEFT_OUT_STOPS = { cable: HALTS.length, onDemand: HALTS.length + 1, mixed: indexOf("Weitwil, Dorf") };

export function withLeftOut(): Map<string, unknown> {
  const files = inventedMap();
  const { cable, onDemand, mixed } = LEFT_OUT_STOPS;
  const bfs = 9051;
  const [x, y] = corner(bfs);
  const old = files.get("stops.json") as StopColumns;
  const longer = (column: Record<DayType, number[]>) => perDay((day) => [...column[DAY_TYPES[day]!], 0, 0]);
  const flags = (...found: number[]) => [...HALTS, null, null].map((_, index) => Number(found.includes(index)));
  files.set("stops.json", {
    x: [...old.x, x + 2500, x + 3500],
    y: [...old.y, y + 2500, y + 1500],
    bfs: [...old.bfs, bfs, bfs],
    old: longer(old.old),
    new: longer(old.new),
    moved: longer(old.moved),
    uneven: longer(old.uneven),
    incomplete: [...old.incomplete, 0, 0],
    not_compared: flags(cable, mixed),
    on_demand: flags(onDemand),
  } satisfies StopColumns);
  const map = files.get("map.json") as MapFile;
  const own: Record<number, Partial<MapFile["municipalities"][number]>> = { [bfs]: { stops: 2, not_compared: 1, on_demand: 1 }, [HALTS[mixed]!.bfs]: { not_compared: 1 } };
  files.set("map.json", { ...map, not_compared: 2, on_demand: 1, municipalities: map.municipalities.map((one) => ({ ...one, ...own[one.bfs_nr] })) } satisfies MapFile);
  files.set("search.json", [...(files.get("search.json") as SearchFile), ["Ohnehalt, Talstation", cable], ["Ohnehalt, Weiler", onDemand]] satisfies SearchFile);
  const canton = (code: Canton) => `stops/${code}.json`;
  const grisons = files.get(canton("GR")) as CantonFile;
  files.set(canton("GR"), {
    stops: [
      ...grisons.stops,
      { i: cable, stop_number: 9900000 + cable, name: "Ohnehalt, Talstation", lines: [], not_compared: [{ mode: "cable", old: true, new: true, reasons: ["season"] }] },
      { i: onDemand, stop_number: 9900000 + onDemand, name: "Ohnehalt, Weiler", lines: [], on_demand: [{ name: "700", operator: "Erfunden AG", old: { weekday: 6, saturday: 0, sunday: 0 }, new: { weekday: 6, saturday: 0, sunday: 0 } }] },
    ],
  } satisfies CantonFile);
  const zurich = files.get(canton("ZH")) as CantonFile;
  files.set(canton("ZH"), { stops: zurich.stops.map((stop) => (stop.i === mixed ? { ...stop, not_compared: [{ mode: "cable" as const, old: false, new: true, reasons: ["one_year" as const] }] } : stop)) } satisfies CantonFile);
  files.set(`places/${bfs}.json`, { bfs_nr: bfs, days: DAYS, stops: [], lines: [], patterns: [], other_dates: [], moved: [] } satisfies PlaceFile);
  return files;
}
