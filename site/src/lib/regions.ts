import { number } from "./format.ts";
import { CANTON } from "./labels.ts";
import type { MapFile, MapStops, StopColumns } from "./map-types.ts";
import { changesOn, isMark, leftOutAt, type Changes, type LeftOut } from "./marks.ts";
import { search, searchIndex, type SearchIndex } from "./search.ts";
import type { Canton, DayType, Side } from "./types.ts";
import { SWINGS, swings, tenths, yearlyMeans, type Totals } from "./yearly.ts";

export type Level = "country" | "canton" | "municipality" | "stop";

export interface Region {
  level: Level;
  id: string | number | null;
}

export type Belongs = (index: number) => boolean;
export type Kind = "fewer" | "same" | "more" | "open";

export interface Summary {
  old: number;
  new: number;
  yearly: Totals;
  counted: number;
  kinds: Record<Kind, number>;
  uneven: number;
  missing: number;
  silent: number;
  not_compared: number;
  on_demand: number;
  moved: number;
  partly: number;
}

export interface StopNumbers {
  old: number;
  new: number;
  change: number;
  moved: number;
  state: "sure" | "uneven" | "missing" | "silent" | LeftOut;
}

export interface Difference {
  direction: "fewer" | "same" | "more";
  value: string;
  word: string;
}

export const COUNTRY: Region = { level: "country", id: null };
export const KINDS: Kind[] = ["fewer", "same", "more", "open"];
export const KIND_NAME: Record<Kind, string> = { fewer: "weniger", same: "gleich", more: "mehr", open: "nicht eingestuft" };
export const PERCENT_FROM = 100;
export const MOST_REGIONS = 3;
export const LISTED = 3;
const SMALLEST_SHOWN = 0.05;

export function sameRegion(a: Region, b: Region): boolean {
  return a.level === b.level && a.id === b.id;
}

function place(map: MapFile, id: Region["id"]): MapFile["municipalities"][number] {
  const found = map.municipalities.find(({ bfs_nr }) => bfs_nr === id);
  if (!found) throw new Error(`Die Gemeinde ${id} gibt es nicht`);
  return found;
}

function canton(map: MapFile, id: Region["id"]): Canton {
  const found = map.cantons.find(({ code }) => code === id);
  if (!found) throw new Error(`Den Kanton ${id} gibt es nicht`);
  return found.code;
}

export function stopIndex(stops: StopColumns, id: Region["id"]): number {
  if (typeof id !== "number" || stops.x[id] === undefined) throw new Error(`Die Haltestelle ${id} gibt es nicht`);
  return id;
}

export function regionName(map: MapFile, { level, id }: Region): string {
  if (level === "country") return "Schweiz";
  if (level === "canton") return `Kanton ${CANTON[canton(map, id)]}`;
  if (level === "municipality") return place(map, id).name;
  throw new Error("Der Name einer Haltestelle steht in search.json");
}

export function membersOf(map: MapFile, stops: StopColumns, { level, id }: Region): Belongs {
  if (level === "country") return () => true;
  if (level === "stop") {
    const own = stopIndex(stops, id);
    return (index) => index === own;
  }
  if (level === "municipality") {
    const own = place(map, id).bfs_nr;
    return (index) => stops.bfs[index] === own;
  }
  const code = canton(map, id);
  const own = new Set(map.municipalities.filter((one) => one.canton === code).map(({ bfs_nr }) => bfs_nr));
  return (index) => own.has(stops.bfs[index]!);
}

export function summarise(stops: MapStops, { change }: Changes, dayType: DayType, belongs: Belongs): Summary {
  const sum: Summary = { old: 0, new: 0, yearly: { old: 0, new: 0 }, counted: 0, kinds: { fewer: 0, same: 0, more: 0, open: 0 }, uneven: 0, missing: 0, silent: 0, not_compared: 0, on_demand: 0, moved: 0, partly: 0 };
  const means = yearlyMeans(stops, dayType);
  stops.x.forEach((_, index) => {
    if (!belongs(index)) return;
    const [old, now, own] = [stops.old[dayType][index]!, stops.new[dayType][index]!, change[index]!];
    sum.moved += stops.moved[dayType][index]!;
    if (stops.incomplete[index] === 1) {
      sum.missing += 1;
      sum.kinds.open += 1;
      return;
    }
    if (stops.uneven[dayType][index] === 1) {
      sum.uneven += 1;
      sum.kinds.open += 1;
    } else if (old === 0 && now === 0) {
      sum[leftOutAt(stops, dayType, index) ?? "silent"] += 1;
      return;
    } else sum.kinds[isMark(own) ? (own < 0 ? "fewer" : "more") : "same"] += 1;
    sum.partly += stops.partly[dayType][index]!;
    sum.counted += 1;
    sum.old += old;
    sum.new += now;
    const overYear = means.get(index) ?? { old, new: now };
    sum.yearly.old += overYear.old;
    sum.yearly.new += overYear.new;
  });
  sum.yearly = { old: tenths(sum.yearly.old), new: tenths(sum.yearly.new) };
  return sum;
}

export function stopNumbers(stops: StopColumns, { change }: Changes, dayType: DayType, index: number): StopNumbers {
  const [old, now] = [stops.old[dayType][index]!, stops.new[dayType][index]!];
  const state = stops.incomplete[index] === 1 ? "missing" : stops.uneven[dayType][index] === 1 ? "uneven" : old + now > 0 ? "sure" : (leftOutAt(stops, dayType, index) ?? "silent");
  return { old, new: now, change: change[index]!, moved: stops.moved[dayType][index]!, state };
}

export function largest({ order, change }: Changes, belongs: Belongs): { fewer: number[]; more: number[] } {
  const found: { fewer: number[]; more: number[] } = { fewer: [], more: [] };
  for (const index of order) {
    const list = change[index]! < 0 ? found.fewer : found.more;
    if (list.length < LISTED && belongs(index)) list.push(index);
    if (found.fewer.length === LISTED && found.more.length === LISTED) break;
  }
  return found;
}

export function stopsInBar({ kinds }: Summary): number {
  return KINDS.reduce((total, kind) => total + kinds[kind], 0);
}

export function isLeftOut({ counted, missing, not_compared, on_demand }: Summary): boolean {
  return counted + missing === 0 && not_compared + on_demand > 0;
}

export function stateText({ missing, not_compared, on_demand }: Pick<Summary, "missing" | LeftOut>): string {
  if (missing > 0) return "nicht vergleichbar";
  if (not_compared > 0) return "nicht verglichen";
  return on_demand > 0 ? "nur auf Bestellung" : "keine Abfahrten";
}

export function leftOutLines({ not_compared, on_demand }: Pick<Summary, LeftOut>): string[] {
  const stops = (amount: number) => `${number(amount)} ${amount === 1 ? "Haltestelle" : "Haltestellen"}`;
  return [...(not_compared > 0 ? [`${stops(not_compared)} nicht verglichen`] : []), ...(on_demand > 0 ? [`${stops(on_demand)} nur auf Bestellung, nicht mitgezählt`] : [])];
}

function oneDecimal(value: number): string {
  const text = number(value);
  return text.includes(".") ? text : `${text}.0`;
}

export function average({ counted }: Summary, departures: number): string {
  return counted === 0 ? "–" : oneDecimal(departures / counted);
}

export function difference(old: number, change: number): Difference {
  if (change === 0) return { direction: "same", value: old >= PERCENT_FROM ? "0\u00a0%" : "0", word: "gleich" };
  const direction = change < 0 ? "fewer" : "more";
  const sign = change < 0 ? "−" : "+";
  const word = KIND_NAME[direction];
  if (old < PERCENT_FROM) return { direction, value: `${sign}${number(Math.abs(change))}`, word };
  const percent = (Math.abs(change) / old) * 100;
  return { direction, value: percent < SMALLEST_SHOWN ? "unter 0.1\u00a0%" : `${sign}${oneDecimal(percent)}\u00a0%`, word };
}

export function shownTotals(summary: Summary): Totals & { overYear: boolean } {
  const overYear = swings(summary, summary.yearly);
  const { old, new: now } = overYear ? summary.yearly : summary;
  return { old, new: now, overYear };
}

export function changeOf(summary: Summary): Difference | string {
  if (summary.counted === 0) return stateText(summary);
  return shownTotals(summary).overYear ? SWINGS : difference(summary.old, summary.new - summary.old);
}

export function seasonExample(map: MapFile, stops: MapStops, bfs_nr: number): { name: string; medians: Totals; yearly: Totals } | null {
  const found = map.municipalities.find((one) => one.bfs_nr === bfs_nr);
  if (!found) return null;
  const { yearly, ...medians } = summarise(stops, changesOn(stops, "weekday"), "weekday", membersOf(map, stops, { level: "municipality", id: bfs_nr }));
  return swings(medians, yearly) ? { name: found.name, medians, yearly } : null;
}

export function share(part: number, whole: number): string {
  if (whole === 0) return "–";
  const percent = (part / whole) * 100;
  return part > 0 && percent < 0.5 ? "unter 1\u00a0%" : `${Math.round(percent)}\u00a0%`;
}

export function gapName(map: MapFile): string {
  const years = [...new Set(map.incomplete_operators.map(({ side }): Side => side))].map((side) => map.timetables[side].timetable_year);
  return years.length === 1 ? `Lücke in der Datei ${years[0]}` : "Lücken in den Dateien";
}

export function gapText(map: MapFile, missing: number): string {
  if (missing === 0) return "";
  return `${gapName(map)}: ${number(missing)} ${missing === 1 ? "Haltestelle" : "Haltestellen"} nicht gezählt`;
}

const indexes = new WeakMap<MapFile, SearchIndex>();

function indexOf(map: MapFile): SearchIndex {
  const known = indexes.get(map);
  if (known) return known;
  const cantons = map.cantons.map(({ code }, position) => ({ bfs_nr: -1 - position, name: CANTON[code], canton: code }));
  const made = searchIndex([...cantons, ...map.municipalities], { bfs: [], old: { weekday: [] }, new: { weekday: [] } }, []);
  indexes.set(map, made);
  return made;
}

export function findRegions(map: MapFile, text: string, taken: Region[]): { region: Region; name: string; note: string }[] {
  const found = search(indexOf(map), text)
    .map(({ number: place, name: plain, where }) => {
      const region: Region = place < 0 ? { level: "canton", id: map.cantons[-1 - place]!.code } : { level: "municipality", id: place };
      return place < 0 ? { plain, region, name: where, note: "Kanton" } : { plain, region, name: plain, note: where };
    })
    .filter(({ region }) => !taken.some((one) => sameRegion(one, region)));
  const alike = found.findIndex(({ plain, region }) => plain === found[0]!.plain && region.level === taken[0]?.level);
  if (alike > 0) found.unshift(...found.splice(alike, 1));
  return found.map(({ region, name, note }) => ({ region, name, note }));
}
