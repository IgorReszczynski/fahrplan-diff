import assert from "node:assert/strict";
import { test } from "node:test";
import { DAY_TYPES } from "../src/lib/labels.ts";
import { lookBack, mainStatement } from "../src/lib/statement.ts";
import type { ChangeEvent, DayType, Line, Metric, MunicipalityFile, StateValue } from "../src/lib/types.ts";

type Side = number | "no_service" | "unknown";
type Pairs = Record<DayType, [Side, Side]>;

function value(side: Side): StateValue {
  if (side === "unknown") return { state: "unknown" };
  return side === "no_service" ? { state: "no_service", dates_total: 10 } : { state: "value", value: Math.round(side * 100), dates_total: 100 };
}

const RARE = 0.04;

function days(weekday: [Side, Side], saturday: [Side, Side] = [20, 20], sunday: [Side, Side] = [12, 12]): Pairs {
  return { weekday, saturday, sunday };
}

interface Options {
  headline?: MunicipalityFile["headline"];
  confirmation?: Metric["confirmation"];
  reason?: Metric["reason"];
  openDay?: DayType;
  lines?: Partial<Line>[];
  changes?: ChangeEvent["type"][];
  unexplained?: number;
}

function page(kind: "draft" | "final", pairs: Pairs | null, options: Options = {}): MunicipalityFile {
  const { headline = "changed", confirmation = kind === "final" ? "final" : "not_confirmed", reason, openDay } = options;
  const open = (day: DayType) => confirmation === "not_confirmed" || (reason !== undefined && (openDay ?? day) === day);
  const feed = { format: "gtfs", file_hash: "a".repeat(64) } as const;
  return {
    notice: "",
    data_version: "",
    published_on: "2026-12-31",
    timetables: {
      comparison_id: kind,
      purpose: kind === "draft" ? "backtest" : "annual_change",
      old: { ...feed, timetable_year: 2026, kind: "final", published_on: "2025-12-10" },
      new: { ...feed, timetable_year: 2027, kind, published_on: kind === "draft" ? "2026-06-01" : "2026-12-10" },
    },
    municipality: { bfs_nr: 1, name: "Testwil", canton: "TG", status_date: "2026-01-01" },
    headline,
    lines: (options.lines ?? [{ name: "999", coverage: { status: "complete", evidence: "e" } }]) as Line[],
    metrics: pairs
      ? DAY_TYPES.map((day_type) => ({
          metric: "stop_departures",
          day_type,
          old: value(pairs[day_type][0]),
          new: value(pairs[day_type][1]),
          comparable: !open(day_type),
          confirmation,
          incomplete_lines: [],
          evidence: "e",
          ...(open(day_type) ? { reason: reason ?? "trips_may_be_missing" } : {}),
        }))
      : [],
    direct_destinations: [],
    changes: (options.changes ?? []).map((type) => ({ type }) as ChangeEvent),
    unexplained: options.unexplained ? { count: options.unexplained, evidence: "e" } : null,
    evidence_file: "",
    sources: [],
  };
}

const confirmed = (on: string): Partial<Line> => ({ name: "1", coverage: { status: "complete", evidence: "e", confirmation: { by: "TG", on } } });
const complete = (name: string): Partial<Line> => ({ name, coverage: { status: "complete", evidence: "e" } });
const uncertain = (name: string): Partial<Line> => ({ name, coverage: { status: "line_match_uncertain", evidence: "e" } });

const MAIN: Record<string, [MunicipalityFile, string, string]> = {
  "no stop": [
    page("final", null, { headline: "no_stop", lines: [] }),
    "Keine Haltestelle in Testwil",
    "In dieser Gemeinde liegt keine Haltestelle. Haltestellen in Nachbargemeinden zählen wir hier nicht.",
  ],
  unchanged: [
    page("final", days([20, 20]), { headline: "unchanged", lines: [complete("1"), complete("2")] }),
    "Keine Änderung gefunden",
    "Alle 2 Linien sind verglichen. Alle Werte auf dieser Seite sind gleich wie 2026.",
  ],
  "unchanged with one line": [
    page("final", days([20, 20]), { headline: "unchanged" }),
    "Keine Änderung gefunden",
    "Die einzige Linie ist verglichen. Alle Werte auf dieser Seite sind gleich wie 2026.",
  ],
  "unchanged where comparable wins over an open draft": [
    page("draft", days([42, 34]), { headline: "unchanged_where_comparable", lines: [complete("1"), uncertain("2"), uncertain("3")] }),
    "Keine Änderung auf den vergleichbaren Linien",
    "Nicht vergleichen können wir: 2 und 3.",
  ],
  "open draft, fewer, although the file says not comparable": [
    page("draft", days([42, 34]), { headline: "not_comparable" }),
    "Der Entwurf zeigt weniger Abfahrten, nicht bestätigt",
    "Im Entwurf können Linien oder Fahrten fehlen. Ob das Angebot wirklich kleiner wird, ist offen.",
  ],
  "open draft, more": [
    page("draft", days([34, 42])),
    "Der Entwurf zeigt mehr Abfahrten, nicht bestätigt",
    "Ob diese Abfahrten wirklich kommen, ist offen. Der Entwurf kann noch ändern.",
  ],
  "open draft, mixed": [
    page("draft", days([34, 42], [20, 10])),
    "Der Entwurf zeigt je nach Tag mehr oder weniger Abfahrten, nicht bestätigt",
    "Im Entwurf können Linien oder Fahrten fehlen.",
  ],
  "open draft, almost equal": [
    page("draft", days([42, 42.9])),
    "Der Entwurf zeigt fast gleich viele Abfahrten, nicht bestätigt",
    "Im Entwurf können Linien oder Fahrten fehlen.",
  ],
  "open draft without service on one day": [
    page("draft", days([42, 42], [20, "no_service"])),
    "Der Entwurf zeigt weniger Abfahrten, nicht bestätigt",
    "Im Entwurf können Linien oder Fahrten fehlen. Ob das Angebot wirklich kleiner wird, ist offen.",
  ],
  "confirmed draft, fewer, with the last confirmation": [
    page("draft", days([42, 34]), { confirmation: "confirmed", lines: [confirmed("2026-06-05"), confirmed("2026-05-30")] }),
    "Weniger Abfahrten im Entwurf, bestätigt",
    "Für alle bisherigen Linien liegt eine Bestätigung vor, die letzte vom 5. Juni 2026. Der Entwurf kann noch ändern.",
  ],
  "confirmed draft, more": [
    page("draft", days([34, 42]), { confirmation: "confirmed", lines: [confirmed("2026-06-05")] }),
    "Mehr Abfahrten im Entwurf, bestätigt",
    "Für alle bisherigen Linien liegt eine Bestätigung vor, die letzte vom 5. Juni 2026. Der Entwurf kann noch ändern.",
  ],
  "draft with an unknown value": [
    page("draft", days([42, "unknown"]), { headline: "not_comparable", reason: "source_missing" }),
    "Mit diesem Entwurf nicht vergleichbar",
    "Für ein Jahr fehlen die Daten. Die Werte für 2026 stehen unten.",
  ],
  "final not comparable": [
    page("final", days([42, 34]), { headline: "not_comparable", reason: "low_match_confidence" }),
    "Diese zwei Fahrpläne sind nicht vergleichbar",
    "Eine Linie können wir nicht sicher zuordnen. Die Werte für 2026 stehen unten.",
  ],
  "final not comparable never speaks of a draft": [
    page("final", days([42, 34]), { headline: "not_comparable", reason: "outside_draft_coverage" }),
    "Diese zwei Fahrpläne sind nicht vergleichbar",
    "Mindestens eine Linie fehlt in den neuen Daten. Die Werte für 2026 stehen unten.",
  ],
  "changed, but one total is open": [
    page("final", days([42, 34]), { reason: "differs_between_dates", openDay: "sunday" }),
    "Änderungen gefunden, Gesamtzahl nicht vergleichbar",
    "Der Wert ist von Tag zu Tag zu verschieden.",
  ],
  "no service left": [
    page("final", days(["no_service", "no_service"], [20.5, "no_service"], [12, "no_service"])),
    "Keine Abfahrten mehr im Fahrplan 2027",
    "2026 waren es am Samstag im Schnitt 20.5 pro Tag.",
  ],
  "fewer, and the other two days joined": [
    page("final", days([42, 34])),
    "Von Montag bis Freitag 8\u00a0Abfahrten weniger pro Tag",
    "Im Schnitt sind es 34 statt 42. Am Samstag und Sonntag sind es gleich viele.",
  ],
  "more, each other day with its own result": [
    page("final", days([4451, 4454], [3593, 3614], [2895, 2895])),
    "Von Montag bis Freitag 3\u00a0Abfahrten mehr pro Tag",
    "Im Schnitt sind es 4’454 statt 4’451. Am Samstag sind es 21 mehr, am Sonntag gleich viele.",
  ],
  "one departure on weekdays": [
    page("final", days([42, 41], [20, 21])),
    "Von Montag bis Freitag 1\u00a0Abfahrt weniger pro Tag",
    "Im Schnitt sind es 41 statt 42. Am Samstag ist es 1 mehr, am Sonntag sind es gleich viele.",
  ],
  "one departure more on both other days": [
    page("final", days([481, 484], [453, 454], [452, 453])),
    "Von Montag bis Freitag 3\u00a0Abfahrten mehr pro Tag",
    "Im Schnitt sind es 484 statt 481. Am Samstag ist es 1 mehr, am Sonntag 1 mehr.",
  ],
  "one departure left": [
    page("final", days([3, 1], [2, 1], [12, "no_service"])),
    "Von Montag bis Freitag 2\u00a0Abfahrten weniger pro Tag",
    "Im Schnitt ist es 1 statt 3. Am Samstag ist es 1 weniger. Am Sonntag fährt 2027 nichts mehr.",
  ],
  "a difference with a decimal": [
    page("final", days([20.4, 22.9], [20, 18.9])),
    "Von Montag bis Freitag 2.5\u00a0Abfahrten mehr pro Tag",
    "Im Schnitt sind es 22.9 statt 20.4. Am Samstag sind es 1.1 weniger, am Sonntag gleich viele.",
  ],
  "first change on Saturday": [
    page("final", days([42, 42], [20, 17])),
    "Am Samstag 3\u00a0Abfahrten weniger",
    "Im Schnitt sind es 17 statt 20. Von Montag bis Freitag und am Sonntag sind es gleich viele.",
  ],
  "first change on Sunday, one departure": [
    page("final", days([42, 42.4], [20, 20], [12, 11])),
    "Am Sonntag 1\u00a0Abfahrt weniger",
    "Im Schnitt sind es 11 statt 12. Von Montag bis Freitag sind es fast gleich viele, am Samstag gleich viele.",
  ],
  "two days with the same difference are not added up": [
    page("final", days([42, 34], [20, 17], [12, 9])),
    "Von Montag bis Freitag 8\u00a0Abfahrten weniger pro Tag",
    "Im Schnitt sind es 34 statt 42. Am Samstag sind es 3 weniger, am Sonntag 3 weniger.",
  ],
  "days in different directions": [
    page("final", days([34, 42], [20, 25], [12, 10])),
    "Von Montag bis Freitag 8\u00a0Abfahrten mehr pro Tag",
    "Im Schnitt sind es 42 statt 34. Am Samstag sind es 5 mehr, am Sonntag 2 weniger.",
  ],
  "service ended on Saturday": [
    page("final", days([42, 42], [20, "no_service"])),
    "Am Samstag 20\u00a0Abfahrten weniger",
    "Am Samstag fährt 2027 nichts mehr. Von Montag bis Freitag und am Sonntag sind es gleich viele.",
  ],
  "service started on Sunday": [
    page("final", days([42, 42], [20, 20], ["no_service", 1])),
    "Am Sonntag 1\u00a0Abfahrt mehr",
    "Am Sonntag gibt es neu Abfahrten. Von Montag bis Freitag und am Samstag sind es gleich viele.",
  ],
  "service ended on a day after the first change": [
    page("final", days([42, 34], [20, 20], [12, "no_service"])),
    "Von Montag bis Freitag 8\u00a0Abfahrten weniger pro Tag",
    "Im Schnitt sind es 34 statt 42. Am Samstag sind es gleich viele. Am Sonntag fährt 2027 nichts mehr.",
  ],
  "a day without service in both years is not called equal": [
    page("final", days([42, 34], [20, 20], ["no_service", "no_service"])),
    "Von Montag bis Freitag 8\u00a0Abfahrten weniger pro Tag",
    "Im Schnitt sind es 34 statt 42. Am Samstag sind es gleich viele.",
  ],
  "a new service too rare for a shown number": [
    page("final", days([42, 42], [20, 20], ["no_service", RARE])),
    "Am Sonntag gibt es neu Abfahrten",
    "Von Montag bis Freitag und am Samstag sind es gleich viele.",
  ],
  "almost equal, just below one departure": [
    page("final", days([42, 42.9], [20, 19.1]), { changes: ["trip_shifted"] }),
    "Fast gleich viele Abfahrten wie 2026",
    "Der Unterschied ist an jedem Tag kleiner als eine Abfahrt. Was sich ändert, steht weiter unten.",
  ],
  "almost equal by the shown values": [
    page("final", days([481.4, 480.6]), { unexplained: 7 }),
    "Fast gleich viele Abfahrten wie 2026",
    "Der Unterschied ist an jedem Tag kleiner als eine Abfahrt. Was sich ändert, steht weiter unten.",
  ],
  "almost equal without a named event and without open differences": [
    page("final", days([42, 42.1])),
    "Fast gleich viele Abfahrten wie 2026",
    "Der Unterschied ist an jedem Tag kleiner als eine Abfahrt. Er kann daher kommen, dass die zwei Jahre nicht gleich viele Montage oder Freitage haben.",
  ],
  "a missing line in the draft is no named event": [
    page("final", days([42, 42.1]), { changes: ["not_in_draft", "nearest_trip_differs"] }),
    "Fast gleich viele Abfahrten wie 2026",
    "Der Unterschied ist an jedem Tag kleiner als eine Abfahrt. Er kann daher kommen, dass die zwei Jahre nicht gleich viele Montage oder Freitage haben.",
  ],
  "changed without any event": [
    page("final", days([42, 44]), { unexplained: 7 }),
    "Von Montag bis Freitag 2\u00a0Abfahrten mehr pro Tag",
    "Im Schnitt sind es 44 statt 42. Am Samstag und Sonntag sind es gleich viele.",
  ],
};

for (const [name, [file, headline, sentence]] of Object.entries(MAIN)) {
  test(`main statement: ${name}`, () => assert.deepEqual(mainStatement(file, null), { headline, sentence }));
}

test("a page that cannot compare without a reason is refused", () => {
  const file = page("final", days([42, 34]), { headline: "not_comparable" });
  assert.throws(() => mainStatement(file, null), /kein Grund/);
});

test("a day type without departures in the file is refused", () => {
  const file = page("final", days([42, 34]));
  file.metrics.pop();
  assert.throws(() => mainStatement(file, null), /stop_departures fehlt für sunday/);
});

const fewer = days([42, 34]);
const more = days([34, 42]);
const equal = days([42, 42]);
const mixed = days([42, 34], [10, 20]);
const NO_LESS = "Der Entwurf vom 1. Juni 2026 zeigte weniger Abfahrten als 2026. Der definitive Fahrplan";
const NEUTRAL = { headline: "Was der Entwurf zeigte", sentence: null };

const BACK: Record<string, [Pairs, Pairs, { headline: string; sentence: string | null }, Options?]> = {
  "fewer, then almost equal": [
    fewer,
    equal,
    { headline: "Dieser Rückgang kam nicht", sentence: `${NO_LESS} hat fast gleich viele. Warum, sagen die Daten nicht.` },
  ],
  "fewer, then more": [fewer, more, { headline: "Dieser Rückgang kam nicht", sentence: `${NO_LESS} hat nicht weniger. Warum, sagen die Daten nicht.` }],
  "fewer, then fewer": [
    fewer,
    fewer,
    { headline: "Auch der definitive Fahrplan hat weniger Abfahrten", sentence: "Die Zahlen können sich trotzdem unterscheiden." },
  ],
  "more, then more": [
    more,
    more,
    { headline: "Auch der definitive Fahrplan hat mehr Abfahrten", sentence: "Die Zahlen können sich trotzdem unterscheiden." },
  ],
  "more, then almost equal": [
    more,
    equal,
    {
      headline: "Die zusätzlichen Abfahrten kamen nicht",
      sentence: "Der definitive Fahrplan hat fast gleich viele Abfahrten wie 2026. Warum, sagen die Daten nicht.",
    },
  ],
  "more, then fewer": [
    more,
    fewer,
    {
      headline: "Die zusätzlichen Abfahrten kamen nicht",
      sentence: "Der definitive Fahrplan hat nicht mehr Abfahrten als 2026. Warum, sagen die Daten nicht.",
    },
  ],
  "almost equal in both": [equal, equal, NEUTRAL],
  "mixed in both": [mixed, mixed, NEUTRAL],
  "fewer, then mixed": [fewer, mixed, NEUTRAL],
  "unknown in the draft": [days([42, "unknown"]), equal, NEUTRAL],
  "fewer, then a total that cannot be compared": [fewer, equal, NEUTRAL, { reason: "low_match_confidence" }],
};

for (const [name, [before, after, expected, options]] of Object.entries(BACK)) {
  test(`look back: ${name}`, () => assert.deepEqual(lookBack({ file: page("draft", before), departures: null }, { file: page("final", after, options), departures: null }), expected));
}
