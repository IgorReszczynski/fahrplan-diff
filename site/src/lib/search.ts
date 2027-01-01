import { CANTON } from "./labels.ts";
import type { MapMunicipality, SearchFile, StopColumns } from "./map-types.ts";
import { OTHER_NAMES } from "./other-names.ts";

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
  own: number;
  parts: Span[];
  others: { name: string; span: Span }[];
}

export interface SearchIndex {
  vocabulary: Vocabulary;
  entries: Entry[];
  entriesOfWord: number[][];
}

export interface Result {
  kind: Kind;
  number: number;
  stop: number | null;
  name: string;
  shown: string;
  where: string;
  bold: Span[];
}

interface Token {
  spellings: string[];
  matches: Uint8Array;
  typos: Uint8Array;
}

interface Found {
  entry: Entry;
  group: number;
  complete: boolean;
}

export const MOST_LETTERS = 100;
export const MOST_RESULTS = 8;
export const PLACES_FOR_TYPOS = 2;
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

const HALF_A_MATCH = 0.5;

const LONG: Record<string, string> = { ä: "ae", ö: "oe", ü: "ue" };
const SAINT = new Map([
  ["st.", "sankt"],
  ["st", "saint"],
  ["sankt", "st"],
  ["saint", "st"],
  ["ste", "sainte"],
  ["sainte", "ste"],
]);
const CANTON_AT_END = new RegExp(` \\(?(${Object.keys(CANTON).join("|")})\\)?$`);
const BRACKET_AT_END = / \([^)]*\)$/;
const GAP = "\n";
const NO_PARTS: Span[] = [];
const NO_OTHERS: Entry["others"] = [];
const collator = new Intl.Collator("de-CH");

const WORD = /[\p{L}\p{N}]+/gu;
const wordsIn = (text: string): string[] => text.match(WORD) ?? [];
const placedWordsIn = (text: string): RegExpExecArray[] => [...text.matchAll(WORD)];
const plain = (text: string): string => text.normalize("NFD").replace(/\p{M}/gu, "");
const long = (text: string): string => plain(text.replace(/[äöü]/g, (letter) => LONG[letter]!));
const spellings = (word: string): string[] => [...new Set([plain(word), long(word)])];

function nameWords(name: string): string[] {
  if (!name.includes("st.")) return wordsIn(name);
  return placedWordsIn(name).map(({ 0: word, index }) => (word === "st" && name[index + 2] === "." ? "st." : word));
}

function partsOf(name: string): Span[] {
  if (name.includes(",")) return NO_PARTS;
  const base = name.replace(CANTON_AT_END, "").replace(BRACKET_AT_END, "");
  if (base === name && !name.includes("/")) return NO_PARTS;
  let from = 0;
  return base.split("/").map((part) => {
    const to = from + wordsIn(part).length;
    const span: Span = [from, to];
    from = to;
    return span;
  });
}

function vocabularyOf(words: string[]): Vocabulary {
  const all = words.map((word) => {
    const saint = SAINT.get(word);
    return [...spellings(word.replace(".", "")), ...(saint === undefined ? [] : [saint])];
  });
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
  otherNames = OTHER_NAMES,
): SearchIndex {
  const known = new Map<string, number>();
  const wordNumber = (word: string): number => {
    const number = known.get(word) ?? known.size;
    known.set(word, number);
    return number;
  };
  const entry = (kind: Kind, number: number, stop: number | null, name: string, where: string, departures: number): Entry => {
    const words = nameWords(name.toLowerCase()).map(wordNumber);
    return { kind, number, stop, name, where, departures, words, own: words.length, parts: partsOf(name), others: NO_OTHERS };
  };
  const places = new Map(municipalities.map(({ bfs_nr, name, canton }) => [bfs_nr, entry("place", bfs_nr, null, name.normalize("NFC"), `Kanton ${CANTON[canton]}`, 0)]));
  for (const { number, others } of otherNames) {
    const place = places.get(number);
    if (!place) continue;
    place.others = others.map((name) => {
      const from = place.words.length;
      place.words.push(...nameWords(name.toLowerCase()).map(wordNumber));
      return { name, span: [from, place.words.length] };
    });
    place.parts = [...place.parts, ...place.others.map(({ span }) => span)];
  }
  const halts = names.map(([name, stop]) => {
    const number = stops.bfs[stop];
    const place = number === undefined ? undefined : places.get(number);
    const [old, now] = [stops.old.weekday[stop], stops.new.weekday[stop]];
    if (!place || old === undefined || now === undefined) throw new Error(`${name}: die Haltestelle ${stop} hat keine Gemeinde oder keine Abfahrten`);
    const departures = Math.max(old, now);
    place.departures += departures;
    return entry("stop", place.number, stop, name.normalize("NFC"), place.name, departures);
  });
  const entries = [...places.values(), ...halts];
  const entriesOfWord = Array.from(known, (): number[] => []);
  entries.forEach(({ words }, position) => words.forEach((word) => entriesOfWord[word]!.push(position)));
  return { vocabulary: vocabularyOf([...known.keys()]), entries, entriesOfWord };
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

function restFits(typed: string, from: number, word: string, at: number): boolean {
  while (from < typed.length && typed.charCodeAt(from) === word.charCodeAt(at)) {
    from++;
    at++;
  }
  return from >= typed.length;
}

export function oneLetterOff(typed: string, word: string): number {
  let at = 0;
  while (at < typed.length && typed.charCodeAt(at) === word.charCodeAt(at)) at++;
  const longer = word.length - typed.length;
  if (at === typed.length) return longer === 1 ? WHOLE : BEGINNING;
  const wrong = restFits(typed, at + 1, word, at + 1);
  const missing = restFits(typed, at, word, at + 1);
  const added = restFits(typed, at + 1, word, at);
  const swapped = typed[at] === word[at + 1] && typed[at + 1] === word[at] && restFits(typed, at + 2, word, at + 2);
  if ((longer === 0 && (wrong || swapped)) || (longer === 1 && missing) || (longer === -1 && added)) return WHOLE;
  return wrong || missing || added || swapped ? BEGINNING : NONE;
}

function typosOf({ spellings: words }: Vocabulary, typed: string[], matches: Uint8Array, fewestLetters: number): Uint8Array {
  const near = new Uint8Array(words.length);
  for (const part of typed) {
    if (part.length < fewestLetters) continue;
    for (let word = 0; word < words.length; word++) {
      if (matches[word] !== NONE) continue;
      for (const spelling of words[word]!) near[word] = Math.max(near[word]!, oneLetterOff(part, spelling));
    }
  }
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

function leastMatch(entry: Entry, tokens: Token[]): number {
  let least = WHOLE;
  for (const token of tokens) {
    least = Math.min(least, bestMatch(entry, token));
    if (least === NONE) break;
  }
  return least;
}

function groupOf(entry: Entry, tokens: Token[], least: number): number {
  if (least === INSIDE) return ANYWHERE;
  let group = least === WHOLE && tokens.length === entry.own ? START_OF_NAME : START_OF_WORD;
  const start = inOrderFrom(0, entry, tokens);
  if (start === WHOLE && tokens.length === entry.own) return EXACT_NAME;
  if (start !== NONE) group = START_OF_NAME;
  for (const [from, to] of entry.parts) {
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

function entriesWith({ entries, entriesOfWord }: SearchIndex, words: Uint8Array): Entry[] {
  const seen = new Uint8Array(entries.length);
  const found: Entry[] = [];
  for (let word = 0; word < words.length; word++) {
    if (words[word] === 0) continue;
    for (const position of entriesOfWord[word]!) {
      if (seen[position] === 1) continue;
      seen[position] = 1;
      found.push(entries[position]!);
    }
  }
  return found;
}

function isTypoOf(entry: Entry, tokens: Token[]): boolean {
  let typos = 0;
  for (const token of tokens) {
    if (bestMatch(entry, token) !== NONE) continue;
    if (!entry.words.some((word) => token.typos[word] !== NONE)) return false;
    typos++;
  }
  return typos === 1;
}

function isTypoOfWholeName(entry: Entry, tokens: Token[]): boolean {
  const fits = ([from, to]: Span): boolean => {
    if (to - from !== tokens.length) return false;
    const wrong = tokens.filter(({ matches }, position) => matches[entry.words[from + position]!] !== WHOLE);
    return wrong.length === 1 && wrong[0]!.typos[entry.words[from + tokens.indexOf(wrong[0]!)]!] === WHOLE;
  };
  return fits([0, entry.own]) || entry.parts.some(fits);
}

const isBetterThanATypo = ({ entry, group, complete }: Found): boolean => complete || group === EXACT_NAME || (group === START_OF_NAME && entry.kind === "place");

function withTypos(index: SearchIndex, tokens: Token[], correct: Found[]): Found[] {
  const strong: Found[] = [];
  const others: Found[] = [];
  const known = new Set(correct.map(({ entry }) => entry));
  for (const { typos } of tokens) {
    for (const entry of entriesWith(index, typos)) {
      if (known.has(entry)) continue;
      known.add(entry);
      const found = { entry, group: TYPO, complete: false };
      if (entry.kind === "place" && isTypoOfWholeName(entry, tokens)) keep(strong, found);
      else if (correct.length < MOST_RESULTS && isTypoOf(entry, tokens)) keep(others, found);
    }
  }
  const at = correct.findLastIndex(isBetterThanATypo) + 1;
  const first = strong.splice(0, PLACES_FOR_TYPOS);
  const rest = [...strong, ...others].sort((a, b) => (before(a, b) ? -1 : 1));
  return [...correct.slice(0, at), ...first, ...correct.slice(at), ...rest].slice(0, MOST_RESULTS);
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

function shownAs(entry: Entry, tokens: Token[]): { shown: string; words: number[] } {
  const own = entry.words.slice(0, entry.own);
  const score = (words: number[]) => tokens.reduce((sum, { matches, typos }) => sum + Math.max(...words.map((word) => matches[word]! || (typos[word] === NONE ? 0 : HALF_A_MATCH))), 0);
  let best = { shown: entry.name, words: own };
  let most = score(own);
  for (const { name, span } of entry.others) {
    const words = entry.words.slice(...span);
    if (score(words) <= most) continue;
    most = score(words);
    best = { shown: `${entry.name} (${name})`, words: [...own, ...words] };
  }
  return best;
}

function boldOf(shown: string, words: number[], tokens: Token[]): Span[] {
  const placed = placedWordsIn(shown.toLowerCase());
  const taken = new Set<number>();
  const spans = tokens.map(({ spellings: typed, matches, typos }): Span => {
    let best = -1;
    let score = NONE;
    words.forEach((word, position) => {
      if (!taken.has(position) && matches[word]! > score) [best, score] = [position, matches[word]!];
    });
    if (best < 0) best = words.findIndex((word, position) => !taken.has(position) && typos[word] !== NONE);
    if (best < 0) return [0, 0];
    taken.add(best);
    const { 0: word, index } = placed[best]!;
    return boldIn(word, index, typed);
  });
  return spans.filter(([from, to]) => to > from).sort(([a], [b]) => a - b);
}

export function search(index: SearchIndex, text: string): Result[] {
  const typedWords = wordsIn(text.normalize("NFC").toLowerCase());
  const { alone, besideOthers } = FEWEST_LETTERS_FOR_A_TYPO;
  const tokens = typedWords.map((word): Token => {
    const typed = spellings(word);
    const matches = matchesOf(index.vocabulary, typed);
    return { spellings: typed, matches, typos: typosOf(index.vocabulary, typed, matches, typedWords.length === 1 ? alone : besideOthers) };
  });
  if (tokens.length === 0) return [];
  const correct: Found[] = [];
  const longest = tokens.reduce((a, b) => (b.spellings[0]!.length > a.spellings[0]!.length ? b : a));
  for (const entry of entriesWith(index, longest.matches)) {
    const least = leastMatch(entry, tokens);
    if (least !== NONE) keep(correct, { entry, group: groupOf(entry, tokens, least), complete: least === WHOLE });
  }
  return withTypos(index, tokens, correct).map(({ entry }) => {
    const { kind, number, stop, name, where } = entry;
    const { shown, words } = shownAs(entry, tokens);
    return { kind, number, stop, name, shown, where, bold: boldOf(shown, words, tokens) };
  });
}
