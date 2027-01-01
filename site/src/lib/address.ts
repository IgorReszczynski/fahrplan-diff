import { CANTON, DAY_TYPES } from "./labels.ts";
import type { Canton, DayType } from "./types.ts";

export type Show = "all" | "gone" | "new";

export interface Filters {
  dayType: DayType;
  from: number;
  to: number;
  stop: string | null;
  mode: string | null;
  line: string | null;
  show: Show;
}

export type Level = { kind: "country" } | { kind: "canton"; code: Canton } | { kind: "municipality"; number: number; direct: boolean; stop: string | null };

export interface Address {
  level: Level;
  filters: Filters;
  wrong: string[];
}

export const COUNTRY: Level = { kind: "country" };
export const NO_FILTERS: Filters = { dayType: "weekday", from: 0, to: 24, stop: null, mode: null, line: null, show: "all" };

const DAY_WORD: Record<DayType, string> = { weekday: "montag-bis-freitag", saturday: "samstag", sunday: "sonntag" };
const SHOW_WORD: Record<Show, string> = { all: "alle", gone: "weg", new: "neu" };
const YES = "ja";

function hour(text: string, least: number, most: number): number | null {
  const value = /^\d{1,2}$/.test(text) ? Number(text) : Number.NaN;
  return value >= least && value <= most ? value : null;
}

function isCanton(text: string): text is Canton {
  return Object.hasOwn(CANTON, text);
}

export function isAddress(hash: string): boolean {
  return /^#((\d+|[A-Z]{2})(&|$)|[a-z]+=)/.test(hash) || hash.length < 2;
}

export function sameLevel(a: Level, b: Level): boolean {
  return writeAddress(a, NO_FILTERS) === writeAddress(b, NO_FILTERS);
}

export function readAddress(hash: string): Address {
  const [first = "", ...others] = hash.replace(/^#/, "").split("&");
  const number = /^\d+$/.test(first) ? Number(first) : null;
  const code = /^[A-Z]{2}$/.test(first) ? first : null;
  const filters: Filters = { ...NO_FILTERS };
  const wrong: string[] = [];
  const onlyDirect: string[] = [];
  let direct = false;
  let stop: string | null = null;
  for (const [name, value] of new URLSearchParams((number === null && code === null ? [first, ...others] : others).join("&"))) {
    const dayType = DAY_TYPES.find((one) => DAY_WORD[one] === value);
    const show = (["gone", "new"] as const).find((one) => SHOW_WORD[one] === value);
    if (name === "tag" && dayType) {
      filters.dayType = dayType;
      continue;
    }
    if (name === "halt" && value && number !== null) {
      stop = value;
      continue;
    }
    if (name === "direkt" && value === YES) direct = true;
    else if (name === "von" && hour(value, 0, 23) !== null) filters.from = Number(value);
    else if (name === "bis" && hour(value, 1, 24) !== null) filters.to = Number(value);
    else if (name === "ab" && value) filters.stop = value;
    else if (name === "mit" && value) filters.mode = value;
    else if (name === "linie" && value) filters.line = value;
    else if (name === "nur" && show) filters.show = show;
    else {
      wrong.push(`${name}=${value}`);
      continue;
    }
    onlyDirect.push(`${name}=${value}`);
  }
  if (number !== null) {
    const connections = direct || onlyDirect.length > 0;
    return { level: { kind: "municipality", number, direct: connections, stop: connections ? null : stop }, filters, wrong: connections && stop !== null ? [...wrong, `halt=${stop}`] : wrong };
  }
  const level: Level = code !== null && isCanton(code) ? { kind: "canton", code } : COUNTRY;
  const unknown = code !== null && level === COUNTRY ? [code] : [];
  return { level, filters: { ...NO_FILTERS, dayType: filters.dayType }, wrong: [...unknown, ...wrong, ...onlyDirect] };
}

export function writeAddress(level: Level, filters: Filters): string {
  const parts = new URLSearchParams();
  if (filters.dayType !== NO_FILTERS.dayType) parts.set("tag", DAY_WORD[filters.dayType]);
  if (level.kind === "municipality" && level.stop !== null) parts.set("halt", level.stop);
  if (level.kind === "municipality" && level.direct) {
    parts.set("direkt", YES);
    if (filters.from !== NO_FILTERS.from) parts.set("von", String(filters.from));
    if (filters.to !== NO_FILTERS.to) parts.set("bis", String(filters.to));
    if (filters.stop !== null) parts.set("ab", filters.stop);
    if (filters.mode !== null) parts.set("mit", filters.mode);
    if (filters.line !== null) parts.set("linie", filters.line);
    if (filters.show !== "all") parts.set("nur", SHOW_WORD[filters.show]);
  }
  const region = level.kind === "country" ? [] : [level.kind === "canton" ? level.code : String(level.number)];
  const text = [...region, ...(parts.size > 0 ? [parts.toString()] : [])].join("&");
  return text === "" ? "" : `#${text}`;
}
