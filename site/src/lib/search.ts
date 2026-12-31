export interface SearchEntry {
  number: number;
  name: string;
  canton: string;
  former: { name: string; split: boolean }[];
}

export interface Suggestion {
  number: number;
  name: string;
  canton: string;
  sentence: string | null;
}

export const MOST_SUGGESTIONS = 8;
const LETTERS: Record<string, string> = { ä: "ae", ö: "oe", ü: "ue" };

function spellings(text: string): string[] {
  const lower = text.trim().toLocaleLowerCase("de-CH").replace(/\s+/g, " ");
  const bare = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "");
  return [bare(lower.replace(/[äöü]/g, (letter) => LETTERS[letter] ?? letter)), bare(lower)];
}

function rank(name: string, input: string[]): number | null {
  const names = spellings(name);
  if (names.some((one) => input.some((part) => one.startsWith(part)))) return 0;
  return names.some((one) => input.some((part) => one.includes(part))) ? 1 : null;
}

export function suggest(entries: SearchEntry[], text: string): Suggestion[] {
  const input = spellings(text);
  if (input.every((part) => part === "")) return [];
  const found: { rank: number; suggestion: Suggestion }[] = [];
  for (const { number, name, canton, former } of entries) {
    const own = rank(name, input);
    if (own !== null) {
      found.push({ rank: own, suggestion: { number, name, canton, sentence: null } });
      continue;
    }
    const earlier = former.map((one) => ({ ...one, rank: rank(one.name, input) })).filter((one) => one.rank !== null);
    const best = earlier.sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0))[0];
    if (best) {
      const sentence = best.split ? `${best.name} wurde aufgeteilt.` : `${best.name} gehört heute zu ${name}`;
      found.push({ rank: best.rank ?? 1, suggestion: { number, name, canton, sentence } });
    }
  }
  return found
    .sort((a, b) => a.rank - b.rank || a.suggestion.name.localeCompare(b.suggestion.name, "de-CH"))
    .slice(0, MOST_SUGGESTIONS)
    .map(({ suggestion }) => suggestion);
}

export function sameName(a: string, b: string): boolean {
  return spellings(a)[0] === spellings(b)[0];
}
