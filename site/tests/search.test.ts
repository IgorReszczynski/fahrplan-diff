import assert from "node:assert/strict";
import { test } from "node:test";
import { MOST_RESULTS, oneLetterOff, search, searchIndex, type Result } from "../src/lib/search.ts";
import type { Canton } from "../src/lib/types.ts";

type Halt = [name: string, number: number, old: number, now?: number];

function index(places: [number: number, name: string, canton?: Canton][], halts: Halt[] = []) {
  return searchIndex(
    places.map(([bfs_nr, name, canton = "TG"]) => ({ bfs_nr, name, canton })),
    { bfs: halts.map(([, number]) => number), old: { weekday: halts.map(([, , old]) => old) }, new: { weekday: halts.map(([, , old, now = old]) => now) } },
    halts.map(([name], stop) => [name, stop]),
  );
}

const marked = ({ name, bold }: Result) => bold.reduceRight((text, [from, to]) => `${text.slice(0, from)}[${text.slice(from, to)}]${text.slice(to)}`, name);
const shown = (from: ReturnType<typeof index>, text: string) => search(from, text).map(({ kind, name }) => `${kind} ${name}`);
const names = (from: ReturnType<typeof index>, text: string) => search(from, text).map(({ name }) => name);

test("order: exact name, beginning of the name, beginning of a word, anywhere", () => {
  const all = index(
    [[1, "Testwil"]],
    [["Altmuhl", 1, 900], ["Hof, Muhlweg", 1, 800], ["Muhlbach", 1, 700], ["Muhl", 1, 1]],
  );
  assert.deepEqual(names(all, "muhl"), ["Muhl", "Muhlbach", "Hof, Muhlweg", "Altmuhl"]);
});

test("within a group the place comes before the stop, then the one with more departures", () => {
  const all = index(
    [[1, "Zürberg"], [2, "Zürich"], [3, "Zürdorf"]],
    [["Zürhalt", 1, 900], ["Zürplatz", 1, 20, 950], ["Gross", 2, 400], ["Klein", 2, 700], ["Weiler", 1, 0, 5]],
  );
  assert.deepEqual(shown(all, "zür"), ["place Zürberg", "place Zürich", "place Zürdorf", "stop Zürplatz", "stop Zürhalt"]);
  const towns = index([[1, "Zürberg"], [2, "Zürich"]], [["Feld", 1, 600], ["Gross", 2, 400], ["Klein", 2, 10, 300]]);
  assert.deepEqual(names(towns, "zür"), ["Zürich", "Zürberg"]);
});

test("the same number of departures is ordered by name", () => {
  assert.deepEqual(names(index([[1, "Testwil"], [2, "Testau"], [3, "Testäsch"]]), "test"), ["Testäsch", "Testau", "Testwil"]);
});

test("several words are found in any order, and all of them must fit", () => {
  const all = index([[1, "Testwil"]], [["Testwil, Bahnhof", 1, 5], ["Testwil, Bahnhofplatz", 1, 50], ["Testwil, Post", 1, 90], ["Bahnhof Ost", 1, 99]]);
  assert.deepEqual(names(all, "testwil bahnhof"), ["Testwil, Bahnhof", "Testwil, Bahnhofplatz"]);
  assert.deepEqual(names(all, "bahnhof testwil"), ["Testwil, Bahnhof", "Testwil, Bahnhofplatz"]);
  assert.deepEqual(names(all, "testwil post bahnhof"), []);
});

test("umlauts, accents, hyphens, commas and capitals do not matter", () => {
  const all = index([[1, "Übungen"], [2, "Génévrier-sur-Lac"]], [["Übungen, Mühle", 1, 1]]);
  for (const typed of ["übungen", "uebungen", "UBUNGEN", "u\u0308bungen"]) assert.equal(names(all, typed)[0], "Übungen", typed);
  for (const typed of ["uebungen muhle", "übungen-mühle", "ubungen,mühle"]) assert.deepEqual(names(all, typed), ["Übungen, Mühle"], typed);
  assert.deepEqual(names(all, "genevrier sur lac"), ["Génévrier-sur-Lac"]);
});

test("«St.» is «Sankt», «Saint» is «St»", () => {
  const all = index([[1, "St. Testen"], [2, "Saint-Essai"]], [["St-Essai, gare", 2, 1], ["Ste-Preuve", 2, 1], ["Sankt Probe", 1, 1], ["Sainte-Mesure", 2, 1]]);
  for (const typed of ["sankt testen", "st testen", "St. Testen", "sankt te"]) assert.deepEqual(names(all, typed), ["St. Testen"], typed);
  assert.deepEqual(names(all, "st essai"), ["Saint-Essai", "St-Essai, gare"]);
  assert.deepEqual(names(all, "saint essai"), ["Saint-Essai", "St-Essai, gare"]);
  assert.deepEqual(names(all, "sainte preuve"), ["Ste-Preuve"]);
  assert.deepEqual(names(all, "st. probe"), ["Sankt Probe"]);
  assert.deepEqual(names(all, "ste mesure"), ["Sainte-Mesure"]);
});

test("a canton or a region at the end and each language of a name count as the full name", () => {
  const all = index(
    [[1, "Wil (TG)"], [2, "Wilen"], [3, "Probe/Essai"], [4, "Essaimont"]],
    [["Wil TG", 1, 3], ["Ort", 2, 999], ["Essai Nord", 4, 50], ["Ort", 4, 999]],
  );
  assert.deepEqual(names(all, "wil"), ["Wil (TG)", "Wil TG", "Wilen"]);
  assert.deepEqual(names(index([[1, "Hof (Testtal)"], [2, "Hofen"]], [["Ort", 2, 9]]), "hof"), ["Hof (Testtal)", "Hofen"]);
  assert.deepEqual(names(index([[1, "Ort Essaiberg"], [2, "Probe/Essaimont"]], [["Post", 1, 9]]), "essai"), ["Probe/Essaimont", "Ort Essaiberg"]);
  assert.deepEqual(names(all, "essai"), ["Probe/Essai", "Essaimont", "Essai Nord"]);
});

test("one wrong, missing, added or swapped letter still finds the name, two do not", () => {
  const all = index([[1, "Winterdorf"]]);
  for (const typed of ["wimterdorf", "winerdorf", "wintterdorf", "witnerdorf", "wnter"]) assert.deepEqual(names(all, typed), ["Winterdorf"], typed);
  for (const typed of ["wimterdork", "xxnterdorf"]) assert.deepEqual(names(all, typed), [], typed);
  assert.ok(oneLetterOff("witn", "winterdorf"));
  assert.ok(!oneLetterOff("tniw", "winterdorf"));
});

test("a typo needs four letters, or three beside another word", () => {
  const all = index([[1, "Bad Testen"]]);
  assert.deepEqual(names(all, "bda"), []);
  assert.deepEqual(names(all, "bda testen"), ["Bad Testen"]);
  assert.deepEqual(names(all, "bx testen"), []);
  assert.deepEqual(names(all, "tsten"), ["Bad Testen"]);
  assert.deepEqual(names(all, "bda tsten"), []);
});

test("a name with a typo stands below every correct match", () => {
  const all = index([[1, "Bergau"], [2, "Nordkern"]], [["Viel", 1, 999], ["Am Berndeutschweg", 2, 1]]);
  assert.deepEqual(names(all, "bern"), ["Am Berndeutschweg", "Bergau"]);
});

test("the matching part is bold, also with another spelling or a typo", () => {
  const all = index([[1, "Zürichau"], [2, "St. Testen"]], [["Zürichau, Mühlebach", 1, 1], ["Altmühle", 1, 1]]);
  const bold = (text: string) => search(all, text).map(marked);
  assert.deepEqual(bold("zuer"), ["[Zür]ichau", "[Zür]ichau, Mühlebach"]);
  assert.deepEqual(bold("zu\u0308r"), ["[Zür]ichau", "[Zür]ichau, Mühlebach"]);
  assert.deepEqual(bold("muehleb zur"), ["[Zür]ichau, [Mühleb]ach"]);
  assert.deepEqual(bold("ltmuehl"), ["A[ltmühl]e"]);
  assert.deepEqual(bold("sankt"), ["[St]. Testen"]);
  assert.deepEqual(bold("zirichau"), ["[Zürichau]", "[Zürichau], Mühlebach"]);
});

test("a result says where it lies, so equal names can be told apart", () => {
  const all = index([[1, "Testwil"], [2, "Gleichwil", "BE"]], [["Testwil", 1, 9], ["Post", 1, 8], ["Post", 2, 7]]);
  const where = (text: string) => search(all, text).map(({ kind, number, stop, name, where }) => [kind, number, stop, name, where]);
  assert.deepEqual(where("testwil"), [["place", 1, null, "Testwil", "Kanton Thurgau"], ["stop", 1, 0, "Testwil", "Testwil"]]);
  assert.deepEqual(where("post"), [["stop", 1, 1, "Post", "Testwil"], ["stop", 2, 2, "Post", "Gleichwil"]]);
  assert.deepEqual(where("gleich"), [["place", 2, null, "Gleichwil", "Kanton Bern"]]);
});

test("a name stands once in the list, however many of its words match", () => {
  assert.deepEqual(names(index([[1, "Testwil am Testberg"]]), "test"), ["Testwil am Testberg"]);
});

test("empty input and unknown names give nothing, and the list has a limit", () => {
  const many = index(Array.from({ length: 30 }, (_, number) => [number, `Test ${number}`]));
  for (const typed of ["", "  ", "-,", "xyz"]) assert.deepEqual(names(many, typed), [], typed);
  assert.equal(names(many, "test").length, MOST_RESULTS);
});

test("a stop without a municipality or without departures is an error", () => {
  assert.throws(() => index([[1, "Testwil"]], [["Nirgends", 5, 1]]), /Nirgends/);
  assert.throws(() => searchIndex([{ bfs_nr: 1, name: "Testwil", canton: "TG" }], { bfs: [1], old: { weekday: [] }, new: { weekday: [1] } }, [["Halb", 0]]), /Halb/);
});
