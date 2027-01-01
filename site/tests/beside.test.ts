import assert from "node:assert/strict";
import { test } from "node:test";
import { Place } from "../src/lib/direct.ts";
import type { CantonStop, Pattern, PlaceFile } from "../src/lib/map-types.ts";
import { stopsNear, withLines } from "../src/lib/beside.ts";
import { durationText, noWayText, onMap, tripsText, waysHere } from "../src/lib/ways-here.ts";

const day = (weekday: number, saturday = 0) => ({ weekday, saturday, sunday: 0 });
const stops = {
  x: [0, 120, 160, 201, 30, 40, 50],
  y: [0, 160, 120, 0, 40, 30, 0],
  old: { weekday: [5, 1, 0, 9, 3, 4, 0], saturday: [0, 0, 0, 0, 0, 0, 0], sunday: [0, 0, 0, 0, 0, 0, 0] },
  new: { weekday: [5, 0, 2, 9, 3, 4, 0], saturday: [0, 0, 0, 0, 0, 0, 6], sunday: [0, 0, 0, 0, 0, 0, 0] },
};

test("the stops beside a stop are those within the limit with a departure in one of the years, the nearest first", () => {
  assert.deepEqual(stopsNear(stops, 0, "weekday", 200), [{ stop: 4, metres: 50 }, { stop: 5, metres: 50 }, { stop: 1, metres: 200 }, { stop: 2, metres: 200 }]);
  assert.deepEqual(stopsNear(stops, 0, "saturday", 200), [{ stop: 6, metres: 50 }]);
  assert.deepEqual(stopsNear(stops, 0, "sunday", 200), []);
});

test("a stop beside has the lines of the day type by number, and those without a departure in the new year last", () => {
  const line = (name: string, old: number, now: number, others = {}) => ({ name, operator: "Erfunden AG", old: day(old), new: day(now), ...others });
  const known: CantonStop[] = [{ i: 4, stop_number: 1, name: "Testwil, Bahnhof", lines: [line("S7", 3, 0), line("S19", 5, 5), line("S2", 0, 4), line("N1", 0, 0), line("3", 2, 0, { incomplete: "new" })] }];
  assert.deepEqual(withLines([{ stop: 4, metres: 50 }], known, "weekday"), [
    { stop: 4, metres: 50, name: "Testwil, Bahnhof", lines: [{ name: "3", ended: false }, { name: "S2", ended: false }, { name: "S19", ended: false }, { name: "S7", ended: true }] },
  ]);
  assert.throws(() => withLines([{ stop: 5, metres: 50 }], known, "weekday"), /Für die Haltestelle 5 fehlen die Linien/);
});

const [POST, KIRCHE, MITTE] = [700, 701, 702];
const pattern = (side: Pattern["side"], calls: number[], at: number[]): Pattern => ({ side, line: 0, calls, minutes: calls.map((_, position) => position * 7), board: [0, 1].filter((position) => position < calls.length - 1), departures: { weekday: at, saturday: [], sunday: [] } });
const file: PlaceFile = {
  bfs_nr: 9001,
  days: { weekday: { old: "2026-03-10", new: "2027-03-09" }, saturday: { old: "2026-03-14", new: "2027-03-13" }, sunday: { old: "2026-03-15", new: "2027-03-14" } },
  stops: [[POST, "Testwil, Post", 9001], [KIRCHE, "Testwil, Kirche", 9001], [MITTE, "Gleichwil, Mitte", 9002]],
  lines: [{ name: "1", operator: "Erfunden AG", mode: "bus" }],
  patterns: [pattern("old", [0, 1, 2], [480, 540]), pattern("new", [0, 1, 2], [480])],
  other_dates: [],
  moved: [],
};
const coordinates = { x: Array.from({ length: 703 }, (_, index) => index * 1000), y: Array.from({ length: 703 }, () => 0) };
const place = new Place(file, coordinates, 200);
const from = (start: number | null, goal: number) => waysHere(place, start, goal, "weekday").map(({ legs, minutes, departures }) => [file.stops[legs[0]!.from]![1], minutes, departures.old.length, departures.new.length]);

test("the ways here start at every stop of the municipality, or only at the one that was chosen", () => {
  assert.deepEqual(from(null, MITTE), [["Testwil, Kirche", 7, 2, 1], ["Testwil, Post", 14, 2, 1]]);
  assert.deepEqual(from(KIRCHE, MITTE), [["Testwil, Kirche", 7, 2, 1]]);
});

test("there is no way from a stop without departures, to a stop no line reaches, or on a day without trips", () => {
  assert.deepEqual([from(MITTE, POST), from(699, MITTE), from(null, 699)], [[], [], []]);
  assert.deepEqual(waysHere(place, null, MITTE, "sunday"), []);
});

test("a way is told with its time and its trips of both years, and its absence only for the lines that are counted", () => {
  assert.deepEqual([0, 1, 59, 60, 61, 125].map(durationText), ["unter 1 Min.", "1 Min.", "59 Min.", "1 Std.", "1 Std. 1 Min.", "2 Std. 5 Min."]);
  const departures = { old: [480, 540], new: [480] };
  assert.deepEqual([tripsText({ departures, open: false }), tripsText({ departures, open: true })], ["2 → 1 am Tag", "2 → 1 am Tag, nicht eingestuft"]);
  assert.deepEqual([noWayText(true), noWayText(false)], ["Nicht direkt", "Nicht direkt mit den gezählten Linien"]);
});

test("on the map a way has all its stops but the chosen one, and where it cannot be judged it says so", () => {
  const way = waysHere(place, POST, MITTE, "weekday")[0]!;
  const shown = (open: boolean) => {
    const { destinations, segments } = onMap({ ...way, open, legs: way.legs.map((leg) => ({ ...leg, sections: leg.sections.map((section) => ({ ...section, open })) })) }, place, MITTE);
    return [destinations.map(({ stop, kind, old, new: now }) => [stop, kind, old, now]), segments.map(({ from: first, to, kind }) => [first, to, kind])];
  };
  assert.deepEqual(shown(false), [[[0, "fewer", 2, 1], [1, "fewer", 2, 1]], [[0, 1, "both"], [1, 2, "both"]]]);
  assert.deepEqual(shown(true), [[[0, "open", 2, 1], [1, "open", 2, 1]], [[0, 1, "open"], [1, 2, "open"]]]);
});
