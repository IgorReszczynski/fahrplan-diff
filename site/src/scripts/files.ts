import type { MapFile, PlaceFile, SearchFile, StopColumns } from "../lib/map-types.ts";
import { unpack, type PackedPlace } from "../lib/pack.ts";
import { searchIndex, type SearchIndex } from "../lib/search.ts";

const files = new Map<string, Promise<unknown>>();

async function read(name: string): Promise<unknown> {
  const response = await fetch(`/karte/${name}`);
  if (!response.ok) throw new Error(`${name}: ${response.status}`);
  return response.json();
}

function kept<T>(name: string, load: () => Promise<T>): Promise<T> {
  const known = files.get(name);
  if (known) return known as Promise<T>;
  const loading = load();
  files.set(name, loading);
  loading.catch(() => files.delete(name));
  return loading;
}

export function file<T>(name: string): Promise<T> {
  return kept(name, () => read(name) as Promise<T>);
}

export function placeFile(municipality: number): Promise<PlaceFile> {
  const name = `places/${municipality}.json`;
  return kept(name, async () => unpack((await read(name)) as PackedPlace));
}

export function placesIndex(): Promise<SearchIndex> {
  return kept("index", async () => {
    const [map, stops, names] = await Promise.all([file<MapFile>("map.json"), file<StopColumns>("stops.json"), file<SearchFile>("search.json")]);
    return searchIndex(map.municipalities, stops, names);
  });
}

export function find<T extends Element>(selector: string, type: new () => T, root: ParentNode = document): T {
  const element = root.querySelector(selector);
  if (!(element instanceof type)) throw new Error(`Element fehlt: ${selector}`);
  return element;
}

export function element<K extends keyof HTMLElementTagNameMap>(name: K, className = "", ...content: (Node | string)[]): HTMLElementTagNameMap[K] {
  const created = document.createElement(name);
  if (className) created.className = className;
  created.append(...content);
  return created;
}
