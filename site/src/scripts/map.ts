import { NO_FILTERS, isAddress, readAddress, writeAddress, type Filters } from "../lib/address.ts";
import { Place, type Direct } from "../lib/direct.ts";
import { CANTON, DAY_TYPES } from "../lib/labels.ts";
import type { Box, CantonFile, CantonStop, MapFile, MapMunicipality, PlaceFile, StopColumns, Topology } from "../lib/map-types.ts";
import { changesOn, unevenText, type Changes } from "../lib/marks.ts";
import { Borders, contains } from "../lib/topology.ts";
import type { DayType } from "../lib/types.ts";
import { around, fit, keepInside, moveBy, toGround, toScreen, zoomAt, type Size, type View } from "../lib/viewport.ts";
import { Painter } from "./canvas.ts";
import { file, find } from "./files.ts";
import { PlacePanel } from "./place-panel.ts";

const ZOOM_STEP = 1.6;
const KEY_STEP = 60;
const WHEEL_SPEED = 0.01;
const FIT_MARGIN = 20;
const DIRECT_CHOICE = { mouse: 2, touch: 6 };
const DETAIL_FROM = 8;
const STOP_CHOICE_FROM = 50;
const STOP_REACH = 12;
const CLICK_REACH = { mouse: 4, touch: 10 };

const root = find("[data-map]", HTMLElement);
const area = find(".map-area", HTMLElement);
const frame = find(".map-frame", HTMLElement);
const canvas = find(".map-canvas", HTMLCanvasElement);
const status = find(".map-status", HTMLElement);
const legend = find(".legend", HTMLElement);
const uneven = find(".map-uneven", HTMLElement);
const empty = find(".place-empty", HTMLElement);
const days = [...document.querySelectorAll<HTMLInputElement>(".map-area .switch input")];
const years = { old: Number(root.dataset["old"]), new: Number(root.dataset["new"]) };

interface Loaded {
  map: MapFile;
  stops: StopColumns;
  borders: Borders;
  painter: Painter;
  places: Map<number, MapMunicipality>;
}

let loaded: Loaded | null = null;
let size: Size = { width: 0, height: 0 };
let whole: View = { east: 0, north: 0, scale: 1 };
let view: View = whole;
let aim: (() => View) | null = () => whole;
let moved = false;
let canton: string | null = null;
let number: number | null = null;
let filters: Filters = NO_FILTERS;
let place: Place | null = null;
let direct: Direct | null = null;
let opener: HTMLElement | null = null;
let waiting = 0;
const changes = new Map<DayType, Changes>();
const details = new Set<string>();

const panel = new PlacePanel(years, JSON.parse(root.dataset["pages"] ?? "[]") as number[], {
  filter: (next) => go(number, next),
  close: () => go(null, { ...NO_FILTERS, dayType: filters.dayType }),
});

function changesNow(stops: StopColumns): Changes {
  const known = changes.get(filters.dayType);
  if (known) return known;
  const made = changesOn(stops, filters.dayType);
  changes.set(filters.dayType, made);
  return made;
}

function paint(): void {
  waiting = 0;
  if (!loaded) return;
  loaded.painter.draw(view, size, changesNow(loaded.stops), number === null ? null : { number, place, direct });
}

function redraw(): void {
  waiting ||= requestAnimationFrame(paint);
}

function aimAt(next: () => View): void {
  look(next());
  aim = next;
}

function look(next: View): void {
  if (!loaded) return;
  aim = null;
  view = keepInside(next, size, whole, loaded.map.extent);
  moved = view.scale > whole.scale * 1.01;
  if (!moved) canton = null;
  canvas.classList.toggle("zoomed", moved);
  if (view.scale >= DETAIL_FROM) loadDetails(loaded);
  redraw();
}

function loadDetails({ map, painter }: Loaded): void {
  const [west, north] = toGround(view, size, 0, 0);
  const [east, south] = toGround(view, size, size.width, size.height);
  for (const { code, bbox } of map.cantons) {
    if (details.has(code) || bbox[0] > east || bbox[2] < west || bbox[1] > north || bbox[3] < south) continue;
    details.add(code);
    void file<Topology>(`borders/${code}.topojson`).then(
      (topology) => {
        painter.useDetail(code, new Borders(topology));
        redraw();
      },
      (error: unknown) => {
        details.delete(code);
        status.textContent = `Die genauen Grenzen im Kanton ${CANTON[code]} sind nicht geladen.`;
        throw error;
      },
    );
  }
}

function measure(): void {
  const { width, height } = frame.getBoundingClientRect();
  if (!loaded || width === 0 || (width === size.width && height === size.height)) return;
  size = { width, height };
  whole = fit(loaded.map.extent, size, size.width * 0.02);
  loaded.painter.resize(size);
  const kept = aim;
  if (kept) aimAt(kept);
  else look(view);
}

function places(): Box | null {
  if (!direct || !place || !loaded) return null;
  const [west, south, east, north] = loaded.map.extent;
  const points = direct.destinations.map(({ stop }) => place!.positions[stop]!).filter(([e, n]) => e >= west && e <= east && n >= south && n <= north);
  const own = number === null ? null : loaded.places.get(number);
  if (own) points.push([own.bbox[0], own.bbox[1]], [own.bbox[2], own.bbox[3]]);
  if (points.length === 0) return null;
  const [e, n] = [points.map(([value]) => value), points.map(([, value]) => value)];
  return [Math.min(...e), Math.min(...n), Math.max(...e), Math.max(...n)];
}

function lookAtPlace(own: MapMunicipality): void {
  const box = around(places() ?? own.bbox);
  aimAt(() => fit(box, size, FIT_MARGIN));
}

function applyFilters(): void {
  if (!place || !loaded) return;
  direct = place.direct(filters);
  const names = loaded.places;
  panel.show(place, direct, filters, (bfs) => names.get(bfs)?.name ?? String(bfs));
  const own = names.get(place.file.bfs_nr);
  if (own) panel.showUneven(own, filters.dayType, () => unevenStops(own, filters.dayType));
  redraw();
}

async function unevenStops({ bfs_nr, canton }: MapMunicipality, dayType: DayType): Promise<CantonStop[]> {
  const { stops } = await file<CantonFile>(`stops/${canton}.json`);
  return stops.filter(({ i, year }) => loaded?.stops.bfs[i] === bfs_nr && year?.[dayType] !== undefined);
}

function unknownFilters(): string[] {
  if (!place) return [];
  const { stops, modes, lines } = place.choices(filters.dayType);
  const offered: [keyof Filters, string, readonly string[]][] = [["stop", "ab", stops], ["mode", "mit", modes], ["line", "linie", lines]];
  return offered.flatMap(([name, word, values]) => {
    const value = filters[name];
    if (value === null || values.includes(String(value))) return [];
    filters = { ...filters, [name]: null };
    return [`${word}=${value}`];
  });
}

function bringIntoView(): void {
  const { top, bottom } = panel.heading.getBoundingClientRect();
  if (top < 0 || bottom > window.innerHeight) area.scrollIntoView({ block: "start" });
}

async function show(next: number | null, wanted: Filters, wrong: string[], byUser: boolean): Promise<void> {
  if (!loaded) return;
  const samePlace = next === number && place !== null;
  number = next;
  filters = wanted;
  for (const input of days) input.checked = input.value === filters.dayType;
  uneven.textContent = unevenText(loaded.map.uneven[filters.dayType]);
  const own = next === null ? undefined : loaded.places.get(next);
  status.textContent = next !== null && !own ? `Die Gemeinde ${next} gibt es auf dieser Karte nicht.` : "";
  const say = (wrongs: string[]) => {
    if (wrongs.length > 0) status.textContent = `Diesen Filter gibt es hier nicht: ${wrongs.join(", ")}.`;
  };
  say(wrong);
  if (samePlace) {
    say([...wrong, ...unknownFilters()]);
    applyFilters();
    return;
  }
  place = null;
  direct = null;
  if (!own) {
    number = null;
    const focused = panel.root.contains(document.activeElement);
    panel.close();
    if (focused) (opener ?? canvas).focus({ preventScroll: true });
    legend.hidden = true;
    root.classList.remove("chosen");
    empty.hidden = false;
    redraw();
    return;
  }
  panel.opening(own);
  legend.hidden = false;
  root.classList.add("chosen");
  empty.hidden = true;
  lookAtPlace(own);
  if (byUser) panel.heading.focus({ preventScroll: true });
  bringIntoView();
  if (own.stops === 0) return;
  try {
    const data = await file<PlaceFile>(`places/${own.bfs_nr}.json`);
    if (number !== own.bfs_nr) return;
    place = new Place(data, loaded.stops, loaded.map.near_m);
  } catch (error) {
    if (number === own.bfs_nr) panel.failed();
    throw error;
  }
  say([...wrong, ...unknownFilters()]);
  applyFilters();
  lookAtPlace(own);
}

function go(next: number | null, wanted: Filters): void {
  const address = writeAddress(next, wanted);
  if (address !== location.hash) history.pushState(null, "", address === "" ? location.pathname : address);
  void show(next, wanted, [], true);
}

function fromAddress(byUser: boolean): void {
  if (!isAddress(location.hash)) return;
  const { place: next, filters: wanted, wrong } = readAddress(location.hash);
  void show(next, wanted, wrong, byUser);
  if (next === null) aimAt(() => whole);
}

async function chooseStop(next: number, stop: number): Promise<void> {
  if (!loaded) return;
  const own = loaded.places.get(next);
  const wanted = { ...NO_FILTERS, dayType: filters.dayType };
  if (!own || own.stops === 0) {
    go(next, wanted);
    return;
  }
  const data = await file<PlaceFile>(`places/${next}.json`).catch(() => null);
  const name = data?.stops.find(([index]) => index === stop)?.[1];
  go(next, { ...wanted, stop: data && name ? new Place(data, loaded.stops, loaded.map.near_m).departureStop(name, wanted.dayType) : null });
}

function municipalityAt(x: number, y: number): MapMunicipality | null {
  if (!loaded) return null;
  const [east, north] = toGround(view, size, x, y);
  const borders = loaded.borders;
  return (
    loaded.map.municipalities.find(
      ({ bfs_nr, bbox }) => east >= bbox[0] && east <= bbox[2] && north >= bbox[1] && north <= bbox[3] && contains(borders.polygon("municipalities", String(bfs_nr)), east, north),
    ) ?? null
  );
}

function stopAt(x: number, y: number): number | null {
  if (!loaded || view.scale < STOP_CHOICE_FROM) return null;
  const { stops } = loaded;
  let best: { index: number; distance: number } | null = null;
  for (let index = 0; index < stops.x.length; index++) {
    const [left, top] = toScreen(view, size, stops.x[index]!, stops.y[index]!);
    const distance = Math.hypot(left - x, top - y);
    if (distance <= STOP_REACH && (best === null || distance < best.distance)) best = { index, distance };
  }
  return best?.index ?? null;
}

function tap(x: number, y: number, pointer: "mouse" | "touch"): void {
  if (!loaded || number !== null) return;
  const found = municipalityAt(x, y);
  if (!found) return;
  if (view.scale < DIRECT_CHOICE[pointer] && canton !== found.canton) {
    const wanted = loaded.map.cantons.find(({ code }) => code === found.canton);
    if (!wanted) throw new Error(`Kanton fehlt: ${found.canton}`);
    aimAt(() => fit(wanted.bbox, size, FIT_MARGIN / 2));
    canton = wanted.code;
    status.textContent = `Kanton ${CANTON[wanted.code]}. Tippen Sie auf eine Gemeinde.`;
    return;
  }
  opener = canvas;
  const stop = stopAt(x, y);
  if (stop === null) go(found.bfs_nr, { ...NO_FILTERS, dayType: filters.dayType });
  else void chooseStop(loaded.stops.bfs[stop]!, stop);
}

const pointers = new Map<number, { x: number; y: number }>();
let pressed: { x: number; y: number; far: boolean } | null = null;

const local = (event: MouseEvent) => {
  const { left, top } = canvas.getBoundingClientRect();
  return { x: event.clientX - left, y: event.clientY - top };
};

function middle(): { x: number; y: number; distance: number } {
  const all = [...pointers.values()];
  const x = all.reduce((sum, one) => sum + one.x, 0) / all.length;
  const y = all.reduce((sum, one) => sum + one.y, 0) / all.length;
  return { x, y, distance: all.length < 2 ? 0 : Math.hypot(all[0]!.x - all[1]!.x, all[0]!.y - all[1]!.y) };
}

canvas.addEventListener("pointerdown", (event) => {
  if (event.button !== 0) return;
  const at = local(event);
  pointers.set(event.pointerId, at);
  pressed = { ...at, far: pointers.size > 1 };
  canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener("pointermove", (event) => {
  if (!pointers.has(event.pointerId)) return;
  const before = middle();
  pointers.set(event.pointerId, local(event));
  const now = middle();
  const reach = CLICK_REACH[event.pointerType === "mouse" ? "mouse" : "touch"];
  if (pressed && !pressed.far && Math.hypot(now.x - pressed.x, now.y - pressed.y) <= reach) return;
  if (pressed) pressed.far = true;
  const shifted = moveBy(view, now.x - before.x, now.y - before.y);
  look(before.distance > 0 && now.distance > 0 ? zoomAt(shifted, size, now.x, now.y, now.distance / before.distance) : shifted);
});
canvas.addEventListener("pointerup", (event) => {
  const was = pressed;
  pointers.delete(event.pointerId);
  if (pointers.size > 0) return;
  pressed = null;
  if (was && !was.far) tap(was.x, was.y, event.pointerType === "mouse" ? "mouse" : "touch");
});
canvas.addEventListener("pointercancel", (event) => {
  pointers.delete(event.pointerId);
  pressed = null;
});
canvas.addEventListener(
  "wheel",
  (event) => {
    if (!event.ctrlKey) return;
    event.preventDefault();
    const { x, y } = local(event);
    look(zoomAt(view, size, x, y, Math.exp(-event.deltaY * WHEEL_SPEED)));
  },
  { passive: false },
);

const zoom = (factor: number) => look(zoomAt(view, size, size.width / 2, size.height / 2, factor));
const KEYS: Record<string, () => void> = {
  ArrowLeft: () => look(moveBy(view, KEY_STEP, 0)),
  ArrowRight: () => look(moveBy(view, -KEY_STEP, 0)),
  ArrowUp: () => look(moveBy(view, 0, KEY_STEP)),
  ArrowDown: () => look(moveBy(view, 0, -KEY_STEP)),
  "+": () => zoom(ZOOM_STEP),
  "-": () => zoom(1 / ZOOM_STEP),
};
canvas.addEventListener("keydown", (event) => {
  const act = KEYS[event.key];
  if (!act || event.ctrlKey || event.metaKey || event.altKey) return;
  event.preventDefault();
  act();
});
find("[data-zoom=in]", HTMLButtonElement).addEventListener("click", () => zoom(ZOOM_STEP));
find("[data-zoom=out]", HTMLButtonElement).addEventListener("click", () => zoom(1 / ZOOM_STEP));
find("[data-zoom=whole]", HTMLButtonElement).addEventListener("click", () => {
  status.textContent = "";
  aimAt(() => whole);
});
for (const input of days) {
  input.addEventListener("change", () => {
    const dayType = DAY_TYPES.find((one) => one === input.value);
    if (dayType) go(number, { ...filters, dayType });
  });
}
document.addEventListener("gemeinde", (event) => {
  event.preventDefault();
  const { number: next, stop } = (event as CustomEvent<{ number: number; stop: number | null }>).detail;
  opener = find("#gemeinde", HTMLInputElement);
  if (stop === null) go(next, { ...NO_FILTERS, dayType: filters.dayType });
  else void chooseStop(next, stop);
});
addEventListener("popstate", () => fromAddress(true));
matchMedia("(forced-colors: active)").addEventListener("change", () => {
  loaded?.painter.recolor();
  redraw();
});

async function start(): Promise<void> {
  try {
    const [map, stops, topology] = await Promise.all([file<MapFile>("map.json"), file<StopColumns>("stops.json"), file<Topology>("borders.topojson"), document.fonts.ready]);
    const painter = new Painter(canvas, map.extent);
    const borders = new Borders(topology);
    painter.useMap(map);
    painter.useStops(stops);
    painter.useBorders(borders);
    loaded = { map, stops, borders, painter, places: new Map(map.municipalities.map((one) => [one.bfs_nr, one])) };
  } catch (error) {
    status.textContent = "Die Karte ist nicht geladen und zeigt nur ein festes Bild. Prüfen Sie die Verbindung und laden Sie die Seite neu.";
    throw error;
  }
  canvas.hidden = false;
  measure();
  paint();
  root.classList.add("drawn");
  fromAddress(false);
  performance.mark("karte");
}

new ResizeObserver(measure).observe(frame);
await start();
