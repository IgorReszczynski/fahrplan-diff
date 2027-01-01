import type { MapMunicipality, SearchFile } from "./map-types.ts";

export interface FormerName {
  name: string;
  number: number;
  split: boolean;
}

interface Name {
  text: string;
  spellings: string[];
  stop: number | null;
  note: string | null;
}

export interface SearchEntry {
  number: number;
  name: string;
  canton: string;
  names: Name[];
}

export interface Suggestion {
  number: number;
  name: string;
  canton: string;
  via: string | null;
  note: string | null;
  stop: number | null;
}

export const MOST_SUGGESTIONS = 8;
const LETTERS: Record<string, string> = { ä: "ae", ö: "oe", ü: "ue" };

function spellings(text: string): string[] {
  const lower = text.trim().toLocaleLowerCase("de-CH").replace(/\s+/g, " ");
  const bare = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "");
  return [...new Set([bare(lower.replace(/[äöü]/g, (letter) => LETTERS[letter] ?? letter)), bare(lower)])];
}

const named = (text: string, stop: number | null = null, note: string | null = null): Name => ({ text, spellings: spellings(text), stop, note });

export function searchEntries(
  municipalities: Pick<MapMunicipality, "bfs_nr" | "name" | "canton">[],
  municipalityOfStop: number[],
  stops: SearchFile,
  former: FormerName[],
  cantonName: (code: MapMunicipality["canton"]) => string,
): SearchEntry[] {
  const entries = new Map(municipalities.map(({ bfs_nr, name, canton }): [number, SearchEntry] => [bfs_nr, { number: bfs_nr, name, canton: cantonName(canton), names: [named(name)] }]));
  const entryOf = (number: number | undefined, text: string): SearchEntry => {
    const entry = number === undefined ? undefined : entries.get(number);
    if (!entry) throw new Error(`${text} nennt eine Gemeinde, die es nicht gibt`);
    return entry;
  };
  for (const { name, number, split } of former) {
    const entry = entryOf(number, name);
    entry.names.push(named(name, null, split ? `${name} wurde aufgeteilt.` : `${name} gehört heute zu ${entry.name}`));
  }
  for (const [name, stop] of stops) {
    const entry = entryOf(municipalityOfStop[stop], name);
    if (name !== entry.name) entry.names.push(named(name, stop, name));
  }
  return [...entries.values()];
}

function rank({ spellings: names }: Name, input: string[]): number | null {
  if (names.some((one) => input.some((part) => one.startsWith(part)))) return 0;
  return names.some((one) => input.some((part) => one.includes(part))) ? 2 : null;
}

export function suggest(entries: SearchEntry[], text: string): Suggestion[] {
  const input = spellings(text);
  if (input.every((part) => part === "")) return [];
  const found: { rank: number; suggestion: Suggestion }[] = [];
  for (const { number, name, canton, names } of entries) {
    let best: { rank: number; via: Name | null } | null = null;
    for (const [position, one] of names.entries()) {
      const own = rank(one, input);
      const value = own === null ? null : own + (position === 0 ? 0 : 1);
      const exact = best !== null && best.via !== null && value === best.rank && sameName(one.text, text) && !sameName(best.via.text, text);
      if (value !== null && (best === null || value < best.rank || exact)) best = { rank: value, via: position === 0 ? null : one };
    }
    if (best) found.push({ rank: best.rank, suggestion: { number, name, canton, via: best.via?.text ?? null, note: best.via?.note ?? null, stop: best.via?.stop ?? null } });
  }
  return found
    .sort((a, b) => a.rank - b.rank || a.suggestion.name.localeCompare(b.suggestion.name, "de-CH"))
    .slice(0, MOST_SUGGESTIONS)
    .map(({ suggestion }) => suggestion);
}

export function sameName(a: string, b: string): boolean {
  return spellings(a)[0] === spellings(b)[0];
}
