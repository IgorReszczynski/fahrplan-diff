import assert from "node:assert/strict";
import { test } from "node:test";
import { OTHER_NAMES, checkOtherNames, type OtherNames } from "../src/lib/other-names.ts";
import { MOST_RESULTS, PLACES_FOR_TYPOS, oneLetterOff, search, searchIndex, type Result } from "../src/lib/search.ts";
import type { Canton } from "../src/lib/types.ts";

type Halt = [name: string, number: number, old: number, now?: number];

function index(places: [number: number, name: string, canton?: Canton][], halts: Halt[] = [], others: OtherNames[] = []) {
  return searchIndex(
    places.map(([bfs_nr, name, canton = "TG"]) => ({ bfs_nr, name, canton })),
    { bfs: halts.map(([, number]) => number), old: { weekday: halts.map(([, , old]) => old) }, new: { weekday: halts.map(([, , old, now = old]) => now) } },
    halts.map(([name], stop) => [name, stop]),
    others,
  );
}

const marked = ({ shown, bold }: Result) => bold.reduceRight((text, [from, to]) => `${text.slice(0, from)}[${text.slice(from, to)}]${text.slice(to)}`, shown);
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

test("a name that is also a word of the language JavaScript is a name like any other", () => {
  const all = index([[1, "Constructor"]], [["Testwil, Constructor", 1, 5], ["Testwil, toString", 1, 5]]);
  assert.deepEqual(names(all, "constructor"), ["Constructor", "Testwil, Constructor"]);
  assert.deepEqual(names(all, "tostring"), ["Testwil, toString"]);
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
  for (const typed of ["wimterdorf", "winerdorf", "wintterdorf", "witnerdorf", "wnter", "wimter", "wintterd", "witner"]) assert.deepEqual(names(all, typed), ["Winterdorf"], typed);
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

test("a place whose whole name is one letter off stands above names that only begin like the input", () => {
  const streets = Array.from({ length: 9 }, (_, number): Halt => [`Ort ${number}, Zürcherstrasse`, 9, 50]);
  const all = index([[1, "Zürich"], [2, "Zurchau"], [3, "Zarch"], [4, "Zusch"], [9, "Ort"]], [...streets, ["See", 1, 9], ["See", 3, 7], ["See", 4, 8]]);
  const found = names(all, "zurch");
  assert.deepEqual(found.slice(0, 4), ["Zurchau", "Zürich", "Zusch", "Ort 0, Zürcherstrasse"]);
  assert.equal(found.filter((name) => ["Zürich", "Zusch", "Zarch"].includes(name)).length, PLACES_FOR_TYPOS);
  assert.equal(found.length, MOST_RESULTS);
});

test("a typo takes no place from complete words, and the beginning of a place with a typo gets none", () => {
  const halts = Array.from({ length: 9 }, (_, number): Halt => [`Ort ${number}, Post`, 9, 50]);
  assert.ok(!names(index([[1, "Posat"], [9, "Ort"]], halts), "post").includes("Posat"));
  const schools = Array.from({ length: 9 }, (_, number): Halt => [`Ort ${number}, Schulhaus`, 9, 50]);
  assert.ok(!names(index([[1, "Schubelbach"], [9, "Ort"]], schools), "schul").includes("Schubelbach"));
});

test("a stop with a typo gets no reserved place, and several words count as a whole name", () => {
  const streets = Array.from({ length: 8 }, (_, number): Halt => [`Ort ${number}, Bdaschweg Testenstrasse`, 9, 50]);
  const all = index([[1, "Bad Testen"], [9, "Ort"]], [...streets, ["Bdast", 9, 99]]);
  assert.equal(names(all, "bda testen")[0], "Bad Testen");
  assert.ok(!names(all, "bdasc").includes("Bdast"));
});

test("without correct matches the typos follow the same order, each name once", () => {
  const all = index([[1, "Zürich"], [2, "Zusch"], [3, "Zarch"], [4, "Zurichau"]], [["See", 1, 9], ["See", 2, 8], ["See", 3, 7], ["See", 4, 50]]);
  assert.deepEqual(names(all, "zurch"), ["Zürich", "Zusch", "Zurichau", "Zarch"]);
  assert.deepEqual(names(index([[1, "Testen Tasten"]]), "testen xasten"), ["Testen Tasten"]);
});

test("another name leads to the place first, and is shown beside its own name", () => {
  const all = index(
    [[1, "Essaiville"], [2, "St. Testen"], [3, "Probstadthof"]],
    [["Ort, Probstadtweg", 3, 99], ["Probstadthausen", 3, 99]],
    [{ number: 1, name: "Essaiville", others: ["Probstadt", "Saggio"] }, { number: 2, name: "St. Testen", others: ["Saint-Essai"] }],
  );
  const bold = (text: string) => search(all, text).map(marked);
  assert.deepEqual(bold("probstadt"), ["Essaiville ([Probstadt])", "[Probstadt]hof", "[Probstadt]hausen", "Ort, [Probstadt]weg"]);
  assert.deepEqual(bold("saggio"), ["Essaiville ([Saggio])"]);
  assert.deepEqual(bold("sagio"), ["Essaiville ([Saggio])"]);
  assert.deepEqual(bold("saint essai"), ["St. Testen ([Saint]-[Essai])"]);
  assert.equal(bold("essaiv")[0], "[Essaiv]ille");
  assert.deepEqual(search(index([[1, "Testwil"]], [], [{ number: 1, name: "Testwil", others: ["Testville"] }]), "test").map(marked), ["[Test]wil"]);
  assert.equal(search(all, "probstadt")[0]!.name, "Essaiville");
  assert.deepEqual(names(all, "testen st")[0], "St. Testen");
});

test("the list of other names must fit the municipalities and hide none", () => {
  const real = OTHER_NAMES.map(({ number, name }) => ({ bfs_nr: number, name }));
  checkOtherNames(OTHER_NAMES, real);
  checkOtherNames(OTHER_NAMES, [{ bfs_nr: 9001, name: "Testwil" }]);
  const all = OTHER_NAMES.flatMap(({ name, others }) => [name, ...others]);
  assert.equal(new Set(all).size, all.length);
  assert.equal(new Set(OTHER_NAMES.map(({ number }) => number)).size, OTHER_NAMES.length);
  assert.throws(() => checkOtherNames(OTHER_NAMES, real.slice(1)), /Zürich/);
  assert.throws(() => checkOtherNames(OTHER_NAMES, [{ bfs_nr: 8000, name: "Zürich" }]), /261 Zürich/);
  for (const name of ["Freiburg", "Freiburg (TG)", "Probe/Freiburg"]) assert.throws(() => checkOtherNames(OTHER_NAMES, [...real, { bfs_nr: 9001, name }]), /Freiburg/, name);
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
