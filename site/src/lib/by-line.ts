import { ROUND_FROM, list, natural, shownDifference, shownPerDay } from "./format.ts";
import { DAY_TYPES } from "./labels.ts";
import { departuresOf } from "./statement.ts";
import type { DayType, DeparturesFile, MunicipalityFile, NamedDepartures, Side } from "./types.ts";

export const DIFFERS_FROM = 1;

export interface LineDay {
  dayType: DayType;
  old: number | null;
  new: number | null;
}

export interface NamedLine {
  name: string;
  operator: string;
  days: LineDay[];
  largest: number;
}

function known(file: MunicipalityFile, day: DayType, side: Side): boolean {
  return departuresOf(file).some((row) => row.day_type === day && row[side].state !== "unknown");
}

function perDay(row: NamedDepartures): { dayType: DayType; old: number; new: number } {
  const shown = shownPerDay({ state: "value", ...row.old }, { state: "value", ...row.new });
  const only = row.old.value === 0 || row.new.value === 0;
  const round = (value: number | null) => (only && (value ?? 0) >= ROUND_FROM ? Math.round(value ?? 0) : (value ?? 0));
  return { dayType: row.day_type, old: round(shown.old), new: round(shown.new) };
}

export function openDraft(file: MunicipalityFile): boolean {
  return file.metrics.some((row) => row.metric === "stop_departures" && row.confirmation === "not_confirmed");
}

export function notInData(file: MunicipalityFile): Set<string> {
  return new Set(file.lines.filter((line) => line.coverage?.status === "absent_unexplained").map((line) => line.name));
}

export function namedLines(file: MunicipalityFile, departures: DeparturesFile): NamedLine[] {
  const lines = new Map<string, NamedLine>();
  for (const row of departures.by_name) {
    if (row.old.value === 0 && row.new.value === 0) continue;
    const key = JSON.stringify([row.operator, row.name, row.mode]);
    const line = lines.get(key) ?? { name: row.name, operator: row.operator, days: [], largest: 0 };
    const day = perDay(row);
    const sides = { old: known(file, row.day_type, "old"), new: known(file, row.day_type, "new") };
    line.days.push({ dayType: day.dayType, old: sides.old ? day.old : null, new: sides.new ? day.new : null });
    if (sides.old && sides.new) line.largest = Math.max(line.largest, Math.abs(shownDifference(day.old, day.new)));
    lines.set(key, line);
  }
  for (const line of lines.values()) line.days.sort((a, b) => DAY_TYPES.indexOf(a.dayType) - DAY_TYPES.indexOf(b.dayType));
  return [...lines.values()].sort((a, b) => natural(a.name, b.name) || natural(a.operator, b.operator));
}

export function splitByDifference(lines: NamedLine[]): { differing: NamedLine[]; others: NamedLine[] } {
  return {
    differing: lines.filter((line) => line.largest >= DIFFERS_FROM).sort((a, b) => b.largest - a.largest || natural(a.name, b.name)),
    others: lines.filter((line) => line.largest < DIFFERS_FROM),
  };
}

function served(rows: NamedDepartures[], side: Side): boolean {
  return rows.some((row) => row[side].value > 0);
}

function servedDaily(rows: NamedDepartures[], side: Side): boolean {
  return rows.some((row) => perDay(row)[side] >= DIFFERS_FROM);
}

export function goneAndNew(file: MunicipalityFile, departures: DeparturesFile): { gone: string[]; added: string[] } {
  const numbers = new Map<string, NamedDepartures[]>();
  for (const row of departures.by_name) numbers.set(row.name, [...(numbers.get(row.name) ?? []), row]);
  const missing = openDraft(file) ? new Set<string>() : notInData(file);
  const without = (from: Side, to: Side) => {
    if (!DAY_TYPES.every((day) => known(file, day, to))) return [];
    return [...numbers]
      .filter(([name, rows]) => !missing.has(name) && servedDaily(rows, from) && !served(rows, to))
      .map(([name]) => name)
      .sort(natural);
  };
  return { gone: without("old", "new"), added: without("new", "old") };
}

export function goneText(file: MunicipalityFile): string {
  return `${openDraft(file) ? "Im Entwurf nicht" : "Nicht mehr"} in ${file.municipality.name}`;
}

export function addedText(file: MunicipalityFile): string {
  return `Neu in ${file.municipality.name}`;
}

export function numbersSentence(file: MunicipalityFile, departures: DeparturesFile): string {
  const { gone, added } = goneAndNew(file, departures);
  const sentences = [
    ...(gone.length > 0 ? [`${goneText(file)}: ${list(gone)}.`] : []),
    ...(added.length > 0 && !openDraft(file) ? [`${addedText(file)}: ${list(added)}.`] : []),
  ];
  return sentences.join(" ");
}
