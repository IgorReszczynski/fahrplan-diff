import type { Filters } from "./address.ts";
import { LEAST_DIFFERENCE, inHours, leavingMinutes, type Place } from "./direct.ts";
import { natural } from "./format.ts";
import { provenWithoutLinks } from "./links.ts";
import type { CantonStop, Mode, Pattern, StopLine } from "./map-types.ts";
import type { DayType, Side } from "./types.ts";

export interface Section {
  from: number;
  to: number;
  mode: Mode;
  old: number;
  new: number;
  open: boolean;
}

export interface Call {
  stop: number;
  old: number;
  new: number;
}

export interface Leg {
  mode: Mode;
  line: string;
  from: number;
  to: number;
  sections: Section[];
  calls: Call[];
}

export interface Way {
  legs: Leg[];
  minutes: number;
  departures: Record<Side, number[]>;
  open: boolean;
}

export interface LineAtStop {
  name: string;
  former: string | null;
  old: number;
  new: number;
  open: boolean;
}

interface Ride {
  from: number;
  entry: number;
  exit: number;
  minutes: number;
  sure: boolean;
}

interface Found {
  mode: Mode;
  line: string;
  from: number;
  minutes: number;
  departures: Record<Side, number[]>;
  sure: Record<Side, number>;
  sections: Map<string, Section>;
  calls: Map<number, Call>;
}

const HOURS = 24;
const SIDES: Side[] = ["old", "new"];

function isOpen(old: number, now: number, sureOld: number, sureNow: number): boolean {
  return Math.abs(now - old) >= LEAST_DIFFERENCE && !provenWithoutLinks(now - old, sureNow - sureOld, LEAST_DIFFERENCE);
}

function ridesTo(pattern: Pattern, target: number, entries: number[]): Ride[] {
  const { calls, minutes, no_alight, linked_from } = pattern;
  const closed = new Set(no_alight);
  const leaving = leavingMinutes(pattern);
  const exits = calls.flatMap((stop, at) => (stop === target && !closed.has(at) ? [at] : []));
  const best = new Map<number, Ride>();
  for (const entry of entries) {
    const from = calls[entry]!;
    const exit = exits.find((at) => at > entry);
    if (from === target || exit === undefined) continue;
    const ride = { from, entry, exit, minutes: minutes[exit]! - leaving[entry]!, sure: linked_from === undefined || exit <= linked_from || entry >= linked_from };
    const known = best.get(from);
    if (!known || ride.minutes < known.minutes) best.set(from, ride);
  }
  return [...best.values()];
}

export function waysTo(place: Place, stop: number, filters: Filters): Way[] {
  const { patterns, moves } = place.runningOn(filters.dayType);
  const target = patterns.some(({ calls }) => calls.includes(stop)) ? stop : (moves.find(({ from }) => from === stop)?.to ?? stop);
  const allDay = filters.from % HOURS === filters.to % HOURS;
  const found = new Map<string, Found>();

  for (const pattern of patterns) {
    const { side, calls, board } = pattern;
    const leaving = leavingMinutes(pattern);
    const { name: line, incomplete } = place.file.lines[pattern.line]!;
    const mode = place.modeOf(pattern.line);
    if ((filters.line !== null && filters.line !== line) || (filters.mode !== null && filters.mode !== mode)) continue;
    const entries = board.toSorted((a, b) => a - b).filter((at) => filters.stop === null || place.name(calls[at]!) === filters.stop);
    for (const departure of pattern.departures[filters.dayType]) {
      const inTime = allDay ? entries : entries.filter((at) => inHours(departure + leaving[at]!, filters.from, filters.to));
      for (const { from, entry, exit, minutes: duration, sure } of ridesTo(pattern, target, inTime)) {
        const key = `${mode} ${line} ${from}`;
        const way: Found = found.get(key) ?? { mode, line, from, minutes: duration, departures: { old: [], new: [] }, sure: { old: 0, new: 0 }, sections: new Map(), calls: new Map() };
        found.set(key, way);
        const certain = sure && !incomplete;
        way.minutes = Math.min(way.minutes, duration);
        way.departures[side].push(departure + leaving[entry]!);
        if (certain) way.sure[side] += 1;
        for (let at = entry + 1; at <= exit; at++) {
          const [one, other] = [calls[at - 1]!, calls[at]!];
          if (one === other) continue;
          const name = `${Math.min(one, other)} ${Math.max(one, other)}`;
          const section = way.sections.get(name) ?? { from: one, to: other, mode, old: 0, new: 0, open: false };
          section[side] += 1;
          way.sections.set(name, section);
        }
        for (const stop of new Set(calls.slice(entry, exit + 1))) {
          const call = way.calls.get(stop) ?? { stop, old: 0, new: 0 };
          call[side] += 1;
          way.calls.set(stop, call);
        }
      }
    }
  }

  const size = ({ departures }: Way) => Math.max(departures.old.length, departures.new.length);
  return [...found.values()]
    .map(({ mode, line, from, minutes, departures, sure, sections, calls }): Way => {
      for (const side of SIDES) departures[side].sort((a, b) => a - b);
      const open = isOpen(departures.old.length, departures.new.length, sure.old, sure.new);
      const shown = [...sections.values()].map((section) => ({ ...section, open }));
      return { legs: [{ mode, line, from, to: target, sections: shown, calls: [...calls.values()] }], minutes, departures, open };
    })
    .sort((a, b) => size(b) - size(a) || a.minutes - b.minutes || natural(a.legs[0]!.line, b.legs[0]!.line) || natural(place.name(a.legs[0]!.from), place.name(b.legs[0]!.from)));
}

export function linesAt({ lines }: CantonStop, dayType: DayType): LineAtStop[] {
  const sum = (same: StopLine[], side: Side) => same.reduce((total, line) => total + line[side][dayType], 0);
  return [...Map.groupBy(lines, ({ name }) => name)]
    .map(([name, same]) => {
      const [old, now] = [sum(same, "old"), sum(same, "new")];
      const open = same.some(({ uncertain, incomplete }) => incomplete !== undefined || (uncertain === true && (old === 0 || now === 0)));
      return { name, former: same.find(({ name_old }) => name_old !== undefined)?.name_old ?? null, old, new: now, open };
    })
    .filter(({ old, new: now }) => old + now > 0)
    .sort((a, b) => Math.abs(b.new - b.old) - Math.abs(a.new - a.old) || natural(a.name, b.name));
}

export function byHour(departures: Record<Side, number[]>): { hour: number; old: number[]; new: number[] }[] {
  const hourOf = (minute: number) => Math.floor(minute / 60);
  const hours = [...new Set([...departures.old, ...departures.new].map(hourOf))].sort((a, b) => a - b);
  const within = (side: Side, hour: number) => departures[side].filter((minute) => hourOf(minute) === hour).map((minute) => minute % 60);
  return hours.map((hour) => ({ hour: hour % HOURS, old: within("old", hour), new: within("new", hour) }));
}
