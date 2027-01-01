import assert from "node:assert/strict";
import { test } from "node:test";
import { missingInDraft, onlyAlighting } from "../src/lib/by-line.ts";
import { leadingStops, stopRows } from "../src/lib/by-stop.ts";
import { onlySomeDates } from "../src/lib/changes.ts";
import { connectionRows, connectionsSentence, notComparable, rowsByLinks, sharedDraftReason } from "../src/lib/connections.ts";
import { DAY_TYPES } from "../src/lib/labels.ts";
import { lengthStep } from "../src/lib/longest.ts";
import { leadDay, splitRows, turnsRound, type ListRow } from "../src/lib/rows.ts";
import { lookBack, mainStatement } from "../src/lib/statement.ts";
import type { ChangeEvent, DeparturesFile, Destination, Line, MunicipalityFile, NamedDepartures, StopDepartures } from "../src/lib/types.ts";
import { FOLDER, inventedFiles } from "./invented.ts";

type Pair = [number, number];
type Week = [Pair, Pair, Pair];

const copy = <T>(name: string) => JSON.parse(JSON.stringify(inventedFiles().get(name))) as T;
const file = (bfs: number, folder: keyof typeof FOLDER = "final") => copy<MunicipalityFile>(`${FOLDER[folder]}/${bfs}.json`);
const departures = (bfs: number, folder: keyof typeof FOLDER = "final") => copy<DeparturesFile>(`${FOLDER[folder]}/${bfs}.departures.json`);

function row(name: string, [weekday, saturday = [5, 5], sunday = [5, 5]]: [Pair, Pair?, Pair?]): ListRow {
  const days = [weekday, saturday, sunday].map(([old, now], position) => ({ dayType: DAY_TYPES[position]!, old, new: now, comparable: true, evidence: [] }));
  return { name, label: name, notes: [], state: null, days, nothing: { old: "", new: "" } };
}

function stop(number: number | null, name: string, week: Week, name_old?: string): StopDepartures[] {
  const side = (perDay: number) => ({ value: Math.round(perDay * 100), dates_total: 100 });
  return week.map(([old, now], position) => ({ stop_number: number, name, ...(name_old ? { name_old } : {}), day_type: DAY_TYPES[position]!, old: side(old), new: side(now) }));
}

const stops = (...rows: StopDepartures[][]) => ({ by_stop: rows.flat() }) as unknown as DeparturesFile;
const names = (rows: ListRow[]) => rows.map(({ name }) => name);

test("a row belongs to the first day type that differs by one, and that day decides the list", () => {
  const { fewer, more, others } = splitRows([
    row("Sonntag weniger", [[20, 20.9], [5, 5], [9, 3]]),
    row("Montag mehr, Samstag viel weniger", [[20, 21], [50, 10]]),
    row("fast gleich", [[20, 20.9], [5, 4.1]]),
    row("viel weniger", [[40, 10]]),
    row("viel mehr", [[10, 40]]),
    row("weniger um eins", [[20, 19]]),
  ]);
  assert.deepEqual(names(fewer), ["viel weniger", "Sonntag weniger", "weniger um eins"]);
  assert.deepEqual(names(more), ["viel mehr", "Montag mehr, Samstag viel weniger"]);
  assert.deepEqual(names(others), ["fast gleich"]);
});

test("the day a row belongs to leads, and without a change the first day with a departure", () => {
  assert.equal(leadDay(row("a", [[20, 20], [5, 1]])).dayType, "saturday");
  assert.equal(leadDay(row("b", [[0, 0], [0, 0], [3, 3]])).dayType, "sunday");
});

test("only another day that changes by one in the other direction opens all days", () => {
  assert.equal(turnsRound(row("a", [[14, 8], [5, 6]])), true);
  assert.equal(turnsRound(row("b", [[14, 8], [5, 5.9]])), false);
  assert.equal(turnsRound(row("c", [[14, 8], [5, 1]])), false);
  assert.equal(turnsRound(row("d", [[8, 14], [5, 5], [5, 4]])), true);
});

test("a day that nobody knows or that cannot be compared is no change", () => {
  const unknown = row("a", [[20, 2]]);
  unknown.days[0]!.new = null;
  const open = row("b", [[20, 2]]);
  open.days[0]!.comparable = false;
  assert.deepEqual(names(splitRows([unknown, open]).others), ["a", "b"]);
});

test("the statement names the stop that loses most although the total rises", () => {
  assert.deepEqual(mainStatement(file(9011), departures(9011)), {
    headline: "Grosshalten, Unterried/Prüfpark (Testwil): 21\u00a0Abfahrten weniger pro Tag",
    sentence: "Von Montag bis Freitag sind es 9 statt 30. Am meisten dazu kommen in Grosshalten, Neue Post: 30. In ganz Grosshalten sind es 123 statt 121.",
  });
});

const says = (...rows: StopDepartures[][]) => mainStatement(file(9011), stops(...rows));

test("a loss on Saturday comes before a larger gain on weekdays", () => {
  assert.deepEqual(says(stop(1, "Post", [[20, 60], [9, 9], [5, 5]]), stop(2, "Dorf", [[20, 20], [9, 6], [5, 5]])), {
    headline: "Dorf: am Samstag 3\u00a0Abfahrten weniger",
    sentence: "Am Samstag sind es 6 statt 9. In ganz Grosshalten sind es 55 statt 45.",
  });
});

test("without a loss the largest gain leads, and no other gain is named", () => {
  assert.deepEqual(says(stop(1, "Post", [[20, 21], [9, 9], [5, 5]]), stop(2, "Dorf", [[20, 24], [9, 9], [5, 5]])), {
    headline: "Dorf: 4\u00a0Abfahrten mehr pro Tag",
    sentence: "Von Montag bis Freitag sind es 24 statt 20. In ganz Grosshalten sind es 123 statt 121.",
  });
});

test("a stop without any departure left, and a stop that had none", () => {
  assert.equal(says(stop(1, "Post", [[12, 0], [9, 9], [5, 5]])).sentence?.split(" In ganz")[0], "Von Montag bis Freitag fährt dort nichts mehr ab, 2026 waren es 12.");
  assert.equal(says(stop(1, "Post", [[1, 0], [9, 9], [5, 5]])).sentence?.split(" In ganz")[0], "Von Montag bis Freitag fährt dort nichts mehr ab, 2026 war es 1.");
  assert.deepEqual(says(stop(1, "Post", [[0, 1], [9, 9], [5, 5]])), {
    headline: "Post: 1\u00a0Abfahrt mehr pro Tag",
    sentence: "Von Montag bis Freitag fuhr dort 2026 nichts ab. In ganz Grosshalten sind es 123 statt 121.",
  });
});

test("if no stop changes by one, the total speaks", () => {
  const small: Week = [[20, 20.9], [9, 9], [5, 5]];
  assert.equal(leadingStops(stops(stop(1, "Post", small), stop(2, "Dorf", small))), null);
  assert.deepEqual(says(stop(1, "Post", small), stop(2, "Dorf", small)), {
    headline: "Von Montag bis Freitag 2\u00a0Abfahrten mehr pro Tag",
    sentence: "Im Schnitt sind es 123 statt 121. Am Samstag sind es 10 mehr, am Sonntag 4 mehr.",
  });
});

test("stop rows carry the old name, what is gone and what is new", () => {
  const rows = stopRows(file(9011), departures(9011));
  const find = (name: string) => rows.find((one) => one.name === `Grosshalten, ${name}`);
  assert.deepEqual(find("Schule")?.notes, ["früher Grosshalten, Schulhaus"]);
  assert.deepEqual(find("Schule")?.stop, { old: "Grosshalten, Schulhaus", new: "Grosshalten, Schule" });
  assert.deepEqual(find("Mühle")?.notes, []);
  assert.deepEqual(rows.map(({ state }) => state).filter(Boolean).sort(), ["Keine Abfahrten mehr", "Neu mit Abfahrten"]);
  assert.equal(find("Alte Post")?.state, "Keine Abfahrten mehr");
  assert.equal(find("Neue Post")?.state, "Neu mit Abfahrten");
  const open = stopRows(file(9007, "open"), stops(stop(1, "Post", [[12, 0], [9, 0], [5, 0]])));
  assert.deepEqual([open[0]?.state, open[0]?.nothing.new], [null, "nicht im Entwurf"]);
});

const NO_LINKS: Week = [[0, 0], [0, 0], [0, 0]];

function connection(name: string, week: Week, status: Destination["status"] = "kept", links: Week = NO_LINKS): Destination[] {
  return week.map(([old, now], position) => {
    const side = (trips: number, linked: number) => ({ dates_served: trips > 0 ? 100 : 0, dates_total: 100, trips: Math.round(trips * 100), linked_trips: Math.round(linked * 100) });
    const [before, after] = links[position]!;
    return { place: { kind: "municipality", id: name, name }, day_type: DAY_TYPES[position]!, old: side(old, before), new: side(now, after), status, evidence: "e" } as unknown as Destination;
  });
}

const connected = (...rows: Destination[][]) => ({ ...file(9001), direct_destinations: rows.flat() });

test("the direct connections are counted in trips per day", () => {
  const [one] = connectionRows(connected(connection("Köniz", [[297, 74], [200, 200], [100, 100]])));
  assert.deepEqual(one?.days.map((day) => [day.old, day.new]), [[297, 74], [200, 200], [100, 100]]);
});

test("the sentence counts places gone or new on every day type and names the largest loss of trips", () => {
  const gone: Week = [[400, 0], [3, 0], [3, 0]];
  assert.equal(
    connectionsSentence(connected(connection("A", gone, "lost"), connection("B", gone, "lost"), connection("C", [[0, 5], [0, 5], [0, 5]], "gained"), connection("Köniz", [[297, 74], [9, 9], [9, 9]]), connection("D", [[90, 80], [9, 9], [9, 9]]))),
    "2 Gemeinden sind nicht mehr ohne Umsteigen erreichbar. Eine Gemeinde ist neu ohne Umsteigen erreichbar. Weniger direkte Fahrten nach Köniz: 74 statt 297 pro Tag.",
  );
  assert.equal(connectionsSentence(connected(connection("D", [[9, 8.1], [9, 9], [9, 9]]))), "");
  assert.equal(connectionsSentence(connected(connection("D", [[9, 9], [9, 4], [9, 9]]))), "Weniger direkte Fahrten nach D: am Samstag 4 statt 9.");
  assert.equal(connectionsSentence(connected(connection("A", gone, "lost").slice(0, 1))), "");
  const rare: Week = [[0.4, 0], [0.9, 0], [0.1, 0]];
  assert.equal(connectionsSentence(connected(connection("Einmal im Jahr", rare, "lost"), connection("A", gone, "lost"))), "Eine Gemeinde ist nicht mehr ohne Umsteigen erreichbar.");
  assert.equal(connectionsSentence({ ...file(9007, "open"), direct_destinations: connection("A", gone, "lost") }), "");
});

test("a place that almost nobody reaches directly any more is named before a larger loss elsewhere", () => {
  const rorschach = connection("Rorschach", [[142, 123], [9, 9], [9, 9]]);
  const gossau = connection("Gossau", [[18.3, 0.4], [19.9, 2], [18, 0.1]]);
  const wil = connection("Wil", [[5, 4], [3, 0.2], [9, 9]]);
  assert.equal(connectionsSentence(connected(rorschach, gossau)), "Fast keine direkten Fahrten mehr nach Gossau: 0.4 statt 18.3 pro Tag. Weniger direkte Fahrten nach Rorschach: 123 statt 142 pro Tag.");
  assert.equal(connectionsSentence(connected(gossau, wil)), "Fast keine direkten Fahrten mehr nach Gossau: 0.4 statt 18.3 pro Tag. Ebenso nach einer weiteren Gemeinde.");
  assert.equal(connectionsSentence(connected(wil)), "Fast keine direkten Fahrten mehr nach Wil: am Samstag 0.2 statt 3.");
  assert.equal(connectionsSentence(connected(connection("Spiez", [[1, 0.9], [1, 0.5], [1, 1]]))), "");
  assert.equal(connectionsSentence(connected(connection("Thun", [[1, 0.9], [9, 5], [1, 1]]))), "Weniger direkte Fahrten nach Thun: am Samstag 5 statt 9.");
});

test("places with the same numbers share one sentence", () => {
  const same = (name: string) => connection(name, [[41, 38], [9, 9], [9, 9]]);
  assert.equal(connectionsSentence(connected(same("Stäfa"), same("Männedorf"))), "Weniger direkte Fahrten nach Männedorf und Stäfa: 38 statt 41 pro Tag.");
  assert.equal(connectionsSentence(connected(same("C"), same("A"), same("B"), connection("D", [[41, 39], [9, 9], [9, 9]]))), "Weniger direkte Fahrten nach A und 2 weiteren Gemeinden: 38 statt 41 pro Tag.");
});

test("a change that comes only from links is no change, and a through train that got two numbers is none either", () => {
  const more = connection("Gachnang", [[8, 14.2], [7, 7], [7, 7]], "kept", [[0, 5.7], [0, 0], [0, 0]]);
  const split = connection("Zofingen", [[20, 20], [9, 9], [9, 9]], "kept", [[0, 20], [0, 0], [0, 0]]);
  const turned = connection("Baden", [[20, 22], [9, 9], [9, 9]], "kept", [[0, 5], [0, 0], [0, 0]]);
  const real = connection("Köniz", [[297, 74], [9, 9], [9, 9]], "kept", [[10, 0], [0, 0], [0, 0]]);
  const both = connection("Brugg", [[8, 14], [20, 10], [9, 9]], "kept", [[0, 6], [0, 0], [0, 0]]);
  const mostly = connection("Wikon", [[11, 27], [7, 7], [7, 7]], "kept", [[0, 14], [0, 0], [0, 0]]);
  const all = connected(more, split, turned, real, both, mostly);
  assert.deepEqual(names(rowsByLinks(all)), ["Baden", "Gachnang", "Wikon"]);
  assert.deepEqual(rowsByLinks(all).at(-1)?.days[0], { dayType: "weekday", old: 11, new: 27, comparable: false, evidence: ["e"] });
  assert.deepEqual(names(splitRows(connectionRows(all)).fewer), ["Köniz", "Brugg"]);
  assert.deepEqual(names(splitRows(connectionRows(all)).more), []);
  assert.deepEqual(names(splitRows(connectionRows(all)).others), ["Zofingen"]);
  assert.deepEqual(connectionRows(all).find(({ name }) => name === "Brugg")?.days.map(({ comparable }) => comparable), [false, true, true]);
  assert.equal(connectionsSentence(connected(connection("X", [[14, 8], [9, 9], [9, 9]], "kept", [[6, 0], [0, 0], [0, 0]]))), "");
});

const leads = (rows: StopDepartures[][], ...places: Destination[][]) => mainStatement({ ...file(9011), direct_destinations: places.flat() }, stops(...rows));

test("a place leads if it loses more direct trips than any stop loses departures", () => {
  const station = stop(1, "Bahnhof", [[705, 704], [9, 9], [5, 5]]);
  const koeniz = connection("Köniz", [[296.8, 74.1], [9, 9], [9, 9]]);
  assert.deepEqual(leads([station], koeniz), {
    headline: "Nach Köniz: 222.7\u00a0direkte Fahrten weniger pro Tag",
    sentence: "Von Montag bis Freitag sind es 74.1 statt 296.8. In ganz Grosshalten sind es 123 statt 121 Abfahrten.",
    places: ["Köniz"],
  });
  assert.match(leads([stop(1, "Bahnhof", [[705, 400], [9, 9], [5, 5]])], koeniz).headline, /^Bahnhof: 305/);
  assert.match(leads([station], connection("Köniz", [[74, 297], [9, 9], [9, 9]])).headline, /^Bahnhof: 1\u00a0Abfahrt weniger/);
  assert.equal(connectionsSentence(connected(koeniz), ["Köniz"]), "");
});

test("a place leads a gain as it leads a loss, and without any change at a stop", () => {
  const zofingen = (name: string) => connection(name, [[11, 27], [7, 7], [7, 7]]);
  assert.equal(leads([stop(1, "Post", [[43.8, 45.8], [9, 9], [5, 5]])], zofingen("Zofingen"), zofingen("Wikon")).headline, "Nach Wikon und Zofingen: 16\u00a0direkte Fahrten mehr pro Tag");
  const still = stop(1, "Post", [[20, 20], [9, 9], [5, 5]]);
  assert.deepEqual(leads([still], connection("Wil", [[9, 9], [4, 3], [9, 9]]), connection("Brugg", [[9, 30], [9, 9], [9, 9]])), {
    headline: "Nach Wil: am Samstag 1\u00a0direkte Fahrt weniger",
    sentence: "Am Samstag sind es 3 statt 4. In ganz Grosshalten sind es 55 statt 45 Abfahrten.",
    places: ["Wil"],
  });
  assert.equal(leads([still], connection("Wil", [[18, 0], [9, 9], [9, 9]], "kept")).sentence?.split(" In ganz")[0], "Von Montag bis Freitag fährt dorthin nichts mehr direkt, 2026 waren es 18.");
  assert.equal(leads([still], connection("Wil", [[0, 2], [9, 9], [9, 9]], "kept")).sentence?.split(" In ganz")[0], "Von Montag bis Freitag fuhr 2026 nichts direkt dorthin.");
  assert.match(leads([still], connection("Wil", [[8, 14], [9, 9], [9, 9]], "kept", [[0, 6], [0, 0], [0, 0]])).headline, /^Von Montag bis Freitag 2\u00a0Abfahrten mehr/);
});

test("a place without a day that can be compared stands only under its reason, in a draft in the list", () => {
  assert.ok(!names(connectionRows(file(9001))).includes("Offenbach am Test"));
  assert.deepEqual(notComparable(file(9001)), [{ reason: "Nur ein Fahrplan nennt, dass die Fahrt ohne Umsteigen weitergeht.", places: ["Offenbach am Test (Samstag)"] }]);
  const draft = file(9007, "open");
  assert.deepEqual(names(connectionRows(draft)), ["Beispielstadt", "Musterberg"]);
  assert.deepEqual(notComparable(draft), []);
  assert.equal(sharedDraftReason(draft), "Im Entwurf können Fahrten fehlen.");
  draft.direct_destinations[0]!.reason = "unconfirmed";
  assert.equal(sharedDraftReason(draft), null);
  assert.deepEqual(connectionRows(draft).map(({ notes }) => notes), [["Im Entwurf können Fahrten fehlen."], ["Mindestens eine Linie ist nicht bestätigt."]]);
});

function line(name: string, old: number, now: number): NamedDepartures {
  const side = (perDay: number) => ({ value: Math.round(perDay * 250), dates_total: 250 });
  return { name, operator: "Testbus", day_type: "weekday", mode: "bus", old: side(old), new: side(now) };
}

const lines = (...by_name: NamedDepartures[]) => ({ by_name }) as unknown as DeparturesFile;

test("a line that runs every day and was not in the draft comes first in the look back", () => {
  const draft = { file: file(9001, "draft"), departures: lines(line("10", 30, 0), line("7", 5, 5), line("8", 5, 0.1)) };
  const final = (...rows: NamedDepartures[]) => ({ file: file(9001), departures: lines(...rows) });
  assert.deepEqual(lookBack(draft, final(line("15", 0, 30), line("9", 0, 1), line("EXT", 0, 0.5), line("7", 5, 5), line("8", 5, 5), line("10", 30, 0))), {
    headline: "Im Entwurf fehlten 2 Linien, die 2027 fahren",
    sentence: "Nicht enthalten im Entwurf vom 1. Juni 2026: Linien 9 und 15. Ob sie noch nicht geplant waren oder nur in der Datei fehlten, sagen die Daten nicht.",
  });
  assert.deepEqual(lookBack(draft, final(line("15", 0, 30))), {
    headline: "Im Entwurf fehlte eine Linie, die 2027 fährt",
    sentence: "Nicht enthalten im Entwurf vom 1. Juni 2026: Linie 15. Ob sie noch nicht geplant war oder nur in der Datei fehlte, sagen die Daten nicht.",
  });
  assert.equal(lookBack(draft, final(line("7", 5, 5))).headline, "Auch der definitive Fahrplan hat weniger Abfahrten");
  assert.deepEqual(missingInDraft(file(9004), lines(), lines(line("15", 0, 30))), []);
});

test("a whole line that runs only on some dates is neither new nor gone", () => {
  const event = (type: string, affected: number) => ({ type, dates_affected: affected, dates_compared: 250 }) as ChangeEvent;
  assert.equal(onlySomeDates(event("line_added", 1), 2026), "Fährt nur");
  assert.equal(onlySomeDates(event("line_removed", 249), 2026), "Fuhr 2026 nur");
  assert.equal(onlySomeDates(event("line_added", 250), 2026), null);
  assert.equal(onlySomeDates(event("trip_removed", 1), 2026), null);
});

test("a line without a counted departure is only for getting off, if every day is known", () => {
  const some = (name: string) => ({ name, operator: "Testbus" }) as Line;
  assert.equal(onlyAlighting(file(9001), lines(line("7", 5, 5), line("8", 0, 0)), some("8")), true);
  assert.equal(onlyAlighting(file(9001), lines(line("7", 5, 0)), some("7")), false);
  assert.equal(onlyAlighting(file(9004), lines(), some("7")), false);
  assert.equal(onlyAlighting(file(9001), null, some("7")), false);
});

test("the longest part of a name decides its size, a slash and a hyphen part it", () => {
  assert.deepEqual(["Post: 9\u00a0Abfahrten", "Bahnhofstrasse", "Unterried/Prüfpark", "Schaffhauserstrasse 1", "Sankt-Gallerstrasse"].map(lengthStep), ["words-10", "words-14", "words-10", "words-20", "words-14"]);
});
