import { MODE } from "./labels.ts";
import { number } from "./format.ts";
import type { CantonStop, LeftOutSides } from "./map-types.ts";
import type { DayType } from "./types.ts";

export function leftOutTexts({ not_compared = [], on_demand = [] }: CantonStop, years: readonly [number, number]): string[] {
  const only = ({ old, new: now }: LeftOutSides) => (old && now ? "" : `, nur ${old ? years[0] : years[1]}`);
  return [
    ...not_compared.map((one) => `${one.mode === "other" ? "Anderes Verkehrsmittel" : MODE[one.mode]}, noch nicht verglichen${only(one)}`),
    ...on_demand.map((one) => `Rufbus ${one.name}, auf Bestellung, nicht mitgezählt${only({ old: one.old !== null, new: one.new !== null })}`),
  ];
}

export function nowOnDemand({ lines, on_demand = [] }: CantonStop, dayType: DayType): Map<string, number> {
  const trips = new Map<string, number>();
  for (const { name, operator, old, new: now } of on_demand) {
    const same = lines.filter((line) => line.name === name && line.operator === operator);
    const lost = same.reduce((sum, line) => sum + line.old[dayType] - line.new[dayType], 0);
    const possible = now?.[dayType] ?? 0;
    if (lost > 0 && possible > 0 && (old?.[dayType] ?? 0) === 0) trips.set(name, possible);
  }
  return trips;
}

export function onDemandText(trips: number, stillRuns: boolean): string {
  return `fährt neu ${stillRuns ? "auch " : ""}auf Bestellung, ${number(trips)} ${trips === 1 ? "Fahrt" : "Fahrten"} möglich`;
}
