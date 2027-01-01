import { CANTON } from "./labels.ts";
import type { MapMunicipality, SearchFile, StopColumns } from "./map-types.ts";

export type Kind = "place" | "stop";
export type Span = [number, number];

interface Vocabulary {
  spellings: string[][];
  text: string;
  wordAt: Int32Array;
}

interface Entry {
  kind: Kind;
  number: number;
  stop: number | null;
  name: string;
  where: string;
  departures: number;
  words: number[];
  fullNames: Span[];
}

export interface SearchIndex {
  vocabulary: Vocabulary;
  entries: Entry[];
}

export interface Result {
  kind: Kind;
  number: number;
  stop: number | null;
  name: string;
  where: string;
  bold: Span[];
}

interface Token {
  spellings: string[];
  matches: Uint8Array;
  typos: Uint8Array | null;
}

interface Found {
  entry: Entry;
  group: number;
}

export const MOST_RESULTS = 8;
const FEWEST_LETTERS_FOR_A_TYPO = { alone: 4, besideOthers: 3 };

const NONE = 0;
const INSIDE = 1;
const BEGINNING = 2;
const WHOLE = 3;

const EXACT_NAME = 0;
const START_OF_NAME = 1;
const START_OF_WORD = 2;
const ANYWHERE = 3;
const TYPO = 4;

const LONG: Record<string, string> = { ä: "ae", ö: "oe", ü: "ue" };
const SAINT: Record<string, string[]> = {
  "st.": ["sankt"],
  st: ["saint"],
  sankt: ["st"],
  saint: ["st"],
  ste: ["sainte"],
  sainte: ["ste"],
};
const CANTON_AT_END = new RegExp(` \\(?(${Object.keys(CANTON).join("|")})\\)?$`);
const BRACKET_AT_END = / \([^)]*\)$/;
const GAP = "\n";
const collator = new Intl.Collator("de-CH");

const wordsIn = (text: string): RegExpExecArray[] => [...text.matchAll(/[\p{L}\p{N}]+/gu)];
const plain = (text: string): string => text.normalize("NFD").replace(/\p{M}/gu, "");
const long = (text: string): string => plain(text.replace(/[äöü]/g, (letter) => LONG[letter]!));
const spellings = (word: string): string[] => [...new Set([plain(word), long(word)])];

function fullNames(name: string, words: number): Span[] {
  const all: Span[] = [[0, words]];
  if (name.includes(",")) return all;
  const base = name.replace(CANTON_AT_END, "").replace(BRACKET_AT_END, "");
  if (base === name && !name.includes("/")) return all;
  let from = 0;
  for (const part of base.split("/")) {
    const to = from + wordsIn(part).length;
    all.push([from, to]);
    from = to;
  }
  return all;
}

function vocabularyOf(words: string[]): Vocabulary {
  const all = words.map((word) => [...spellings(word.replace(".", "")), ...(SAINT[word] ?? [])]);
  const text = `${GAP}${all.flat().join(GAP)}${GAP}`;
  const wordAt = new Int32Array(text.length);
  let at = 1;
  all.forEach((own, word) => {
    for (const { length } of own) {
      wordAt.fill(word, at, at + length);
      at += length + 1;
    }
  });
  return { spellings: all, text, wordAt };
}

export function searchIndex(
  municipalities: Pick<MapMunicipality, "bfs_nr" | "name" | "canton">[],
  stops: { bfs: StopColumns["bfs"]; old: Pick<StopColumns["old"], "weekday">; new: Pick<StopColumns["new"], "weekday"> },
  names: SearchFile,
): SearchIndex {
  const known = new Map<string, number>();
  const wordNumber = (word: string): number => {
    const number = known.get(word) ?? known.size;
    known.set(word, number);
    return number;
  };
  const entry = (kind: Kind, number: number, stop: number | null, name: string, where: string, departures: number): Entry => {
    const words = wordsIn(name.toLowerCase()).map(({ 0: word, index }) => wordNumber(word === "st" && name[index + 2] === "." ? "st." : word));
    return { kind, number, stop, name, where, departures, words, fullNames: fullNames(name, words.length) };
  };
  const places = new Map(municipalities.map(({ bfs_nr, name, canton }) => [bfs_nr, entry("place", bfs_nr, null, name.normalize("NFC"), `Kanton ${CANTON[canton]}`, 0)]));
  const entries = names.map(([name, stop]) => {
    const number = stops.bfs[stop];
    const place = number === undefined ? undefined : places.get(number);
    const [old, now] = [stops.old.weekday[stop], stops.new.weekday[stop]];
    if (!place || old === undefined || now === undefined) throw new Error(`${name}: die Haltestelle ${stop} hat keine Gemeinde oder keine Abfahrten`);
    const departures = Math.max(old, now);
    place.departures += departures;
    return entry("stop", place.number, stop, name.normalize("NFC"), place.name, departures);
  });
  return { vocabulary: vocabularyOf([...known.keys()]), entries: [...places.values(), ...entries] };
}

function matchesOf({ spellings: { length }, text, wordAt }: Vocabulary, typed: string[]): Uint8Array {
  const matches = new Uint8Array(length);
  for (const part of typed) {
    for (let at = text.indexOf(part); at >= 0; at = text.indexOf(part, at + 1)) {
      const match = text[at - 1] !== GAP ? INSIDE : text[at + part.length] === GAP ? WHOLE : BEGINNING;
      const word = wordAt[at]!;
      if (match > matches[word]!) matches[word] = match;
    }
  }
  return matches;
}

export function oneLetterOff(typed: string, word: string): boolean {
  let at = 0;
  while (at < typed.length && typed[at] === word[at]) at++;
  if (at === typed.length) return true;
  const rest = typed.slice(at + 1);
  const wrong = word.startsWith(rest, at + 1);
  const missing = word.startsWith(typed.slice(at), at + 1);
  const added = word.startsWith(rest, at);
  const swapped = typed[at] === word[at + 1] && typed[at + 1] === word[at] && word.startsWith(typed.slice(at + 2), at + 2);
  return wrong || missing || added || swapped;
}

function typosOf({ spellings: words }: Vocabulary, typed: string[], fewestLetters: number): Uint8Array {
  const near = new Uint8Array(words.length);
  const parts = typed.filter(({ length }) => length >= fewestLetters);
  words.forEach((own, word) => {
    if (parts.some((part) => own.some((spelling) => oneLetterOff(part, spelling)))) near[word] = 1;
  });
  return near;
}

function inOrderFrom(start: number, entry: Entry, tokens: Token[]): number {
  const last = tokens.length - 1;
  if (start + last >= entry.words.length) return NONE;
  for (let position = 0; position < last; position++) {
    if (tokens[position]!.matches[entry.words[start + position]!] !== WHOLE) return NONE;
  }
  const match = tokens[last]!.matches[entry.words[start + last]!]!;
  return match >= BEGINNING ? match : NONE;
}

function bestMatch(entry: Entry, { matches }: Token): number {
  let best = NONE;
  for (const word of entry.words) if (matches[word]! > best) best = matches[word]!;
  return best;
}

function groupOf(entry: Entry, tokens: Token[]): number | null {
  let least = WHOLE;
  for (const token of tokens) {
    least = Math.min(least, bestMatch(entry, token));
    if (least === NONE) return null;
  }
  if (least === INSIDE) return ANYWHERE;
  let group = least === WHOLE && tokens.length === entry.words.length ? START_OF_NAME : START_OF_WORD;
  for (const [from, to] of entry.fullNames) {
    const match = inOrderFrom(from, entry, tokens);
    if (match === WHOLE && tokens.length === to - from) return EXACT_NAME;
    if (match !== NONE) group = START_OF_NAME;
  }
  return group;
}

function before(a: Found, b: Found): boolean {
  if (a.group !== b.group) return a.group < b.group;
  if (a.entry.kind !== b.entry.kind) return a.entry.kind === "place";
  if (a.entry.departures !== b.entry.departures) return a.entry.departures > b.entry.departures;
  return collator.compare(a.entry.name, b.entry.name) < 0;
}

function keep(best: Found[], found: Found): void {
  if (best.length === MOST_RESULTS && !before(found, best[best.length - 1]!)) return;
  let at = best.length;
  while (at > 0 && before(found, best[at - 1]!)) at--;
  best.splice(at, 0, found);
  if (best.length > MOST_RESULTS) best.pop();
}

function addTypos({ vocabulary, entries }: SearchIndex, tokens: Token[], best: Found[]): void {
  const { alone, besideOthers } = FEWEST_LETTERS_FOR_A_TYPO;
  for (const token of tokens) token.typos = typosOf(vocabulary, token.spellings, tokens.length === 1 ? alone : besideOthers);
  for (const entry of entries) {
    let open: Token | null = null;
    let missing = 0;
    for (const token of tokens) {
      if (bestMatch(entry, token) !== NONE) continue;
      open = token;
      missing++;
    }
    if (open?.typos && missing === 1 && entry.words.some((word) => open.typos![word] === 1)) keep(best, { entry, group: TYPO });
  }
}

function boldIn(word: string, at: number, typed: string[]): Span {
  for (const letters of [plain, long]) {
    const origin = [...word].flatMap((letter, position) => Array<number>(letters(letter).length).fill(position));
    const text = letters(word);
    for (const part of typed) {
      const from = text.indexOf(part);
      if (from >= 0) return [at + origin[from]!, at + origin[from + part.length - 1]! + 1];
    }
  }
  return [at, at + word.length];
}

function boldOf(entry: Entry, tokens: Token[]): Span[] {
  const words = wordsIn(entry.name.toLowerCase());
  const taken = new Set<number>();
  const spans = tokens.map(({ spellings: typed, matches, typos }): Span => {
    let best = -1;
    let score = NONE;
    entry.words.forEach((word, position) => {
      if (!taken.has(position) && matches[word]! > score) [best, score] = [position, matches[word]!];
    });
    if (best < 0) best = entry.words.findIndex((word, position) => !taken.has(position) && typos?.[word] === 1);
    if (best < 0) return [0, 0];
    taken.add(best);
    const { 0: word, index } = words[best]!;
    return boldIn(word, index, typed);
  });
  return spans.filter(([from, to]) => to > from).sort(([a], [b]) => a - b);
}

export function search(index: SearchIndex, text: string): Result[] {
  const tokens = wordsIn(text.normalize("NFC").toLowerCase()).map(([word]): Token => {
    const typed = spellings(word);
    return { spellings: typed, matches: matchesOf(index.vocabulary, typed), typos: null };
  });
  if (tokens.length === 0) return [];
  const best: Found[] = [];
  for (const entry of index.entries) {
    const group = groupOf(entry, tokens);
    if (group !== null) keep(best, { entry, group });
  }
  if (best.length < MOST_RESULTS) addTypos(index, tokens, best);
  return best.map(({ entry }) => {
    const { kind, number, stop, name, where } = entry;
    return { kind, number, stop, name, where, bold: boldOf(entry, tokens) };
  });
}
