import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { loadMap } from "../src/lib/load-map.ts";
import type { LinkRow } from "../src/lib/network.ts";
import { DataError } from "../src/lib/read.ts";
import { MOST_LETTERS } from "../src/lib/search.ts";
import { write } from "./invented.ts";
import { DAY_TYPES } from "../src/lib/labels.ts";
import { HALTS, LEFT_OUT_STOPS, PARTLY, inventedMap, withDates, withLeftOut } from "./invented-map.ts";
import { WORK } from "./support.ts";

const root = join(WORK, "load-map");
after(() => rmSync(root, { recursive: true, force: true }));

function load(change: (files: Map<string, any>) => void, from = inventedMap) {
  const files = new Map<string, any>([...from()].map(([name, content]) => [name, JSON.parse(JSON.stringify(content))]));
  change(files);
  return loadMap(write(join(root, "map"), files));
}

test("the invented country is valid and every file is listed for the site", () => {
  const data = load(() => {});
  assert.deepEqual(new Set(data.files), new Set(inventedMap().keys()));
  assert.equal(data.stops.x.length, HALTS.length);
});

test("the site gets a column of the changes that do not hold all year, and none from data without periods", () => {
  const found = (from: () => Map<string, unknown>) => {
    const { partly } = load(() => {}, from).stops;
    return DAY_TYPES.map((dayType) => HALTS.filter((_, index) => partly[dayType][index] === 1).map(({ name }) => name));
  };
  assert.deepEqual(found(withDates), DAY_TYPES.map((dayType) => PARTLY[dayType]));
  assert.deepEqual(found(inventedMap), [[], [], []]);
});

test("a name that with its municipality does not fit into the search field stops the build", () => {
  const named = (length: number) => (files: Map<string, any>) => void (files.get("map.json").municipalities[0].name = "T".repeat(length));
  const room = MOST_LETTERS - "Testwil, Alte Halde, ".length;
  load(named(room));
  assert.throws(() => load(named(room + 1)), (error) => error instanceof DataError && /hat 101 Zeichen, die Suche nimmt 100/.test(error.message));
});

test("a section without numbers has none on any day and belongs to a cable car, or the build stops", () => {
  const change = (kind: string, days: string[]) => (files: Map<string, any>) => {
    const { sections } = files.get("network/local/TG.json");
    sections.kind[0] = kind;
    for (const side of ["old", "new"]) for (const day of days) sections[side][day][0] = null;
  };
  const days = ["weekday", "saturday", "sunday"];
  load(change("cable", days));
  for (const wrong of [change("bus", days), change("cable", ["weekday"])]) assert.throws(() => load(wrong), /ein Abschnitt hat nur einen Teil seiner Zahlen/);
});

test("a trip that goes on as another line says where, or the build stops", () => {
  const change = (more: object) => (files: Map<string, any>) => void Object.assign(files.get("places/9001.json").patterns[0], more);
  load(change({ linked_from: 1, line_at: [[0, 0], [1, 1]] }));
  assert.throws(() => load(change({ linked_from: 1 })), /9001\.json: verletzt das Schema/);
  assert.throws(() => load(change({ line_at: [[0, 0]] })), /9001\.json: verletzt das Schema/);
  assert.throws(() => load(change({ linked_from: 1, line_at: [[0, 99]] })), /eine Linie fehlt/);
  assert.throws(() => load(change({ linked_from: 1, line_at: [[99, 0]] })), /einen Halt, den es nicht gibt/);
});

const period = (files: Map<string, any>, name: string) => files.get("stops/TG.json").stops.find((stop: { name: string }) => stop.name === name).period;
const WRONG_PERIODS: Record<string, [RegExp, (files: Map<string, any>) => void]> = {
  "a period without a change": [/Testwil, Post, sunday: ein Zeitraum ohne Änderung/, (files) => (period(files, "Testwil, Post").sunday = { holds: [1, 50] })],
  "a period at a stop with a gap in the file": [/Testwil, Post, weekday: ein Zeitraum ohne Änderung/, (files) => {
    files.get("stops.json").incomplete[0] = 1;
    files.get("stops/TG.json").stops[0].lines[0].incomplete = "old";
    files.get("map.json").fewer.weekday -= 1;
    files.get("map.json").incomplete.weekday += 1;
    files.get("map.json").municipalities[0].fewer.weekday -= 1;
    files.get("map.json").municipalities[0].incomplete.weekday += 1;
  }],
  "more dates than there are": [/die Änderung gilt an 251 von 250 Tagen/, (files) => (period(files, "Testwil, Post").weekday.holds = [251, 250])],
  "all dates without a period": [/gilt an allen Tagen/, (files) => (period(files, "Gleichwil, Ende").weekday.holds = [250, 250])],
  "a period that ends before it begins": [/2027-10-20 liegt nach 2027-10-19/, (files) => (period(files, "Testwil, Post").weekday.from = "2027-10-20")],
  "a number outside that is not near the old one": [/Testwil, Post, weekday: ausserhalb fahren 30, das passt nicht zu 40/, (files) => (period(files, "Testwil, Post").weekday.outside = 30)],
  "a number outside in the old year that is not near the new one": [/Testwil, Kirche, weekday: ausserhalb fahren 20, das passt nicht zu 30/, (files) => (period(files, "Testwil, Kirche").weekday.outside = 20)],
  "a date before the period that lies in it": [/2027-03-15 liegt nicht vor 2027-03-15/, (files) => (period(files, "Testwil, Post").weekday.outside_until = "2027-03-15")],
  "a date after the period that lies in it": [/2027-10-19 liegt nicht nach 2027-10-19/, (files) => (period(files, "Testwil, Post").weekday.outside_from = "2027-10-19")],
  "a period without its first date outside": [/TG\.json: verletzt das Schema/, (files) => delete period(files, "Testwil, Kirche").weekday.outside_from],
  "a period without dates": [/TG\.json: verletzt das Schema/, (files) => (period(files, "Testwil, Kirche").weekday.to = null)],
  "a stop with an empty period": [/TG\.json: verletzt das Schema/, (files) => (files.get("stops/TG.json").stops[0].period = {})],
};

for (const [name, [problem, change]] of Object.entries(WRONG_PERIODS)) {
  test(`${name} stops the build`, () => assert.throws(() => load(change, withDates), (error) => error instanceof DataError && problem.test(error.message)));
}

test("the sections at stops from a gap in the file are known to the site, no others", () => {
  assert.deepEqual(load(() => {}).network.gaps, []);
  const place = HALTS.findIndex(({ name }) => name === "Freitagen, Dorf");
  const { network, root: folder } = load((files) => {
    files.get("stops.json").incomplete[place] = 1;
    const own = [...files].find(([name, content]) => name.startsWith("stops/") && content.stops.some(({ i }: { i: number }) => i === place))![1];
    own.stops.find(({ i }: { i: number }) => i === place).lines[0].incomplete = "old";
  });
  const rows = Object.keys(network.firsts).flatMap((name) => JSON.parse(readFileSync(join(folder, `network/links/${name}.json`), "utf8")).links as LinkRow[]);
  const [near, far] = [rows.filter(([from, to]) => from === place || to === place), rows.filter(([from, to]) => from !== place && to !== place)];
  assert.deepEqual(network.gaps, [...new Set(near.flatMap(([, , , sections]) => sections))].sort((a, b) => a - b));
  assert.ok(network.gaps.length > 0 && far.length > 0);
});

test("without the folder of the map there is a clear error", () => {
  assert.throws(() => loadMap(undefined), /FAHRPLAN_MAP fehlt/);
  assert.throws(() => loadMap(""), /FAHRPLAN_MAP fehlt/);
});

const first = (files: Map<string, any>) => files.get("places/9001.json").patterns[0];
const BROKEN: Record<string, [RegExp, (files: Map<string, any>) => void]> = {
  "map against the schema": [/map\.json: verletzt das Schema/, (files) => delete files.get("map.json").near_m],
  "credit of the borders": [/map\.json: verletzt das Schema bei \/boundaries\/credit/, (files) => (files.get("map.json").boundaries.credit = "")],
  "half a departure": [/stops\.json: verletzt das Schema/, (files) => (files.get("stops.json").new.weekday[0] = 17.5)],
  "canton file against the schema": [/TG\.json: verletzt das Schema/, (files) => delete files.get("stops/TG.json").stops[0].name],
  "search against the schema": [/search\.json: verletzt das Schema/, (files) => files.get("search.json").push(["nur ein Name"])],
  "borders against the schema": [/borders\.topojson: verletzt das Schema/, (files) => delete files.get("borders.topojson").objects.lakes],
  "place against the schema": [/9001\.json: verletzt das Schema/, (files) => (files.get("places/9001.json").lines[0].mode = "rakete")],
  "a missing file": [/stops\.json: fehlt/, (files) => files.delete("stops.json")],
  "a missing place": [/9003\.json: fehlt/, (files) => files.delete("places/9003.json")],
  "a file nobody knows": [/notiz\.json: unbekannte Datei/, (files) => files.set("notiz.json", {})],
  "a column that is too short": [/die Spalte new\.sunday hat 17 Werte, x hat 18/, (files) => files.get("stops.json").new.sunday.pop()],
  "a column that is too long": [/die Spalte y hat 19 Werte/, (files) => files.get("stops.json").y.push(1)],
  "data without the uneven stops": [/stops\.json: verletzt das Schema/, (files) => delete files.get("stops.json").uneven],
  "a country without the number of uneven stops": [/map\.json: verletzt das Schema/, (files) => delete files.get("map.json").uneven],
  "a municipality without the number of uneven stops": [/map\.json: verletzt das Schema/, (files) => delete files.get("map.json").municipalities[0].uneven],
  "a place without the other dates": [/9001\.json: verletzt das Schema/, (files) => delete files.get("places/9001.json").other_dates],
  "another number of uneven stops in the country": [/weekday: uneven ergibt über alle Gemeinden 1, map\.json nennt 2/, (files) => (files.get("map.json").uneven.weekday = 2)],
  "another number of stops with fewer departures in the country": [/weekday: fewer ergibt über alle Gemeinden/, (files) => (files.get("map.json").fewer.weekday += 1)],
  "a stop with a gap that still counts as a loss": [/Testwil, weekday: 0 Haltestellen mit weniger Abfahrten, map\.json nennt 1/, (files) => (files.get("stops.json").incomplete[0] = 1)],
  "a ride that leaves before its wait is over": [/die Zeiten laufen rückwärts/, (files) => (first(files).wait = [[1, 9]])],
  "another number of uneven stops in a municipality": [/Weitwil, weekday: 1 Haltestellen ohne Einstufung, map\.json nennt 0/, (files) => (files.get("map.json").municipalities.at(-2).uneven.weekday = 0)],
  "an uneven stop without the means of the year": [/Haltestelle 17, weekday: Jahresmittel und uneven/, (files) => delete files.get("stops/ZH.json").stops.find(({ i }: { i: number }) => i === 17).year],
  "means of the year at a stop that is not uneven": [/Haltestelle 0, saturday: Jahresmittel und uneven/, (files) => (files.get("stops/TG.json").stops[0].year = { saturday: [9, 10] })],
  "two dates in different seasons": [/2026-03-10 und 2027-04-01 liegen im Jahr 22 Tage auseinander/, (files) => (files.get("places/9001.json").days.weekday.new = "2027-04-01")],
  "another date for a destination that does not exist": [/das Ziel 9 gibt es nicht/, (files) => files.get("places/9050.json").other_dates.push([9, "sunday", 1, 1])],
  "another date for a destination that one year never reaches": [/an keinem Tag erreichbar/, (files) => (files.get("places/9050.json").other_dates[0][3] = 0)],
  "a destination with other dates twice": [/das Ziel 2 steht zweimal/, (files) => files.get("places/9050.json").other_dates.push(files.get("places/9050.json").other_dates[0])],
  "a stop in an unknown municipality": [/die Gemeinde 9999 fehlt in map\.json/, (files) => (files.get("stops.json").bfs[0] = 9999)],
  "a stop outside the country": [/liegt ausserhalb von extent/, (files) => (files.get("stops.json").x[0] = 1)],
  "more departures moved than there are": [/121 verlegt bei 0 und 120 Abfahrten/, (files) => (files.get("stops.json").new.weekday[3] = 120)],
  "another number of stops with fewer": [/Testwil, weekday: 1 Haltestellen mit weniger Abfahrten, map\.json nennt 2/, (files) => (files.get("map.json").municipalities[0].fewer.weekday = 2)],
  "another number of stops with more": [/Testwil, weekday: 1 Haltestellen mit mehr Abfahrten, map\.json nennt 0/, (files) => (files.get("map.json").municipalities[0].more.weekday = 0)],
  "another number of stops": [/Testwil: 4 Haltestellen, map\.json nennt 5/, (files) => (files.get("map.json").municipalities[0].stops = 5)],
  "a municipality twice": [/nennt eine Gemeinde zweimal/, (files) => files.get("map.json").municipalities.push(files.get("map.json").municipalities[0])],
  "a canton twice": [/nennt einen Kanton zweimal/, (files) => files.get("map.json").cantons.push(files.get("map.json").cantons[0])],
  "a name beside its municipality": [/Testwil: der Punkt liegt neben der Gemeinde/, (files) => (files.get("map.json").municipalities[0].at = [1, 1])],
  "a named stop that does not exist": [/die Haltestelle 99 fehlt in stops\.json/, (files) => (files.get("stops/TG.json").stops[0].i = 99)],
  "a move to a stop that does not exist": [/TG\.json: .*die Haltestelle 98 fehlt in stops\.json/, (files) => (files.get("stops/TG.json").stops.flatMap((stop: any) => stop.lines).find((line: any) => line.moved_to).moved_to[0].i = 98)],
  "a canton without a border": [/borders\.topojson: .*die Grenze fehlt/, (files) => files.get("borders.topojson").objects.cantons.geometries.pop()],
  "a destination that does not exist": [/9001\.json: .*die Haltestelle 97 fehlt in stops\.json/, (files) => (files.get("places/9001.json").stops[0][0] = 97)],
  "a municipality in an unknown canton": [/der Kanton UR fehlt/, (files) => (files.get("map.json").municipalities[0].canton = "UR")],
  "an empty box": [/bbox ist leer/, (files) => (files.get("map.json").cantons[0].bbox = [1, 1, 1, 1])],
  "a name for an index that does not exist": [/search\.json: Nirgends: die Haltestelle 99 heisst nirgends so/, (files) => files.get("search.json").push(["Nirgends", 99])],
  "a name that belongs to another stop": [/search\.json: Testwil, Post: die Haltestelle 1 heisst Testwil, Kirche/, (files) => (files.get("search.json")[0][1] = 1)],
  "a stop in the file of another canton": [/liegt nicht im Kanton AG/, (files) => files.get("stops/AG.json").stops.push(files.get("stops/TG.json").stops.pop())],
  "a stop twice": [/steht zweimal/, (files) => files.get("stops/TG.json").stops.push(files.get("stops/TG.json").stops[0])],
  "a changed stop without a name": [/die Haltestelle 0 ändert sich und hat keinen Namen/, (files) => files.get("stops/TG.json").stops.shift()],
  "a move beyond the distance": [/80 m sind weiter als 79 m/, (files) => (files.get("map.json").near_m = 79)],
  "a border of an unknown municipality": [/die Gemeinde 1 fehlt in map\.json/, (files) => (files.get("borders.topojson").objects.municipalities.geometries[0].id = 1)],
  "a municipality without a border": [/die Grenze fehlt/, (files) => files.get("borders/TG.topojson").objects.municipalities.geometries.pop()],
  "a border over a line that does not exist": [/eine Linie, die es nicht gibt/, (files) => (files.get("borders.topojson").objects.cantons.geometries[0].arcs[0][0][0] = 999)],
  "a place under another number": [/9001\.json: enthält die Gemeinde 9002/, (files) => (files.get("places/9001.json").bfs_nr = 9002)],
  "a place whose stop lies elsewhere": [/liegt in der Gemeinde 9001, nicht in 9002/, (files) => (files.get("places/9001.json").stops[0][2] = 9002)],
  "a pattern without a time for a call": [/4 Zeiten für 5 Halte/, (files) => first(files).minutes.pop()],
  "a pattern whose time runs back": [/die Zeiten laufen rückwärts/, (files) => (first(files).minutes[1] = 99)],
  "a pattern with an unknown line": [/eine Linie fehlt/, (files) => (first(files).line = 9)],
  "a pattern with an unknown stop": [/eine Haltestelle fehlt in stops/, (files) => (first(files).calls[1] = 99)],
  "boarding outside the municipality": [/ein Einstieg liegt ausserhalb der Gemeinde/, (files) => (first(files).board = [2])],
  "a link at a call that does not exist": [/einen Halt, den es nicht gibt/, (files) => Object.assign(first(files), { linked_from: 9, line_at: [[0, 0]] })],
  "a network file against the schema": [/rail\.json: verletzt das Schema/, (files) => (files.get("network/rail.json").sections.kind[0] = "rakete")],
  "a canton without its lines": [/local.TG\.json: fehlt/, (files) => files.delete("network/local/TG.json")],
  "a canton without its roads": [/roads.TG\.json: fehlt/, (files) => files.delete("network/roads/TG.json")],
  "section numbers with a gap": [/beginnt mit dem Abschnitt \d+, erwartet ist \d+/, (files) => (files.get("network/local/TG.json").first += 1)],
  "a section without its number of trips": [/TG\.json: eine Spalte hat nicht \d+ Werte/, (files) => files.get("network/local/TG.json").sections.new.sunday.pop()],
  "half a coordinate": [/rail\.json: ein Abschnitt hat eine halbe Koordinate/, (files) => files.get("network/rail.json").sections.path[0].pop()],
  "a bus among the railways": [/rail\.json: Bahn und Nahverkehr sind vermischt/, (files) => (files.get("network/rail.json").sections.kind[0] = "bus")],
  "a way from a stop that does not exist": [/links.TG\.json: die Haltestelle 99 oder \d+ fehlt in stops\.json/, (files) => (files.get("network/links/TG.json").links[0][0] = 99)],
  "a network made for another list of stops": [/liegt \d+ m neben ihrer Strecke\. Das Netz und die Haltestellen gehören nicht zusammen/, (files) => {
    const next = (stop: number | null) => (stop === null ? null : (stop + 1) % HALTS.length);
    for (const [name, content] of files) if (name.startsWith("network/links/")) content.links = content.links.map(([from, to, ...others]: LinkRow) => [next(from), next(to), ...others]);
  }],
  "a way over a section that does not exist": [/links.TG\.json: .*ein Abschnitt fehlt/, (files) => files.get("network/links/TG.json").links[0][3].push(-9999)],
  "a stop abroad without a name": [/links.rail\.json: .*ein Halt ohne Nummer hat keinen Namen/, (files) => files.get("network/links/rail.json").links.find((link: unknown[]) => link[0] === null || link[1] === null).pop()],
};

for (const [name, [message, change]] of Object.entries(BROKEN)) {
  test(`the build stops for ${name}`, () =>
    assert.throws(
      () => load(change),
      (error) => error instanceof DataError && message.test(error.message) || assert.fail(String(error)),
    ));
}

test("stops with a cable car or a bus on demand agree in all three kinds of files, or the build stops", () => {
  const { cable, onDemand } = LEFT_OUT_STOPS;
  const stopOf = (files: Map<string, any>, index: number) => files.get("stops/GR.json").stops.find(({ i }: { i: number }) => i === index);
  assert.deepEqual(load(() => {}, withLeftOut).stops.not_compared.filter((one) => one === 1).length, 2);
  const broken: [RegExp, (files: Map<string, any>) => void][] = [
    [/die Spalte on_demand hat 19 Werte, x hat 20/, (files) => files.get("stops.json").on_demand.pop()],
    [/not_compared ergibt über alle Haltestellen 2, map\.json nennt 3/, (files) => (files.get("map.json").not_compared = 3)],
    [/Ohnehalt: on_demand ergibt 1, map\.json nennt 0/, (files) => (files.get("map.json").municipalities.find(({ name }: { name: string }) => name === "Ohnehalt").on_demand = 0)],
    [/stops\.json: verletzt das Schema/, (files) => delete files.get("stops.json").not_compared],
    [/map\.json: verletzt das Schema/, (files) => delete files.get("map.json").on_demand],
    [/map\.json: verletzt das Schema/, (files) => delete files.get("map.json").municipalities[0].not_compared],
    [new RegExp(`Haltestelle ${cable}: not_compared in stops\\.json passt nicht`), (files) => delete stopOf(files, cable).not_compared],
    [/Ohnehalt, Weiler: ein Eintrag in on_demand fährt in keinem Jahr/, (files) => Object.assign(stopOf(files, onDemand).on_demand[0], { old: null, new: null })],
    [/GR\.json: verletzt das Schema/, (files) => (stopOf(files, cable).not_compared[0].mode = "rakete")],
    [/GR\.json: verletzt das Schema/, (files) => delete stopOf(files, cable).not_compared[0].reasons],
    [/Talstation: steht in beiden Dateien, der Grund nennt nur eine/, (files) => (stopOf(files, cable).not_compared[0].reasons = ["one_year"])],
  ];
  for (const [message, change] of broken) assert.throws(() => load(change, withLeftOut), message);
});
