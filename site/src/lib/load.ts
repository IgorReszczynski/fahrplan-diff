import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import common from "../../../contracts/publish/common.schema.json" with { type: "json" };
import evidenceSchema from "../../../contracts/publish/evidence.schema.json" with { type: "json" };
import indexSchema from "../../../contracts/publish/municipality-index.schema.json" with { type: "json" };
import municipalitySchema from "../../../contracts/publish/municipality.schema.json" with { type: "json" };
import departuresSchema from "../schema/departures.schema.json" with { type: "json" };
import { stopKey } from "./by-stop.ts";
import { DAY_TYPES } from "./labels.ts";
import { departuresOf } from "./metrics.ts";
import type { DeparturesFile, EvidenceFile, Feed, IndexFile, Metric, MunicipalityFile, Side, Total } from "./types.ts";

export class DataError extends Error {
  override name = "DataError";
}

export interface Evidence {
  path: string;
  url: string;
  bytes: number;
  files: EvidenceFile["files"];
}

export interface Comparison {
  file: MunicipalityFile;
  departures: DeparturesFile | null;
  evidence: Evidence;
}

export interface Municipality {
  entry: IndexFile["municipalities"][number];
  lead: Comparison;
  draft: Comparison | null;
}

export interface SiteData {
  index: IndexFile;
  municipalities: Municipality[];
  comparisons: Comparison[];
}

const SIDES: Side[] = ["old", "new"];
const INDEX_NAME = "municipality-index.json";

export const ajv = new Ajv2020({ strict: true, strictRequired: false, strictTypes: false, strictTuples: false });
ajv.addSchema(common);
const validators = {
  index: ajv.compile(indexSchema),
  municipality: ajv.compile(municipalitySchema),
  evidence: ajv.compile(evidenceSchema),
  departures: ajv.compile(departuresSchema),
};

export function read<T>(path: string, validate: ValidateFunction): T {
  let document: unknown;
  try {
    document = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new DataError(`${path}: nicht lesbar. ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!validate(document)) {
    const [first] = validate.errors ?? [];
    throw new DataError(`${path}: verletzt das Schema bei ${first?.instancePath || "/"}: ${first?.message} (${first?.schemaPath})`);
  }
  return document as T;
}

export function demand(condition: boolean, path: string, problem: string): asserts condition {
  if (!condition) throw new DataError(`${path}: ${problem}`);
}

function sameTimetables(a: MunicipalityFile["timetables"], b: MunicipalityFile["timetables"]): boolean {
  return a.comparison_id === b.comparison_id && a.old.file_hash === b.old.file_hash && a.new.file_hash === b.new.file_hash;
}

function sums(rows: [string, number][]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const [name, dates] of rows) totals.set(name, (totals.get(name) ?? 0) + dates);
  return totals;
}

function checkSums(path: string, list: string, metric: Metric, rows: Record<Side, Total>[]): void {
  for (const side of SIDES) {
    const value = metric[side];
    if (value.state === "unknown") continue;
    const total = rows.reduce((sum, row) => sum + row[side].value, 0);
    const expected = value.state === "value" ? value.value : 0;
    demand(total === expected, path, `${list}, ${metric.day_type}, ${side}: zusammen ${total} Abfahrten, die Gemeindedatei nennt ${expected}`);
    demand(rows.every((row) => row[side].dates_total === value.dates_total), path, `${list}, ${metric.day_type}, ${side}: andere Zahl von Tagen als in der Gemeindedatei`);
  }
}

function checkCited(path: string, list: string, kind: string, metric: Metric, side: Side, document: EvidenceFile, column: 2 | 3, rows: [string, number][]): void {
  if (metric[side].state !== "value") return;
  const cited = sums((document.evidence[metric.evidence]?.[side] ?? []).flatMap((position) => {
    const row = document.rows[position];
    return row ? [[row[column] ?? "", row[5] ?? 0] as [string, number]] : [];
  }));
  for (const [name, dates] of sums(rows)) {
    demand((cited.get(name) ?? 0) === dates, path, `${kind} ${name}, ${metric.day_type}, ${side}: die Belege nennen ${cited.get(name) ?? 0} Abfahrten, ${list} nennt ${dates}`);
  }
}

function checkStops(path: string, file: MunicipalityFile, departures: DeparturesFile, document: EvidenceFile): void {
  for (const [key, rows] of Map.groupBy(departures.by_stop, stopKey)) {
    demand(rows.length === DAY_TYPES.length && new Set(rows.map((row) => row.day_type)).size === DAY_TYPES.length, path, `by_stop: Haltestelle ${key} hat nicht genau eine Zeile pro Tagesart`);
    demand(new Set(rows.map((row) => JSON.stringify([row.name, row.name_old]))).size === 1, path, `by_stop: Haltestelle ${key} hat zwei Namen`);
  }
  for (const metric of departuresOf(file)) {
    const rows = departures.by_stop.filter((row) => row.day_type === metric.day_type);
    checkSums(path, "by_stop", metric, rows);
    checkCited(path, "by_stop", "Haltestelle", metric, "old", document, 3, rows.map((row) => [row.name_old ?? row.name, row.old.value]));
    checkCited(path, "by_stop", "Haltestelle", metric, "new", document, 3, rows.map((row) => [row.name, row.new.value]));
  }
}

function checkConnections(path: string, file: MunicipalityFile, document: EvidenceFile): void {
  for (const { place, day_type, evidence, ...sides } of file.direct_destinations) {
    for (const side of SIDES) {
      const value = sides[side];
      if (!value) continue;
      const name = `${place.name}, ${day_type}, ${side}`;
      demand(value.trips >= value.dates_served && (value.trips > 0) === (value.dates_served > 0), path, `${name}: ${value.trips} direkte Fahrten an ${value.dates_served} Tagen`);
      demand(value.linked_trips <= value.trips, path, `${name}: ${value.linked_trips} von ${value.trips} direkten Fahrten über eine Verbindung`);
      demand(value.trips === 0 || (document.evidence[evidence]?.[side].length ?? 0) > 0, path, `${name}: direkte Fahrten ohne Beleg`);
    }
  }
}

function checkNames(path: string, file: MunicipalityFile, departures: DeparturesFile, document: EvidenceFile): void {
  for (const metric of departuresOf(file)) {
    const rows = departures.by_name.filter((row) => row.day_type === metric.day_type);
    const keys = new Set(rows.map(({ operator, name, mode }) => JSON.stringify([operator, name, mode])));
    demand(keys.size === rows.length, path, `by_name nennt eine Linie zweimal, ${metric.day_type}`);
    checkSums(path, "by_name", metric, rows);
    for (const side of SIDES) checkCited(path, "by_name", "Linie", metric, side, document, 2, rows.map((row) => [row.name, row[side].value]));
  }
}

function loadEvidence(folder: string, file: MunicipalityFile, departures: DeparturesFile | null): Evidence {
  const { bfs_nr } = file.municipality;
  const path = join(folder, "evidence", `${bfs_nr}.json`);
  const document = read<EvidenceFile>(path, validators.evidence);
  const expected = `data/${file.timetables.comparison_id}/evidence/${bfs_nr}.json`;
  demand(file.evidence_file === expected, path, `evidence_file nennt ${file.evidence_file}, erwartet ist ${expected}`);
  demand(document.bfs_nr === bfs_nr, path, `gehört zu Gemeinde ${document.bfs_nr}`);
  demand(sameTimetables(document.timetables, file.timetables), path, "gehört zu anderen Fahrplänen als die Gemeindedatei");
  demand(document.data_version === file.data_version, path, "hat einen anderen Datenstand als die Gemeindedatei");

  const cited = [
    ...file.metrics.map((row) => row.evidence),
    ...file.direct_destinations.map((row) => row.evidence),
    ...file.changes.map((row) => row.evidence),
    ...file.lines.flatMap((line) => line.coverage?.evidence ?? []),
    ...(file.unexplained ? [file.unexplained.evidence] : []),
  ];
  for (const key of cited) demand(Object.hasOwn(document.evidence, key), path, `Beleg fehlt: ${key}`);
  for (const [key, sides] of Object.entries(document.evidence)) {
    for (const side of SIDES) {
      demand(sides[side].every((row) => row < document.rows.length), path, `Beleg ${key} nennt eine Zeile, die es nicht gibt`);
    }
  }
  demand(document.rows.every((row) => row[0] < document.files.length), path, "eine Zeile nennt eine Datei, die es nicht gibt");
  checkConnections(path, file, document);
  if (departures) {
    checkNames(path, file, departures, document);
    checkStops(path, file, departures, document);
  }
  return { path, url: `/${file.evidence_file}`, bytes: statSync(path).size, files: document.files };
}

function loadDepartures(path: string, file: MunicipalityFile): DeparturesFile {
  const document = read<DeparturesFile>(path, validators.departures);
  const { timetables, municipality } = file;
  demand(
    document.bfs_nr === municipality.bfs_nr &&
      document.comparison_id === timetables.comparison_id &&
      SIDES.every((side) => document.file_hash[side] === timetables[side].file_hash),
    path,
    "gehört nicht zur Gemeindedatei",
  );
  for (const metric of departuresOf(file)) {
    for (const side of SIDES) {
      const value = metric[side];
      const list = document.day_types[metric.day_type][side];
      demand((list === null) === (value.state === "unknown"), path, `${metric.day_type}, ${side}: nur eine der zwei Dateien nennt den Wert unbekannt`);
      if (list === null || value.state === "unknown") continue;
      const { dates_total, departures } = list;
      const total = departures.reduce((sum, [, dates]) => sum + dates, 0);
      const expected = value.state === "value" ? value.value : 0;
      demand(
        total === expected && dates_total === value.dates_total,
        path,
        `${metric.day_type}, ${side}: ${total} Abfahrten an ${dates_total} Tagen, die Gemeindedatei nennt ${expected} an ${value.dates_total}`,
      );
    }
  }
  return document;
}

function loadComparisons(root: string, name: string): Comparison[] {
  const folder = join(root, name);
  const entries = readdirSync(folder, { withFileTypes: true });
  const numbers = new Set<string>();
  const departures = new Set<string>();
  for (const entry of entries) {
    if (entry.isDirectory() && entry.name === "evidence") continue;
    const [, bfs, kind] = /^(\d+)(\.departures)?\.json$/.exec(entry.name) ?? [];
    demand(entry.isFile() && bfs !== undefined, join(folder, entry.name), "unbekannte Datei");
    (kind ? departures : numbers).add(bfs);
  }
  for (const bfs of departures) demand(numbers.has(bfs), join(folder, `${bfs}.departures.json`), "ohne Gemeindedatei");

  return [...numbers].map((bfs) => {
    const path = join(folder, `${bfs}.json`);
    const file = read<MunicipalityFile>(path, validators.municipality);
    demand(String(file.municipality.bfs_nr) === bfs, path, `enthält die Gemeinde ${file.municipality.bfs_nr}`);
    demand(file.timetables.comparison_id === name, path, `enthält den Vergleich ${file.timetables.comparison_id}`);
    const known = new Set(file.lines.map((line) => line.line_id));
    const named = [
      ...file.metrics.flatMap((row) => [...row.incomplete_lines, row.line_id ?? []].flat()),
      ...file.changes.flatMap((row) => row.line_id ?? []),
    ];
    for (const line of named) demand(known.has(line), path, `Linie ${line} steht nicht in lines`);
    if (file.headline !== "no_stop") {
      const days = new Set(file.metrics.filter((row) => row.metric === "stop_departures").map((row) => row.day_type));
      for (const day of DAY_TYPES) demand(days.has(day), path, `stop_departures fehlt für ${day}`);
    }
    const list = departures.has(bfs) ? loadDepartures(join(folder, `${bfs}.departures.json`), file) : null;
    return { file, departures: list, evidence: loadEvidence(folder, file, list) };
  });
}

function newest(comparisons: Comparison[]): Comparison | null {
  const age = ({ file }: Comparison) => `${file.timetables.new.timetable_year} ${file.timetables.new.published_on}`;
  return comparisons.toSorted((a, b) => age(b).localeCompare(age(a)))[0] ?? null;
}

export function belongTogether(draft: MunicipalityFile, final: MunicipalityFile): boolean {
  return (
    draft.timetables.purpose === "backtest" &&
    draft.timetables.new.kind === "draft" &&
    final.timetables.new.kind === "final" &&
    draft.timetables.new.timetable_year === final.timetables.new.timetable_year &&
    draft.municipality.bfs_nr === final.municipality.bfs_nr &&
    draft.municipality.status_date === final.municipality.status_date &&
    draft.timetables.old.file_hash === final.timetables.old.file_hash
  );
}

export function loadSite(folder: string | undefined): SiteData {
  if (!folder) {
    throw new DataError("FAHRPLAN_DATA fehlt. Die Variable nennt den Ordner mit municipality-index.json und einem Ordner pro Vergleich.");
  }
  const root = resolve(folder);
  const indexPath = join(root, INDEX_NAME);
  const index = read<IndexFile>(indexPath, validators.index);
  const comparisons: Comparison[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.name === INDEX_NAME) continue;
    demand(entry.isDirectory(), join(root, entry.name), "unbekannte Datei");
    comparisons.push(...loadComparisons(root, entry.name));
  }

  const listed = new Set(index.municipalities.map((entry) => entry.bfs_nr));
  for (const { file, evidence } of comparisons) {
    demand(listed.has(file.municipality.bfs_nr), evidence.path, `Gemeinde ${file.municipality.bfs_nr} fehlt in ${INDEX_NAME}`);
    demand(file.data_version === index.data_version, evidence.path, `Datenstand ${file.data_version}, der Index hat ${index.data_version}`);
  }

  const municipalities = index.municipalities.map((entry) => {
    const own = comparisons.filter(({ file }) => file.municipality.bfs_nr === entry.bfs_nr);
    const lead = newest(own.filter(({ file }) => file.timetables.new.kind === "final")) ?? newest(own);
    demand(lead !== null, indexPath, `für ${entry.name} (${entry.bfs_nr}) gibt es keine Gemeindedatei`);
    demand(lead.file.timetables.purpose !== "backtest", lead.evidence.path, `Rückblick auf den Entwurf, aber für ${entry.name} fehlt der definitive Fahrplan`);
    demand(entry.name === lead.file.municipality.name && entry.canton === lead.file.municipality.canton, indexPath, `${entry.name} heisst in der Gemeindedatei anders`);
    return { entry, lead, draft: newest(own.filter(({ file }) => belongTogether(file, lead.file))) };
  });
  return { index, municipalities, comparisons };
}

export interface FeedFile extends Feed {
  name: string;
  url: string;
}

export function feedFiles(comparisons: Comparison[]): FeedFile[] {
  const feeds = new Map<string, FeedFile>();
  for (const { file, evidence } of comparisons) {
    for (const side of SIDES) {
      const feed = file.timetables[side];
      const source = evidence.files.find((entry) => entry.file_hash === feed.file_hash);
      demand(source !== undefined, evidence.path, `die Datei ${feed.file_hash} steht nicht in files`);
      feeds.set(feed.file_hash, { ...feed, name: source.name, url: source.url });
    }
  }
  return [...feeds.values()].sort((a, b) => a.published_on.localeCompare(b.published_on));
}
