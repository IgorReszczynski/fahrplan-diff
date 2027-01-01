import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_FILTERS, type Filters } from "../src/lib/address.ts";
import { Place } from "../src/lib/direct.ts";
import type { CantonStop, Pattern, PlaceFile, PlaceLine } from "../src/lib/map-types.ts";
import { byHour, linesAt, waysTo, type Way } from "../src/lib/station.ts";

const HOME = 9001;
const AWAY = 9002;
const X = [0, 300, 2000, 4000, 4080, 9000];
const [POST, KIRCHE, MITTE, ENDE, NEUES_ENDE, WEIT] = [0, 1, 2, 3, 4, 5] as const;
const NAMES = ["Testwil, Post", "Testwil, Kirche", "Gleichwil, Mitte", "Gleichwil, Ende", "Gleichwil, Neues Ende", "Gleichwil, Weit"];
const LINES: PlaceLine[] = [
  { name: "1", operator: "Erfunden AG", mode: "bus" },
  { name: "S2", operator: "Erfunden AG", mode: "rail" },
  { name: "3", operator: "Erfunden AG", mode: "bus", incomplete: "old" },
  { name: "18", operator: "Erfunden AG", mode: "tram" },
  { name: "18", operator: "Erfunden AG", mode: "rail" },
];

interface Options extends Partial<Omit<Pattern, "departures">> {
  at?: number[];
  sunday?: number[];
}

function pattern(side: Pattern["side"], calls: number[], { at = [480], sunday = [], ...others }: Options = {}): Pattern {
  return {
    side,
    line: 0,
    calls,
    minutes: calls.map((_, position) => position * 5),
    board: calls.flatMap((call, position) => (call <= KIRCHE && position < calls.length - 1 ? [position] : [])),
    departures: { weekday: at, saturday: [], sunday },
    ...others,
  };
}

function ways(patterns: Pattern[], stop: number, filters: Partial<Filters> = {}): Way[] {
  const day = { old: "2026-03-10", new: "2027-03-09" };
  const file: PlaceFile = {
    bfs_nr: HOME,
    days: { weekday: day, saturday: day, sunday: day },
    stops: NAMES.map((name, index) => [index, name, index <= KIRCHE ? HOME : AWAY]),
    lines: LINES,
    patterns,
    other_dates: [],
    moved: [],
  };
  return waysTo(new Place(file, { x: X, y: X.map(() => 0) }, 100), stop, { ...NO_FILTERS, ...filters });
}

const row = ({ legs, minutes, departures, open }: Way) => [legs.map(({ line, from }) => `${line} ab ${NAMES[from]}`).join(), minutes, departures.old, departures.new, open];

test("one row per line and stop of departure, the one with the most trips first", () => {
  const found = ways(
    [
      pattern("old", [POST, KIRCHE, MITTE], { at: [480, 540] }),
      pattern("new", [POST, KIRCHE, MITTE], { at: [480] }),
      pattern("new", [POST, MITTE], { at: [600, 605, 610], line: 1, minutes: [0, 12] }),
      pattern("new", [POST, WEIT], { line: 1 }),
    ],
    MITTE,
  );
  assert.deepEqual(found.map(row), [
    ["S2 ab Testwil, Post", 12, [], [600, 605, 610], false],
    ["1 ab Testwil, Kirche", 5, [485, 545], [485], false],
    ["1 ab Testwil, Post", 10, [480, 540], [480], false],
  ]);
  assert.ok(found.every(({ legs }) => legs.length === 1 && legs[0]!.to === MITTE));
});

test("a station with no direct way has no row, and no way leads to the station itself", () => {
  const patterns = [pattern("new", [POST, KIRCHE, MITTE])];
  assert.deepEqual(ways(patterns, ENDE), []);
  assert.deepEqual(ways(patterns, POST), []);
  assert.deepEqual(ways(patterns, KIRCHE).map(row), [["1 ab Testwil, Post", 5, [], [480], false]]);
});

test("a loop runs to the station both ways round, and the shorter ride counts as its journey time", () => {
  const [one, ...others] = ways([pattern("new", [POST, MITTE, ENDE, WEIT, POST], { at: [480] }), pattern("new", [POST, WEIT, ENDE, MITTE, POST], { at: [500] })], MITTE);
  assert.deepEqual(others, []);
  assert.deepEqual(row(one!), ["1 ab Testwil, Post", 5, [], [480, 500], false]);
});

test("a trip that calls twice at the station or at the stop of departure is one trip with its shortest ride", () => {
  assert.deepEqual(ways([pattern("new", [POST, MITTE, ENDE, MITTE])], MITTE).map(row), [["1 ab Testwil, Post", 5, [], [480], false]]);
  assert.deepEqual(ways([pattern("new", [POST, ENDE, POST, MITTE])], MITTE).map(row), [["1 ab Testwil, Post", 5, [], [490], false]]);
});

test("where nobody may get off, the trip goes on to the next call or does not count", () => {
  assert.deepEqual(ways([pattern("new", [POST, MITTE, ENDE], { no_alight: [1] })], MITTE), []);
  assert.deepEqual(ways([pattern("new", [POST, MITTE, ENDE, MITTE], { no_alight: [1] })], MITTE).map(row), [["1 ab Testwil, Post", 15, [], [480], false]]);
});

test("a difference that comes only from links between trips stays open", () => {
  const linked = { linked_from: 2, at: [480, 540] };
  assert.deepEqual(ways([pattern("new", [POST, KIRCHE, MITTE, ENDE], linked)], ENDE).map(row), [
    ["1 ab Testwil, Kirche", 10, [], [485, 545], true],
    ["1 ab Testwil, Post", 15, [], [480, 540], true],
  ]);
  assert.ok(ways([pattern("new", [POST, KIRCHE, MITTE, ENDE], linked)], MITTE).every(({ open }) => !open));
  assert.deepEqual(ways([pattern("new", [POST, MITTE, KIRCHE, ENDE], linked)], ENDE).map(({ open }) => open), [false, true]);
});

test("a line with a gap in the file shows its numbers without a verdict", () => {
  const found = ways([pattern("new", [POST, MITTE], { line: 2 })], MITTE);
  assert.deepEqual(found.map(row), [["3 ab Testwil, Post", 5, [], [480], true]]);
  assert.equal(ways([pattern("old", [POST, MITTE], { line: 2 }), pattern("new", [POST, MITTE], { line: 2 })], MITTE)[0]?.open, false);
});

test("the filters apply: stop, line, mode, day and the time of boarding", () => {
  const patterns = [pattern("new", [POST, KIRCHE, MITTE], { at: [479, 540], sunday: [700] }), pattern("new", [POST, MITTE], { line: 1, at: [480] })];
  const shown = (filters: Partial<Filters>) => ways(patterns, MITTE, filters).map(({ legs, departures }) => `${legs[0]!.line} ${NAMES[legs[0]!.from]}: ${departures.new.join(" ")}`);
  assert.deepEqual(shown({ stop: "Testwil, Kirche" }), ["1 Testwil, Kirche: 484 545"]);
  assert.deepEqual(shown({ line: "S2" }), ["S2 Testwil, Post: 480"]);
  assert.deepEqual(shown({ mode: "bus" }), ["1 Testwil, Kirche: 484 545", "1 Testwil, Post: 479 540"]);
  assert.deepEqual(shown({ dayType: "sunday" }), ["1 Testwil, Kirche: 705", "1 Testwil, Post: 700"]);
  assert.deepEqual(shown({ from: 8, to: 9 }), ["1 Testwil, Kirche: 484", "S2 Testwil, Post: 480"]);
});

test("a way starts when the wait at the stop is over", () => {
  const waiting = pattern("new", [POST, KIRCHE, MITTE], { at: [470], board: [1], minutes: [0, 5, 15], wait: [[1, 6]] });
  assert.deepEqual(ways([waiting], MITTE).map(({ minutes, departures }) => [minutes, departures.new]), [[4, [481]]]);
  assert.deepEqual(ways([waiting], MITTE, { from: 7, to: 8 }), []);
});

test("a station that moved by a few metres keeps its ways of the old year", () => {
  const patterns = [pattern("old", [POST, ENDE]), pattern("new", [POST, NEUES_ENDE])];
  for (const stop of [ENDE, NEUES_ENDE]) assert.deepEqual(ways(patterns, stop).map(row), [["1 ab Testwil, Post", 5, [480], [480], false]], NAMES[stop]);
});

test("a station that only some trips left keeps the ways of the others", () => {
  const patterns = [pattern("old", [POST, ENDE], { at: [480, 540] }), pattern("new", [POST, NEUES_ENDE], { at: [480] })];
  assert.deepEqual(ways(patterns, ENDE).map(row), [["1 ab Testwil, Post", 5, [540], [], false]]);
  assert.deepEqual(ways(patterns, NEUES_ENDE).map(row), [["1 ab Testwil, Post", 5, [480], [480], false]]);
});

test("the way for the map has every section from the stop of departure to the station, with its trips", () => {
  const [, fromPost] = ways([pattern("old", [POST, KIRCHE, MITTE, ENDE]), pattern("new", [POST, KIRCHE, MITTE, ENDE], { at: [480, 540] })], MITTE);
  assert.deepEqual(fromPost!.legs[0]!.sections.map(({ from, to, old, new: now }) => [from, to, old, now]), [[POST, KIRCHE, 1, 2], [KIRCHE, MITTE, 1, 2]]);
});

test("the lines of a station are added up by number, the largest change first", () => {
  const day = (weekday: number) => ({ weekday, saturday: 0, sunday: 0 });
  const line = (name: string, old: number, now: number, others = {}) => ({ name, operator: "Erfunden AG", old: day(old), new: day(now), ...others });
  const stop = {
    i: 0,
    stop_number: 1,
    name: "Testwil, Post",
    lines: [line("10", 5, 5), line("2", 4, 0), line("2", 3, 0), line("9", 1, 2), line("7", 0, 6, { uncertain: true }), line("8", 2, 3, { uncertain: true, name_old: "80" }), line("4", 1, 1, { incomplete: "old" }), line("6", 0, 0)],
  } satisfies CantonStop;
  assert.deepEqual(
    linesAt(stop, "weekday").map(({ name, former, old, new: now, open }) => [name, former, old, now, open]),
    [["2", null, 7, 0, false], ["7", null, 0, 6, true], ["8", "80", 2, 3, false], ["9", null, 1, 2, false], ["4", null, 1, 1, true], ["10", null, 5, 5, false]],
  );
  assert.deepEqual(linesAt(stop, "sunday"), []);
});

test("departure times stand by the hour, after midnight at the end", () => {
  assert.deepEqual(byHour({ old: [305, 1445], new: [305, 330, 420] }), [
    { hour: 5, old: [5], new: [5, 30] },
    { hour: 7, old: [], new: [0] },
    { hour: 0, old: [5], new: [] },
  ]);
});

test("a line that is a tram in one file and a railway in the other has one row with both years", () => {
  const found = ways([pattern("old", [POST, MITTE, ENDE], { line: 3 }), pattern("new", [POST, MITTE, NEUES_ENDE], { line: 4 })], ENDE);
  assert.deepEqual(found.map(row), [["18 ab Testwil, Post", 10, [480], [480], false]]);
  assert.deepEqual(found[0]!.legs[0]!.sections.map(({ mode, old, new: now }) => [mode, old, now]), [["rail", 1, 1], ["rail", 1, 1]]);
});

test("a way counts at each of its stops the trips that call there, a loop once and a stop after the station never", () => {
  const [fromPost] = ways([pattern("old", [POST, KIRCHE, MITTE, ENDE]), pattern("new", [POST, MITTE, ENDE], { at: [480, 540] }), pattern("new", [POST, KIRCHE, WEIT, KIRCHE, MITTE], { at: [600], board: [0] })], MITTE);
  const calls = fromPost!.legs[0]!.calls.map(({ stop, old, new: now }) => [NAMES[stop], old, now]);
  assert.deepEqual(calls, [[NAMES[POST], 1, 3], [NAMES[KIRCHE], 1, 1], [NAMES[MITTE], 1, 3], [NAMES[WEIT], 0, 1]]);
});
