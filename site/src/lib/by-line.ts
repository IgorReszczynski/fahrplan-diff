import { ROUND_FROM, lineNumber, list, natural, shownDifference, shownPerDay } from "./format.ts";
import { DAY_NAME, DAY_TYPES, ON_DAY } from "./labels.ts";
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
  const rare = (side: Side) => round(shown[side]) || row[side].value / row[side].dates_total;
  return { dayType: row.day_type, old: rare("old"), new: rare("new") };
}

export function openDraft(file: MunicipalityFile): boolean {
  return file.metrics.some((row) => row.metric === "stop_departures" && row.confirmation === "not_confirmed");
}

export function notInData(file: MunicipalityFile): Set<string> {
  return new Set(file.lines.filter((line) => line.coverage?.status === "absent_unexplained").map((line) => line.name));
}

function served(rows: NamedDepartures[], side: Side): boolean {
  return rows.some((row) => row[side].value > 0);
}

function group<Key>(rows: NamedDepartures[], keyOf: (row: NamedDepartures) => Key): Map<Key, NamedDepartures[]> {
  const groups = new Map<Key, NamedDepartures[]>();
  for (const row of rows) groups.set(keyOf(row), [...(groups.get(keyOf(row)) ?? []), row]);
  return groups;
}

function joinOperators(rows: NamedDepartures[]): NamedDepartures[] {
  const operators = [...group(rows, ({ operator }) => operator).values()].filter((own) => served(own, "old") || served(own, "new"));
  const before = operators.find((own) => !served(own, "new"));
  const after = operators.find((own) => !served(own, "old"));
  if (operators.length !== 2 || !before?.[0] || !after?.[0]) return operators.flat();
  const operator = `${before[0].operator}, neu ${after[0].operator}`;
  return DAY_TYPES.flatMap((day) => {
    const old = before.find((row) => row.day_type === day);
    const now = after.find((row) => row.day_type === day);
    const row = old ?? now;
    return row ? [{ ...row, operator, old: (old ?? row).old, new: (now ?? row).new }] : [];
  });
}

export function namedLines(file: MunicipalityFile, departures: DeparturesFile): NamedLine[] {
  const lines = new Map<string, NamedLine>();
  const numbers = group(departures.by_name, ({ name, mode }) => JSON.stringify([name, mode]));
  for (const row of [...numbers.values()].flatMap(joinOperators)) {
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

function servedDaily(rows: NamedDepartures[], side: Side): boolean {
  return rows.some((row) => perDay(row)[side] >= DIFFERS_FROM);
}

export function goneAndNew(file: MunicipalityFile, departures: DeparturesFile): { gone: string[]; added: string[] } {
  const numbers = group(departures.by_name, ({ name }) => name);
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

function withAmount(name: string, departures: DeparturesFile, side: Side): string {
  const rows = departures.by_name.filter((row) => row.name === name);
  for (const day of DAY_TYPES) {
    const amount = rows.filter((row) => row.day_type === day).reduce((sum, row) => sum + perDay(row)[side], 0);
    if (amount < DIFFERS_FROM) continue;
    return `Linie\u00a0${name} (${lineNumber(amount)} ${day === "weekday" ? `pro Tag, ${DAY_NAME[day]}` : ON_DAY[day]})`;
  }
  throw new Error(`Linie ${name} hat an keinem Tag eine Abfahrt`);
}

export function numbersSentence(file: MunicipalityFile, departures: DeparturesFile): string {
  const { gone, added } = goneAndNew(file, departures);
  const amounts = (names: string[], side: Side) => list(names.map((name) => withAmount(name, departures, side)));
  const sentences = [
    ...(gone.length > 0 ? [`${goneText(file)}: ${amounts(gone, "old")}.`] : []),
    ...(added.length > 0 && !openDraft(file) ? [`${addedText(file)}: ${amounts(added, "new")}.`] : []),
  ];
  return sentences.join(" ");
}
