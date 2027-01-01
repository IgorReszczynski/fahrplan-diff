import { date } from "./format.ts";
import type { MapFile } from "./map-types.ts";

const DAY_MS = 86_400_000;
const STARTS_WITHIN_DAYS = 10;

const moment = (iso: string) => Date.parse(`${iso}T00:00:00Z`);

function dayAndMonth(iso: string): string {
  return date(iso).replace(/\s\d{4}$/, "");
}

export function gapText({ timetables }: Pick<MapFile, "timetables">, gaps: MapFile["incomplete_operators"]): string {
  return gaps
    .map(({ operator, side, first, last }) => {
      const { timetable_year, published_on } = timetables[side];
      const file = `In der Datei für ${timetable_year}`;
      const fromTheStart = moment(first) - moment(published_on) <= STARTS_WITHIN_DAYS * DAY_MS;
      if (!fromTheStart) return `${file} hat ${operator} nur Fahrten vom ${date(first)} bis ${date(last)}.`;
      return `${file} fehlen ab ${dayAndMonth(new Date(moment(last) + DAY_MS).toISOString().slice(0, 10))} alle Fahrten von ${operator}.`;
    })
    .join(" ");
}
