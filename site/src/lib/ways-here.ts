import { NO_FILTERS } from "./address.ts";
import { kindOf, type Direct, type Place } from "./direct.ts";
import { number } from "./format.ts";
import { waysTo, type Way } from "./station.ts";
import type { DayType } from "./types.ts";

const MINUTES = 60;

export function waysHere(place: Place, start: number | null, goal: number, dayType: DayType): Way[] {
  const at = (global: number) => place.file.stops.findIndex(([index]) => index === global);
  const target = at(goal);
  if (target < 0) return [];
  if (start === null) return waysTo(place, target, { ...NO_FILTERS, dayType });
  const own = at(start);
  const stop = own < 0 ? null : place.departureStop(place.name(own), dayType);
  return stop === null ? [] : waysTo(place, target, { ...NO_FILTERS, dayType, stop });
}

export function onMap({ legs, open }: Way, place: Place, goal: number): Direct {
  return {
    destinations: legs.flatMap(({ line, calls }) =>
      calls
        .filter(({ stop }) => place.file.stops[stop]![0] !== goal)
        .map(({ stop, old, new: now }) => ({ stop, kind: open ? ("open" as const) : kindOf(old, now, old, now), old, new: now, lines: [line], moves: [], otherDates: false })),
    ),
    segments: legs.flatMap(({ sections }) => sections.map((section) => ({ ...section, kind: section.open ? ("open" as const) : section.old === 0 ? ("new" as const) : section.new === 0 ? ("gone" as const) : ("both" as const) }))),
  };
}

export function durationText(minutes: number): string {
  if (minutes < 1) return "unter 1 Min.";
  const [hours, rest] = [Math.floor(minutes / MINUTES), minutes % MINUTES];
  return [...(hours > 0 ? [`${hours} Std.`] : []), ...(rest > 0 ? [`${rest} Min.`] : [])].join(" ");
}

export function tripsText({ departures, open }: Pick<Way, "departures" | "open">): string {
  return `${number(departures.old.length)} → ${number(departures.new.length)} am Tag${open ? ", nicht eingestuft" : ""}`;
}

export function noWayText(allCounted: boolean): string {
  return allCounted ? "Nicht direkt" : "Nicht direkt mit den gezählten Linien";
}
