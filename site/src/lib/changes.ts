import { natural } from "./format.ts";
import { DAY_TYPES, LOSSES } from "./labels.ts";
import type { ChangeEvent, Line, MunicipalityFile } from "./types.ts";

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

export function onlySomeDates(event: ChangeEvent, oldYear: number): string | null {
  if (event.dates_affected >= event.dates_compared) return null;
  if (event.type === "line_added") return "Fährt nur";
  return event.type === "line_removed" ? `Fuhr ${oldYear} nur` : null;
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
