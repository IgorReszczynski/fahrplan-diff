import { DAY_TYPES } from "./labels.ts";
import type { Comparison } from "./load.ts";
import { minuteOf, shownPerDay } from "./format.ts";
import { departuresOf } from "./statement.ts";
import type { DayType, DepartureList, DeparturesFile, Metric, MetricName, MunicipalityFile, Side } from "./types.ts";

export const SHAPE = {
  main: { width: 312, seam: 156, longest: 118, hour: 24, rowMinutes: 5 },
  mini: { width: 104, seam: 52, longest: 48, hour: 12, rowMinutes: 10 },
  gapToSeam: 2,
  seamWidth: 1,
  row: 2,
  smallest: 2,
  thin: 1,
  longestMark: 40,
  gapFrom: 8,
  gap: 2,
  hatchLine: 1.5,
  hatchDistance: 8,
  bar: 16,
  labelEvery: 3,
} as const;

export type Size = "main" | "mini";
export type SideState = "value" | "not_confirmed" | "unknown" | "no_service";

export interface Row {
  y: number;
  length: number;
}

export interface Axis {
  start: number;
  end: number;
}

export interface Scale {
  form: "marks" | "field" | "bars";
  axis: Axis | null;
  mark: number;
  largest: number;
}

export interface SideDrawing {
  state: SideState;
  solid: string;
  dash: string | null;
  broken: { even: string; odd: string; ends: string; thin: string } | null;
  field: { x: number; y: number; width: number; height: number } | null;
  hatch: string | null;
}

export interface Drawing {
  width: number;
  height: number;
  sides: Record<Side, SideDrawing>;
  outline: SideDrawing["field"];
  hours: { y: number; label: string }[];
}

const SIDES: Side[] = ["old", "new"];

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

export function metricOf(file: MunicipalityFile, name: MetricName, dayType: DayType): Metric | undefined {
  return file.metrics.find((row) => row.metric === name && row.day_type === dayType);
}

export function stateOf(metric: Metric, side: Side): SideState {
  if (metric[side].state !== "value") return metric[side].state;
  return side === "new" && metric.confirmation === "not_confirmed" ? "not_confirmed" : "value";
}

function lengths(list: DepartureList, rowMinutes: number, start: number): Map<number, number> {
  const rows = new Map<number, number>();
  for (const [seconds, dates] of list.departures) {
    const row = Math.floor((minuteOf(seconds) - start) / rowMinutes);
    rows.set(row, (rows.get(row) ?? 0) + dates / list.dates_total);
  }
  return rows;
}

function clockValue(file: MunicipalityFile, name: MetricName, dayType: DayType, side: Side): number | null {
  const value = metricOf(file, name, dayType)?.[side];
  return value?.state === "value" ? minuteOf(value.value) : null;
}

function listOf(departures: DeparturesFile, day: DayType, side: Side): DepartureList {
  const list = departures.day_types[day][side];
  if (!list) throw new Error(`Gemeinde ${departures.bfs_nr}, ${departures.comparison_id}, ${day}: Abfahrten fehlen für einen bekannten Wert`);
  return list;
}

export function scaleOf(comparisons: Comparison[]): Scale {
  const drawn = comparisons.filter(({ file }) => file.headline !== "no_stop");
  const minutes: number[] = [];
  let longestRow = 0;
  let largest = 0;
  let withoutTimes = false;

  for (const { file, departures } of drawn) {
    for (const metric of departuresOf(file)) {
      for (const side of SIDES) {
        const value = metric[side];
        if (value.state !== "value") continue;
        largest = Math.max(largest, value.value / value.dates_total);
        const first = clockValue(file, "first_departure", metric.day_type, side);
        const last = clockValue(file, "last_departure", metric.day_type, side);
        if (departures) {
          const list = listOf(departures, metric.day_type, side);
          for (const [seconds] of list.departures) minutes.push(minuteOf(seconds));
          longestRow = Math.max(longestRow, ...lengths(list, SHAPE.main.rowMinutes, 0).values());
        } else if (first === null || last === null) {
          withoutTimes = true;
        }
        if (first !== null) minutes.push(first);
        if (last !== null) minutes.push(last);
      }
    }
  }

  const earliest = minutes.reduce((a, b) => Math.min(a, b), Infinity);
  const latest = minutes.reduce((a, b) => Math.max(a, b), -Infinity);
  const axis = minutes.length ? { start: Math.floor(earliest / 60) * 60, end: (Math.floor(latest / 60) + 1) * 60 } : null;
  const marks = drawn.every(({ departures }) => departures !== null);
  return {
    form: withoutTimes || !axis ? "bars" : marks ? "marks" : "field",
    axis,
    mark: longestRow ? Math.min(SHAPE.longestMark, SHAPE.main.longest / longestRow) : 0,
    largest,
  };
}

export function rowsOf(list: DepartureList, scale: Scale, size: Size): Row[] {
  const { rowMinutes, longest } = SHAPE[size];
  const mark = size === "main" ? scale.mark : (scale.mark * longest) / SHAPE.main.longest / 2;
  return [...lengths(list, rowMinutes, scale.axis?.start ?? 0)]
    .sort(([a], [b]) => a - b)
    .map(([row, departures]) => ({ y: row * SHAPE.row, length: round(Math.max(SHAPE.smallest, departures * mark)) }));
}

function startOf(side: Side, seam: number): number {
  return side === "old" ? seam - SHAPE.gapToSeam : seam + SHAPE.seamWidth + SHAPE.gapToSeam;
}

function path(rows: Row[], side: Side, seam: number): string {
  const x = startOf(side, seam);
  const sign = side === "old" ? -1 : 1;
  return rows.map((row) => `M${x} ${row.y + SHAPE.row / 2}h${sign * row.length}`).join("");
}

function broken(all: Row[], side: Side, seam: number): SideDrawing["broken"] {
  const x = startOf(side, seam);
  const sign = side === "old" ? -1 : 1;
  const rows = all.filter((row) => row.length >= 2 * SHAPE.smallest);
  const parity = (rest: number) => rows.filter((row) => (row.y / SHAPE.row) % 2 === rest);
  return {
    even: path(parity(0), side, seam),
    odd: path(parity(1), side, seam),
    ends: rows
      .map((row) => `M${round(x + sign * (row.length - SHAPE.smallest))} ${row.y + SHAPE.row / 2}h${sign * SHAPE.smallest}`)
      .join(""),
    thin: all
      .filter((row) => row.length < 2 * SHAPE.smallest)
      .map((row) => `M${x} ${row.y + SHAPE.thin / 2}h${sign * row.length}`)
      .join(""),
  };
}

export function hatch(x: number, width: number, height: number): string {
  const step = SHAPE.hatchDistance * Math.SQRT2;
  let lines = "";
  for (let offset = step / 2; offset < width + height; offset += step) {
    const from = Math.max(0, offset - height);
    const to = Math.min(width, offset);
    lines += `M${round(x + from)} ${round(offset - from)}L${round(x + to)} ${round(offset - to)}`;
  }
  return lines;
}

function empty(state: SideState): SideDrawing {
  return { state, solid: "", dash: null, broken: null, field: null, hatch: null };
}

function hasGaps(mark: number): boolean {
  return mark >= SHAPE.gapFrom;
}

export function marksTouch({ file, departures }: Comparison, scale: Scale): boolean {
  if (scale.form !== "marks" || !departures || hasGaps(round(scale.mark))) return false;
  return departuresOf(file).some((metric) =>
    SIDES.some(
      (side) => stateOf(metric, side) === "value" && [...lengths(listOf(departures, metric.day_type, side), SHAPE.main.rowMinutes, 0).values()].some((inRow) => inRow > 1),
    ),
  );
}

export function draw(comparison: Comparison, dayType: DayType, scale: Scale, size: Size): Drawing {
  const { file, departures } = comparison;
  const shape = SHAPE[size];
  const metric = metricOf(file, "stop_departures", dayType);
  if (!metric) throw new Error(`${file.municipality.name}: stop_departures fehlt für ${dayType}`);
  const { axis } = scale;
  const pixel = (minute: number) => ((minute - (axis?.start ?? 0)) / 60) * shape.hour;
  const height = scale.form === "bars" || !axis ? SHAPE.bar : pixel(axis.end);

  const side = (name: Side): SideDrawing => {
    const state = stateOf(metric, name);
    const drawing = empty(state);
    const x = startOf(name, shape.seam);
    if (state === "no_service") return drawing;
    if (state === "unknown") {
      return { ...drawing, hatch: hatch(name === "old" ? x - shape.longest : x, shape.longest, height) };
    }
    if (scale.form === "marks" && departures) {
      const rows = rowsOf(listOf(departures, dayType, name), scale, size);
      if (state === "not_confirmed") return { ...drawing, broken: broken(rows, name, shape.seam) };
      const mark = round(size === "main" ? scale.mark : (scale.mark * shape.longest) / SHAPE.main.longest / 2);
      return {
        ...drawing,
        solid: path(rows, name, shape.seam),
        dash: hasGaps(mark) ? `${round(mark - SHAPE.gap)} ${SHAPE.gap}` : null,
      };
    }
    const value = metric[name];
    const perDay = value.state === "value" ? value.value / value.dates_total : 0;
    const width = round((perDay / scale.largest) * shape.longest);
    const first = scale.form === "bars" ? null : clockValue(file, "first_departure", dayType, name);
    const last = scale.form === "bars" ? null : clockValue(file, "last_departure", dayType, name);
    const top = first === null ? 0 : round(pixel(first));
    const bottom = last === null ? height : round(pixel(last));
    return { ...drawing, field: { x: name === "old" ? round(x - width) : x, y: top, width, height: round(Math.max(SHAPE.smallest, bottom - top)) } };
  };

  const sides = { old: side("old"), new: side("new") };
  const allComparable = (["stop_departures", "first_departure", "last_departure"] as const).every(
    (name) => metricOf(file, name, dayType)?.comparable,
  );
  const hours: Drawing["hours"] = [];
  if (axis && scale.form !== "bars" && size === "main") {
    for (let hour = Math.ceil(axis.start / 60 / SHAPE.labelEvery) * SHAPE.labelEvery; hour * 60 <= axis.end; hour += SHAPE.labelEvery) {
      hours.push({ y: pixel(hour * 60), label: String(hour % 24).padStart(2, "0") });
    }
  }
  const mirrored = sides.old.field && allComparable ? { ...sides.old.field, x: startOf("new", shape.seam) } : null;
  return { width: shape.width, height, sides, outline: mirrored, hours };
}

export function longFigures(comparisons: Comparison[], figure: (value: number) => string): boolean {
  return comparisons.some(({ file }) =>
    file.headline === "no_stop"
      ? false
      : DAY_TYPES.some((dayType) => {
          const metric = metricOf(file, "stop_departures", dayType);
          if (!metric) return false;
          return Object.values(shownPerDay(metric.old, metric.new)).some((value) => value !== null && figure(value).length > 5);
        }),
  );
}
