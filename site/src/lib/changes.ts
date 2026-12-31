import { natural } from "./format.ts";
import { DAY_TYPES, LOSSES } from "./labels.ts";
import type { ChangeEvent, Destination, DayType, Line, MunicipalityFile } from "./types.ts";

export interface ChangeGroup {
  title: string;
  events: ChangeEvent[];
}

function hasLoss(events: ChangeEvent[]): boolean {
  return events.some((event) => LOSSES.has(event.type));
}

function order(a: ChangeEvent, b: ChangeEvent): number {
  const time = (event: ChangeEvent) => event.old_time_s ?? event.new_time_s ?? 0;
  return (
    Number(LOSSES.has(b.type)) - Number(LOSSES.has(a.type)) ||
    DAY_TYPES.indexOf(a.day_type) - DAY_TYPES.indexOf(b.day_type) ||
    time(a) - time(b)
  );
}

export function changeGroups(file: MunicipalityFile): ChangeGroup[] {
  const lines = new Map<string | undefined, ChangeEvent[]>();
  for (const event of file.changes) lines.set(event.line_id, [...(lines.get(event.line_id) ?? []), event]);
  const named = [...lines].map(([id, events]) => {
    const line = file.lines.find((entry) => entry.line_id === id);
    const count = `${events.length} ${events.length === 1 ? "Eintrag" : "Einträge"}`;
    return {
      name: line?.name ?? "",
      title: line ? `Linie ${line.name}, ${line.operator}: ${count}` : `Ohne Angabe der Linie: ${count}`,
      events: events.toSorted(order),
    };
  });
  return named.sort((a, b) => Number(hasLoss(b.events)) - Number(hasLoss(a.events)) || natural(a.name, b.name));
}

export interface PlaceEntry {
  name: string;
  days: DayType[];
  everyDay: boolean;
  evidence: string[];
  reason: Destination["reason"];
}

export function placesWith(file: MunicipalityFile, status: Destination["status"]): PlaceEntry[] {
  const places = new Map<string, PlaceEntry>();
  for (const row of file.direct_destinations) {
    if (row.status !== status) continue;
    const entry = places.get(row.place.id) ?? { name: row.place.name, days: [], everyDay: false, evidence: [], reason: row.reason };
    entry.days.push(row.day_type);
    entry.evidence.push(row.evidence);
    places.set(row.place.id, entry);
  }
  for (const entry of places.values()) {
    entry.days.sort((a, b) => DAY_TYPES.indexOf(a) - DAY_TYPES.indexOf(b));
    entry.everyDay = entry.days.length === DAY_TYPES.length;
  }
  return [...places.values()].sort((a, b) => natural(a.name, b.name));
}

export function destinationsSentence(file: MunicipalityFile): string {
  if (file.timetables.new.kind === "draft") return "";
  const count = (status: Destination["status"], word: string) => {
    const places = placesWith(file, status).filter(({ everyDay }) => everyDay).length;
    if (places === 0) return [];
    return [`${places === 1 ? "1 Gemeinde ist" : `${places} Gemeinden sind`} ${word} ohne Umsteigen erreichbar.`];
  };
  return [...count("lost", "nicht mehr"), ...count("gained", "neu")].join(" ");
}

export function openLines(file: MunicipalityFile): Line[] {
  return file.lines.filter((line) => line.coverage?.status !== "complete").toSorted((a, b) => natural(a.name, b.name));
}

export function comparedLines(file: MunicipalityFile): Line[] {
  return file.lines.filter((line) => line.coverage?.status === "complete");
}

export interface LineGroup {
  operator: string;
  status: string;
  names: string[];
}

export function groupLines(lines: Line[], describe: (line: Line) => string): LineGroup[] {
  const groups = new Map<string, LineGroup>();
  for (const line of lines) {
    const status = describe(line);
    const key = JSON.stringify([line.operator, status]);
    const group = groups.get(key) ?? { operator: line.operator, status, names: [] };
    group.names.push(line.name);
    groups.set(key, group);
  }
  for (const group of groups.values()) group.names.sort(natural);
  return [...groups.values()].sort((a, b) => natural(a.names[0] ?? "", b.names[0] ?? ""));
}

export function onlyMatchOpen(file: MunicipalityFile): boolean {
  const open = openLines(file);
  return open.length > 0 && open.every(({ coverage }) => coverage === null || coverage.status === "line_match_uncertain");
}
