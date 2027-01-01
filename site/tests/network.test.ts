import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_FILTERS } from "../src/lib/address.ts";
import { Place } from "../src/lib/direct.ts";
import { HALTS, SHARED_WAY, STRAIGHT_WAY, WITHOUT_WAY, inventedMap } from "./invented-map.ts";
import type { Mode, PlaceFile, StopColumns } from "../src/lib/map-types.ts";
import { Network, cableCars, drawnBefore, levelOf, sectionsWithGaps, strandKind, strandWidth, strandsOn, strokeWidth, strokesOf, trace, type LinkFile, type LinkKind, type OwnTrips, type SectionFile, type Strand } from "../src/lib/network.ts";

const files = inventedMap();
const stops = files.get("stops.json") as StopColumns;
const CANTONS = [...files.keys()].flatMap((name) => /^network\/local\/(\w+)\.json$/.exec(name)?.[1] ?? []);
const sections = (name: string) => files.get(name === "rail" ? "network/rail.json" : `network/local/${name}.json`) as SectionFile;
const links = (name: string) => files.get(`network/links/${name}.json`) as LinkFile;
const index = (name: string) => HALTS.findIndex((one) => one.name === name);
const at = (name: string): [number, number] => [stops.x[index(name)]!, stops.y[index(name)]!];
const end = (name: string): OwnTrips["ends"][number] => ({ stop: index(name), name, at: at(name) });
const trips = (from: string, to: string, old: number, now: number, open = false): OwnTrips => ({ ends: [end(from), end(to)], mode: "bus", old, new: now, open });

function network(): Network {
  const made = new Network(Object.fromEntries(["rail", ...CANTONS].map((name) => [name, sections(name).first])));
  for (const name of ["rail", ...CANTONS]) {
    made.useSections(name, sections(name));
    made.useLinks(links(name));
  }
  return made;
}

const starts = ({ line }: Strand, [x, y]: readonly [number, number]) => line[0] === x && line[1] === y;
const shared = (strands: Strand[]) => strands.filter((one) => starts(one, SHARED_WAY.from));

test("a line is written in steps and read in places", () => {
  assert.deepEqual(trace([2600000, 1200000, 10, -5, 3, 4]), [2600000, 1200000, 2600010, 1199995, 2600013, 1199999]);
});

test("the colour says fewer, more, the same, not comparable or no trips", () => {
  assert.deepEqual(
    [strandKind(5, 4, false), strandKind(4, 5, false), strandKind(5, 5, false), strandKind(5, 4, true), strandKind(5, 5, true), strandKind(0, 0, false), strandKind(0, 1, false)],
    ["fewer", "more", "same", "open", "same", "none", "more"],
  );
});

test("more trips never make a thinner line, and 800 trips are the thickest", () => {
  const levels = [0, 1, 20, 100, 300, 800, 2500].map(levelOf);
  assert.deepEqual(levels, levels.toSorted((a, b) => a - b));
  assert.equal(levels.at(-1), levels.at(-2));
  assert.ok(levels.at(-2)! > levels.at(-3)!);
  for (const scale of [1, 4, 12, 40, 200]) assert.ok(strandWidth(levelOf(800), scale) > strandWidth(levelOf(20), scale), String(scale));
  assert.ok(strandWidth(levelOf(800), 40) > strandWidth(levelOf(800), 4));
  assert.equal(strandWidth(levelOf(800), 100000), 9);
  assert.equal(strandWidth(0, 100000), 0.7);
});

const drawn = (old: number, now: number, open = false) =>
  strokesOf(network().strandsOf([trips("Testwil, Post", "Testwil, Kirche", old, now, open)]))
    .sort(drawnBefore)
    .map((stroke) => ({ kind: stroke.kind, width: strokeWidth(stroke, 40) }));

test("one train more on a busy line is a hair of colour on a thick grey line", () => {
  const [below, above, ...others] = drawn(545, 547);
  assert.deepEqual([below?.kind, above?.kind, others.length], ["same", "more", 0]);
  assert.equal(above?.width, 1.25);
  assert.ok(below!.width > 4 * above!.width);
  assert.equal(below?.width, strandWidth(levelOf(547), 40));
});

test("a service that is gone or new has the full width in its colour", () => {
  for (const [old, now, kind] of [[138, 0, "fewer"], [0, 138, "more"]] as const) assert.deepEqual(drawn(old, now), [{ kind, width: strandWidth(levelOf(138), 40) }]);
});

test("a larger change is a wider colour on the same grey line", () => {
  const [small, large] = [drawn(300, 280), drawn(300, 100)];
  assert.equal(small[0]?.width, large[0]?.width);
  assert.ok(large[1]!.width > small[1]!.width);
  assert.ok(large[1]!.width < large[0]!.width);
});

test("nothing is coloured where the change is not certain or where there is none", () => {
  assert.deepEqual(drawn(300, 100, true).map(({ kind }) => kind), ["open"]);
  assert.deepEqual(drawn(300, 300).map(({ kind }) => kind), ["same"]);
  assert.deepEqual(drawn(0, 0).map(({ kind, width }) => [kind, width]), [["none", 0.7]]);
});

test("a line without a way is one thin dashed line, changed or not", () => {
  const strokes = strokesOf(network().strandsOf([trips("Weitwil, Dorf", "Rätselwil, Dorf", 300, 100)]));
  assert.deepEqual(strokes.map((stroke) => [stroke.kind, stroke.straight, strokeWidth(stroke, 40)]), [["fewer", true, 1]]);
});

test("two lines over the same road are one line with the sum of their trips", () => {
  const strands = network().strandsOf([trips("Weitwil, Dorf", "Testwil, Post", 10, 4), trips("Testwil, Kirche", "Weitwil, Dorf", 0, 6)]);
  assert.equal(strands.length, 3);
  const [one, ...others] = shared(strands);
  assert.deepEqual(others, []);
  assert.deepEqual([one?.kind, one?.level, one?.straight], ["same", levelOf(10), false]);
  assert.deepEqual(strands.filter((strand) => strand !== one).map(({ kind }) => kind).sort(), ["fewer", "more"]);
});

test("the direction of a trip does not matter for its way", () => {
  const there = network().strandsOf([trips("Weitwil, Dorf", "Testwil, Post", 1, 2)]);
  assert.deepEqual(network().strandsOf([trips("Testwil, Post", "Weitwil, Dorf", 1, 2)]), there);
  assert.equal(there.length, 2);
});

test("an uncertain trip makes every section under it uncertain", () => {
  const strands = network().strandsOf([trips("Weitwil, Dorf", "Testwil, Post", 10, 4, true), trips("Testwil, Kirche", "Weitwil, Dorf", 0, 5)]);
  assert.equal(shared(strands)[0]?.kind, "open");
  assert.equal(strands.filter(({ kind }) => kind === "more").length, 1);
});

test("without a way there is a straight line between the two stops, never nothing", () => {
  const [one, ...others] = network().strandsOf([trips("Weitwil, Dorf", "Rätselwil, Dorf", 3, 0)]);
  assert.deepEqual(others, []);
  assert.deepEqual(one, { line: [...at("Weitwil, Dorf"), ...at("Rätselwil, Dorf")], kind: "fewer", level: levelOf(3), change: levelOf(3), straight: true });
});

test("a train does not run over the way of a bus", () => {
  const [one] = network().strandsOf([{ ...trips("Weitwil, Dorf", "Testwil, Post", 1, 1), mode: "rail" }]);
  assert.deepEqual(one?.line, [...at("Weitwil, Dorf"), ...at("Testwil, Post")]);
});

test("only the files with the sections are asked for, and a missing one is an error", () => {
  const own = [trips("Weitwil, Dorf", "Testwil, Post", 1, 1)];
  assert.deepEqual(network().filesFor(own).sort(), ["TG", "ZH"]);
  assert.deepEqual(network().filesFor([trips("Weitwil, Dorf", "Rätselwil, Dorf", 1, 1)]), []);
  const empty = new Network({ rail: 0, TG: sections("TG").first, ZH: sections("ZH").first });
  for (const name of CANTONS) empty.useLinks(links(name));
  assert.throws(() => empty.strandsOf(own), /ist nicht geladen/);
});

test("a stop abroad is found by its name", () => {
  const place = new Place(files.get("places/9001.json") as PlaceFile, stops, 120);
  const { segments } = place.direct({ ...NO_FILTERS, mode: "rail" });
  const own = segments.map(({ from, to, mode, old, new: now, open }): OwnTrips => ({ ends: [from, to].map((stop) => ({ stop: place.file.stops[stop]![0], name: place.name(stop), at: place.positions[stop]! })) as OwnTrips["ends"], mode, old, new: now, open }));
  assert.deepEqual(own.map(({ old, new: now }) => [old, now]), [[18, 18], [18, 18]]);
  assert.deepEqual(network().filesFor(own), ["rail"]);
  const strands = network().strandsOf(own);
  assert.deepEqual(strands.map(({ straight, kind }) => [straight, kind]).sort(), [[false, "same"], [true, "same"]]);
});

test("sections keep the word of the data: straight, uneven, one day type", () => {
  const file = structuredClone(sections("TG"));
  const straight = file.sections.straight.findIndex((one) => one === 1);
  const none = new Set<number>();
  const from = [at(STRAIGHT_WAY[0]!), at(STRAIGHT_WAY[1]!)];
  const strand = strandsOn(file, "weekday", none)[straight]!;
  assert.ok(from.some((one) => starts(strand, one)));
  assert.deepEqual([strand.straight, strand.kind], [true, "fewer"]);
  assert.equal(strandsOn(file, "sunday", none)[straight]!.kind, "none");
  file.sections.uneven.weekday[straight] = 1;
  assert.equal(strandsOn(file, "weekday", none)[straight]!.kind, "open");
});

test("a compared cable car has the width and the colour of any other line, and one without numbers is thin and grey", () => {
  const file = structuredClone(sections("ZH"));
  const position = file.sections.path.findIndex((path) => path[0] === SHARED_WAY.from[0]);
  const drawn = (kind: LinkKind, old: number | null, now: number | null) => {
    file.sections.kind[position] = kind;
    file.sections.old.weekday[position] = old;
    file.sections.new.weekday[position] = now;
    return strokesOf([strandsOn(file, "weekday", new Set())[position]!]).map((stroke) => [stroke.kind, strokeWidth(stroke, 200)]);
  };
  assert.deepEqual(drawn("cable", 700, 90), drawn("bus", 700, 90));
  assert.deepEqual(drawn("cable", 700, 90).map(([kind]) => kind), ["same", "fewer"]);
  assert.deepEqual(drawn("cable", 0, 0), [["none", 0.7]]);
  assert.deepEqual(drawn("cable", null, null), [["open", 0.7]]);
  const own = (mode: Mode) => strokesOf(network().strandsOf([{ ...trips(WITHOUT_WAY[0]!, WITHOUT_WAY[1]!, 700, 90), mode }])).map(({ kind, level }) => [kind, level]);
  assert.deepEqual(own("cable"), own("bus"));
});

test("cable cars are counted by installation, joined by their stops, and one section without numbers leaves the whole installation out", () => {
  const file = structuredClone(sections("TG"));
  const numbers = [8, 8, null, 0, 8];
  file.sections.old.weekday = numbers;
  const row = (from: number, to: number, kind: LinkKind, section: number): LinkFile["links"][number] => [from, to, kind, [section]];
  const cars = (...links: LinkFile["links"]) => cableCars([file], [{ links }]);
  assert.deepEqual(cars(row(1, 2, "cable", 0), row(5, 6, "cable", 2), row(3, 4, "cable", 1), row(2, 3, "cable", 3)), { compared: 1, not_compared: 1 });
  assert.deepEqual(cars(row(1, 2, "cable", 0), row(3, 4, "cable", 2), row(2, 3, "cable", -2)), { compared: 0, not_compared: 1 });
  assert.deepEqual(cars(row(1, 2, "bus", 2), row(3, 4, "cable", 4)), { compared: 1, not_compared: 0 });
});

test("a section at a stop from a gap in the file is not called more or fewer", () => {
  const incomplete = HALTS.map(({ name }) => Number(name === STRAIGHT_WAY[1]));
  const gaps = sectionsWithGaps(CANTONS.map(links), incomplete);
  const file = sections("TG");
  const straight = file.sections.straight.findIndex((one) => one === 1);
  assert.deepEqual(gaps, [file.first + straight]);
  assert.equal(strandsOn(file, "weekday", new Set(gaps))[straight]!.kind, "open");
  const reversed = sectionsWithGaps(CANTONS.map(links), HALTS.map(({ name }) => Number(name === "Testwil, Post")));
  assert.ok(reversed.includes(sections("ZH").first + sections("ZH").sections.path.findIndex((path) => path[0] === SHARED_WAY.from[0])));
});
