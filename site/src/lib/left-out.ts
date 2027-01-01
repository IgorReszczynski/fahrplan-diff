import { MODE } from "./labels.ts";
import type { CantonStop, LeftOutSides } from "./map-types.ts";

export function leftOutTexts({ not_compared = [], on_demand = [] }: CantonStop, years: readonly [number, number]): string[] {
  const only = ({ old, new: now }: LeftOutSides) => (old && now ? "" : `, nur ${old ? years[0] : years[1]}`);
  return [
    ...not_compared.map((one) => `${one.mode === "other" ? "Anderes Verkehrsmittel" : MODE[one.mode]}, noch nicht verglichen${only(one)}`),
    ...on_demand.map((one) => `Rufbus ${one.name}, auf Bestellung, nicht mitgezählt${only({ old: one.old !== null, new: one.new !== null })}`),
  ];
}
