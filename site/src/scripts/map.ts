import { NO_FILTERS, isAddress, readAddress, writeAddress, type Filters } from "../lib/address.ts";
import { Place, type Direct } from "../lib/direct.ts";
import { CANTON } from "../lib/labels.ts";
import type { Box, CantonFile, CantonStop, MapFile, MapMunicipality, PlaceFile, StopColumns, Topology } from "../lib/map-types.ts";
import { changesOn, type Changes } from "../lib/marks.ts";
import { Borders, contains } from "../lib/topology.ts";
import type { DayType } from "../lib/types.ts";
import { KILOMETRE, around, fit, keepInside, moveBy, toGround, toScreen, zoomAt, type Margins, type Size, type View } from "../lib/viewport.ts";
import { Painter, type Pointed } from "./canvas.ts";
import { element, file, find } from "./files.ts";
import { PlacePanel } from "./place-panel.ts";
import { StopLabel, destinationLabel, stopLabel } from "./stop-label.ts";

const ZOOM_STEP = 1.6;
const KEY_STEP = 60;
const WHEEL_SPEED = 0.0018;
const PINCH_SPEED = 0.01;
const LINE_HEIGHT = 33;
const LARGEST_WHEEL = 240;
const FIT_MARGIN = 20;
const EDGE = 12;
const NARROW_EDGE = 4;
const NARROW = 600;
const LEAN_TO_TOP = 0.4;
const BAR_BESIDE_MAP = "(min-width: 75em)";
const LOADING_AFTER = 300;
const DIRECT_CHOICE = { mouse: 2, touch: 6 };
const DETAIL_FROM = 8;
const STOP_CHOICE_FROM = 50;
const STOP_REACH = { mouse: 8, touch: 14 };
const TOUCH_LABEL_FROM = 11;
const CLICK_REACH = { mouse: 4, touch: 10 };

const root = find("[data-map]", HTMLElement);
const frame = find(".map-frame", HTMLElement);
const canvas = find(".map-canvas", HTMLCanvasElement);
const status = find(".map-status", HTMLElement);
const bar = find(".map-bar", HTMLElement);
const edge = find(".map-edge", HTMLElement);
const openLegend = find(".legend-open", HTMLElement);
const field = find("#gemeinde", HTMLInputElement);
const list = find(".list-panel", HTMLElement);
const listButton = find("[data-list]", HTMLButtonElement);
const label = new StopLabel(root);
field.placeholder ||= field.labels?.[0]?.textContent ?? "";
const beside = matchMedia(BAR_BESIDE_MAP);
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
let pointed: Pointed | null = null;
let margins: Margins = { top: 0, right: 0, bottom: 0, left: 0 };
let home: Margins = margins;
let waiting = 0;
const changes = new Map<DayType, Changes>();
const details = new Set<string>();

const panel = new PlacePanel(years, {
  filter: (next) => go(number, next),
  close: () => {
    leave();
    field.focus();
  },
  say: (text) => (status.textContent = text),
});

function leave(): void {
  go(null, { ...NO_FILTERS, dayType: filters.dayType });
  aimAt(() => whole);
}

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
  loaded.painter.draw(view, size, changesNow(loaded.stops), number === null ? null : { number, place, direct }, pointed);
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
  view = keepInside(next, size, whole, loaded.map.extent, home);
  moved = view.scale > whole.scale * 1.01;
  if (!moved) canton = null;
  label.close();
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

function freeMargins(): Margins {
  const frameBox = frame.getBoundingClientRect();
  const listBox = list.classList.contains("open") ? list.getBoundingClientRect() : null;
  const beneathBar = bar.getBoundingClientRect().bottom + EDGE;
  const listBeside = listBox !== null && listBox.width < frameBox.width / 2;
  return {
    top: number === null && beside.matches && !listBox ? EDGE : beneathBar,
    right: EDGE,
    bottom: listBox && !listBeside ? frameBox.bottom - listBox.top : frameBox.bottom - edge.getBoundingClientRect().top + EDGE,
    left: listBeside ? listBox.right + EDGE : EDGE,
  };
}

function homeMargins(extent: Box): Margins {
  const side = size.width < NARROW ? NARROW_EDGE : EDGE;
  const wide = { ...margins, left: Math.max(margins.left - EDGE + side, side), right: side };
  const { scale } = fit(extent, size, wide);
  const unused = size.height - wide.top - wide.bottom - ((extent[3] - extent[1]) / KILOMETRE) * scale;
  return { ...wide, bottom: wide.bottom + Math.max(0, unused) * LEAN_TO_TOP };
}

function measure(): void {
  const { width, height } = frame.getBoundingClientRect();
  if (!loaded || width === 0) return;
  const next = freeMargins();
  const same = width === size.width && height === size.height;
  if (same && next.top === margins.top && next.bottom === margins.bottom && next.left === margins.left) return;
  if (!same) loaded.painter.resize({ width, height });
  size = { width, height };
  margins = next;
  home = homeMargins(loaded.map.extent);
  whole = fit(loaded.map.extent, size, home);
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

function padded({ top, right, bottom, left }: Margins, more: number): Margins {
  return { top: top + more, right: right + more, bottom: bottom + more, left: left + more };
}

function lookAtPlace(own: MapMunicipality): void {
  const box = around(places() ?? own.bbox);
  measure();
  aimAt(() => fit(box, size, padded(margins, FIT_MARGIN)));
}

function applyFilters(): void {
  if (!place || !loaded) return;
  direct = place.direct(filters);
  const gaps = loaded.map.incomplete.filter(({ operator }) => place?.file.lines.some((line) => line.operator === operator && line.incomplete !== undefined));
  status.textContent = gaps.map(({ operator, side }) => `${operator}: ${years[side]} fehlen Fahrten in der Datei.`).join(" ");
  openLegend.hidden = !direct.segments.some(({ kind }) => kind === "open");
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

function announceChoice(own: MapMunicipality | undefined): void {
  field.value = own?.name ?? "";
  document.dispatchEvent(new CustomEvent("gemeinde-gewaehlt", { detail: own ? { number: own.bfs_nr, name: own.name } : null }));
}

async function show(next: number | null, wanted: Filters, wrong: string[]): Promise<void> {
  if (!loaded) return;
  const samePlace = next === number && place !== null;
  number = next;
  filters = wanted;
  pointed = null;
  label.close();
  const own = next === null ? undefined : loaded.places.get(next);
  const say = (wrongs: string[]) => {
    if (wrongs.length > 0) status.textContent = `Diesen Filter gibt es hier nicht: ${wrongs.join(", ")}.`;
  };
  if (samePlace) {
    const unknown = unknownFilters();
    applyFilters();
    say([...wrong, ...unknown]);
    return;
  }
  place = null;
  direct = null;
  status.textContent = next !== null && !own ? `Die Gemeinde ${next} gibt es auf dieser Karte nicht.` : "";
  say(wrong);
  announceChoice(own);
  root.classList.toggle("chosen", own !== undefined);
  if (!own) {
    number = null;
    panel.close(filters);
    measure();
    redraw();
    return;
  }
  openLegend.hidden = true;
  panel.opening(own);
  lookAtPlace(own);
  if (own.stops === 0) return;
  const loading = setTimeout(() => (status.textContent = "Wird geladen"), LOADING_AFTER);
  try {
    const data = await file<PlaceFile>(`places/${own.bfs_nr}.json`);
    if (number !== own.bfs_nr) return;
    place = new Place(data, loaded.stops, loaded.map.near_m);
  } catch (error) {
    if (number === own.bfs_nr) panel.failed();
    throw error;
  } finally {
    clearTimeout(loading);
  }
  const unknown = unknownFilters();
  applyFilters();
  say([...wrong, ...unknown]);
  lookAtPlace(own);
}

function go(next: number | null, wanted: Filters): void {
  const address = writeAddress(next, wanted);
  if (address !== location.hash) history.pushState(null, "", address === "" ? location.pathname : address);
  void show(next, wanted, []);
}

function fromAddress(): void {
  if (!isAddress(location.hash)) return;
  const { place: next, filters: wanted, wrong } = readAddress(location.hash);
  void show(next, wanted, wrong);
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

function stopAt(x: number, y: number, pointer: "mouse" | "touch"): number | null {
  if (!loaded) return null;
  const { stops } = loaded;
  const { change } = changesNow(stops);
  let best: { index: number; distance: number } | null = null;
  for (let index = 0; index < stops.x.length; index++) {
    const [left, top] = toScreen(view, size, stops.x[index]!, stops.y[index]!);
    const distance = Math.hypot(left - x, top - y);
    if (distance > STOP_REACH[pointer]) continue;
    const felt = number === null && change[index] !== 0 ? distance / 2 : distance;
    if (best === null || felt < best.distance) best = { index, distance: felt };
  }
  return best?.index ?? null;
}

function destinationAt(x: number, y: number, pointer: "mouse" | "touch"): Direct["destinations"][number] | null {
  if (!place || !direct) return null;
  let best: { found: Direct["destinations"][number]; distance: number } | null = null;
  for (const found of direct.destinations) {
    const [left, top] = toScreen(view, size, ...place.positions[found.stop]!);
    const distance = Math.hypot(left - x, top - y);
    if (distance <= STOP_REACH[pointer] && (best === null || distance < best.distance)) best = { found, distance };
  }
  return best?.found ?? null;
}

function point(x: number, y: number, pointer: "mouse" | "touch"): boolean {
  if (!loaded) return false;
  const { stops, places: municipalities } = loaded;
  const destination = destinationAt(x, y, pointer);
  if (destination && place) {
    label.show(`d${destination.stop}`, toScreen(view, size, ...place.positions[destination.stop]!), size, destinationLabel(place.name(destination.stop), destination, years), pointer);
    return true;
  }
  const index = stopAt(x, y, pointer);
  if (index === null) {
    label.close();
    return false;
  }
  const owner = municipalities.get(stops.bfs[index]!);
  if (!owner) throw new Error(`Gemeinde fehlt: ${stops.bfs[index]}`);
  const day = filters.dayType;
  const choose = () => void chooseStop(owner.bfs_nr, index);
  const load = async () => {
    const { stops: known } = await file<CantonFile>(`stops/${owner.canton}.json`);
    const stop = known.find(({ i }) => i === index);
    if (!stop) throw new Error(`Haltestelle fehlt: ${index}`);
    const content = stopLabel(stop, stops, day, years);
    if (pointer === "mouse" || number !== null) return content;
    const button = element("button", "", "Direkte Verbindungen");
    button.type = "button";
    button.addEventListener("click", choose);
    return [...content, button];
  };
  label.show(`s${index} ${day}`, toScreen(view, size, stops.x[index]!, stops.y[index]!), size, load, pointer);
  return true;
}

function tap(x: number, y: number, pointer: "mouse" | "touch"): void {
  if (!loaded) return;
  if (number !== null || (pointer === "touch" && view.scale >= TOUCH_LABEL_FROM)) {
    if (point(x, y, pointer) || number !== null) return;
  }
  const found = municipalityAt(x, y);
  if (!found) return;
  if (view.scale < DIRECT_CHOICE[pointer] && canton !== found.canton) {
    const wanted = loaded.map.cantons.find(({ code }) => code === found.canton);
    if (!wanted) throw new Error(`Kanton fehlt: ${found.canton}`);
    aimAt(() => fit(wanted.bbox, size, padded(margins, FIT_MARGIN / 2)));
    canton = wanted.code;
    return;
  }
  const stop = view.scale < STOP_CHOICE_FROM ? null : stopAt(x, y, pointer);
  if (stop === null) go(found.bfs_nr, { ...NO_FILTERS, dayType: filters.dayType });
  else void chooseStop(loaded.stops.bfs[stop]!, stop);
}

let hovering = 0;

function hover(x: number, y: number): void {
  cancelAnimationFrame(hovering);
  hovering = requestAnimationFrame(() => canvas.classList.toggle("on-stop", point(x, y, "mouse")));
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
  if (!pointers.has(event.pointerId)) {
    if (event.pointerType === "mouse") hover(...(Object.values(local(event)) as [number, number]));
    return;
  }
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
canvas.addEventListener("pointerleave", (event) => {
  cancelAnimationFrame(hovering);
  if (event.pointerType === "mouse") label.close();
});
canvas.addEventListener(
  "wheel",
  (event) => {
    event.preventDefault();
    const { x, y } = local(event);
    const turned = event.deltaY * (event.deltaMode === WheelEvent.DOM_DELTA_LINE ? LINE_HEIGHT : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? LARGEST_WHEEL : 1);
    const turn = Math.max(-LARGEST_WHEEL, Math.min(LARGEST_WHEEL, turned));
    zoomTo(x, y, Math.exp(-turn * (event.ctrlKey ? PINCH_SPEED : WHEEL_SPEED)));
  },
  { passive: false },
);

function zoomTo(x: number, y: number, factor: number): void {
  look(zoomAt(view, size, x, y, Math.max(factor, whole.scale / view.scale)));
}

const zoom = (factor: number) => zoomTo(margins.left + (size.width - margins.left - margins.right) / 2, margins.top + (size.height - margins.top - margins.bottom) / 2, factor);
const KEYS: Record<string, () => void> = {
  ArrowLeft: () => look(moveBy(view, KEY_STEP, 0)),
  ArrowRight: () => look(moveBy(view, -KEY_STEP, 0)),
  ArrowUp: () => look(moveBy(view, 0, KEY_STEP)),
  ArrowDown: () => look(moveBy(view, 0, -KEY_STEP)),
  "+": () => zoom(ZOOM_STEP),
  "-": () => zoom(1 / ZOOM_STEP),
  Escape: () => {
    if (number !== null) leave();
  },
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
function openList(open: boolean): void {
  list.classList.toggle("open", open);
  root.classList.toggle("listed", open);
  listButton.setAttribute("aria-expanded", String(open));
  measure();
  if (!open) {
    listButton.focus();
    return;
  }
  find("h2", HTMLElement, number === null ? find(".cantons", HTMLElement) : panel.root).focus();
}

function linkCantons(municipalities: MapMunicipality[]): void {
  const named = new Map(municipalities.map((one) => [`${one.canton} ${one.name}`, one.bfs_nr]));
  for (const canton of list.querySelectorAll<HTMLElement>("[data-canton]")) {
    canton.addEventListener(
      "toggle",
      () => {
        for (const item of canton.querySelectorAll("li")) {
          const bfs = named.get(`${canton.dataset["canton"]} ${item.textContent}`);
          if (bfs === undefined) throw new Error(`Gemeinde fehlt: ${item.textContent}`);
          const link = element("a", "", item.textContent ?? "");
          link.href = `#${bfs}`;
          link.addEventListener("click", (event) => {
            event.preventDefault();
            go(bfs, { ...NO_FILTERS, dayType: filters.dayType });
            panel.heading.focus();
          });
          item.replaceChildren(link);
        }
      },
      { once: true },
    );
  }
}

listButton.addEventListener("click", () => openList(!list.classList.contains("open")));
find("[data-list-close]", HTMLButtonElement).addEventListener("click", () => openList(false));
list.addEventListener("keydown", (event) => {
  if (event.key === "Escape") openList(false);
});
document.addEventListener("gemeinde", (event) => {
  event.preventDefault();
  const { number: next, stop } = (event as CustomEvent<{ number: number; stop: number | null }>).detail;
  if (stop === null) go(next, { ...NO_FILTERS, dayType: filters.dayType });
  else void chooseStop(next, stop);
});
document.addEventListener("gemeinde-vorschau", (event) => {
  pointed = (event as CustomEvent<Pointed | null>).detail;
  redraw();
});
addEventListener("popstate", () => fromAddress());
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
    status.textContent = "Die Karte ist nicht geladen. Prüfen Sie die Verbindung und laden Sie die Seite neu.";
    throw error;
  }
  canvas.hidden = false;
  measure();
  paint();
  root.classList.add("drawn");
  linkCantons(loaded.map.municipalities);
  fromAddress();
  performance.mark("karte");
}

const observer = new ResizeObserver(measure);
for (const part of [frame, bar, edge]) observer.observe(part);
await start();
