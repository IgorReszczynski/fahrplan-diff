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

export type Compared = { level: "canton"; id: Canton } | { level: "municipality"; id: number };
export type Window = "list" | "filter";

export interface State {
  level: Level;
  filters: Filters;
  others: Compared[] | null;
  window: Window | null;
}

export interface Address extends State {
  wrong: string[];
}

export const COUNTRY: Level = { kind: "country" };
export const NO_FILTERS: Filters = { dayType: "weekday", from: 0, to: 24, stop: null, mode: null, line: null, show: "all" };

const DAY_WORD: Record<DayType, string> = { weekday: "montag-bis-freitag", saturday: "samstag", sunday: "sonntag" };
const SHOW_WORD: Record<Show, string> = { all: "alle", gone: "weg", new: "neu" };
const WINDOW_WORD: Record<Window, string> = { list: "liste", filter: "filter" };
const YES = "ja";
const NAMES = ["tag", "halt", "mit", "offen", "direkt", "von", "bis", "verkehrsmittel", "linie", "nur", "haltestelle"];

function hour(text: string, least: number, most: number): number | null {
  const value = /^\d{1,2}$/.test(text) ? Number(text) : Number.NaN;
  return value >= least && value <= most ? value : null;
}

function isCanton(text: string): text is Canton {
  return Object.hasOwn(CANTON, text);
}

function readCompared(value: string): Compared[] | null {
  if (value === "") return [];
  const found = value.split(",").map((one): Compared | null => (/^\d+$/.test(one) ? { level: "municipality", id: Number(one) } : isCanton(one) ? { level: "canton", id: one } : null));
  const known = found.filter((one) => one !== null);
  return known.length === found.length && new Set(known.map(({ id }) => id)).size === found.length ? known : null;
}

export function namesOf(wrong: string[]): string[] {
  return [...new Set(wrong.map((part) => NAMES.find((name) => part.startsWith(`${name}=`)) ?? "unbekannte Angabe"))];
}

export function isAddress(hash: string): boolean {
  return /^#((\d+|[A-Z]{2})(&|$)|[a-z]+=)/.test(hash) || hash.length < 2;
}

export function sameLevel(a: Level, b: Level): boolean {
  const bare = { filters: NO_FILTERS, others: null, window: null };
  return writeAddress({ ...bare, level: a }) === writeAddress({ ...bare, level: b });
}

export function readAddress(hash: string): Address {
  const [first = "", ...rest] = hash.replace(/^#/, "").split("&");
  const number = /^\d+$/.test(first) ? Number(first) : null;
  const code = /^[A-Z]{2}$/.test(first) ? first : null;
  const filters: Filters = { ...NO_FILTERS };
  const wrong: string[] = [];
  const onlyDirect: string[] = [];
  let direct = false;
  let stop: string | null = null;
  let others: Compared[] | null = null;
  let window: Window | null = null;
  for (const [name, value] of new URLSearchParams((number === null && code === null ? [first, ...rest] : rest).join("&"))) {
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
    const compared = name === "mit" ? readCompared(value) : null;
    if (compared) {
      others = compared;
      continue;
    }
    const opened = (["list", "filter"] as const).find((one) => name === "offen" && WINDOW_WORD[one] === value);
    if (opened) {
      window = opened;
      continue;
    }
    if (name === "direkt" && value === YES) direct = true;
    else if (name === "von" && hour(value, 0, 23) !== null) filters.from = Number(value);
    else if (name === "bis" && hour(value, 1, 24) !== null) filters.to = Number(value);
    else if (name === "verkehrsmittel" && value) filters.mode = value;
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
    return { level: { kind: "municipality", number, direct: connections, stop: connections ? null : stop }, filters, others, window: others || (window === "filter" && !connections) ? null : window, wrong: connections && stop !== null ? [...wrong, `halt=${stop}`] : wrong };
  }
  const level: Level = code !== null && isCanton(code) ? { kind: "canton", code } : COUNTRY;
  const unknown = code !== null && level === COUNTRY ? [code] : [];
  return { level, filters: { ...NO_FILTERS, dayType: filters.dayType }, others, window: others || window === "filter" ? null : window, wrong: [...unknown, ...wrong, ...onlyDirect] };
}

export function writeAddress({ level, filters, others, window }: State): string {
  const parts = new URLSearchParams();
  if (filters.dayType !== NO_FILTERS.dayType) parts.set("tag", DAY_WORD[filters.dayType]);
  if (level.kind === "municipality" && level.stop !== null) parts.set("halt", level.stop);
  if (level.kind === "municipality" && level.direct) {
    parts.set("direkt", YES);
    if (filters.from !== NO_FILTERS.from) parts.set("von", String(filters.from));
    if (filters.to !== NO_FILTERS.to) parts.set("bis", String(filters.to));
    if (filters.mode !== null) parts.set("verkehrsmittel", filters.mode);
    if (filters.line !== null) parts.set("linie", filters.line);
    if (filters.show !== "all") parts.set("nur", SHOW_WORD[filters.show]);
  }
  if (others) parts.set("mit", others.map(({ id }) => id).join(","));
  if (window) parts.set("offen", WINDOW_WORD[window]);
  const region = level.kind === "country" ? [] : [level.kind === "canton" ? level.code : String(level.number)];
  const text = [...region, ...(parts.size > 0 ? [parts.toString().replaceAll("%2C", ",")] : [])].join("&");
  return text === "" ? "" : `#${text}`;
}
