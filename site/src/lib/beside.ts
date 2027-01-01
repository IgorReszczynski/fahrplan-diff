import { natural } from "./format.ts";
import type { CantonStop, StopColumns } from "./map-types.ts";
import { linesAt } from "./station.ts";
import type { DayType } from "./types.ts";

export interface Near {
  stop: number;
  metres: number;
}

export interface StopBeside extends Near {
  name: string;
  lines: { name: string; ended: boolean }[];
}

export function stopsNear({ x, y, old, new: now }: Pick<StopColumns, "x" | "y" | "old" | "new">, index: number, dayType: DayType, nearMetres: number): Near[] {
  const [east, north] = [x[index]!, y[index]!];
  return x
    .map((other, stop) => ({ stop, metres: Math.round(Math.hypot(other - east, y[stop]! - north)) }))
    .filter(({ stop, metres }) => stop !== index && metres <= nearMetres && old[dayType][stop]! + now[dayType][stop]! > 0)
    .sort((a, b) => a.metres - b.metres || a.stop - b.stop);
}

export function withLines(near: Near[], known: CantonStop[], dayType: DayType): StopBeside[] {
  const byIndex = new Map(known.map((stop) => [stop.i, stop]));
  return near.map(({ stop, metres }) => {
    const own = byIndex.get(stop);
    if (!own) throw new Error(`Für die Haltestelle ${stop} fehlen die Linien`);
    const lines = linesAt(own, dayType)
      .map(({ name, new: now, open }) => ({ name, ended: now === 0 && !open }))
      .sort((a, b) => Number(a.ended) - Number(b.ended) || natural(a.name, b.name));
    return { stop, metres, name: own.name, lines };
  });
}
