import { toLv95 } from "./lv95.ts";
import { contains, type Borders } from "./topology.ts";

export interface Spot {
  latitude: number;
  longitude: number;
  accuracy: number;
}

export const WORST_ACCURACY = 50_000;

export function isPreciseEnough({ accuracy }: Spot): boolean {
  return accuracy <= WORST_ACCURACY;
}

export function cantonAt(borders: Borders, { latitude, longitude }: Spot): string | null {
  const [east, north] = toLv95(latitude, longitude);
  for (const [canton, polygons] of borders.polygons("cantons")) if (contains(polygons, east, north)) return canton;
  return null;
}
