import type { MapMunicipality } from "./map-types.ts";

export interface OtherNames {
  number: number;
  name: string;
  others: string[];
}

export const OTHER_NAMES: OtherNames[] = [
  { number: 261, name: "Zürich", others: ["Zurigo"] },
  { number: 351, name: "Bern", others: ["Berne", "Berna"] },
  { number: 1061, name: "Luzern", others: ["Lucerne", "Lucerna"] },
  { number: 2196, name: "Fribourg", others: ["Freiburg"] },
  { number: 2275, name: "Murten", others: ["Morat"] },
  { number: 2601, name: "Solothurn", others: ["Soleure"] },
  { number: 2701, name: "Basel", others: ["Bâle", "Basilea"] },
  { number: 2939, name: "Schaffhausen", others: ["Schaffhouse"] },
  { number: 3203, name: "St. Gallen", others: ["Saint-Gall", "San Gallo"] },
  { number: 3901, name: "Chur", others: ["Coire", "Coira"] },
  { number: 5002, name: "Bellinzona", others: ["Bellenz"] },
  { number: 6110, name: "Leuk", others: ["Loèche"] },
  { number: 6248, name: "Sierre", others: ["Siders"] },
  { number: 6266, name: "Sion", others: ["Sitten"] },
  { number: 6458, name: "Neuchâtel", others: ["Neuenburg"] },
  { number: 6621, name: "Genève", others: ["Genf", "Ginevra"] },
  { number: 6711, name: "Delémont", others: ["Delsberg"] },
  { number: 6800, name: "Porrentruy", others: ["Pruntrut"] },
];

const namesOf = (name: string): string[] => [name, ...name.replace(/ \([^)]*\)$/, "").split("/")];

export function checkOtherNames(list: OtherNames[], municipalities: Pick<MapMunicipality, "bfs_nr" | "name">[]): void {
  const numbers = new Map(municipalities.map(({ bfs_nr, name }) => [bfs_nr, name]));
  const taken = new Map(municipalities.flatMap(({ bfs_nr, name }) => namesOf(name).map((one) => [one, bfs_nr] as const)));
  const wrong = list.filter(({ number, name }) => numbers.get(number) !== name);
  const invented = list.every(({ number, name }) => !numbers.has(number) && !taken.has(name));
  if (wrong.length > 0 && !invented) throw new Error(`Diese Gemeinden gibt es so nicht: ${wrong.map(({ number, name }) => `${number} ${name}`).join(", ")}`);
  const hidden = list.flatMap(({ others }) => others.filter((one) => taken.has(one)));
  if (hidden.length > 0) throw new Error(`So heisst schon eine andere Gemeinde: ${hidden.join(", ")}`);
}
