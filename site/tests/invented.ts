import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { MapFile } from "../src/lib/map-types.ts";
import type { Canton } from "../src/lib/types.ts";

export const NOTICE = "Unabhängiges Projekt, kein Angebot von Bund, Kanton oder Transportunternehmen.";
export const VERSION = "erfunden-1";
export const FEEDS: MapFile["timetables"] = {
  old: { timetable_year: 2026, published_on: "2025-12-10", file_hash: "a".repeat(64) },
  new: { timetable_year: 2027, published_on: "2026-12-10", file_hash: "c".repeat(64) },
};

export const PLACES: { bfs_nr: number; name: string; canton: Canton }[] = [
  { bfs_nr: 9001, name: "Testwil", canton: "TG" },
  { bfs_nr: 9002, name: "Gleichwil", canton: "TG" },
  { bfs_nr: 9003, name: "Übungen", canton: "ZH" },
  { bfs_nr: 9004, name: "Offenberg", canton: "BE" },
  { bfs_nr: 9005, name: "Flächenau", canton: "SG" },
  { bfs_nr: 9006, name: "Haltlos", canton: "GR" },
  { bfs_nr: 9007, name: "Entwurfingen", canton: "ZH" },
  { bfs_nr: 9008, name: "Zeitlosen", canton: "AG" },
  { bfs_nr: 9009, name: "Rätselwil", canton: "ZH" },
  { bfs_nr: 9010, name: "Freitagen", canton: "TG" },
  { bfs_nr: 9011, name: "Grosshalten", canton: "TG" },
  { bfs_nr: 9012, name: "Fünfhalten", canton: "TG" },
];

export function write(folder: string, files: Map<string, unknown>): string {
  rmSync(folder, { recursive: true, force: true });
  for (const [name, content] of files) {
    const path = join(folder, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(content));
  }
  return folder;
}
