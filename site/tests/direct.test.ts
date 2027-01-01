import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_FILTERS, type Filters } from "../src/lib/address.ts";
import { Place, type Destination } from "../src/lib/direct.ts";
import type { Mode, Pattern, PlaceFile } from "../src/lib/map-types.ts";
import { listed, summary } from "../src/lib/place-list.ts";

const HOME = 9001;
const AWAY = 9002;
const COLUMNS = { x: [0, 300, 2000, 4000, 4080, 9000], y: [0, 0, 0, 0, 0, 0] };
const [POST, KIRCHE, MITTE, ENDE, NEUES_ENDE, WEIT, FERN] = [0, 1, 2, 3, 4, 5, 6] as const;

interface Options extends Partial<Omit<Pattern, "departures">> {
  at?: number[];
  saturday?: number[];
}

function pattern(side: Pattern["side"], calls: number[], { at = [480], saturday = [], ...others }: Options = {}): Pattern {
  return {
    side,
    line: 0,
    calls,
    minutes: calls.map((_, position) => position * 5),
    board: calls.flatMap((call, position) => (call <= KIRCHE && position < calls.length - 1 ? [position] : [])),
    departures: { weekday: at, saturday, sunday: [] },
    ...others,
  };
}

function place(patterns: Pattern[], near = 100, other_dates: PlaceFile["other_dates"] = [], more: PlaceFile["lines"] = [], moved: PlaceFile["moved"] = []): Place {
  const day = { old: "2026-03-10", new: "2027-03-09" };
  const file: PlaceFile = {
    bfs_nr: HOME,
    days: { weekday: day, saturday: day, sunday: day },
    stops: [
      [0, "Testwil, Post", HOME],
      [1, "Testwil, Kirche", HOME],
      [2, "Gleichwil, Mitte", AWAY],
      [3, "Gleichwil, Ende", AWAY],
      [4, "Gleichwil, Neues Ende", AWAY],
      [5, "Gleichwil, Weit", AWAY],
      [null, "Fernstadt", null, 20000, 0],
    ],
    lines: [
      { name: "1", operator: "Erfunden AG", mode: "bus" },
      { name: "S2", operator: "Erfunden AG", mode: "rail" },
      { name: "3", operator: "Erfunden AG", mode: "bus" },
      ...more,
    ],
    patterns,
    other_dates,
    moved,
  };
  return new Place(file, COLUMNS, near);
}

const all = (one: Place, filters: Partial<Filters> = {}) => one.direct({ ...NO_FILTERS, ...filters });
function to(one: Place, stop: number, filters: Partial<Filters> = {}): [Destination["kind"], number, number] | null {
  const found = all(one, filters).destinations.find((destination) => destination.stop === stop);
  return found ? [found.kind, found.old, found.new] : null;
}

test("a trip counts once per stop, whatever boarding stop it uses and however often it calls", () => {
  const one = place([pattern("old", [POST, KIRCHE, MITTE, ENDE, MITTE], { at: [480, 540] })]);
  assert.deepEqual(to(one, MITTE), ["gone", 2, 0]);
  assert.deepEqual(to(one, ENDE), ["gone", 2, 0]);
});

test("a stop before the boarding stop is not reached, and no stop is reached from itself", () => {
  const one = place([pattern("old", [MITTE, POST, ENDE, POST])]);
  assert.deepEqual(all(one).destinations.map(({ stop }) => stop), [ENDE]);
});

test("the kinds: gone, new, fewer, more and same", () => {
  const one = place([
    pattern("old", [POST, MITTE], { at: [480] }),
    pattern("new", [POST, ENDE], { at: [480] }),
    pattern("old", [POST, WEIT], { at: [480, 540], line: 1 }),
    pattern("new", [POST, WEIT], { at: [480], line: 1 }),
    pattern("old", [POST, KIRCHE], { at: [480], line: 1 }),
    pattern("new", [POST, KIRCHE], { at: [480, 540, 600], line: 1 }),
    pattern("old", [POST, FERN], { at: [480], line: 1 }),
    pattern("new", [POST, FERN], { at: [490], line: 1 }),
  ]);
  assert.deepEqual(to(one, MITTE), ["gone", 1, 0]);
  assert.deepEqual(to(one, ENDE), ["new", 0, 1]);
  assert.deepEqual(to(one, WEIT), ["fewer", 2, 1]);
  assert.deepEqual(to(one, KIRCHE), ["more", 1, 3]);
  assert.deepEqual(to(one, FERN), ["same", 1, 1]);
});

test("a stop abroad is a destination with its own place", () => {
  const one = place([pattern("old", [POST, FERN]), pattern("new", [POST, FERN])]);
  assert.deepEqual(one.positions[FERN], [20000, 0]);
  assert.deepEqual(one.positions[WEIT], [9000, 0]);
  assert.equal(listed(one, all(one), String)[0]?.rows[0]?.municipality, null);
});

test("the range of hours counts the departure at the boarding stop and may pass midnight", () => {
  const one = place([pattern("old", [POST, KIRCHE, MITTE], { at: [55, 479, 1319, 1470] })]);
  assert.equal(to(one, MITTE, { from: 8, to: 9 })?.[1], 1);
  assert.equal(to(one, KIRCHE, { from: 8, to: 9 }), null);
  assert.equal(to(one, MITTE, { from: 22, to: 2 })?.[1], 3);
  assert.equal(to(one, MITTE, { from: 0, to: 24 })?.[1], 4);
});

test("the range of hours counts from the departure, also where the trip waits before it", () => {
  const waiting = place([pattern("old", [POST, KIRCHE, MITTE], { at: [470], board: [1], minutes: [0, 5, 15], wait: [[1, 6]] })]);
  assert.equal(to(waiting, MITTE, { from: 8, to: 9 })?.[1], 1);
  assert.equal(to(waiting, MITTE, { from: 7, to: 8 }), null);
});

test("nobody can leave at a stop in no_alight", () => {
  const one = place([pattern("old", [POST, MITTE, ENDE], { no_alight: [1] })]);
  assert.equal(to(one, MITTE), null);
  assert.deepEqual(to(one, ENDE), ["gone", 1, 0]);
});

test("a stop reached only over a link is not comparable, one boarded after the link is", () => {
  const before = place([pattern("old", [POST, MITTE, ENDE], { linked_from: 1 }), pattern("new", [POST, MITTE])]);
  assert.deepEqual(to(before, MITTE), ["same", 1, 1]);
  assert.deepEqual(to(before, ENDE), ["open", 1, 0]);
  assert.deepEqual(all(before).segments.map(({ to: end, kind }) => [end, kind]), [[MITTE, "both"], [ENDE, "open"]]);
  const after = place([pattern("old", [POST, KIRCHE, ENDE], { linked_from: 1 }), pattern("new", [POST, KIRCHE])]);
  assert.deepEqual(to(after, ENDE), ["gone", 1, 0]);
  assert.deepEqual(all(after).segments.find(({ to: end }) => end === ENDE)?.kind, "gone");
});

test("a stop missing on the shown date but reached on other dates is not comparable, and neither is the way to it", () => {
  const patterns = [pattern("old", [POST, MITTE, ENDE, WEIT]), pattern("new", [POST, MITTE]), pattern("new", [POST, FERN], { line: 1 })];
  const one = place(patterns, 50, [[WEIT, "weekday", 140, 120], [FERN, "weekday", 50, 90]]);
  assert.deepEqual([to(one, ENDE), to(one, WEIT), to(one, FERN)], [["gone", 1, 0], ["open", 1, 0], ["open", 0, 1]]);
  const way = Object.fromEntries(all(one).segments.map(({ to: end, kind }) => [end, kind]));
  assert.deepEqual(way, { [MITTE]: "both", [ENDE]: "gone", [WEIT]: "open", [FERN]: "open" });
  assert.deepEqual(all(one, { show: "gone" }).destinations.map(({ stop }) => stop), [ENDE]);
  const open = listed(one, all(one), String).find(({ group }) => group === "open");
  assert.deepEqual(open?.rows.map(({ otherDates }) => otherDates), [true, true]);
  const saturday = place([pattern("old", [POST, WEIT], { saturday: [480] })], 50, [[WEIT, "weekday", 140, 120]]);
  assert.deepEqual(to(saturday, WEIT, { dayType: "saturday" }), ["gone", 1, 0]);
});

test("a filter that removes a stop of the shown date is a loss, whatever happens on other dates", () => {
  const one = place([pattern("old", [POST, MITTE], { at: [480] }), pattern("new", [POST, MITTE], { at: [900] })], 50, [[MITTE, "weekday", 140, 120]]);
  assert.deepEqual(to(one, MITTE), ["same", 1, 1]);
  assert.deepEqual(to(one, MITTE, { from: 8, to: 9 }), ["gone", 1, 0]);
});

test("a stop of the same line within the distance has moved and is no loss", () => {
  const patterns = [pattern("old", [POST, MITTE, ENDE], { at: [480, 540] }), pattern("new", [POST, MITTE, NEUES_ENDE], { at: [480, 540] })];
  const near = place(patterns);
  assert.equal(to(near, ENDE), null);
  assert.deepEqual(to(near, NEUES_ENDE), ["same", 2, 2]);
  assert.ok(all(near).segments.every(({ kind }) => kind === "both"));
  const [moved] = listed(near, all(near), String);
  assert.equal(moved?.group, "moved");
  assert.deepEqual(moved?.rows[0]?.notes, ["Linie 1 hält neu 80 m weiter, bisher Gleichwil, Ende"]);
  const far = place(patterns, 79);
  assert.deepEqual(to(far, ENDE), ["gone", 2, 0]);
  assert.deepEqual(to(far, NEUES_ENDE), ["new", 0, 2]);
});

test("a move named in the file applies beyond the distance, unless the line still calls there or already called at the new stop", () => {
  const moved: PlaceFile["moved"] = [[ENDE, WEIT, [0], 320, 2, 0, 0]];
  const file = (...patterns: Pattern[]) => place(patterns, 100, [], [], moved);
  const left = pattern("old", [POST, MITTE, ENDE], { at: [480, 540] });
  const named = file(left, pattern("new", [POST, MITTE, WEIT], { at: [480, 540] }));
  assert.equal(to(named, ENDE), null);
  assert.deepEqual(to(named, WEIT), ["same", 2, 2]);
  const partly = file(left, pattern("new", [POST, MITTE, WEIT]), pattern("new", [POST, MITTE, ENDE]));
  assert.deepEqual([to(partly, ENDE), to(partly, WEIT)], [["fewer", 2, 1], ["new", 0, 1]]);
  const both = file(pattern("old", [POST, ENDE, WEIT]), pattern("new", [POST, WEIT]));
  assert.deepEqual([to(both, ENDE), to(both, WEIT)], [["gone", 1, 0], ["same", 1, 1]]);
  const saturday = file(pattern("old", [POST, ENDE], { saturday: [600] }), pattern("new", [POST, WEIT], { saturday: [600] }));
  assert.deepEqual(to(saturday, ENDE, { dayType: "saturday" }), ["gone", 1, 0]);
});

test("a move joins two stops only for as many trips as the new stop gains, the others are gone from the old one", () => {
  const many = Array.from({ length: 10 }, (_, position) => 360 + position * 60);
  const one = place([pattern("old", [POST, MITTE, ENDE], { at: many }), pattern("new", [POST, MITTE, WEIT], { at: many.slice(0, 8) }), pattern("new", [POST, MITTE, NEUES_ENDE], { at: many.slice(8) })]);
  assert.deepEqual([to(one, ENDE), to(one, NEUES_ENDE), to(one, WEIT), to(one, MITTE)], [["gone", 8, 0], ["same", 2, 2], ["new", 0, 8], ["same", 10, 10]]);
  assert.deepEqual(listed(one, all(one), String).find(({ group }) => group === "moved")?.rows[0]?.notes, ["2 Fahrten der Linie 1 halten neu 80 m weiter, bisher Gleichwil, Ende"]);
  assert.deepEqual([to(one, ENDE, { from: 14, to: 16 }), to(one, NEUES_ENDE, { from: 14, to: 16 })], [null, ["same", 2, 2]]);
});

test("a trip that already called at the new stop is no gain, and a new trip takes the place of one old trip only", () => {
  const before = place([pattern("old", [POST, ENDE]), pattern("old", [POST, NEUES_ENDE], { at: [500] }), pattern("new", [POST, NEUES_ENDE])], 100, [], [], [[ENDE, NEUES_ENDE, [0], 80, 1, 0, 0]]);
  assert.deepEqual([to(before, ENDE), to(before, NEUES_ENDE)], [["gone", 1, 0], ["same", 1, 1]]);
  const both = place([pattern("old", [POST, ENDE], { at: [480, 540] }), pattern("new", [POST, NEUES_ENDE, WEIT])], 100, [], [], [[ENDE, NEUES_ENDE, [0], 80, 1, 0, 0], [ENDE, WEIT, [0], 150, 1, 0, 0]]);
  assert.deepEqual([to(both, ENDE), to(both, NEUES_ENDE), to(both, WEIT)], [["gone", 1, 0], ["same", 1, 1], ["new", 0, 1]]);
});

test("of two old stops beside a new one the nearer one has moved, and one trip moves one of its stops there", () => {
  const one = place([pattern("old", [POST, ENDE, MITTE]), pattern("new", [POST, NEUES_ENDE], { at: [480, 540] })], 3000);
  assert.deepEqual([to(one, MITTE), to(one, ENDE), to(one, NEUES_ENDE)], [["gone", 1, 0], null, ["more", 1, 2]]);
});

test("a trip moves only with a trip in the same direction", () => {
  const one = place([pattern("old", [POST, ENDE], { at: [480] }), pattern("old", [ENDE, POST, MITTE], { at: [700] }), pattern("new", [NEUES_ENDE, POST, MITTE], { at: [480] })]);
  assert.deepEqual([to(one, ENDE), to(one, NEUES_ENDE)], [["gone", 1, 0], null]);
});

test("another line at the neighbouring stop is no move", () => {
  const one = place([pattern("old", [POST, ENDE]), pattern("new", [POST, MITTE]), pattern("new", [POST, NEUES_ENDE], { line: 2 })]);
  assert.deepEqual(to(one, ENDE), ["gone", 1, 0]);
  assert.deepEqual(to(one, NEUES_ENDE), ["new", 0, 1]);
});

test("a boarding stop that moved does not make every connection look gone", () => {
  const home = place([pattern("old", [KIRCHE, MITTE], { board: [0] }), pattern("new", [POST, MITTE], { board: [0] })], 300);
  assert.deepEqual(home.choices("weekday").stops, ["Testwil, Post"]);
  assert.deepEqual(to(home, MITTE, { stop: "Testwil, Post" }), ["same", 1, 1]);
});

test("every filter takes effect, and the day type chooses its own trips", () => {
  const one = place([
    pattern("old", [POST, KIRCHE, MITTE], { at: [480, 540], saturday: [600] }),
    pattern("new", [POST, KIRCHE, MITTE], { at: [480], saturday: [600] }),
    pattern("old", [KIRCHE, ENDE], { line: 1 }),
    pattern("new", [KIRCHE, WEIT], { line: 1 }),
  ]);
  assert.deepEqual(to(one, MITTE), ["fewer", 2, 1]);
  assert.deepEqual(to(one, MITTE, { dayType: "saturday" }), ["same", 1, 1]);
  const stops = (filters: Partial<Filters>) => all(one, filters).destinations.map(({ stop }) => stop);
  assert.deepEqual(stops({}), [KIRCHE, MITTE, ENDE, WEIT]);
  assert.deepEqual(stops({ stop: "Testwil, Kirche" }), [MITTE, ENDE, WEIT]);
  assert.deepEqual(stops({ mode: "rail" }), [ENDE, WEIT]);
  assert.deepEqual(stops({ line: "1" }), [KIRCHE, MITTE]);
  assert.deepEqual(stops({ show: "gone" }), [ENDE]);
  assert.deepEqual(stops({ show: "new" }), [WEIT]);
  assert.deepEqual(all(one, { show: "gone" }).segments.map(({ kind }) => kind), ["gone"]);
  assert.deepEqual(one.choices("weekday"), { stops: ["Testwil, Kirche", "Testwil, Post"], modes: ["bus", "rail"], lines: ["1", "S2"] });
  assert.deepEqual(one.choices("saturday").lines, ["1"]);
});

test("a filter that leaves nothing gives neither stops nor lines", () => {
  const one = place([pattern("old", [POST, MITTE]), pattern("new", [POST, MITTE])]);
  assert.deepEqual(all(one, { from: 3, to: 4 }), { destinations: [], segments: [] });
  assert.deepEqual(all(one, { show: "gone" }), { destinations: [], segments: [] });
});

test("the list goes from gone to same and joins the stops of one line in one municipality", () => {
  const one = place([
    pattern("old", [POST, KIRCHE, MITTE, ENDE, WEIT], { at: [480, 540] }),
    pattern("new", [POST, KIRCHE], { at: [480] }),
    pattern("old", [POST, FERN], { line: 1 }),
    pattern("new", [POST, FERN], { line: 1 }),
  ]);
  const rows = listed(one, all(one), (bfs) => `G${bfs}`);
  assert.deepEqual(rows.map(({ group, stops }) => [group, stops]), [["gone", 3], ["fewer", 1], ["same", 1]]);
  assert.deepEqual(rows[0]?.rows, [
    { title: "Gleichwil: Ende, Mitte und Weit", municipality: "G9002", lines: ["1"], old: [2, 2], new: [0, 0], notes: [], stops: [ENDE, MITTE, WEIT], otherDates: false },
  ]);
  assert.equal(rows[1]?.rows[0]?.title, "Testwil, Kirche");
});

test("the summary counts stops that are gone and new", () => {
  const year = { old: 2026, new: 2027 };
  const of = (patterns: Pattern[]) => summary(all(place(patterns)), year);
  const [gone, added, kept] = [pattern("old", [POST, MITTE]), pattern("new", [POST, WEIT]), [pattern("old", [POST, FERN]), pattern("new", [POST, FERN])]];
  assert.equal(of(kept), "Alle Haltestellen, die 2026 direkt erreichbar waren, sind es auch 2027.");
  assert.equal(of([added, ...kept]), "Alle Haltestellen, die 2026 direkt erreichbar waren, sind es auch 2027. Eine Haltestelle ist neu direkt erreichbar.");
  assert.equal(of([gone, ...kept]), "Eine Haltestelle ist nicht mehr direkt erreichbar.");
  assert.equal(
    summary(all(place([gone, ...kept], 100, [[MITTE, "weekday", 100, 90]])), year),
    "Eine Haltestelle ist nicht vergleichbar. Alle anderen, die 2026 direkt erreichbar waren, sind es auch 2027.",
  );
  assert.equal(of([gone, pattern("old", [POST, ENDE], { line: 1 }), added]), "2 Haltestellen sind nicht mehr direkt erreichbar, 1 ist neu.");
});

const sections = (one: Place) => all(one).segments.map(({ from, to, mode, old, new: now }) => [from, to, mode, old, now]);
const filedAs = (before: Mode, after: Mode): PlaceFile["lines"] => [before, after].map((mode) => ({ name: "18", operator: "Erfunden AG", mode }));

test("one replaced stop in the middle of a line changes only the sections that touch it", () => {
  const one = place([pattern("old", [POST, KIRCHE, MITTE, WEIT, FERN]), pattern("new", [POST, KIRCHE, ENDE, WEIT, FERN])]);
  assert.deepEqual(sections(one).sort(), [
    [POST, KIRCHE, "bus", 1, 1],
    [KIRCHE, MITTE, "bus", 1, 0],
    [KIRCHE, ENDE, "bus", 0, 1],
    [MITTE, WEIT, "bus", 1, 0],
    [ENDE, WEIT, "bus", 0, 1],
    [WEIT, FERN, "bus", 1, 1],
  ].sort());
});

test("a line that is a tram in one file and a railway in the other is the same line, also where one stop got a new number beside the old", () => {
  const calls: number[] = [POST, KIRCHE, ENDE, WEIT, FERN];
  const one = place([pattern("old", calls, { line: 3 }), pattern("new", calls.with(2, NEUES_ENDE), { line: 4 })], 100, [], filedAs("tram", "rail"));
  assert.deepEqual(sections(one), [[POST, KIRCHE, "rail", 1, 1], [KIRCHE, NEUES_ENDE, "rail", 1, 1], [NEUES_ENDE, WEIT, "rail", 1, 1], [WEIT, FERN, "rail", 1, 1]]);
  assert.deepEqual(one.choices("weekday").modes, ["rail"]);
});

test("a bus in place of a tram stays another way, and so does a tram beside a railway with the same name", () => {
  const replaced = place([pattern("old", [POST, MITTE], { line: 3 }), pattern("new", [POST, MITTE], { line: 4 })], 100, [], filedAs("tram", "bus"));
  assert.deepEqual(sections(replaced), [[POST, MITTE, "tram", 1, 0], [POST, MITTE, "bus", 0, 1]]);
  const beside = place([pattern("old", [POST, MITTE], { line: 3 }), pattern("old", [POST, MITTE], { line: 4 }), pattern("new", [POST, MITTE], { line: 4 })], 100, [], filedAs("tram", "rail"));
  assert.deepEqual(sections(beside), [[POST, MITTE, "tram", 1, 0], [POST, MITTE, "rail", 1, 1]]);
});
