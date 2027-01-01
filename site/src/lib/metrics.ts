import { DAY_TYPES } from "./labels.ts";
import type { DayType, Metric, MunicipalityFile, Side } from "./types.ts";

export function isDraft(file: MunicipalityFile): boolean {
  return file.timetables.new.kind === "draft";
}

export function openDraft(file: MunicipalityFile): boolean {
  return file.metrics.some((row) => row.metric === "stop_departures" && row.confirmation === "not_confirmed");
}

export function departuresOf(file: MunicipalityFile): Metric[] {
  return DAY_TYPES.map((dayType) => {
    const metric = file.metrics.find((row) => row.metric === "stop_departures" && row.day_type === dayType);
    if (!metric) throw new Error(`${file.municipality.name}, ${file.timetables.comparison_id}: stop_departures fehlt für ${dayType}`);
    return metric;
  });
}

export function departuresOn(file: MunicipalityFile, day: DayType): Metric {
  const metric = departuresOf(file).find((row) => row.day_type === day);
  if (!metric) throw new Error(`Unbekannte Tagesart ${day}`);
  return metric;
}

export function known(file: MunicipalityFile, day: DayType, side: Side): boolean {
  return departuresOn(file, day)[side].state !== "unknown";
}
