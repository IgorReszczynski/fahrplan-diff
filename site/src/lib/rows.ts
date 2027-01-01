import { ROUND_FROM, natural, shownDifference, shownPerDay } from "./format.ts";
import type { DayType, Side, Total } from "./types.ts";

export const DIFFERS_FROM = 1;
export const ROWS_SHOWN = 5;

export interface RowDay {
  dayType: DayType;
  old: number | null;
  new: number | null;
  comparable: boolean;
  evidence: string[];
}

export interface ListRow {
  name: string;
  label: string;
  notes: string[];
  state: string | null;
  days: RowDay[];
  nothing: Record<Side, string>;
  line?: string;
  stop?: Record<Side, string>;
}

export interface Split {
  fewer: ListRow[];
  more: ListRow[];
  others: ListRow[];
}

export function shownPair(old: Total, now: Total): Record<Side, number> {
  const shown = shownPerDay({ state: "value", ...old }, { state: "value", ...now });
  const only = old.value === 0 || now.value === 0;
  const round = (value: number | null) => (only && (value ?? 0) >= ROUND_FROM ? Math.round(value ?? 0) : (value ?? 0));
  return {
    old: round(shown.old) || old.value / old.dates_total,
    new: round(shown.new) || now.value / now.dates_total,
  };
}

export function changeOn(day: RowDay): number | null {
  return day.old === null || day.new === null || !day.comparable ? null : shownDifference(day.old, day.new);
}

function differs(day: RowDay): boolean {
  return Math.abs(changeOn(day) ?? 0) >= DIFFERS_FROM;
}

function home(row: ListRow): RowDay | undefined {
  return row.days.find(differs);
}

export function leadDay(row: ListRow): RowDay {
  const day = home(row) ?? row.days.find((one) => one.old !== 0 || one.new !== 0) ?? row.days[0];
  if (!day) throw new Error(`${row.name}: ohne Tagesart`);
  return day;
}

export function turnsRound(row: ListRow): boolean {
  const direction = Math.sign(changeOn(leadDay(row)) ?? 0);
  return row.days.some((day) => differs(day) && Math.sign(changeOn(day) ?? 0) === -direction);
}

export function splitRows(rows: ListRow[]): Split {
  const change = (row: ListRow) => {
    const day = home(row);
    return day ? (changeOn(day) ?? 0) : 0;
  };
  const largestFirst = (a: ListRow, b: ListRow) => Math.abs(change(b)) - Math.abs(change(a)) || natural(a.name, b.name);
  return {
    fewer: rows.filter((row) => change(row) < 0).sort(largestFirst),
    more: rows.filter((row) => change(row) > 0).sort(largestFirst),
    others: rows.filter((row) => change(row) === 0),
  };
}
