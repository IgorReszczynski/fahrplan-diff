import assert from "node:assert/strict";
import { test } from "node:test";
import { missingInDraft, onlyAlighting } from "../src/lib/by-line.ts";
import { leadingStops, stopRows } from "../src/lib/by-stop.ts";
import { onlySomeDates } from "../src/lib/changes.ts";
import { connectionRows, connectionsSentence, notComparable, sharedDraftReason } from "../src/lib/connections.ts";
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

function connection(name: string, week: Week, status: Destination["status"] = "kept"): Destination[] {
  return week.map(([old, now], position) => {
    const side = (trips: number) => ({ dates_served: trips > 0 ? 100 : 0, dates_total: 100, trips: Math.round(trips * 100) });
    return { place: { kind: "municipality", id: name, name }, day_type: DAY_TYPES[position]!, old: side(old), new: side(now), status, evidence: "e" } as unknown as Destination;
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
  const rare: [number, number][] = [[0.4, 0], [0.9, 0], [0.1, 0]];
  assert.equal(connectionsSentence(connected(connection("Einmal im Jahr", rare, "lost"), connection("A", gone, "lost"))), "Eine Gemeinde ist nicht mehr ohne Umsteigen erreichbar.");
  assert.equal(connectionsSentence({ ...file(9007, "open"), direct_destinations: connection("A", gone, "lost") }), "");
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
