import { lineNumber, list, natural } from "./format.ts";
import { DAY_NAME, DAY_TYPES, ON_DAY } from "./labels.ts";
import { departuresOn, known, openDraft } from "./metrics.ts";
import { DIFFERS_FROM, shownPair, type ListRow } from "./rows.ts";
import type { DeparturesFile, Line, MunicipalityFile, NamedDepartures, Side } from "./types.ts";

export function notInData(file: MunicipalityFile): Set<string> {
  return new Set(file.lines.filter((line) => line.coverage?.status === "absent_unexplained").map((line) => line.name));
}

function served(rows: NamedDepartures[], side: Side): boolean {
  return rows.some((row) => row[side].value > 0);
}

function group<Key>(rows: NamedDepartures[], keyOf: (row: NamedDepartures) => Key): Map<Key, NamedDepartures[]> {
  const groups = new Map<Key, NamedDepartures[]>();
  for (const row of rows) groups.set(keyOf(row), [...(groups.get(keyOf(row)) ?? []), row]);
  return groups;
}

function joinOperators(rows: NamedDepartures[]): NamedDepartures[] {
  const operators = [...group(rows, ({ operator }) => operator).values()].filter((own) => served(own, "old") || served(own, "new"));
  const before = operators.find((own) => !served(own, "new"));
  const after = operators.find((own) => !served(own, "old"));
  if (operators.length !== 2 || !before?.[0] || !after?.[0]) return operators.flat();
  const operator = `${before[0].operator}, neu ${after[0].operator}`;
  return DAY_TYPES.flatMap((day) => {
    const old = before.find((row) => row.day_type === day);
    const now = after.find((row) => row.day_type === day);
    const row = old ?? now;
    return row ? [{ ...row, operator, old: (old ?? row).old, new: (now ?? row).new }] : [];
  });
}

export function lineRows(file: MunicipalityFile, departures: DeparturesFile): ListRow[] {
  const open = openDraft(file);
  const missing = notInData(file);
  const { gone, added } = goneAndNew(file, departures);
  const numbers = group(departures.by_name, ({ name, mode }) => JSON.stringify([name, mode]));
  const lines = group([...numbers.values()].flatMap(joinOperators), ({ operator, name, mode }) => JSON.stringify([operator, name, mode]));
  return [...lines.values()]
    .flatMap((rows) => {
      const [first] = rows;
      if (!first || !(served(rows, "old") || served(rows, "new"))) return [];
      const { name, operator } = first;
      const days = DAY_TYPES.map((dayType) => {
        const row = rows.find((one) => one.day_type === dayType);
        const shown = row ? shownPair(row.old, row.new) : { old: 0, new: 0 };
        const side = (one: Side) => (known(file, dayType, one) ? shown[one] : null);
        return { dayType, old: side("old"), new: side("new"), comparable: true, evidence: [departuresOn(file, dayType).evidence] };
      });
      return [
        {
          name,
          label: `Linie ${name}, Abfahrten pro Tag`,
          notes: [operator],
          state: gone.includes(name) ? goneText(file) : added.includes(name) && !open ? addedText(file) : null,
          days,
          nothing: { old: "kein Angebot", new: open ? "nicht im Entwurf" : missing.has(name) ? "nicht in den Daten" : "kein Angebot" },
          line: name,
        },
      ];
    })
    .sort((a, b) => natural(a.name, b.name) || natural(a.notes[0] ?? "", b.notes[0] ?? ""));
}

function servedDaily(rows: NamedDepartures[], side: Side): boolean {
  return rows.some((row) => shownPair(row.old, row.new)[side] >= DIFFERS_FROM);
}

export function goneAndNew(file: MunicipalityFile, departures: DeparturesFile): { gone: string[]; added: string[] } {
  const numbers = group(departures.by_name, ({ name }) => name);
  const missing = openDraft(file) ? new Set<string>() : notInData(file);
  const without = (from: Side, to: Side) => {
    if (!DAY_TYPES.every((day) => known(file, day, to))) return [];
    return [...numbers]
      .filter(([name, rows]) => !missing.has(name) && servedDaily(rows, from) && !served(rows, to))
      .map(([name]) => name)
      .sort(natural);
  };
  return { gone: without("old", "new"), added: without("new", "old") };
}

export function missingInDraft(draft: MunicipalityFile, drafted: DeparturesFile, final: DeparturesFile): string[] {
  if (!DAY_TYPES.every((day) => known(draft, day, "new"))) return [];
  const there = new Set(drafted.by_name.filter((row) => row.new.value > 0).map(({ name }) => name));
  return [...group(final.by_name, ({ name }) => name)]
    .filter(([name, rows]) => !there.has(name) && servedDaily(rows, "new"))
    .map(([name]) => name)
    .sort(natural);
}

export function onlyAlighting(file: MunicipalityFile, departures: DeparturesFile | null, line: Line): boolean {
  if (!departures || !DAY_TYPES.every((day) => known(file, day, "old") && known(file, day, "new"))) return false;
  const rows = departures.by_name.filter(({ name, operator }) => name === line.name && operator === line.operator);
  return !served(rows, "old") && !served(rows, "new");
}

export function goneText(file: MunicipalityFile): string {
  return `${openDraft(file) ? "Im Entwurf nicht" : "Nicht mehr"} in ${file.municipality.name}`;
}

export function addedText(file: MunicipalityFile): string {
  return `Neu in ${file.municipality.name}`;
}

function withAmount(name: string, departures: DeparturesFile, side: Side): string {
  const rows = departures.by_name.filter((row) => row.name === name);
  for (const day of DAY_TYPES) {
    const amount = rows.filter((row) => row.day_type === day).reduce((sum, row) => sum + shownPair(row.old, row.new)[side], 0);
    if (amount < DIFFERS_FROM) continue;
    return `Linie\u00a0${name} (${lineNumber(amount)} ${day === "weekday" ? `pro Tag, ${DAY_NAME[day]}` : ON_DAY[day]})`;
  }
  throw new Error(`Linie ${name} hat an keinem Tag eine Abfahrt`);
}

export function numbersSentence(file: MunicipalityFile, departures: DeparturesFile): string {
  const { gone, added } = goneAndNew(file, departures);
  const amounts = (names: string[], side: Side) => list(names.map((name) => withAmount(name, departures, side)));
  const sentences = [
    ...(gone.length > 0 ? [`${goneText(file)}: ${amounts(gone, "old")}.`] : []),
    ...(added.length > 0 && !openDraft(file) ? [`${addedText(file)}: ${amounts(added, "new")}.`] : []),
  ];
  return sentences.join(" ");
}
