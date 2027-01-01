import { clock, clockDifference, clockText, countDifference, minuteOf, minutesText, number, shownPerDay } from "./format.ts";
import { DAY_NAME, reasonText } from "./labels.ts";
import type { DayType, DeparturesFile, Metric, MetricName, MunicipalityFile, Side, StateValue } from "./types.ts";

export const NO_SERVICE = "kein Angebot";
export const UNKNOWN = "unbekannt";
export const NOT_CONFIRMED = "nicht bestätigt";
export const NOT_COMPARABLE = "nicht vergleichbar";
export const FROM_NIGHT = "(Fahrt aus der Nacht davor)";

const TOTALS: ReadonlySet<MetricName> = new Set(["stop_departures", "direct_journeys"]);
const DURATIONS: ReadonlySet<MetricName> = new Set(["mean_wait", "interval"]);

export interface Cell {
  text: string;
  notes: string[];
  isNumber: boolean;
  label: string;
}

export interface NumberRow {
  name: string;
  evidence: string;
  old: Cell;
  new: Cell;
  difference: string;
}

function metricName(file: MunicipalityFile, row: Metric): string {
  const place = row.place ? `${row.direction === "from_place" ? "von" : "nach"} ${row.place.name}` : "";
  const line = file.lines.find((entry) => entry.line_id === row.line_id)?.name ?? "";
  const names: Record<MetricName, string> = {
    stop_departures: "Abfahrten pro Tag",
    first_departure: "Erste Abfahrt",
    last_departure: "Letzte Abfahrt",
    direct_journeys: `Direkte Fahrten pro Tag ${place}`,
    first_direct: `Erste direkte Fahrt ${place}`,
    last_direct: `Letzte direkte Fahrt ${place}`,
    mean_wait: `Mittlere Wartezeit ${place}${row.band ? `, ${clock(row.band.start_s).time} bis ${clock(row.band.end_s).time}` : ""}`,
    operating_start: `Betriebsbeginn Linie ${line}`,
    operating_end: `Betriebsende Linie ${line}`,
    interval: `Takt Linie ${line}`,
  };
  return names[row.metric];
}

function valueText(row: Metric, side: Side): { text: string; note: string | null } {
  const value = row[side];
  if (value.state === "no_service") return { text: NO_SERVICE, note: null };
  if (value.state === "unknown") return { text: UNKNOWN, note: null };
  if (TOTALS.has(row.metric)) return { text: number(shownPerDay(row.old, row.new)[side] ?? 0), note: null };
  if (DURATIONS.has(row.metric)) return { text: minutesText(minuteOf(value.value)), note: null };
  const { time, note } = clock(value.value);
  return { text: time, note };
}

function holding(value: StateValue): string | null {
  if (value.state !== "value" || value.dates_holding === undefined || value.dates_holding === value.dates_total) return null;
  return `an ${value.dates_holding} von ${value.dates_total} Tagen`;
}

function differenceText(row: Metric): string {
  if (row.confirmation === "not_confirmed") return NOT_CONFIRMED;
  if (!row.comparable) return NOT_COMPARABLE;
  if (row.old.state === "value" && row.new.state === "value") {
    if (TOTALS.has(row.metric)) {
      const shown = shownPerDay(row.old, row.new);
      return countDifference(shown.old ?? 0, shown.new ?? 0);
    }
    if (DURATIONS.has(row.metric)) {
      const minutes = minuteOf(row.new.value) - minuteOf(row.old.value);
      return minutes === 0 ? "gleich" : `${minutesText(Math.abs(minutes))} ${minutes > 0 ? "länger" : "kürzer"}`;
    }
    return clockDifference(row.old.value, row.new.value);
  }
  if (row.new.state === "no_service" && row.old.state === "value") return "kein Angebot mehr";
  if (row.old.state === "no_service" && row.new.state === "value") return "neues Angebot";
  return "gleich";
}

export function sourceLabel(name: string, value: string, year: number, dayType: DayType): string {
  return `${name} ${value}, ${year}, ${DAY_NAME[dayType]}, Quelle zeigen`;
}

export function fromNight(departures: DeparturesFile | null, dayType: DayType, side: Side): string | null {
  return departures?.first_from_night[dayType][side] ? FROM_NIGHT : null;
}

export function numberRow(file: MunicipalityFile, row: Metric, departures: DeparturesFile | null): NumberRow {
  const name = metricName(file, row);
  const cell = (side: Side): Cell => {
    const { text, note } = valueText(row, side);
    const night = row.metric === "first_departure" && row[side].state === "value" ? fromNight(departures, row.day_type, side) : null;
    const notes = [note, night, holding(row[side])].filter((part) => part !== null);
    return {
      text,
      notes,
      isNumber: row[side].state === "value",
      label: sourceLabel(name, text, file.timetables[side].timetable_year, row.day_type),
    };
  };
  return { name, evidence: row.evidence, old: cell("old"), new: cell("new"), difference: differenceText(row) };
}

export function sharedReason(file: MunicipalityFile, rows: Metric[]): string | null {
  const [first] = rows;
  if (!first?.reason || rows.some((row) => row.reason !== first.reason)) return null;
  return reasonText(first.reason, file.timetables.new.kind === "draft");
}

export function drawnReasons(file: MunicipalityFile): string[] {
  const totals = file.metrics.filter((row) => row.metric === "stop_departures");
  const shared = sharedReason(file, totals);
  if (shared) return [shared];
  return totals.flatMap((row) => (row.reason ? [`${DAY_NAME[row.day_type]}: ${reasonText(row.reason, file.timetables.new.kind === "draft")}`] : []));
}

export function spoken(file: MunicipalityFile, dayType: DayType, departures: DeparturesFile | null): string {
  const find = (name: MetricName) => file.metrics.find((row) => row.metric === name && row.day_type === dayType);
  const total = find("stop_departures");
  if (!total) throw new Error(`${file.municipality.name}: stop_departures fehlt für ${dayType}`);
  const shown = shownPerDay(total.old, total.new);
  const part = (side: Side): string => {
    const { timetable_year: year, kind } = file.timetables[side];
    const open = side === "new" && total.confirmation === "not_confirmed" ? `, ${NOT_CONFIRMED}` : "";
    const head = `${kind === "draft" ? "Entwurf" : "Fahrplan"} ${year}${open}`;
    const value = total[side];
    if (value.state !== "value") return `${head}: ${value.state === "unknown" ? UNKNOWN : NO_SERVICE}.`;
    const time = (name: MetricName) => {
      const known = find(name)?.[side];
      return known?.state === "value" ? clockText(known.value) : UNKNOWN;
    };
    const first = time("first_departure");
    const last = time("last_departure");
    const at = (text: string) => (text === UNKNOWN ? text : `um ${text}`);
    const night = first === UNKNOWN ? null : fromNight(departures, dayType, side);
    return `${head}: ${number(shown[side] ?? 0)} Abfahrten pro Tag, erste ${at(first)}${night ? ` ${night}` : ""}, letzte ${at(last)}.`;
  };
  return `${DAY_NAME[dayType]} in ${file.municipality.name}. ${part("old")} ${part("new")}`;
}
