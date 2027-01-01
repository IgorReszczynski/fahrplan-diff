import type { Side, StateValue } from "./types.ts";

export const ROUND_FROM = 100;
const AFTER_MIDNIGHT = 1440;
const MONTHS = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];

export function number(value: number): string {
  const [whole = "", decimal] = String(Math.round(value * 10) / 10).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+$)/g, "’");
  return decimal === undefined ? grouped : `${grouped}.${decimal}`;
}

export function lineNumber(value: number): string {
  return value > 0 && value < 0.05 ? "unter 0.1" : number(value);
}

function perDay(side: StateValue): number | null {
  return side.state === "value" ? side.value / side.dates_total : null;
}

export function shownPerDay(old: StateValue, now: StateValue): Record<Side, number | null> {
  const values = { old: perDay(old), new: perDay(now) };
  const whole = values.old !== null && values.new !== null && Math.min(values.old, values.new) >= ROUND_FROM;
  const round = (value: number | null) => (value === null ? null : whole ? Math.round(value) : Math.round(value * 10) / 10);
  return { old: round(values.old), new: round(values.new) };
}

export function shownDifference(old: number, now: number): number {
  return Math.round((now - old) * 10) / 10;
}

export function minuteOf(seconds: number): number {
  return Math.floor(seconds / 60);
}

function hourMinute(minutes: number): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return `${two(Math.floor(minutes / 60) % 24)}.${two(minutes % 60)}`;
}

export function clock(seconds: number): { time: string; note: string | null } {
  const minutes = minuteOf(seconds);
  return { time: `${hourMinute(minutes)} Uhr`, note: minutes >= AFTER_MIDNIGHT ? "(nach Mitternacht)" : null };
}

export function clockText(seconds: number): string {
  const { time, note } = clock(seconds);
  return note ? `${time} ${note}` : time;
}

export function date(iso: string): string {
  const [year, month, day] = iso.split("-").map(Number);
  const name = MONTHS[(month ?? 0) - 1];
  if (!year || !day || !name) throw new Error(`Kein Datum: ${iso}`);
  return `${day}. ${name} ${year}`;
}

export function minutesText(minutes: number): string {
  return `${number(minutes)} ${minutes === 1 ? "Minute" : "Minuten"}`;
}

export function clockDifference(old: number, now: number): string {
  const minutes = minuteOf(now) - minuteOf(old);
  if (minutes === 0) return "gleich";
  return `${minutesText(Math.abs(minutes))} ${minutes > 0 ? "später" : "früher"}`;
}

export function countDifference(old: number, now: number): string {
  const difference = shownDifference(old, now);
  if (difference === 0) return "gleich";
  return `${number(Math.abs(difference))} ${difference > 0 ? "mehr" : "weniger"}`;
}

export function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function list(items: string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} und ${items.at(-1)}`;
}

const NATURAL = new Intl.Collator("de-CH", { numeric: true });

export function natural(a: string, b: string): number {
  return NATURAL.compare(a, b);
}

export function fileSize(bytes: number): string {
  return bytes >= 1e6 ? `${number(bytes / 1e6)}\u00a0MB` : `${number(Math.ceil(bytes / 1e3))}\u00a0kB`;
}
