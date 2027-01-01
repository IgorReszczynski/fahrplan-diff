import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import bordersSchema from "../schema/map-borders.schema.json" with { type: "json" };
import cantonSchema from "../schema/map-canton.schema.json" with { type: "json" };
import placeSchema from "../schema/map-place.schema.json" with { type: "json" };
import searchSchema from "../schema/map-search.schema.json" with { type: "json" };
import stopsSchema from "../schema/map-stops.schema.json" with { type: "json" };
import linksSchema from "../schema/map-links.schema.json" with { type: "json" };
import networkSchema from "../schema/map-network.schema.json" with { type: "json" };
import roadsSchema from "../schema/map-roads.schema.json" with { type: "json" };
import tracksSchema from "../schema/map-tracks.schema.json" with { type: "json" };
import mapSchema from "../schema/map.schema.json" with { type: "json" };
import { leavingMinutes } from "./direct.ts";
import { DAY_TYPES } from "./labels.ts";
import type { Box, CantonFile, CantonStop, Geometry, MapFile, MapStops, PlaceFile, SearchFile, StopColumns, Topology } from "./map-types.ts";
import { LEFT_OUT, countsByMunicipality, isMark, changeAt } from "./marks.ts";
import { cableCars, sectionOf, sectionsWithGaps, type LinkFile, type NetworkIndex, type RoadFile, type SectionFile, type TrackFile } from "./network.ts";
import { isDated } from "./period.ts";
import { DataError, ajv, demand, read } from "./read.ts";
import { MOST_LETTERS } from "./search.ts";
import { arcsOf, type Line } from "./topology.ts";
import { mapStops } from "./yearly.ts";

export interface MapData {
  root: string;
  files: string[];
  map: MapFile;
  stops: MapStops;
  borders: Topology;
  rail: SectionFile;
  tracks: TrackFile;
  network: NetworkIndex;
  cableCars: ReturnType<typeof cableCars>;
}

const SAME_SEASON_DAYS = 21;
const DAY_MS = 86_400_000;
const DAYS_IN_YEAR = 365;
const FARTHEST_FROM_WAY = 1000;
const validators = {
  map: ajv.compile(mapSchema),
  stops: ajv.compile(stopsSchema),
  canton: ajv.compile(cantonSchema),
  search: ajv.compile(searchSchema),
  borders: ajv.compile(bordersSchema),
  place: ajv.compile(placeSchema),
  network: ajv.compile(networkSchema),
  links: ajv.compile(linksSchema),
  tracks: ajv.compile(tracksSchema),
  roads: ajv.compile(roadsSchema),
};

function holds([west, south, east, north]: Box, x: number, y: number): boolean {
  return x >= west && x <= east && y >= south && y <= north;
}

function checkMap(path: string, map: MapFile): void {
  const cantons = new Set(map.cantons.map(({ code }) => code));
  demand(cantons.size === map.cantons.length, path, "nennt einen Kanton zweimal");
  demand(new Set(map.municipalities.map(({ bfs_nr }) => bfs_nr)).size === map.municipalities.length, path, "nennt eine Gemeinde zweimal");
  for (const { name, canton, bbox, at } of map.municipalities) {
    demand(cantons.has(canton), path, `${name}: der Kanton ${canton} fehlt`);
    demand(holds(bbox, ...at), path, `${name}: der Punkt liegt neben der Gemeinde`);
  }
  for (const { name, bbox } of [{ name: "extent", bbox: map.extent }, ...map.cantons, ...map.municipalities]) {
    demand(bbox[0] < bbox[2] && bbox[1] < bbox[3], path, `${name}: bbox ist leer`);
  }
}

function checkStops(path: string, stops: StopColumns, map: MapFile): void {
  const length = stops.x.length;
  const columns = [
    ["y", stops.y],
    ["bfs", stops.bfs],
    ["incomplete", stops.incomplete],
    ...LEFT_OUT.map((kind) => [kind, stops[kind]] as const),
    ...(["old", "new", "moved", "uneven"] as const).flatMap((name) => DAY_TYPES.map((dayType) => [`${name}.${dayType}`, stops[name][dayType]] as const)),
  ] as const;
  for (const [name, column] of columns) demand(column.length === length, path, `die Spalte ${name} hat ${column.length} Werte, x hat ${length}`);
  const known = new Map(map.municipalities.map((one) => [one.bfs_nr, one]));
  stops.bfs.forEach((bfs, index) => {
    demand(known.has(bfs), path, `Haltestelle ${index}: die Gemeinde ${bfs} fehlt in map.json`);
    demand(holds(map.extent, stops.x[index]!, stops.y[index]!), path, `Haltestelle ${index} liegt ausserhalb von extent`);
    for (const dayType of DAY_TYPES) {
      const [old, now, moved] = [stops.old[dayType][index]!, stops.new[dayType][index]!, stops.moved[dayType][index]!];
      demand(moved >= -old && moved <= now, path, `Haltestelle ${index}, ${dayType}: ${moved} verlegt bei ${old} und ${now} Abfahrten`);
    }
  });
  const counts = countsByMunicipality(stops);
  const none = { weekday: 0, saturday: 0, sunday: 0 };
  for (const place of map.municipalities) {
    const { bfs_nr, name, stops: listed, fewer, more, uneven, incomplete } = place;
    const counted = counts.get(bfs_nr) ?? { stops: 0, fewer: none, more: none, uneven: none, incomplete: none, not_compared: 0, on_demand: 0 };
    for (const kind of LEFT_OUT) {
      demand(place[kind] === counted[kind], path, `${name}: ${kind} ergibt ${counted[kind]}, map.json nennt ${place[kind]}`);
    }
    demand(listed === counted.stops, path, `${name}: ${counted.stops} Haltestellen, map.json nennt ${listed}`);
    for (const dayType of DAY_TYPES) {
      const all = { "mit weniger Abfahrten": [fewer, counted.fewer], "mit mehr Abfahrten": [more, counted.more], "ohne Einstufung": [uneven, counted.uneven], "mit einer Lücke": [incomplete, counted.incomplete] } as const;
      for (const [words, [told, found]] of Object.entries(all)) {
        demand(told[dayType] === found[dayType], path, `${name}, ${dayType}: ${found[dayType]} Haltestellen ${words}, map.json nennt ${told[dayType]}`);
      }
    }
  }
  for (const kind of LEFT_OUT) {
    const found = stops[kind].reduce((sum, one) => sum + one, 0);
    demand(map[kind] === found, path, `${kind} ergibt über alle Haltestellen ${found}, map.json nennt ${map[kind]}`);
  }
  for (const dayType of DAY_TYPES) {
    for (const kind of ["fewer", "more", "uneven", "incomplete"] as const) {
      const found = map.municipalities.reduce((sum, one) => sum + one[kind][dayType], 0);
      demand(map[kind][dayType] === found, path, `${dayType}: ${kind} ergibt über alle Gemeinden ${found}, map.json nennt ${map[kind][dayType]}`);
    }
  }
}

function checkPeriods(path: string, { i, name, period = {} }: CantonStop, stops: StopColumns): void {
  for (const dayType of DAY_TYPES) {
    const found = period[dayType];
    if (!found) continue;
    const where = `${name}, ${dayType}`;
    const change = stops.incomplete[i] === 1 ? 0 : changeAt(stops, dayType, i);
    demand(change !== 0, path, `${where}: ein Zeitraum ohne Änderung`);
    const [dates, all] = found.holds;
    demand(dates <= all, path, `${where}: die Änderung gilt an ${dates} von ${all} Tagen`);
    if (!isDated(found)) {
      demand(dates < all, path, `${where}: die Änderung gilt an allen Tagen und hat trotzdem einen Eintrag`);
      continue;
    }
    const [first, last] = "pause" in found ? found.pause : [found.from, found.to];
    demand(first === null || last === null || first <= last, path, `${where}: ${first} liegt nach ${last}`);
    const [before, after] = "pause" in found ? [found.holds_until, found.holds_from] : [found.outside_until, found.outside_from];
    demand(before === null || before < first!, path, `${where}: ${before} liegt nicht vor ${first}`);
    demand(after === null || after > last!, path, `${where}: ${after} liegt nicht nach ${last}`);
    const moved = stops.moved[dayType][i]!;
    const without = found.side === "new" ? stops.old[dayType][i]! + moved : stops.new[dayType][i]! - moved;
    demand(2 * Math.abs(found.outside - without) < Math.abs(change), path, `${where}: ausserhalb fahren ${found.outside}, das passt nicht zu ${without}`);
  }
}

function checkCantons(root: string, map: MapFile, stops: StopColumns): { names: Map<number, string>; special: CantonStop[] } {
  const cantonOf = new Map(map.municipalities.map(({ bfs_nr, canton }) => [bfs_nr, canton]));
  const named = new Map<number, string>();
  const special: CantonStop[] = [];
  const means = new Map<number, CantonFile["stops"][number]["year"]>();
  const incomplete = new Set<number>();
  const leftOut = { not_compared: new Set<number>(), on_demand: new Set<number>() };
  for (const { code } of map.cantons) {
    const path = join(root, "stops", `${code}.json`);
    for (const stop of read<CantonFile>(path, validators.canton).stops) {
      const { i, name, lines, year } = stop;
      demand(i < stops.x.length, path, `${name}: die Haltestelle ${i} fehlt in stops.json`);
      demand(cantonOf.get(stops.bfs[i]!) === code, path, `${name} liegt nicht im Kanton ${code}`);
      demand(!named.has(i), path, `${name}: die Haltestelle ${i} steht zweimal`);
      named.set(i, name);
      checkPeriods(path, stop, stops);
      if (stop.period || year) special.push(stop);
      means.set(i, year);
      if (lines.some((line) => line.incomplete !== undefined)) incomplete.add(i);
      for (const kind of LEFT_OUT) {
        if (stop[kind]) leftOut[kind].add(i);
        for (const { old, new: now } of stop[kind] ?? []) demand(Boolean(old) || Boolean(now), path, `${name}: ein Eintrag in ${kind} fährt in keinem Jahr`);
      }
      for (const { old, new: now, reasons } of stop.not_compared ?? []) demand(!reasons.includes("one_year") || old !== now, path, `${name}: steht in beiden Dateien, der Grund nennt nur eine`);
      for (const line of lines) {
        for (const move of [...(line.moved_to ?? []), ...(line.moved_from ?? [])]) {
          demand(move.i < stops.x.length, path, `${name}, ${line.name}: die Haltestelle ${move.i} fehlt in stops.json`);
          demand(move.metres <= map.near_m, path, `${name}, ${line.name}: ${move.metres} m sind weiter als ${map.near_m} m`);
        }
      }
    }
  }
  const unnamed = stops.x.findIndex((_, index) => !named.has(index) && DAY_TYPES.some((dayType) => isMark(changeAt(stops, dayType, index))));
  demand(unnamed < 0, join(root, "stops"), `die Haltestelle ${unnamed} ändert sich und hat keinen Namen`);
  const gap = stops.incomplete.findIndex((value, index) => (value === 1) !== incomplete.has(index));
  demand(gap < 0, join(root, "stops"), `Haltestelle ${gap}: incomplete in stops.json passt nicht zu den Linien`);
  for (const kind of LEFT_OUT) {
    const wrong = stops.x.findIndex((_, index) => (stops[kind][index] === 1) !== leftOut[kind].has(index));
    demand(wrong < 0, join(root, "stops"), `Haltestelle ${wrong}: ${kind} in stops.json passt nicht zur Datei des Kantons`);
  }
  for (const dayType of DAY_TYPES) {
    const wrong = stops.uneven[dayType].findIndex((uneven, index) => (uneven === 1) !== (means.get(index)?.[dayType] !== undefined));
    demand(wrong < 0, join(root, "stops"), `Haltestelle ${wrong}, ${dayType}: Jahresmittel und uneven in stops.json passen nicht zusammen`);
  }
  return { names: named, special };
}

function checkBorders(path: string, topology: Topology, map: MapFile, canton: string | null): void {
  const wanted = (place: { canton: string }) => canton === null || place.canton === canton;
  const ids = (geometries: Geometry[]) => new Set(geometries.map(({ id }) => String(id)));
  for (const [part, { geometries }] of Object.entries(topology.objects)) {
    for (const geometry of geometries) demand(arcsOf(geometry).every((arc) => arc < topology.arcs.length), path, `${part}: eine Grenze nennt eine Linie, die es nicht gibt`);
  }
  const municipalities = ids(topology.objects.municipalities.geometries);
  const known = new Set(map.municipalities.map(({ bfs_nr }) => String(bfs_nr)));
  for (const id of municipalities) demand(known.has(id), path, `die Gemeinde ${id} fehlt in map.json`);
  for (const place of map.municipalities.filter(wanted)) demand(municipalities.has(String(place.bfs_nr)), path, `${place.name}: die Grenze fehlt`);
  const cantons = ids(topology.objects.cantons.geometries);
  for (const { code, name } of map.cantons) demand(!wanted({ canton: code }) || cantons.has(code), path, `${name}: die Grenze fehlt`);
}

function endsOf(path: Line): [[number, number], [number, number]] {
  const sum = (axis: number) => path.reduce((total, step, at) => (at % 2 === axis ? total + step : total), 0);
  return [[path[0]!, path[1]!], [sum(0), sum(1)]];
}

function checkNetwork(root: string, map: MapFile, stops: StopColumns): Pick<MapData, "rail" | "tracks" | "network" | "cableCars"> {
  const at = (name: string) => join(root, "network", name);
  const names = ["rail", ...map.cantons.map(({ code }) => code).sort()];
  const pathOf = (name: string) => at(name === "rail" ? "rail.json" : `local/${name}.json`);
  const files = new Map(names.map((name) => [name, read<SectionFile>(pathOf(name), validators.network)]));
  const ends: [number, number][][] = [];
  let next = 0;
  for (const [name, { first, sections }] of files) {
    demand(first === next, pathOf(name), `beginnt mit dem Abschnitt ${first}, erwartet ist ${next}`);
    const { path, kind, straight } = sections;
    const columns = [kind, straight, ...(["old", "new", "uneven"] as const).flatMap((column) => DAY_TYPES.map((dayType) => sections[column][dayType]))];
    demand(columns.every(({ length }) => length === path.length), pathOf(name), `eine Spalte hat nicht ${path.length} Werte`);
    demand(path.every(({ length }) => length % 2 === 0), pathOf(name), "ein Abschnitt hat eine halbe Koordinate");
    const unknown = (at: number) => (["old", "new"] as const).flatMap((side) => DAY_TYPES.map((dayType) => sections[side][dayType][at] === null));
    demand(kind.every((one, at) => new Set(unknown(at)).size === 1 && (one === "cable" || !unknown(at)[0])), pathOf(name), "ein Abschnitt hat nur einen Teil seiner Zahlen");
    demand(kind.every((one) => (one === "rail") === (name === "rail")), pathOf(name), "Bahn und Nahverkehr sind vermischt");
    next += path.length;
    for (const one of path) ends.push(endsOf(one));
  }
  const links = new Map(names.map((name) => [at(`links/${name}.json`), read<LinkFile>(at(`links/${name}.json`), validators.links)]));
  for (const [path, file] of links) {
    for (const [from, to, , sections, ...abroad] of file.links) {
      demand([from, to].every((stop) => stop === null || (stop >= 0 && stop < stops.x.length)), path, `die Haltestelle ${from} oder ${to} fehlt in stops.json`);
      demand([from, to].filter((stop) => stop === null).length === abroad.length, path, `${from} bis ${to}: ein Halt ohne Nummer hat keinen Namen`);
      demand(sections.every((section) => sectionOf(section) < next), path, `${from} bis ${to}: ein Abschnitt fehlt`);
      const near = sections.flatMap((section) => ends[sectionOf(section)]!);
      for (const stop of [from, to]) {
        if (stop === null) continue;
        const metres = Math.round(Math.min(...near.map(([x, y]) => Math.hypot(x - stops.x[stop]!, y - stops.y[stop]!))));
        demand(metres <= FARTHEST_FROM_WAY, path, `die Haltestelle ${stop} liegt ${metres} m neben ihrer Strecke. Das Netz und die Haltestellen gehören nicht zusammen`);
      }
    }
  }
  for (const { code } of map.cantons) read<RoadFile>(at(`roads/${code}.json`), validators.roads);
  return { rail: files.get("rail")!, tracks: read<TrackFile>(at("tracks.json"), validators.tracks), network: { firsts: Object.fromEntries([...files].map(([name, { first }]) => [name, first])), gaps: sectionsWithGaps([...links.values()], stops.incomplete) }, cableCars: cableCars([...files.values()], [...links.values()]) };
}

function daysApart(old: string, now: string): number {
  const inYear = (iso: string) => Date.parse(`2001${iso.slice(4).replace("-02-29", "-02-28")}T00:00:00Z`) / DAY_MS;
  const apart = Math.abs(inYear(old) - inYear(now));
  return Math.min(apart, DAYS_IN_YEAR - apart);
}

function checkPlace(path: string, bfs: number, stops: StopColumns, place: PlaceFile): void {
  demand(place.bfs_nr === bfs, path, `enthält die Gemeinde ${place.bfs_nr}`);
  for (const [index, name, number] of place.stops) {
    if (index === null) continue;
    demand(index < stops.x.length, path, `${name}: die Haltestelle ${index} fehlt in stops.json`);
    demand(stops.bfs[index] === number, path, `${name} liegt in der Gemeinde ${stops.bfs[index]}, nicht in ${number}`);
  }
  for (const dayType of DAY_TYPES) {
    const { old, new: now } = place.days[dayType];
    const apart = daysApart(old, now);
    demand(apart <= SAME_SEASON_DAYS, path, `${dayType}: ${old} und ${now} liegen im Jahr ${apart} Tage auseinander`);
  }
  const flagged = new Set<string>();
  for (const [stop, dayType, old, now] of place.other_dates) {
    demand(stop < place.stops.length, path, `other_dates: das Ziel ${stop} gibt es nicht`);
    demand(old > 0 && now > 0, path, `other_dates: das Ziel ${stop} ist in einem Jahr an keinem Tag erreichbar`);
    demand(!flagged.has(`${stop} ${dayType}`), path, `other_dates: das Ziel ${stop} steht zweimal`);
    flagged.add(`${stop} ${dayType}`);
  }
  for (const [from, to, lines] of place.moved) {
    demand(from < place.stops.length && to < place.stops.length, path, `moved: eine Haltestelle fehlt in stops`);
    demand(lines.every((line) => line < place.lines.length), path, `moved: eine Linie fehlt`);
  }
  place.patterns.forEach((pattern, position) => {
    const { calls, minutes, line, board, no_alight = [], linked_from = 0, line_at = [], wait = [] } = pattern;
    const name = `Fahrtmuster ${position}`;
    demand([line, ...line_at.map(([, one]) => one)].every((one) => one < place.lines.length), path, `${name}: eine Linie fehlt`);
    demand(calls.every((call) => call < place.stops.length), path, `${name}: eine Haltestelle fehlt in stops`);
    demand(minutes.length === calls.length, path, `${name}: ${minutes.length} Zeiten für ${calls.length} Halte`);
    const leaving = leavingMinutes(pattern);
    demand(minutes.every((minute, at) => at === 0 || minute >= leaving[at - 1]!), path, `${name}: die Zeiten laufen rückwärts`);
    demand([...board, ...no_alight, linked_from, ...line_at.map(([at]) => at), ...wait.map(([at]) => at)].every((at) => at < calls.length), path, `${name}: eine Angabe nennt einen Halt, den es nicht gibt`);
    demand(board.every((at) => place.stops[calls[at]!]![2] === bfs), path, `${name}: ein Einstieg liegt ausserhalb der Gemeinde`);
  });
}

function checkListing(root: string, expected: Set<string>): void {
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const name = join(entry.parentPath, entry.name).slice(root.length + 1).replaceAll("\\", "/");
    demand(expected.has(name), join(root, name), "unbekannte Datei");
  }
  for (const name of expected) demand(existsSync(join(root, name)), join(root, name), "fehlt");
}

export function loadMap(folder: string | undefined): MapData {
  if (!folder) throw new DataError("FAHRPLAN_MAP fehlt. Die Variable nennt den Ordner mit map.json, stops.json, search.json und den Grenzen.");
  const root = resolve(folder);
  const at = (name: string) => join(root, name);
  const map = read<MapFile>(at("map.json"), validators.map);
  const files = [
    "map.json",
    "stops.json",
    "search.json",
    "borders.topojson",
    "network/rail.json",
    "network/tracks.json",
    "network/links/rail.json",
    ...map.cantons.flatMap(({ code }) => [`network/local/${code}.json`, `network/links/${code}.json`, `network/roads/${code}.json`, `stops/${code}.json`, `borders/${code}.topojson`]),
    ...map.municipalities.filter(({ stops }) => stops > 0).map(({ bfs_nr }) => `places/${bfs_nr}.json`),
  ];
  checkListing(root, new Set(files));
  checkMap(at("map.json"), map);
  const stops = read<StopColumns>(at("stops.json"), validators.stops);
  checkStops(at("stops.json"), stops, map);
  const { names, special } = checkCantons(root, map, stops);
  const places = new Map(map.municipalities.map(({ bfs_nr, name }) => [bfs_nr, name]));
  for (const [name, index] of read<SearchFile>(at("search.json"), validators.search)) {
    demand(names.get(index) === name, at("search.json"), `${name}: die Haltestelle ${index} heisst ${names.get(index) ?? "nirgends so"}`);
    const typed = `${name}, ${places.get(stops.bfs[index]!)}`;
    demand(typed.length <= MOST_LETTERS, at("search.json"), `${typed}: hat ${typed.length} Zeichen, die Suche nimmt ${MOST_LETTERS}`);
  }
  const borders = read<Topology>(at("borders.topojson"), validators.borders);
  checkBorders(at("borders.topojson"), borders, map, null);
  for (const { code } of map.cantons) {
    const path = at(`borders/${code}.topojson`);
    checkBorders(path, read<Topology>(path, validators.borders), map, code);
  }
  for (const { bfs_nr, stops: count } of map.municipalities) {
    const path = at(`places/${bfs_nr}.json`);
    if (count > 0) checkPlace(path, bfs_nr, stops, read<PlaceFile>(path, validators.place));
  }
  return { root, files, map, stops: mapStops(stops, special), borders, ...checkNetwork(root, map, stops) };
}
