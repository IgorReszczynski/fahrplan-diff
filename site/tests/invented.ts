import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DAY_TYPES } from "../src/lib/labels.ts";
import type {
  Canton,
  Change,
  ChangeEvent,
  Confirmation,
  DayType,
  DepartureList,
  DeparturesFile,
  Destination,
  EvidenceFile,
  IndexFile,
  Line,
  Metric,
  MetricName,
  MunicipalityFile,
  NamedDepartures,
  Reason,
  Side,
  StateValue,
  StopDepartures,
} from "../src/lib/types.ts";

export const NOTICE = "Unabhängiges Projekt, kein Angebot von Bund, Kanton oder Transportunternehmen.";
export const VERSION = "erfunden-1";
const DATES: Record<DayType, number> = { weekday: 250, saturday: 50, sunday: 52 };
const HASH = { old: "a".repeat(64), draft: "b".repeat(64), final: "c".repeat(64) };
const SOURCES = [
  {
    id: "opentransportdata.swiss",
    attribution: "Erfundene Testdaten, keine echte Quelle",
    url: "https://example.org",
    terms_url: "https://example.org/terms",
  },
];
export const FEEDS = {
  old: { timetable_year: 2026, kind: "final", format: "gtfs", published_on: "2025-12-10", file_hash: HASH.old },
  draft: { timetable_year: 2027, kind: "draft", format: "gtfs", published_on: "2026-06-01", file_hash: HASH.draft },
  final: { timetable_year: 2027, kind: "final", format: "gtfs", published_on: "2026-12-10", file_hash: HASH.final },
} as const;
const USAGE = { answer: "allowed", usable_from: "2026-06-01", answered_on: "2026-02-01", reference: "erfunden" };

export const FOLDER = { final: "alt-definitiv", draft: "alt-entwurf", open: "alt-entwurf-offen" } as const;

type Times = number[] | "unknown" | "no_service";
type Days = Record<DayType, Record<Side, Times>>;

interface Plan {
  bfs: number;
  folder: keyof typeof FOLDER;
  headline: MunicipalityFile["headline"];
  days: Days | null;
  lines: Line[];
  confirmation: Confirmation;
  reason?: Reason;
  changes?: ChangeEvent[];
  destinations?: Destination[];
  unexplained?: number;
  list?: boolean;
  withoutTimes?: boolean;
  onFridays?: Record<Side, number>;
  numbers?: Record<Side, string[]>;
  stops?: Stop[];
  fromNight?: DeparturesFile["first_from_night"];
}

export interface Stop {
  number: number | null;
  name: string;
  name_old?: string;
  departures: Record<DayType, [number, number]>;
}

export function every(from: number, to: number, step: number): number[] {
  const times: number[] = [];
  for (let minute = from; minute <= to; minute += step) times.push(minute);
  return times;
}

function days(weekday: [Times, Times], saturday: [Times, Times], sunday: [Times, Times]): Days {
  const pair = ([old, now]: [Times, Times]) => ({ old, new: now });
  return { weekday: pair(weekday), saturday: pair(saturday), sunday: pair(sunday) };
}

function line(name: string, status: NonNullable<Line["coverage"]>["status"] | null, operator = "Testbus"): Line {
  const base = { line_id: `linie-${name}`, name, operator, scope: "regional", fahrplanfelder: [] };
  return { ...base, coverage: status === null ? null : { status, evidence: `line:${name}` } } as Line;
}

function event(id: string, type: ChangeEvent["type"], times: { old?: number; new?: number }, more: Partial<ChangeEvent> = {}): ChangeEvent {
  const added = type === "trip_added" || type === "line_added";
  return {
    event_id: id,
    type,
    day_type: "weekday",
    dates_affected: 250,
    dates_compared: 250,
    line_id: "linie-999",
    ...(added ? {} : { coverage_status: "complete" }),
    stop_name: "Testwil, Post",
    ...(times.old === undefined ? {} : { old_time_s: times.old * 60 }),
    ...(times.new === undefined ? {} : { new_time_s: times.new * 60 }),
    evidence: `event:${id}`,
    ...more,
  };
}

function destination(name: string, id: number, day: DayType, status: Destination["status"], [old, now]: [number, number], confirmation: Confirmation = "final", reason?: Reason, linked: [number, number] = [0, 0]): Destination {
  const total = DATES[day];
  const served = (trips: number, overLinks: number) => ({ dates_served: trips > 0 ? total : 0, dates_total: total, trips: trips * total, linked_trips: overLinks * total });
  const result = {
    place: { kind: "municipality", id: `bfs:${id}`, name },
    scope: "inside",
    day_type: day,
    old: served(old, linked[0]),
    new: served(now, linked[1]),
    status,
    confirmation,
    ...(reason ? { reason } : {}),
    incomplete_lines: [],
    evidence: `to:${id}:${day}`,
  };
  return result as unknown as Destination;
}

function everyDay(name: string, id: number, status: Destination["status"], trips: Record<DayType, [number, number]>): Destination[] {
  return DAY_TYPES.map((day) => destination(name, id, day, status, trips[day]));
}

function pairs(weekday: [number, number], saturday: [number, number], sunday: [number, number]): Record<DayType, [number, number]> {
  return { weekday, saturday, sunday };
}

function valueOf(metric: MetricName, times: Times, total: number): StateValue {
  if (times === "unknown") return { state: "unknown" };
  const holding = metric === "stop_departures" ? {} : { dates_holding: total };
  if (times === "no_service") return { state: "no_service", dates_total: total, ...holding };
  if (metric === "stop_departures") return { state: "value", value: times.length * total, dates_total: total };
  const minute = metric === "first_departure" ? Math.min(...times) : Math.max(...times);
  return { state: "value", value: minute * 60, dates_total: total, ...holding };
}

function changeOf(old: StateValue, now: StateValue): Change {
  if (old.state === "value" && now.state === "value") {
    const typical = old.dates_holding !== undefined;
    const value = typical ? now.value - old.value : now.value / now.dates_total - old.value / old.dates_total;
    return { kind: "difference", value };
  }
  if (old.state === "value") return { kind: "service_ended" };
  return { kind: now.state === "value" ? "service_started" : "no_service_in_both" };
}

const testwil = every(330, 1350, 25);
const almost = every(360, 1200, 30);

const NO_NIGHT = {
  weekday: { old: false, new: false },
  saturday: { old: false, new: false },
  sunday: { old: false, new: false },
};
const FRIDAY_TRIP = 1195;
const MAIN_LINE = "999";

export const LONG_STOP = "Grosshalten, Unterried/Prüfpark (Testwil)";

const STOPS: Stop[] = [
  { number: 8500001, name: LONG_STOP, departures: pairs([30, 9], [10, 10], [5, 5]) },
  { number: 8500002, name: "Grosshalten, Alte Post", departures: pairs([12, 0], [6, 0], [4, 0]) },
  { number: 8500003, name: "Grosshalten, Kirche", departures: pairs([14, 8], [5, 9], [3, 3]) },
  { number: 8500004, name: "Grosshalten, Schule", name_old: "Grosshalten, Schulhaus", departures: pairs([10, 6], [4, 4], [3, 3]) },
  { number: 8500005, name: "Grosshalten, Mühle", departures: pairs([8, 5], [3, 3], [2, 2]) },
  { number: null, name: "Grosshalten, Werkhof", departures: pairs([7, 5], [2, 2], [1, 1]) },
  { number: 8500007, name: "Grosshalten, Bahnhof", departures: pairs([20, 40], [10, 10], [8, 8]) },
  { number: 8500008, name: "Grosshalten, Neue Post", departures: pairs([0, 30], [0, 12], [0, 8]) },
  { number: 8500009, name: "Grosshalten, Brunnen", departures: pairs([20, 20], [5, 5], [4, 4]) },
];

const FIVE_STOPS: Stop[] = ["Bahnhofstrasse", "Schaffhauserstrasse", "Post", "Kirche", "Linde"].map((name, position) => ({
  number: 8500020 + position,
  name: `Fünfhalten, ${name}`,
  departures: pairs([20, 15 - position], [10, 10], [5, 5]),
}));

function stopsAt(stops: Stop[], day: DayType, side: Side): string[] {
  return stops.flatMap((stop) => Array<string>(stop.departures[day][side === "old" ? 0 : 1]).fill(side === "old" ? (stop.name_old ?? stop.name) : stop.name));
}

function daysOf(stops: Stop[]): Days {
  const times = (day: DayType, side: Side) => stopsAt(stops, day, side).map((_, position) => 360 + ((position * 7) % 900));
  const pair = (day: DayType): [Times, Times] => [times(day, "old"), times(day, "new")];
  return days(pair("weekday"), pair("saturday"), pair("sunday"));
}

const PLANS: Plan[] = [
  {
    bfs: 9001,
    folder: "final",
    headline: "changed",
    days: days(
      [testwil, testwil.slice(1, -8)],
      [every(400, 1480, 60), every(400, 1480, 60)],
      [every(480, 1200, 60), "no_service"],
    ),
    lines: [line("999", "complete"), line("998", "complete"), line("N7", null, "Nachtbus Beispiel")],
    confirmation: "final",
    changes: [
      event("neu", "line_added", {}, { line_id: "linie-N7", day_type: "saturday", dates_affected: 1, dates_compared: 50 }),
      event("weg", "trip_removed", { old: 1330 }),
      event("spaeter", "trip_shifted", { old: 330, new: 355 }),
      event("nacht", "trip_added", { new: 1480 }, { day_type: "saturday", dates_affected: 50, dates_compared: 50 }),
      event("name", "stop_renamed", {}, { line_id: "linie-998", stop_name: "Testwil, Dorfplatz" }),
    ],
    destinations: [
      ...everyDay("Beispielstadt", 9900, "kept", pairs([40, 18], [20, 20], [12, 15])),
      ...everyDay("Musterberg", 9901, "lost", pairs([12, 0], [8, 0], [6, 0])),
      destination("Neuheim am Test", 9902, "weekday", "gained", [0, 5]),
      destination("Offenbach am Test", 9903, "saturday", "not_comparable", [4, 0], "final", "link_only_in_one_feed"),
      ...everyDay("Gleichwil", 9904, "kept", pairs([10, 10], [8, 8], [6, 6])),
      destination("Weiterfahrt", 9905, "weekday", "kept", [8, 14], "final", undefined, [0, 6]),
    ],
    unexplained: 1,
    numbers: { old: ["998", "999", "999"], new: ["N7", "999", "999"] },
    fromNight: { weekday: { old: true, new: false }, saturday: { old: false, new: false }, sunday: { old: false, new: false } },
  },
  {
    bfs: 9001,
    folder: "draft",
    headline: "not_comparable",
    days: days([testwil, testwil.slice(0, 20)], [every(400, 1480, 60), every(400, 1000, 60)], [every(480, 1200, 60), "no_service"]),
    lines: [line("999", "trips_may_be_missing"), line("998", "absent_unexplained")],
    confirmation: "not_confirmed",
    reason: "outside_draft_coverage",
    numbers: { old: ["998", "999", "999"], new: ["999"] },
  },
  {
    bfs: 9002,
    folder: "final",
    headline: "changed",
    days: days([almost, [...almost.slice(0, -1), 1215]], [almost, almost], [almost, almost]),
    lines: [line("999", "complete"), line("7", "complete")],
    confirmation: "final",
    changes: [event("spaeter", "trip_shifted", { old: 1200, new: 1215 })],
    unexplained: 1200,
    numbers: { old: ["999", "7"], new: ["999", "7"] },
  },
  {
    bfs: 9002,
    folder: "draft",
    headline: "not_comparable",
    days: days([almost, almost.slice(0, 12)], [almost, almost], [almost, almost]),
    lines: [line("999", "trips_may_be_missing"), line("7", "absent_unexplained")],
    confirmation: "not_confirmed",
    reason: "trips_may_be_missing",
    numbers: { old: ["999", "7"], new: ["999"] },
  },
  {
    bfs: 9003,
    folder: "final",
    headline: "unchanged",
    days: days([almost, almost], [almost, almost], ["no_service", "no_service"]),
    lines: [line("999", "complete"), line("7", "complete"), line("12", "complete")],
    confirmation: "final",
    numbers: { old: ["999", "7", "12"], new: ["999", "7", "12"] },
  },
  {
    bfs: 9004,
    folder: "final",
    headline: "not_comparable",
    days: days([almost, testwil], [almost, "unknown"], ["no_service", "unknown"]),
    lines: [line("999", "line_match_uncertain"), line("S99", "absent_unexplained", "Testbahn")],
    confirmation: "final",
    reason: "low_match_confidence",
    numbers: { old: ["999", "S99"], new: ["999"] },
  },
  {
    bfs: 9005,
    folder: "final",
    headline: "changed",
    days: days([testwil, testwil.slice(0, 30)], [almost, almost], [almost, almost]),
    lines: [line("999", "complete")],
    confirmation: "final",
    changes: [event("weg", "trip_removed", { old: 1330 })],
    list: false,
  },
  { bfs: 9006, folder: "final", headline: "no_stop", days: null, lines: [], confirmation: "final" },
  {
    bfs: 9007,
    folder: "open",
    headline: "not_comparable",
    days: days([testwil, testwil.slice(0, 20)], [almost, almost], [almost, "no_service"]),
    lines: [line("999", "trips_may_be_missing"), line("998", "absent_voluntary"), line("5", null), line("6", null)],
    confirmation: "not_confirmed",
    reason: "trips_may_be_missing",
    numbers: { old: ["998", "999"], new: ["999", "5"] },
    destinations: [
      destination("Musterberg", 9901, "weekday", "not_comparable", [30, 10], "not_confirmed", "trips_may_be_missing"),
      destination("Beispielstadt", 9900, "weekday", "not_comparable", [20, 25], "not_confirmed", "trips_may_be_missing"),
    ],
  },
  {
    bfs: 9008,
    folder: "open",
    headline: "not_comparable",
    days: days([testwil, testwil.slice(0, 20)], [almost, "unknown"], [almost, "no_service"]),
    lines: [line("999", "trips_may_be_missing")],
    confirmation: "not_confirmed",
    reason: "trips_may_be_missing",
    list: false,
    withoutTimes: true,
  },
  {
    bfs: 9009,
    folder: "final",
    headline: "changed",
    days: days([almost, every(360, 1260, 30)], [almost, almost], [almost, almost]),
    lines: [line("999", "line_match_uncertain"), line("S1", "line_match_uncertain", "Testbahn"), line("20", null), line("7", "line_match_uncertain")],
    confirmation: "final",
    unexplained: 40,
  },
  {
    bfs: 9010,
    folder: "final",
    headline: "changed",
    days: days([almost, almost], [almost, almost], [almost, almost]),
    lines: [line("999", "complete")],
    confirmation: "final",
    onFridays: { old: 48, new: 53 },
  },
  {
    bfs: 9011,
    folder: "final",
    headline: "changed",
    days: daysOf(STOPS),
    lines: [line("1", "complete"), line("2", "complete"), line("3", "complete")],
    confirmation: "final",
    unexplained: 3,
    numbers: { old: ["1", "2"], new: ["1", "2", "3"] },
    stops: STOPS,
  },
  {
    bfs: 9012,
    folder: "final",
    headline: "changed",
    days: daysOf(FIVE_STOPS),
    lines: [line("1", "complete")],
    confirmation: "final",
    unexplained: 3,
    numbers: { old: ["1"], new: ["1"] },
    stops: FIVE_STOPS,
  },
];

export const PLACES: IndexFile["municipalities"] = (
  [
    [9001, "Testwil", "TG", [{ name: "Alt-Testwil", bfs_nr: 9101, until: "2020-12-31", relation: "split_into" }]],
    [
      9002,
      "Gleichwil",
      "TG",
      [
        { name: "Alt-Testwil", bfs_nr: 9101, until: "2020-12-31", relation: "split_into" },
        { name: "Hinterprüfikon", bfs_nr: 9102, until: "2010-12-31", relation: "merged_into" },
      ],
    ],
    [9003, "Übungen", "ZH", []],
    [9004, "Offenberg", "BE", []],
    [9005, "Flächenau", "SG", []],
    [9006, "Haltlos", "GR", []],
    [9007, "Entwurfingen", "ZH", []],
    [9008, "Zeitlosen", "AG", []],
    [9009, "Rätselwil", "ZH", []],
    [9010, "Freitagen", "TG", []],
    [9011, "Grosshalten", "TG", []],
    [9012, "Fünfhalten", "TG", []],
  ] as [number, string, Canton, IndexFile["municipalities"][number]["former"]][]
).map(([bfs_nr, name, canton, former]) => ({ bfs_nr, name, canton, former }));

export interface Documents {
  file: MunicipalityFile;
  evidence: EvidenceFile;
  departures: DeparturesFile | null;
}

function documents(plan: Plan): Documents {
  const place = PLACES.find(({ bfs_nr }) => bfs_nr === plan.bfs);
  if (!place) throw new Error(`Unbekannte Gemeinde ${plan.bfs}`);
  const draft = plan.folder !== "final";
  const comparison_id = FOLDER[plan.folder];
  const timetables = {
    comparison_id,
    purpose: { final: "annual_change", draft: "backtest", open: "consultation" }[plan.folder],
    old: FEEDS.old,
    new: draft ? FEEDS.draft : FEEDS.final,
    ...(draft ? { new_draft_usage: USAGE } : {}),
  } as MunicipalityFile["timetables"];

  const POST = `${place.name}, Post`;
  const stopNames = (day: DayType, side: Side) => (plan.stops ? stopsAt(plan.stops, day, side) : []);
  const evidence: EvidenceFile["evidence"] = {};
  const rows: EvidenceFile["rows"] = [];
  const nameAt = (side: Side, position: number) => plan.numbers?.[side][position % plan.numbers[side].length] ?? MAIN_LINE;
  const cite = (key: string, side: Side, times: number[], day: DayType, dates = DATES[day], name = (_: number) => MAIN_LINE, stop = (_: number) => POST) => {
    const entry = (evidence[key] ??= { old: [], new: [] });
    for (const [position, minute] of times.entries()) {
      entry[side].push(rows.length);
      rows.push([side === "old" ? 0 : 1, `stop_times.txt:erfunden=${rows.length}`, name(position), stop(position), minute * 60, dates]);
    }
  };

  const by_name: NamedDepartures[] = [];
  const by_stop: StopDepartures[] = [];
  const metrics: Metric[] = [];
  const day_types = {} as DeparturesFile["day_types"];
  if (plan.days) {
    for (const day of DAY_TYPES) {
      const pair = plan.days[day];
      const listOf = (times: Times): DepartureList => ({ dates_total: DATES[day], departures: Array.isArray(times) ? times.map((minute): [number, number] => [minute * 60, DATES[day]]) : [] });
      const lists = { old: listOf(pair.old), new: listOf(pair.new) };
      const friday = day === "weekday" ? plan.onFridays : undefined;
      if (friday) {
        for (const side of ["old", "new"] as const) lists[side].departures = [...lists[side].departures, [FRIDAY_TRIP * 60, friday[side]] as [number, number]].sort((a, b) => a[0] - b[0]);
      }
      day_types[day] = { old: pair.old === "unknown" ? null : lists.old, new: pair.new === "unknown" ? null : lists.new };
      const totals = new Map<string, Record<Side, number>>();
      const count = (name: string, side: Side, dates: number) => {
        const total = totals.get(name) ?? { old: 0, new: 0 };
        total[side] += dates;
        totals.set(name, total);
      };
      for (const side of ["old", "new"] as const) {
        const times = pair[side];
        if (Array.isArray(times)) times.forEach((_, position) => count(nameAt(side, position), side, DATES[day]));
        if (friday) count(MAIN_LINE, side, friday[side]);
      }
      for (const [name, total] of totals) {
        by_name.push({
          operator: plan.lines.find((entry) => entry.name === name)?.operator ?? "Testbus",
          name,
          day_type: day,
          mode: "bus",
          old: { value: total.old, dates_total: DATES[day] },
          new: { value: total.new, dates_total: DATES[day] },
        });
      }
      const amount = (side: Side) => (Array.isArray(pair[side]) ? pair[side].length * DATES[day] : 0) + (friday?.[side] ?? 0);
      for (const stop of plan.stops ?? [{ number: 8500000, name: POST, departures: null }]) {
        const total = (side: Side) => ({ value: stop.departures ? stop.departures[day][side === "old" ? 0 : 1] * DATES[day] : amount(side), dates_total: DATES[day] });
        by_stop.push({ stop_number: stop.number, name: stop.name, ...("name_old" in stop && stop.name_old ? { name_old: stop.name_old } : {}), day_type: day, old: total("old"), new: total("new") });
      }
      const names: MetricName[] = plan.withoutTimes ? ["stop_departures"] : ["stop_departures", "first_departure", "last_departure"];
      for (const name of names) {
        const key = `${name}:${day}`;
        const old = valueOf(name, pair.old, DATES[day]);
        const now = valueOf(name, pair.new, DATES[day]);
        if (friday && name === "stop_departures") {
          for (const [side, value] of [["old", old], ["new", now]] as const) {
            if (value.state === "value") value.value += friday[side];
            cite(key, side, [FRIDAY_TRIP], day, friday[side]);
          }
        }
        for (const side of ["old", "new"] as const) {
          const times = pair[side];
          if (!Array.isArray(times)) continue;
          cite(key, side, name === "stop_departures" ? times : [name === "first_departure" ? Math.min(...times) : Math.max(...times)], day, DATES[day], name === "stop_departures" ? (position) => nameAt(side, position) : undefined, name === "stop_departures" ? (position) => stopNames(day, side)[position] ?? POST : undefined);
        }
        if (!evidence[key]) cite(key, "old", [720], day);
        metrics.push({
          metric: name,
          scope: "inside",
          day_type: day,
          old,
          new: now,
          comparable: !plan.reason,
          confirmation: plan.confirmation,
          incomplete_lines: plan.reason ? [plan.lines[0]?.line_id ?? ""] : [],
          evidence: key,
          ...(plan.reason ? { reason: plan.reason } : { change: changeOf(old, now) }),
        } as unknown as Metric);
      }
    }
  }
  for (const entry of plan.lines) if (entry.coverage) cite(entry.coverage.evidence, "old", [720], "weekday");
  for (const entry of plan.changes ?? []) {
    if (entry.old_time_s !== undefined || entry.new_time_s === undefined) cite(entry.evidence, "old", [(entry.old_time_s ?? 43200) / 60], entry.day_type);
    if (entry.new_time_s !== undefined) cite(entry.evidence, "new", [entry.new_time_s / 60], entry.day_type);
  }
  for (const entry of plan.destinations ?? []) {
    for (const side of ["old", "new"] as const) if (entry[side]?.trips) cite(entry.evidence, side, [720], entry.day_type);
  }
  if (plan.unexplained) cite("unexplained", "old", every(300, 300 + plan.unexplained - 1, 1), "weekday");

  const evidence_file = `data/${comparison_id}/evidence/${plan.bfs}.json`;
  const shared = { schema_version: "1", notice: NOTICE, data_version: VERSION, timetables };
  return {
    file: {
      ...shared,
      published_on: "2026-12-31",
      municipality: { bfs_nr: plan.bfs, name: place.name, canton: place.canton, status_date: "2026-01-01" },
      headline: plan.headline,
      lines: plan.lines,
      metrics,
      direct_destinations: plan.destinations ?? [],
      changes: plan.changes ?? [],
      unexplained: plan.unexplained ? { count: plan.unexplained, evidence: "unexplained" } : null,
      ...(plan.folder === "open" ? { comment_procedures: { regional: { status: "unchecked" }, long_distance: { status: "unchecked" } } } : {}),
      evidence_file,
      sources: SOURCES,
    } as MunicipalityFile,
    evidence: {
      ...shared,
      bfs_nr: plan.bfs,
      files: [
        { file_hash: HASH.old, name: "erfunden-2026.zip", url: "https://example.org/2026.zip" },
        { file_hash: timetables.new.file_hash, name: draft ? "erfunden-entwurf-2027.zip" : "erfunden-2027.zip", url: "https://example.org/2027.zip" },
      ],
      row_columns: ["file", "source_row_ref", "line", "stop", "time_s", "dates"],
      rows,
      evidence,
    } as EvidenceFile,
    departures:
      plan.days && plan.list !== false
        ? { comparison_id, bfs_nr: plan.bfs, file_hash: { old: HASH.old, new: timetables.new.file_hash }, day_types, by_name, by_stop, first_from_night: plan.fromNight ?? NO_NIGHT }
        : null,
  };
}

export function inventedFiles(): Map<string, unknown> {
  const files = new Map<string, unknown>();
  files.set("municipality-index.json", {
    schema_version: "1",
    notice: NOTICE,
    data_version: VERSION,
    status_date: "2026-01-01",
    municipalities: PLACES,
    sources: SOURCES,
  });
  for (const plan of PLANS) {
    const { file, evidence, departures } = documents(plan);
    const folder = FOLDER[plan.folder];
    files.set(`${folder}/${plan.bfs}.json`, file);
    files.set(`${folder}/evidence/${plan.bfs}.json`, evidence);
    if (departures) files.set(`${folder}/${plan.bfs}.departures.json`, departures);
  }
  return files;
}

export function write(folder: string, files: Map<string, unknown>): string {
  rmSync(folder, { recursive: true, force: true });
  for (const [name, content] of files) {
    const path = join(folder, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(content));
  }
  return folder;
}
