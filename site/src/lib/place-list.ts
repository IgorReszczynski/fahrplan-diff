import type { Destination, Direct, Kind, Move, Place } from "./direct.ts";
import { list, natural } from "./format.ts";

export type Group = Kind | "moved";

export interface Row {
  title: string;
  municipality: string | null;
  lines: string[];
  old: [number, number];
  new: [number, number];
  notes: string[];
  stops: number[];
  otherDates: boolean;
}

export interface Listed {
  group: Group;
  stops: number;
  rows: Row[];
}

export const ORDER: Group[] = ["gone", "fewer", "new", "more", "moved", "open", "same"];

function joined(names: string[]): string {
  const parts = names.map((name) => name.split(/,\s+/));
  const [first] = parts;
  const shared = names.length > 1 && first !== undefined && first.length > 1 && parts.every((part) => part.length > 1 && part[0] === first[0]);
  return shared ? `${first[0]}: ${list(names.map((name) => name.slice(name.indexOf(",") + 1).trim()))}` : list(names);
}

function range(values: number[]): [number, number] {
  return [Math.min(...values), Math.max(...values)];
}

function movedNote(place: Place, several: boolean, { from, to, line, metres, trips, all }: Move): string {
  const where = several ? `${place.name(to)}: ` : "";
  const who = all ? `Linie ${line} hält` : trips === 1 ? `1 Fahrt der Linie ${line} hält` : `${trips} Fahrten der Linie ${line} halten`;
  return `${where}${who} neu ${metres} m weiter, bisher ${place.name(from)}`;
}

function rowOf(place: Place, destinations: Destination[], municipalityOf: (bfs: number) => string): Row {
  const stops = destinations.toSorted((a, b) => natural(place.name(a.stop), place.name(b.stop)));
  const bfs = place.file.stops[stops[0]!.stop]![2];
  return {
    title: joined([...new Set(stops.map(({ stop }) => place.name(stop)))]),
    municipality: bfs === null ? null : municipalityOf(bfs),
    lines: stops[0]!.lines,
    old: range(stops.map(({ old }) => old)),
    new: range(stops.map((stop) => stop.new)),
    notes: [...new Set(stops.flatMap(({ moves }) => moves.map((move) => movedNote(place, stops.length > 1, move))))],
    stops: stops.map(({ stop }) => stop),
    otherDates: stops[0]!.otherDates,
  };
}

function prefix(name: string): string {
  const comma = name.indexOf(",");
  return comma < 0 ? "" : name.slice(0, comma);
}

export function listed(place: Place, { destinations }: Direct, municipalityOf: (bfs: number) => string): Listed[] {
  const groupOf = ({ kind, moves }: Destination): Group => (kind === "same" && moves.length > 0 ? "moved" : kind);
  const groups = Map.groupBy(destinations, groupOf);
  const change = ({ old, new: now }: Row) => Math.max(Math.abs(now[0] - old[0]), Math.abs(now[1] - old[1]));
  return ORDER.flatMap((group) => {
    const members = groups.get(group);
    if (!members) return [];
    const key = ({ stop, lines, otherDates }: Destination) => JSON.stringify([otherDates, place.file.stops[stop]![2] ?? place.name(stop), prefix(place.name(stop)), lines]);
    const rows = [...Map.groupBy(members, key).values()].map((some) => rowOf(place, some, municipalityOf));
    return [{ group, stops: members.length, rows: rows.sort((a, b) => change(b) - change(a) || b.stops.length - a.stops.length || natural(a.title, b.title)) }];
  });
}

export function summary(direct: Direct, year: { old: number; new: number }): string {
  const count = (kind: Kind) => direct.destinations.filter((one) => one.kind === kind).length;
  const [gone, added] = [count("gone"), count("new")];
  const stops = (amount: number) => (amount === 1 ? "Eine Haltestelle ist" : `${amount} Haltestellen sind`);
  if (gone === 0) {
    const unsure = direct.destinations.filter((one) => one.kind === "open" && one.new === 0).length;
    const others = `${year.old} direkt erreichbar waren, sind es auch ${year.new}.`;
    const kept = unsure === 0 ? `Alle Haltestellen, die ${others}` : `${stops(unsure)} nicht vergleichbar. Alle anderen, die ${others}`;
    return added === 0 ? kept : `${kept} ${stops(added)} neu direkt erreichbar.`;
  }
  const lost = `${stops(gone)} nicht mehr direkt erreichbar`;
  return added === 0 ? `${lost}.` : `${lost}, ${added} ${added === 1 ? "ist" : "sind"} neu.`;
}
