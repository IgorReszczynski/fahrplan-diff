import assert from "node:assert/strict";
import { test } from "node:test";
import { DAY_TYPES } from "../src/lib/labels.ts";
import type { CantonFile, CantonStop, MapFile, StopColumns } from "../src/lib/map-types.ts";
import { leftOutTexts, nowOnDemand, onDemandText } from "../src/lib/left-out.ts";
import { changesOn, countsByMunicipality } from "../src/lib/marks.ts";
import { partlyText, withPeriods } from "../src/lib/period.ts";
import { COUNTRY, average, difference, findRegions, gapText, isLeftOut, largest, leftOutLines, membersOf, regionName, share, stopNumbers, stopsInBar, summarise, type Region } from "../src/lib/regions.ts";
import type { DayType } from "../src/lib/types.ts";
import { HALTS, LEFT_OUT_STOPS, inventedMap, withDates, withLeftOut } from "./invented-map.ts";

const files = inventedMap();
const map: MapFile = { ...(files.get("map.json") as MapFile), incomplete_operators: [{ operator: "Erfunden AG", side: "old", first: "2025-12-14", last: "2026-03-31" }] };
const complete: StopColumns = { ...(files.get("stops.json") as StopColumns), incomplete: HALTS.map(() => 0) };
const index = (name: string) => HALTS.findIndex((one) => one.name === name);
const place = (id: number): Region => ({ level: "municipality", id });
const canton = (id: string): Region => ({ level: "canton", id });
const dated = [...withDates()].filter(([name]) => name.startsWith("stops/")).flatMap(([, content]) => (content as CantonFile).stops);
const sum = (stops: StopColumns, region: Region, dayType: DayType = "weekday", named: CantonStop[] = []) => summarise(withPeriods(stops, named), changesOn(stops, dayType), dayType, membersOf(map, stops, region));
const withGap = (...names: string[]): StopColumns => ({ ...complete, incomplete: HALTS.map(({ name }) => Number(names.includes(name))) });

test("the country adds the departures of all stops, and every stop is in the bar once", () => {
  const all = sum(complete, COUNTRY);
  assert.deepEqual([all.old, all.new, all.counted], [417, 409, 18]);
  assert.deepEqual(all.kinds, { fewer: 2, same: 13, more: 2, open: 1 });
  assert.equal(stopsInBar(all), HALTS.length);
});

test("the bar has the same numbers as the map for every municipality and day type", () => {
  const counts = countsByMunicipality(complete);
  for (const dayType of DAY_TYPES) {
    for (const [bfs, { fewer, more, uneven }] of counts) {
      const { kinds } = sum(complete, place(bfs), dayType);
      assert.deepEqual([kinds.fewer, kinds.more, kinds.open], [fewer[dayType], more[dayType], uneven[dayType]], `${bfs} ${dayType}`);
    }
  }
});

test("the country is the plain sum of its stops, of its cantons and of its municipalities, each year for itself", () => {
  const gap = withGap("Testwil, Post");
  for (const dayType of DAY_TYPES) {
    const whole = sum(gap, COUNTRY, dayType);
    for (const key of ["old", "new"] as const) assert.equal(gap[key][dayType].reduce((total, value, at) => total + (gap.incomplete[at] === 1 ? 0 : value), 0), whole[key], `${key} ${dayType}`);
    for (const regions of [map.cantons.map(({ code }) => canton(code)), map.municipalities.map(({ bfs_nr }) => place(bfs_nr))]) {
      const parts = regions.map((region) => sum(gap, region, dayType));
      for (const key of ["old", "new", "counted", "silent", "uneven", "missing", "moved"] as const) assert.equal(parts.reduce((total, part) => total + part[key], 0), whole[key], `${key} ${dayType}`);
    }
  }
});

test("the changes that do not hold all year are counted for each region and day type, and a stop with a gap is not", () => {
  const partly = (stops: StopColumns, region: Region, dayType?: DayType) => sum(stops, region, dayType, dated).partly;
  assert.deepEqual([COUNTRY, place(9001), place(9002), place(9050), canton("TG")].map((region) => partly(complete, region)), [2, 2, 0, 0, 2]);
  assert.deepEqual([partly(complete, COUNTRY, "saturday"), partly(complete, COUNTRY, "sunday")], [1, 0]);
  assert.equal(partly(withGap("Testwil, Post"), COUNTRY), 1);
  assert.equal(partlyText(1250), "1’250 davon ab oder bis zu einem Datum");
});

test("departures moved over the border of a municipality are named and stay in the sum of each side", () => {
  const over = { ...complete, bfs: complete.bfs.map((bfs, at) => (at === index("Testwil, Neue Halde") ? 9002 : bfs)) };
  const [left, right] = [sum(over, place(9001)), sum(over, place(9002))];
  assert.deepEqual([left.old, left.new, left.moved], [171, 50, -121]);
  assert.deepEqual([right.old, right.new, right.moved], [52, 161, 121]);
  assert.equal(sum(over, COUNTRY).moved, 0);
});

test("a stop that the year does not confirm is not classified, and its own values stay in the sum", () => {
  const weitwil = sum(complete, place(9050));
  assert.deepEqual([weitwil.old, weitwil.new, weitwil.kinds.open, weitwil.uneven], [14, 18, 1, 1]);
});

test("a stop with a gap in the file is not classified and not in the sums", () => {
  const { old, new: now, counted, kinds, missing, uneven } = sum(withGap("Testwil, Post"), place(9001));
  assert.deepEqual([old, now, counted, missing, uneven], [131, 151, 3, 1, 0]);
  assert.deepEqual(kinds, { fewer: 0, same: 2, more: 1, open: 1 });
  assert.equal(gapText(map, 1), "Lücke in der Datei 2026: 1 Haltestelle nicht gezählt");
  assert.equal(gapText(map, 1233), "Lücke in der Datei 2026: 1’233 Haltestellen nicht gezählt");
  assert.equal(gapText(map, 0), "");
  const both = { ...map, incomplete_operators: [...map.incomplete_operators, { ...map.incomplete_operators[0]!, side: "new" as const }] };
  assert.equal(gapText(both, 2), "Lücken in den Dateien: 2 Haltestellen nicht gezählt");
});

test("a stop without departures in both years is counted apart and does not lower the average", () => {
  const sunday = sum(complete, place(9002), "sunday");
  assert.deepEqual([sunday.silent, sunday.counted, stopsInBar(sunday)], [1, 2, 2]);
  assert.equal(average(sunday, sunday.old), "5.0");
});

test("a stop with a cable car or a bus on demand only is counted in a line of its own and is not silent", () => {
  const stops = withLeftOut().get("stops.json") as StopColumns;
  const [country, village, mixed] = [sum(stops, COUNTRY), sum(stops, place(9051)), sum(stops, place(9050))];
  assert.deepEqual([country.not_compared, country.on_demand, country.silent, stopsInBar(country)], [1, 1, 0, HALTS.length]);
  assert.deepEqual([country.old, country.new, country.counted], [417, 409, 18]);
  assert.deepEqual([isLeftOut(village), isLeftOut(mixed), isLeftOut(country)], [true, false, false]);
  assert.deepEqual(leftOutLines(village), ["1 Haltestelle nicht verglichen", "1 Haltestelle nur auf Bestellung, nicht mitgezählt"]);
  assert.deepEqual(leftOutLines({ not_compared: 1200, on_demand: 2 }), ["1’200 Haltestellen nicht verglichen", "2 Haltestellen nur auf Bestellung, nicht mitgezählt"]);
  assert.deepEqual([mixed.not_compared, sum(stops, place(9050), "sunday").not_compared], [0, 1]);
  const state = (at: number, dayType: DayType = "weekday") => stopNumbers(stops, changesOn(stops, dayType), dayType, at).state;
  const { cable, onDemand, mixed: both } = LEFT_OUT_STOPS;
  assert.deepEqual([state(cable), state(onDemand), state(both), state(both, "sunday"), state(index("Gleichwil, Ende"), "sunday")], ["not_compared", "on_demand", "sure", "not_compared", "silent"]);
});

test("what is not counted at a stop is named with its mode or its line, and with the reason or the year", () => {
  const trips = { weekday: 3, saturday: 0, sunday: 0 };
  const stop = { i: 0, stop_number: 1, name: "Probe", lines: [] };
  const both = { old: true, new: true };
  const not_compared: NonNullable<CantonStop["not_compared"]> = [
    { mode: "cable", old: true, new: false, reasons: ["one_year"] },
    { mode: "cable", old: false, new: true, reasons: ["one_year"] },
    { mode: "cable", ...both, reasons: ["season"] },
    { mode: "cable", ...both, reasons: ["stops"] },
    { mode: "cable", ...both, reasons: ["continuous"] },
    { mode: "ship", ...both, reasons: ["interval"] },
    { mode: "other", ...both, reasons: ["interval"] },
  ];
  assert.deepEqual(leftOutTexts({ ...stop, not_compared, on_demand: [{ name: "700", operator: "Erfunden AG", old: null, new: trips }] }, [2026, 2027]), [
    "Seilbahn, nicht verglichen. Sie steht nur in der Datei für 2026.",
    "Seilbahn, nicht verglichen. Sie steht nur in der Datei für 2027.",
    "Seilbahn, nicht verglichen. In einer der beiden Dateien fehlt sie 13 Wochen oder länger.",
    "Seilbahn, nicht verglichen. Die beiden Dateien nennen andere Halte oder Richtungen.",
    "Seilbahn, nicht verglichen. Nur eine der beiden Dateien nennt jede Minute eine Fahrt.",
    "Schiff, nicht verglichen. Die Datei nennt einen Takt statt der Zeiten.",
    "Anderes Verkehrsmittel, nicht verglichen. Die Datei nennt einen Takt statt der Zeiten.",
    "Rufbus 700, auf Bestellung, nicht mitgezählt, nur 2027",
  ]);
  assert.deepEqual(leftOutTexts(stop, [2026, 2027]), []);
});

test("a counted line that loses departures while its name now runs on demand says so, with the trips one can book", () => {
  const day = (weekday: number) => ({ weekday, saturday: 0, sunday: 0 });
  const line = (name: string, old: number, now: number, operator = "Erfunden AG") => ({ name, operator, old: day(old), new: day(now) });
  const booked = (name: string, old: number | null, now: number | null) => ({ name, operator: "Erfunden AG", old: old === null ? null : day(old), new: now === null ? null : day(now) });
  const stop: CantonStop = {
    i: 0,
    stop_number: 1,
    name: "Probe",
    lines: [line("41", 9, 0), line("42", 9, 7), line("43", 9, 9), line("44", 9, 0), line("45", 9, 0), line("46", 9, 0), line("47", 9, 0, "Andere AG")],
    on_demand: [booked("41", null, 12), booked("42", null, 1), booked("43", null, 5), booked("44", 3, 5), booked("45", 4, null), booked("46", 0, 5), booked("47", null, 5), booked("48", null, 5)],
  };
  assert.deepEqual([...nowOnDemand(stop, "weekday")], [["41", 12], ["42", 1]]);
  assert.deepEqual([...nowOnDemand(stop, "saturday")], []);
  assert.deepEqual([onDemandText(1200, false), onDemandText(1, true)], ["fährt neu auf Bestellung, 1’200 Fahrten möglich", "fährt neu auch auf Bestellung, 1 Fahrt möglich"]);
});

test("both averages divide by the same stops, so a closed stop does not raise the new one", () => {
  const gleichwil = sum(complete, place(9002));
  assert.deepEqual([average(gleichwil, gleichwil.old), average(gleichwil, gleichwil.new)], ["17.3", "13.3"]);
  assert.equal(average(sum(complete, place(9006)), 0), "–");
});

test("a percentage needs 100 departures, below that the number itself is shown", () => {
  assert.deepEqual(difference(100, -2), { direction: "fewer", value: "−2.0\u00a0%", word: "weniger" });
  assert.deepEqual(difference(99, -2), { direction: "fewer", value: "−2", word: "weniger" });
  assert.deepEqual(difference(0, 1200), { direction: "more", value: "+1’200", word: "mehr" });
  assert.deepEqual(difference(2404682, 29706), { direction: "more", value: "+1.2\u00a0%", word: "mehr" });
  assert.deepEqual(difference(100000, 7), { direction: "more", value: "unter 0.1\u00a0%", word: "mehr" });
  assert.deepEqual(difference(500, 0), { direction: "same", value: "0\u00a0%", word: "gleich" });
  assert.deepEqual(difference(50, 0), { direction: "same", value: "0", word: "gleich" });
});

test("a part of the stops is never rounded to nothing", () => {
  assert.deepEqual([share(1, 300), share(0, 300), share(150, 300), share(0, 0)], ["unter 1\u00a0%", "0\u00a0%", "50\u00a0%", "–"]);
});

test("the largest changes come first, three at most, only from the region and never from a moved or open stop", () => {
  const names = (stops: StopColumns, region: Region) => {
    const { fewer, more } = largest(changesOn(stops, "weekday"), membersOf(map, stops, region));
    return [fewer, more].map((list) => list.map((at) => HALTS[at]!.name));
  };
  assert.deepEqual(names(complete, COUNTRY), [["Testwil, Post", "Gleichwil, Ende"], ["Testwil, Kirche", "Weitwil, Dorf"]]);
  assert.deepEqual(names(complete, place(9002)), [["Gleichwil, Ende"], []]);
  assert.deepEqual(names(withGap("Testwil, Post"), COUNTRY)[0], ["Gleichwil, Ende"]);
  const less = { ...complete, new: { ...complete.new, weekday: complete.old.weekday.map((old, at) => Math.max(0, old - at)) }, moved: { ...complete.moved, weekday: HALTS.map(() => 0) } };
  assert.equal(names(less, COUNTRY)[0]!.length, 3);
});

test("a single stop has its own departures, and its change leaves out what moved", () => {
  const at = (stops: StopColumns, name: string) => stopNumbers(stops, changesOn(stops, "weekday"), "weekday", index(name));
  assert.deepEqual(at(complete, "Testwil, Alte Halde"), { old: 121, new: 0, change: 0, moved: -121, state: "sure" });
  assert.equal(at(complete, "Weitwil, Badi").state, "uneven");
  assert.equal(at(withGap("Testwil, Post"), "Testwil, Post").state, "missing");
});

test("cantons and municipalities are found, without those already chosen", () => {
  const found = (text: string, taken: Region[] = []) => findRegions(map, text, taken).map(({ region, name, note }) => [region.level, region.id, name, note]);
  assert.deepEqual(found("testwil"), [["municipality", 9001, "Testwil", `Kanton ${map.cantons.find(({ code }) => code === map.municipalities.find(({ bfs_nr }) => bfs_nr === 9001)!.canton)!.name}`]]);
  assert.deepEqual(found("graub"), [["canton", "GR", "Kanton Graubünden", "Kanton"]]);
  assert.deepEqual(found("graub", [canton("GR")]), []);
  assert.deepEqual(found("gibt es nicht"), []);
});

test("a name that is both a canton and a municipality comes first on the level of the first chosen region", () => {
  const twin: MapFile = { ...map, municipalities: map.municipalities.map((one) => (one.bfs_nr === 9002 ? { ...one, name: "Graubünden" } : one)) };
  const levels = (taken: Region[]) => findRegions(twin, "graubünden", taken).map(({ region }) => region.level);
  assert.deepEqual(levels([place(9001)]), ["municipality", "canton"]);
  assert.deepEqual(levels([canton("ZH")]), ["canton", "municipality"]);
  assert.deepEqual(levels([canton("GR")]), ["municipality"]);
});

test("a region that does not exist is an error and not an empty box", () => {
  assert.throws(() => membersOf(map, complete, place(1)), /Gemeinde 1 gibt es nicht/);
  assert.throws(() => membersOf(map, complete, canton("XX")), /Kanton XX gibt es nicht/);
  assert.throws(() => membersOf(map, complete, { level: "stop", id: 999 }), /Haltestelle 999 gibt es nicht/);
  assert.deepEqual([COUNTRY, canton("GR"), place(9001)].map((one) => regionName(map, one)), ["Schweiz", "Kanton Graubünden", "Testwil"]);
});
