import { COUNTRY, NO_FILTERS, isAddress, namesOf, readAddress, sameLevel, writeAddress, type Compared, type Filters, type Level, type State, type Window as Window_ } from "../lib/address.ts";
import { Place, type Direct, type Segment } from "../lib/direct.ts";
import { framesFor, type Frame } from "../lib/frames.ts";
import { gapText } from "../lib/gaps.ts";
import { CANTON } from "../lib/labels.ts";
import { leftOutTexts } from "../lib/left-out.ts";
import type { Box, CantonFile, CantonStop, MapFile, MapMunicipality, MapStops, StopColumns, Topology } from "../lib/map-types.ts";
import { changesOn, leftOutAt, type Changes } from "../lib/marks.ts";
import { isDated, periodText } from "../lib/period.ts";
import { MOST_REGIONS, regionName, sameRegion, type Region as Measured } from "../lib/regions.ts";
import { Network, type LinkFile, type NetworkIndex, type OwnTrips, type RoadFile, type SectionFile, type TrackFile } from "../lib/network.ts";
import { Borders, contains } from "../lib/topology.ts";
import type { Canton, DayType } from "../lib/types.ts";
import { KILOMETRE, around, fit, keepInside, moveBy, toGround, toScreen, zoomAt, type Margins, type Size, type View } from "../lib/viewport.ts";
import { DETAIL_FROM, Painter, type Pointed, type Region } from "./canvas.ts";
import { element, file, find, placeFile } from "./files.ts";
import { listen, type Pointer } from "./gestures.ts";
import { stationsOf } from "./network-painter.ts";
import { PlacePanel } from "./place-panel.ts";
import { StopLabel } from "./stop-label.ts";
import { StopList } from "./stop-list.ts";
import { shortName } from "./stop-panel.ts";
import type { DrawnWay, WayChange } from "./ways-here.ts";

const ZOOM_STEP = 1.6;
const KEY_STEP = 60;
const FIT_MARGIN = 20;
const EDGE = 12;
const NARROW_EDGE = 4;
const NARROW = 600;
const LEAN_TO_TOP = 0.4;
const BAR_BESIDE_MAP = "(min-width: 75em)";
const NUMBERS_BESIDE_MAP = "(min-width: 48em)";
const LOADING_AFTER = 300;
const CLOSER_THAN_CANTON = 1.5;
const STOP_CLEAR = 28;
const STOP_REACH = { mouse: 8, touch: 14 };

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
const directButton = find("[data-direct]", HTMLButtonElement);
const path = find(".path", HTMLElement);
const pathParts = find(".path ol", HTMLElement);
const backButtons = [...root.querySelectorAll<HTMLButtonElement>("[data-back]")];
const label = new StopLabel();
const numbers = find("[data-region-box]", HTMLElement);
const framed = find(".map-frames", HTMLElement);
const beside = matchMedia(BAR_BESIDE_MAP);
const numbersBeside = matchMedia(NUMBERS_BESIDE_MAP);
const filterPanel = find(".more-filters", HTMLElement);
const filterButton = find("[data-more]", HTMLButtonElement);
const years = { old: Number(root.dataset["old"]), new: Number(root.dataset["new"]) };
const ownStops = new StopList(years, (stop) => void (loaded && chooseStop(loaded.stops.bfs[stop]!, stop)));

interface Loaded {
  map: MapFile;
  stops: MapStops;
  borders: Borders;
  painter: Painter;
  places: Map<number, MapMunicipality>;
}

let loaded: Loaded | null = null;
let size: Size = { width: 0, height: 0 };
let whole: View = { east: 0, north: 0, scale: 1 };
let view: View = whole;
let aim: (() => View) | null = () => whole;
let level: Level | null = null;
let filters: Filters = NO_FILTERS;
let place: Place | null = null;
let direct: Direct | null = null;
let pointed: Pointed | null = null;
let chosenStop: { number: number; stop: number; name: string; short: string; place: Place | null; direct: Direct | null } | null = null;
const NO_LINE: Pick<Filters, "line" | "mode"> = { line: null, mode: null };
let chosenLine = NO_LINE;
let openedWay: DrawnWay | null = null;
let pointedWay: DrawnWay | null = null;
let takesFocus = false;
let margins: Margins = { top: 0, right: 0, bottom: 0, left: 0 };
let home: Margins = margins;
let lift = 0;
let lifted: { from: View; to: View } | null = null;
let waiting = 0;
let hovering = 0;
let compared: Measured[] | null = null;
let told = "";
const changes = new Map<DayType, Changes>();
const requested = new Set<string>();
let network: Network | null = null;
const linked = new Set<string>();
let drawnWays: object | null = null;

const WINDOW_NAME: Record<Window_, string> = { list: "Liste", filter: "Filter" };
let windows: Window_[] = [];
let others: Compared[] | null = null;
let fromList = false;
let stopName: string | null = null;
let withoutStop = false;

const panel = new PlacePanel(years, {
  filter: (next) => go({ filters: next, others, window: windows.at(-1) ?? null }),
  say: (text) => (status.textContent = text),
  station: (stop) => void openStop(stop),
  more: () => toggleWindow("filter"),
});

const isDirect = () => compared === null && level?.kind === "municipality" && level.direct;
const inFrames = () => compared !== null && compared.length > 1;

function municipality(): MapMunicipality | undefined {
  if (compared) return undefined;
  return level?.kind === "municipality" ? loaded?.places.get(level.number) : undefined;
}

function onMap({ level: kind, id }: Measured): Region {
  if (kind === "canton") return { canton: String(id), number: null };
  const own = loaded?.places.get(Number(id));
  if (!own) throw new Error(`Gemeinde fehlt: ${id}`);
  return { canton: own.canton, number: own.bfs_nr };
}

function region(): Region | null {
  if (compared) {
    const [first] = compared;
    return compared.length === 1 && first?.level === "municipality" ? { ...onMap(first), number: null } : null;
  }
  if (level?.kind === "canton") return { canton: level.code, number: null };
  const own = municipality();
  return own && !isDirect() ? { canton: own.canton, number: own.bfs_nr } : null;
}

function ground({ map }: Loaded): Box {
  const current = region();
  if (!current) return map.extent;
  const own = municipality();
  if (own) return around(own.bbox);
  const canton = map.cantons.find(({ code }) => code === current.canton);
  if (!canton) throw new Error(`Kanton fehlt: ${current.canton}`);
  return canton.bbox;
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
  const frames = compared && inFrames() ? framesOf(loaded, compared) : [];
  showFrames(frames);
  if (frames.length > 0) {
    loaded.painter.drawFrames(frames, changesNow(loaded.stops), filters.dayType);
    return;
  }
  const own = municipality();
  loaded.painter.draw({
    view,
    size,
    dayType: filters.dayType,
    changes: changesNow(loaded.stops),
    region: region(),
    chosen: own && isDirect() ? { number: own.bfs_nr, place, direct } : compared || !chosenStop ? null : { ...chosenStop, name: chosenStop.short },
    pointed,
    outlined: (compared ?? []).filter((one) => one.level !== "country").map(onMap),
  });
}

interface NamedFrame extends Frame {
  region: Region;
  name: string;
}

function framesOf({ map, places }: Loaded, regions: Measured[]): NamedFrame[] {
  const parts = regions.map((one) => {
    const own = onMap(one);
    const box = own.number === null ? map.cantons.find(({ code }) => code === own.canton)!.bbox : around(places.get(own.number)!.bbox);
    return { region: own, name: regionName(map, one), box };
  });
  const area: Box = [margins.left, margins.top, size.width - margins.right, size.height - margins.bottom];
  return framesFor(parts.map(({ box }) => box), area).map((frame_, position) => ({ ...frame_, ...parts[position]! }));
}

function showFrames(frames: NamedFrame[]): void {
  framed.replaceChildren(
    ...frames.map(({ left, top, size: { width, height }, name, bar: { kilometres, width: length } }) => {
      const line = element("span", "frame-bar");
      line.style.width = `${length}px`;
      const created = element("div", "", element("b", "", name), element("span", "frame-scale", line, `${kilometres} km`));
      Object.assign(created.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
      return created;
    }),
  );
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
  if (inFrames()) {
    redraw();
    return;
  }
  view = keepInside(next, size, whole, ground(loaded), { ...home, top: home.top - lift, bottom: home.bottom + lift });
  label.close();
  const current = region();
  if (current) {
    loadDetail(loaded, current.canton);
    for (const code of cantonsIn(loaded, ground(loaded))) loadLocal(loaded, code);
  } else if (view.scale >= DETAIL_FROM) loadDetails(loaded);
  redraw();
}

function uncover(): void {
  if (!chosenStop || compared || numbersBeside.matches || windows.length > 0) return;
  const at = toScreen(view, size, ...positionOf(chosenStop.stop))[1];
  const panelTop = numbers.getBoundingClientRect().top - frame.getBoundingClientRect().top;
  if (at >= margins.top + STOP_CLEAR && at <= panelTop - STOP_CLEAR) return;
  const over = at - (margins.top + panelTop) / 2;
  const from = lifted?.to === view ? lifted.from : view;
  lift += over;
  look(moveBy(view, 0, -over));
  lifted = { from, to: view };
}

function settle(): void {
  if (lift === 0) return;
  lift = 0;
  look(lifted?.to === view ? lifted.from : view);
  lifted = null;
}

function positionOf(stop: number): [number, number] {
  if (!loaded) throw new Error("Die Karte ist nicht geladen");
  return [loaded.stops.x[stop]!, loaded.stops.y[stop]!];
}

function cantonsIn({ map }: Loaded, [west, south, east, north]: Box): string[] {
  return map.cantons.filter(({ bbox }) => bbox[0] <= east && bbox[2] >= west && bbox[1] <= north && bbox[3] >= south).map(({ code }) => code);
}

function loadDetails(all: Loaded): void {
  const [west, north] = toGround(view, size, 0, 0);
  const [east, south] = toGround(view, size, size.width, size.height);
  for (const code of cantonsIn(all, [west, south, east, north])) loadDetail(all, code);
}

function loadOnce<T>(name: string, use: (content: T) => void, missing: string): void {
  if (requested.has(name)) return;
  requested.add(name);
  void file<T>(name).then(
    (content) => {
      use(content);
      redraw();
    },
    (error: unknown) => {
      requested.delete(name);
      status.textContent = `${missing} nicht geladen.`;
      throw error;
    },
  );
}

function loadDetail(all: Loaded, code: string): void {
  const canton = CANTON[code as Canton];
  loadOnce<Topology>(`borders/${code}.topojson`, (topology) => all.painter.useDetail(code, new Borders(topology)), `Die genauen Grenzen im Kanton ${canton} sind`);
  loadOnce<RoadFile>(`network/roads/${code}.json`, (roads) => all.painter.network.useRoads(code, roads), `Die Strassen im Kanton ${canton} sind`);
  loadLocal(all, code);
}

function loadLocal({ painter }: Loaded, code: string): void {
  loadOnce<SectionFile>(sectionsOf(code), (sections) => painter.network.useSections(code, sections), `Die Linien von Bus und Tram im Kanton ${CANTON[code as Canton]} sind`);
}

function sectionsOf(name: string): string {
  return name === "rail" ? "network/rail.json" : `network/local/${name}.json`;
}

async function networkFor(all: Loaded, trips: OwnTrips[]): Promise<Network> {
  const { firsts } = await file<NetworkIndex>("netz.json");
  const known = (network ??= new Network(firsts));
  const cantonOf = (stop: number) => all.places.get(all.stops.bfs[stop]!)!.canton;
  const names = new Set(trips.flatMap(({ ends, mode }) => (mode === "rail" ? ["rail"] : ends.flatMap(({ stop }) => (stop === null ? [] : [cantonOf(stop)])))));
  const missing = [...names].filter((name) => !linked.has(name));
  for (const [name, links] of await Promise.all(missing.map(async (name) => [name, await file<LinkFile>(`network/links/${name}.json`)] as const))) {
    if (!linked.has(name)) known.useLinks(links);
    linked.add(name);
  }
  await Promise.all(known.filesFor(trips).map(async (name) => known.useSections(name, await file<SectionFile>(sectionsOf(name)))));
  return known;
}

async function drawWays(from: Place, sections: Segment[]): Promise<void> {
  const all = loaded;
  if (!all) return;
  const current = {};
  drawnWays = current;
  const end = (stop: number): OwnTrips["ends"][number] => ({ stop: from.file.stops[stop]![0], name: from.name(stop), at: from.positions[stop]! });
  const trips = sections.map(({ from: first, to, mode, old, new: now, open }): OwnTrips => ({ ends: [end(first), end(to)], mode, old, new: now, open }));
  try {
    const strands = (await networkFor(all, trips)).strandsOf(trips);
    if (drawnWays !== current) return;
    all.painter.network.useOwn(strands);
    redraw();
  } catch (error) {
    if (drawnWays === current) status.textContent = "Die Wege der Linien sind nicht geladen. Prüfen Sie Ihre Verbindung und laden Sie die Seite neu.";
    throw error;
  }
}

function clearWays(): void {
  drawnWays = null;
  loaded?.painter.network.useOwn([]);
}

function freeMargins(): Margins {
  const frameBox = frame.getBoundingClientRect();
  const box = windows.length === 0 ? (numbers.classList.contains("open") ? numbers : null) : windows.at(-1) === "list" ? list : filterPanel;
  const windowBox = box?.getBoundingClientRect() ?? null;
  const beneathBar = bar.getBoundingClientRect().bottom + EDGE;
  const besideMap = numbersBeside.matches && windowBox !== null && windowBox.width > 0 ? windowBox : null;
  return {
    top: level?.kind === "country" && !compared && beside.matches && !besideMap ? EDGE : beneathBar,
    right: besideMap ? frameBox.right - besideMap.left + EDGE : EDGE,
    bottom: windowBox && windows.length > 0 && !besideMap ? frameBox.bottom - windowBox.top : frameBox.bottom - edge.getBoundingClientRect().top + EDGE,
    left: EDGE,
  };
}

function homeMargins(extent: Box): Margins {
  const side = size.width < NARROW ? NARROW_EDGE : EDGE;
  const wide = { ...margins, left: margins.left - EDGE + side, right: margins.right - EDGE + side };
  const { scale } = fit(extent, size, wide);
  const unused = size.height - wide.top - wide.bottom - ((extent[3] - extent[1]) / KILOMETRE) * scale;
  return { ...wide, bottom: wide.bottom + Math.max(0, unused) * LEAN_TO_TOP };
}

function measure(): void {
  const { width, height } = frame.getBoundingClientRect();
  if (!loaded || width === 0) return;
  const next = freeMargins();
  const same = width === size.width && height === size.height;
  if (!same) loaded.painter.resize({ width, height });
  size = { width, height };
  margins = next;
  home = homeMargins(ground(loaded));
  const fitted = fit(ground(loaded), size, home);
  if (inFrames()) redraw();
  if (same && fitted.scale === whole.scale && fitted.east === whole.east && fitted.north === whole.north) return;
  whole = fitted;
  const kept = aim;
  if (kept) aimAt(kept);
  else look(view);
}

function reached(): Box | null {
  if (!direct || !place || !loaded) return null;
  const [west, south, east, north] = loaded.map.extent;
  const points = direct.destinations.map(({ stop }) => place!.positions[stop]!).filter(([e, n]) => e >= west && e <= east && n >= south && n <= north);
  const own = municipality();
  if (own) points.push([own.bbox[0], own.bbox[1]], [own.bbox[2], own.bbox[3]]);
  if (points.length === 0) return null;
  const [e, n] = [points.map(([value]) => value), points.map(([, value]) => value)];
  return [Math.min(...e), Math.min(...n), Math.max(...e), Math.max(...n)];
}

function padded({ top, right, bottom, left }: Margins, more: number): Margins {
  return { top: top + more, right: right + more, bottom: bottom + more, left: left + more };
}

function lookAtLevel(): void {
  measure();
  const own = municipality();
  if (own && isDirect()) {
    const box = around(reached() ?? own.bbox);
    aimAt(() => fit(box, size, padded(margins, FIT_MARGIN)));
  } else aimAt(() => whole);
}

function applyFilters(): void {
  if (!place || !loaded) return;
  direct = place.direct(filters);
  void drawWays(place, direct.segments);
  const gaps = loaded.map.incomplete_operators.filter(({ operator }) => place?.file.lines.some((line) => line.operator === operator && line.incomplete !== undefined));
  status.textContent = gapText(loaded.map, gaps);
  openLegend.hidden = !direct.segments.some(({ kind }) => kind === "open");
  const names = loaded.places;
  panel.show(place, direct, filters, (bfs) => names.get(bfs)?.name ?? String(bfs));
  const own = names.get(place.file.bfs_nr);
  if (own) panel.showUneven(own, filters.dayType, async () => (await stopsOf({ canton: own.canton, number: own.bfs_nr })).filter(({ year }) => year?.[filters.dayType] !== undefined));
  redraw();
}

async function stopsOf({ canton, number }: Region): Promise<CantonStop[]> {
  const { stops } = await file<CantonFile>(`stops/${canton}.json`);
  return number === null ? stops : stops.filter(({ i }) => loaded?.stops.bfs[i] === number);
}

function unknownFilters(): string[] {
  if (!place) return [];
  const { stops, modes, lines } = place.choices(filters.dayType);
  const offered: [keyof Filters, string, readonly string[]][] = [["stop", "haltestelle", stops], ["mode", "verkehrsmittel", modes], ["line", "linie", lines]];
  return offered.flatMap(([name, word, values]) => {
    const value = filters[name];
    if (value === null || values.includes(String(value))) return [];
    filters = { ...filters, [name]: null };
    return [`${word}=${value}`];
  });
}

function showName(): void {
  const own = municipality();
  const name = (isDirect() ? filters.stop : chosenStop?.name) ?? own?.name ?? "";
  document.dispatchEvent(new CustomEvent("gemeinde-gewaehlt", { detail: own ? { number: own.bfs_nr, name } : null }));
  showPath();
  showBack();
  tell(false);
}

function measured(known: Level): Measured {
  if (known.kind === "country") return { level: "country", id: null };
  if (known.kind === "canton") return { level: "canton", id: known.code };
  return chosenStop ? { level: "stop", id: chosenStop.stop } : { level: "municipality", id: known.number };
}

function tell(asMunicipality: boolean): void {
  if (!level || (!compared && level.kind === "municipality" && level.stop !== null && !chosenStop && !asMunicipality)) return;
  const next = { ...measured(level), dayType: filters.dayType, compared };
  if (told === JSON.stringify(next)) return;
  told = JSON.stringify(next);
  document.dispatchEvent(new CustomEvent("gebiet", { detail: { ...next, focus: takesFocus } }));
  takesFocus = false;
}

interface Step {
  level: Level;
  name: string;
}

function steps(): Step[] {
  if (!level) return [{ level: COUNTRY, name: "Schweiz" }];
  const own = level?.kind === "municipality" ? loaded?.places.get(level.number) : undefined;
  const self = { kind: "municipality", number: own?.bfs_nr ?? 0, direct: false, stop: null } as const;
  const code = level?.kind === "canton" ? level.code : own?.canton;
  const atStop = own && level?.kind === "municipality" && level.stop !== null && !withoutStop;
  return [
    { level: COUNTRY, name: "Schweiz" },
    ...(code ? [{ level: { kind: "canton", code } as const, name: `Kanton ${CANTON[code]}` }] : []),
    ...(own ? [{ level: self, name: own.name }] : []),
    ...(own && level?.kind === "municipality" && level.direct ? [{ level: { ...self, direct: true }, name: "Verbindungen" }] : []),
    ...(atStop ? [{ level, name: chosenStop?.short ?? stopName ?? "Haltestelle" }] : []),
  ];
}

function goal(): { state: Partial<State>; name: string } | null {
  const [here, parent] = steps().toReversed() as [Step, ...Step[]];
  if (windows.length > 0) {
    const before = windows.at(-2) ?? null;
    return { state: { window: before }, name: before ? WINDOW_NAME[before] : here.name };
  }
  if (others) return { state: {}, name: here.name };
  if (!parent) return null;
  return fromList ? { state: { level: parent.level, window: "list" }, name: WINDOW_NAME.list } : { state: { level: parent.level }, name: parent.name };
}

function showBack(): void {
  const next = goal();
  for (const button of backButtons) {
    button.hidden = next === null;
    button.setAttribute("aria-label", `Zurück: ${next?.name ?? ""}`);
    const text = button.querySelector("span");
    if (text) text.textContent = next?.name ?? "";
  }
}

function showPath(): void {
  const parts = [...steps(), ...(compared && level ? [{ level, name: "Vergleich" }] : [])];
  const hadFocus = pathParts.contains(document.activeElement);
  path.hidden = parts.length < 2;
  pathParts.replaceChildren(
    ...parts.map(({ level: target, name }, position) => {
      const button = element("button", "", name);
      button.type = "button";
      const last = position === parts.length - 1;
      if (last) button.setAttribute("aria-current", "location");
      button.addEventListener("click", () => (last ? lookAtLevel() : goAndFocus({ level: target })));
      return element("li", "", button);
    }),
  );
  fitPath();
  if (hadFocus) pathParts.querySelector<HTMLElement>("[aria-current]")?.focus();
}

function fitPath(): void {
  const parts = [...pathParts.children] as HTMLElement[];
  for (const part of parts) part.hidden = false;
  for (const part of parts.slice(0, -1)) {
    if (pathParts.scrollWidth <= pathParts.clientWidth) break;
    part.hidden = true;
  }
}

function goAndFocus(next: Partial<State>): void {
  go(next);
  const current = pathParts.querySelector<HTMLElement>("[aria-current]");
  (path.hidden ? field : current?.checkVisibility() ? current : numbers.querySelector<HTMLElement>(".region-tab"))?.focus();
}

function stepUp(): void {
  const next = goal();
  if (next) go(next.state);
}

function back(): void {
  const next = goal();
  if (!next) return;
  const closed = windows.at(-1);
  if (closed) {
    go(next.state);
    if (next.state.window === "list") focusList();
    else (closed === "filter" && filterButton.checkVisibility() ? filterButton : listButton).focus();
  } else if (next.state.window) {
    go(next.state);
    focusList();
  } else if (numbers.contains(document.activeElement)) {
    takesFocus = true;
    go(next.state);
  } else goAndFocus(next.state);
}

function isOutside(x: number, y: number): boolean {
  const own = municipality();
  const within = own ? { canton: own.canton, number: own.bfs_nr } : region();
  return loaded !== null && within !== null && !loaded.painter.isInside(within, ...toGround(view, size, x, y));
}

function comparedWith(base: Level, with_: Compared[] | null): Measured[] | null {
  if (!with_) return null;
  const all = [...baseOf(base), ...with_];
  return all.length === 0 ? [{ level: "country", id: null }] : all;
}

function baseOf(base: Level): Compared[] {
  if (base.kind === "country") return [];
  return [base.kind === "canton" ? { level: "canton", id: base.code } : { level: "municipality", id: base.number }];
}

function levelOf(one: Compared): Level {
  return one.level === "canton" ? { kind: "canton", code: one.id } : { kind: "municipality", number: one.id, direct: false, stop: null };
}

function existing(base: Level, with_: Compared[]): Compared[] {
  const own = baseOf(base);
  return with_.filter((one) => (one.level === "canton" || loaded!.places.has(one.id)) && !own.some((other) => sameRegion(other, one))).slice(0, MOST_REGIONS - own.length);
}

function windowAt(at: Level, window: Window_ | null): Window_ | null {
  const hasFilters = at.kind === "municipality" && at.direct && loaded!.places.get(at.number)!.stops > 0;
  return window === "filter" && !hasFilters ? null : window;
}

function stackFor(window: Window_ | null): Window_[] {
  if (window === null) return [];
  const at = windows.indexOf(window);
  return at < 0 ? [...windows, window] : windows.slice(0, at + 1);
}

async function show(state: State, wrong: string[]): Promise<void> {
  if (!loaded) return;
  const missing = state.level.kind === "municipality" && !loaded.places.has(state.level.number) ? state.level.number : null;
  const next = missing === null ? state.level : COUNTRY;
  const with_ = state.others && existing(next, state.others);
  const unknown = (state.others ?? []).filter((one) => !with_!.some((other) => sameRegion(one, other))).map(({ id }) => `mit=${id}`);
  const sameRegions = level !== null && sameLevel(next, level) && JSON.stringify(with_) === JSON.stringify(others);
  const unfiltered = JSON.stringify(filters) === JSON.stringify(state.filters);
  const dayChanged = filters.dayType !== state.filters.dayType;
  const before = region();
  const leftList = windows.at(-1) === "list";
  filters = state.filters;
  pointed = null;
  label.close();
  showWindows(stackFor(windowAt(next, state.window)));
  const say = (wrongs: string[]) => {
    const all = [...unknown, ...wrongs];
    if (all.length > 0) status.textContent = `Diesen Filter gibt es hier nicht: ${namesOf(all).join(", ")}.`;
  };
  if (sameRegions && !isDirect()) {
    panel.fill(filters);
    showBack();
    tell(false);
    if (dayChanged && !compared) await showRegion();
    say(wrong);
    redraw();
    return;
  }
  if (sameRegions && place) {
    if (unfiltered) {
      showBack();
      return;
    }
    const notOffered = unknownFilters();
    applyFilters();
    showName();
    say([...wrong, ...notOffered]);
    return;
  }
  level = next;
  others = with_;
  compared = comparedWith(level, others);
  place = null;
  direct = null;
  chosenStop = null;
  chosenLine = NO_LINE;
  openedWay = null;
  pointedWay = null;
  stopName = null;
  withoutStop = false;
  settle();
  fromList = leftList && !compared && level.kind === "municipality" && level.stop !== null;
  clearWays();
  const own = municipality();
  const current = region();
  const stays = current !== null && before?.canton === current.canton && before.number === current.number;
  root.dataset["level"] = compared ? (inFrames() ? "frames" : "compare") : isDirect() ? "direct" : level.kind;
  root.classList.toggle("chosen", isDirect());
  listButton.hidden = compared !== null;
  directButton.hidden = !own || own.stops === 0 || (level.kind === "municipality" && level.stop !== null);
  directButton.setAttribute("aria-pressed", String(isDirect()));
  openLegend.hidden = true;
  if (!stays) {
    ownStops.close();
    loaded.painter.useStopNames([]);
  }
  for (const one of compared ?? []) if (one.level !== "country") loadDetail(loaded, onMap(one).canton);
  showName();
  panel.open(own, isDirect(), !compared && level.kind === "canton" ? level.code : null, filters);
  status.textContent = missing === null ? "" : "Diese Gemeinde gibt es auf dieser Karte nicht.";
  say(wrong);
  if (stays) measure();
  else lookAtLevel();
  if (compared) {
    await nameStop();
    return;
  }
  if (own?.stops === 0) status.textContent = "In dieser Gemeinde gibt es keine Haltestelle.";
  if (own && isDirect() && own.stops > 0) await showDirect(own, wrong, say);
  else if (region() && own?.stops !== 0) {
    await showRegion();
    say(wrong);
  }
}

async function nameStop(): Promise<void> {
  const started = level;
  const own = started?.kind === "municipality" && started.stop !== null ? loaded?.places.get(started.number) : undefined;
  if (!own || started?.kind !== "municipality") return;
  const found = (await stopsOf({ canton: own.canton, number: own.bfs_nr })).find(({ stop_number }) => String(stop_number) === started.stop);
  if (level !== started) return;
  stopName = found ? shortName(found.name, own.name) : null;
  withoutStop = !found;
  showName();
}

async function patiently<T>(work: Promise<T>): Promise<T> {
  const loading = setTimeout(() => (status.textContent = "Wird geladen"), LOADING_AFTER);
  try {
    return await work;
  } finally {
    clearTimeout(loading);
  }
}

async function showRegion(): Promise<void> {
  const current = region();
  const started = level;
  if (!loaded || !current) return;
  const own = municipality();
  if (own && !ownStops.isOpen) ownStops.open(own.name);
  let known: CantonStop[];
  try {
    known = await patiently(stopsOf(current));
  } catch (error) {
    tell(true);
    if (level === started) status.textContent = "Die Haltestellen sind nicht geladen. Prüfen Sie Ihre Verbindung und laden Sie die Seite neu.";
    throw error;
  }
  if (level !== started) return;
  const gaps = new Set(known.flatMap(({ lines }) => lines.filter(({ incomplete }) => incomplete !== undefined).map(({ operator }) => operator)));
  if (known.length > 0) status.textContent = gapText(loaded.map, loaded.map.incomplete_operators.filter(({ operator }) => gaps.has(operator)));
  if (!own) return;
  const prefix = `${own.name}, `;
  loaded.painter.useStopNames(known.map(({ i, name }) => [i, name.startsWith(prefix) ? name.slice(prefix.length) : name]));
  if (known.length > 0) ownStops.show(known, loaded.stops, filters.dayType);
  const wanted = started?.kind === "municipality" ? started.stop : null;
  const found = known.find(({ stop_number }) => String(stop_number) === wanted);
  if (found) {
    chosenStop = { number: own.bfs_nr, stop: found.i, name: found.name, short: shortName(found.name, own.name), place: null, direct: null };
    showName();
    uncover();
    redraw();
    await showChosen();
  } else if (wanted !== null) {
    status.textContent = `Diese Haltestelle gibt es in ${own.name} nicht.`;
    withoutStop = true;
    showPath();
    showBack();
    tell(true);
  }
  redraw();
}

async function showWaysFrom(own: MapMunicipality, i: number, name: string): Promise<void> {
  if (!loaded) return;
  const { dayType } = filters;
  const data = await placeFile(own.bfs_nr);
  if (chosenStop?.stop !== i || filters.dayType !== dayType) return;
  const from = new Place(data, loaded.stops, loaded.map.near_m);
  const stop = from.departureStop(name, dayType);
  if (stop === null) {
    chosenStop = { ...chosenStop, place: null, direct: null };
    clearWays();
    redraw();
    return;
  }
  const ways = from.direct({ ...NO_FILTERS, ...chosenLine, dayType, stop });
  chosenStop = { ...chosenStop, place: from, direct: ways };
  await drawWays(from, ways.segments);
}

async function showChosen(): Promise<void> {
  const own = municipality();
  if (!own || !chosenStop) return;
  const way = pointedWay ?? openedWay;
  if (!way) return showWaysFrom(own, chosenStop.stop, chosenStop.name);
  chosenStop = { ...chosenStop, ...way };
  await drawWays(way.place, way.direct.segments);
}

async function showDirect(own: MapMunicipality, wrong: string[], say: (wrongs: string[]) => void): Promise<void> {
  const started = level;
  if (!loaded) return;
  try {
    const data = await patiently(placeFile(own.bfs_nr));
    if (level !== started) return;
    place = new Place(data, loaded.stops, loaded.map.near_m);
  } catch (error) {
    if (level === started) panel.failed();
    throw error;
  }
  const unknown = unknownFilters();
  applyFilters();
  showName();
  say([...wrong, ...unknown]);
  lookAtLevel();
}

function compareWith(regions: Measured[]): void {
  if (!level) return;
  const wanted = regions.filter((one): one is Compared => one.level === "canton" || one.level === "municipality");
  const own = baseOf(level);
  const [first] = wanted;
  const stays = own.length === 0 || wanted.length === 0 || (first !== undefined && sameRegion(own[0]!, first));
  if (inFrames() && wanted.length === 1) {
    go({ level: stays && own.length > 0 ? level : levelOf(first!) });
    return;
  }
  go({ level: stays ? level : levelOf(first!), others: own.length === 0 ? wanted : wanted.slice(1) }, others !== null);
}

function go(next: Partial<State>, replaces = false): void {
  const state: State = { level: level ?? COUNTRY, filters, others: null, window: null, ...next };
  if (state.level.kind !== "municipality" || !state.level.direct) state.filters = { ...NO_FILTERS, dayType: state.filters.dayType };
  const address = writeAddress(state);
  if (address !== location.hash) history[replaces ? "replaceState" : "pushState"](null, "", address === "" ? location.pathname : address);
  void show(state, []);
}

function fromAddress(): void {
  if (!isAddress(location.hash)) return;
  const { wrong, ...state } = readAddress(location.hash);
  void show(state, wrong);
}

async function openStop(stop: number): Promise<void> {
  const index = place?.file.stops[stop]?.[0];
  if (loaded && index !== null && index !== undefined) await chooseStop(loaded.stops.bfs[index]!, index);
}

async function chooseStop(number: number, index: number): Promise<void> {
  const own = loaded?.places.get(number);
  if (!own) throw new Error(`Gemeinde fehlt: ${number}`);
  const stop = (await stopsOf({ canton: own.canton, number })).find(({ i }) => i === index);
  if (!stop) throw new Error(`Haltestelle fehlt: ${index}`);
  takesFocus = true;
  go({ level: { kind: "municipality", number, direct: false, stop: String(stop.stop_number) } });
}

function municipalityAt(x: number, y: number): MapMunicipality | null {
  if (!loaded) return null;
  const [east, north] = toGround(view, size, x, y);
  const { borders, map } = loaded;
  return (
    map.municipalities.find(
      ({ bfs_nr, bbox }) => east >= bbox[0] && east <= bbox[2] && north >= bbox[1] && north <= bbox[3] && contains(borders.polygon("municipalities", String(bfs_nr)), east, north),
    ) ?? null
  );
}

function stopAt(x: number, y: number, pointer: Pointer): number | null {
  if (!loaded) return null;
  const { stops, painter } = loaded;
  const { change } = changesNow(stops);
  const inside = painter.stopsInside(region());
  const all = painter.showsStops(view, region());
  if (!all && (isDirect() || (!region() && view.scale < DETAIL_FROM))) return null;
  let best: { index: number; distance: number } | null = null;
  for (let index = 0; index < stops.x.length; index++) {
    if (inside?.[index] === 0 || !painter.isShown(index, all)) continue;
    const [left, top] = toScreen(view, size, stops.x[index]!, stops.y[index]!);
    const distance = Math.hypot(left - x, top - y);
    if (distance > STOP_REACH[pointer]) continue;
    const felt = all && !isDirect() && change[index] !== 0 ? distance / 2 : distance;
    if (best === null || felt < best.distance) best = { index, distance: felt };
  }
  return best?.index ?? null;
}

function destinationAt(x: number, y: number, pointer: Pointer): Direct["destinations"][number] | null {
  if (!place || !direct) return null;
  let best: { found: Direct["destinations"][number]; distance: number } | null = null;
  for (const found of direct.destinations) {
    const [left, top] = toScreen(view, size, ...place.positions[found.stop]!);
    const distance = Math.hypot(left - x, top - y);
    if (distance <= STOP_REACH[pointer] && (best === null || distance < best.distance)) best = { found, distance };
  }
  return best?.found ?? null;
}

function point(x: number, y: number): boolean {
  const destination = destinationAt(x, y, "mouse");
  if (destination && place) {
    const at = toScreen(view, size, ...place.positions[destination.stop]!);
    const name = place.name(destination.stop);
    label.show(`d${destination.stop}`, at, size, () => Promise.resolve({ name, old: destination.old, new: destination.new }));
    return true;
  }
  const index = stopAt(x, y, "mouse");
  if (index === null) label.close();
  else labelStop(index);
  return index !== null;
}

function labelStop(index: number): void {
  if (!loaded) return;
  const { stops, places } = loaded;
  const owner = places.get(stops.bfs[index]!);
  if (!owner) throw new Error(`Gemeinde fehlt: ${stops.bfs[index]}`);
  const day = filters.dayType;
  label.show(`s${index} ${day}`, toScreen(view, size, stops.x[index]!, stops.y[index]!), size, async () => {
    const stop = (await stopsOf({ canton: owner.canton, number: null })).find(({ i }) => i === index);
    if (!stop) throw new Error(`Haltestelle fehlt: ${index}`);
    const instead = leftOutAt(stops, day, index) ? { instead: leftOutTexts(stop, [years.old, years.new]).join(" · ") } : {};
    const period = stop.period?.[day];
    return { name: stop.name, old: stops.old[day][index]!, new: stops.new[day][index]!, ...instead, ...(isDated(period) ? { period: periodText(period, stops.old[day][index]!) } : {}) };
  });
}

function add(region_: Measured): void {
  document.dispatchEvent(new CustomEvent("gebiet-dazu", { detail: region_ }));
}

function tap(x: number, y: number, pointer: Pointer): void {
  cancelAnimationFrame(hovering);
  if (!loaded || !level || inFrames()) return;
  if (compared) {
    const found = municipalityAt(x, y);
    const within = region()?.canton;
    if (!found || (within !== undefined && within !== found.canton)) return;
    add(within !== undefined || isClose(loaded, found) ? { level: "municipality", id: found.bfs_nr } : { level: "canton", id: found.canton });
    return;
  }
  if (level.kind === "municipality" && level.direct) {
    const destination = destinationAt(x, y, pointer);
    const stop = destination ? null : stopAt(x, y, pointer);
    if (destination) void openStop(destination.stop);
    else if (stop !== null) void chooseStop(loaded.stops.bfs[stop]!, stop);
    else if (isOutside(x, y)) stepUp();
    return;
  }
  if (level.kind === "municipality") {
    const stop = stopAt(x, y, pointer);
    if (stop !== null) void chooseStop(level.number, stop);
    else if (level.stop !== null || isOutside(x, y)) stepUp();
    return;
  }
  if (isOutside(x, y)) {
    stepUp();
    return;
  }
  const station = pointer === "mouse" ? stopAt(x, y, pointer) : null;
  if (station !== null) {
    void chooseStop(loaded.stops.bfs[station]!, station);
    return;
  }
  const found = municipalityAt(x, y);
  if (!found) return;
  if (level.kind === "canton") {
    if (level.code === found.canton) go({ level: { kind: "municipality", number: found.bfs_nr, direct: false, stop: null } });
    return;
  }
  go({ level: isClose(loaded, found) ? { kind: "municipality", number: found.bfs_nr, direct: false, stop: null } : { kind: "canton", code: found.canton } });
}

function isClose({ map }: Loaded, { canton }: MapMunicipality): boolean {
  const around_ = map.cantons.find(({ code }) => code === canton);
  if (!around_) throw new Error(`Kanton fehlt: ${canton}`);
  return view.scale > CLOSER_THAN_CANTON * fit(around_.bbox, size, margins).scale;
}

function zoomTo(x: number, y: number, factor: number): void {
  look(zoomAt(view, size, x, y, Math.max(factor, whole.scale / view.scale)));
}

listen(canvas, {
  move: (x, y) => look(moveBy(view, x, y)),
  zoom: zoomTo,
  tap,
  hover: (x, y) => {
    cancelAnimationFrame(hovering);
    if (inFrames()) return;
    hovering = requestAnimationFrame(() => {
      const onStop = point(x, y);
      canvas.classList.toggle("on-stop", onStop || level?.kind === "country" || (!compared && isOutside(x, y)) || (level?.kind === "canton" && municipalityAt(x, y)?.canton === level.code));
    });
  },
  leave: () => {
    cancelAnimationFrame(hovering);
    label.close();
  },
});

const zoom = (factor: number) => zoomTo(margins.left + (size.width - margins.left - margins.right) / 2, margins.top + (size.height - margins.top - margins.bottom) / 2, factor);
const KEYS = new Map<string, () => void>([
  ["ArrowLeft", () => look(moveBy(view, KEY_STEP, 0))],
  ["ArrowRight", () => look(moveBy(view, -KEY_STEP, 0))],
  ["ArrowUp", () => look(moveBy(view, 0, KEY_STEP))],
  ["ArrowDown", () => look(moveBy(view, 0, -KEY_STEP))],
  ["+", () => zoom(ZOOM_STEP)],
  ["-", () => zoom(1 / ZOOM_STEP)],
]);
canvas.addEventListener("keydown", (event) => {
  const act = KEYS.get(event.key);
  if (!act || event.ctrlKey || event.metaKey || event.altKey) return;
  event.preventDefault();
  act();
});
document.addEventListener("keydown", (event) => {
  const { key, target } = event;
  if (key !== "Escape" || event.defaultPrevented || event.isComposing || (target instanceof HTMLInputElement && target.type === "search" && target.value !== "")) return;
  back();
});
find("[data-zoom=in]", HTMLButtonElement).addEventListener("click", () => zoom(ZOOM_STEP));
find("[data-zoom=out]", HTMLButtonElement).addEventListener("click", () => zoom(1 / ZOOM_STEP));
find("[data-zoom=whole]", HTMLButtonElement).addEventListener("click", () => {
  if (level?.kind === "country") lookAtLevel();
  else go({ level: COUNTRY });
});
for (const button of backButtons) button.addEventListener("click", back);
directButton.addEventListener("click", () => {
  if (level?.kind === "municipality") go({ level: { ...level, direct: !level.direct } });
});

function showWindows(next: Window_[]): void {
  windows = next;
  const shown = windows.at(-1) ?? null;
  if (shown === null) delete root.dataset["window"];
  else root.dataset["window"] = shown;
  list.classList.toggle("open", shown === "list");
  filterPanel.hidden = shown !== "filter";
  listButton.setAttribute("aria-expanded", String(shown === "list"));
  filterButton.setAttribute("aria-expanded", String(shown === "filter"));
  measure();
}

function toggleWindow(name: Window_): void {
  if (windows.at(-1) === name) {
    back();
    return;
  }
  go({ window: name });
  if (name === "list") focusList();
  else find("h2", HTMLElement, filterPanel).focus();
}

function focusList(): void {
  find("[data-heading]:not([hidden]) > h2", HTMLElement, list).focus();
}

function linkCantons(municipalities: MapMunicipality[]): void {
  const named = new Map(municipalities.map((one) => [`${one.canton} ${one.name}`, one.bfs_nr]));
  for (const canton of list.querySelectorAll<HTMLElement>("[data-canton]")) {
    canton.addEventListener(
      "toggle",
      () => {
        for (const item of canton.querySelectorAll("li")) {
          const number = named.get(`${canton.dataset["canton"]} ${item.textContent}`);
          if (number === undefined) throw new Error(`Gemeinde fehlt: ${item.textContent}`);
          const link = element("a", "", item.textContent ?? "");
          link.href = `#${number}`;
          link.addEventListener("click", (event) => {
            event.preventDefault();
            go({ level: { kind: "municipality", number, direct: false, stop: null }, window: "list" });
            focusList();
          });
          item.replaceChildren(link);
        }
      },
      { once: true },
    );
  }
}

listButton.addEventListener("click", () => toggleWindow("list"));
document.addEventListener("linie", (event) => {
  chosenLine = (event as CustomEvent<typeof chosenLine>).detail ?? NO_LINE;
  openedWay = null;
  void showChosen();
});
document.addEventListener("weg", (event) => {
  const { pointed: next = pointedWay, opened = openedWay } = (event as CustomEvent<WayChange>).detail;
  const before = pointedWay ?? openedWay;
  [pointedWay, openedWay] = [next, opened];
  if ((pointedWay ?? openedWay) !== before) void showChosen();
});
document.addEventListener("gemeinde", (event) => {
  event.preventDefault();
  const { number, stop } = (event as CustomEvent<{ number: number; stop: number | null }>).detail;
  if (compared) {
    add({ level: "municipality", id: number });
    showName();
    return;
  }
  if (stop === null) go({ level: { kind: "municipality", number, direct: false, stop: null } });
  else void chooseStop(number, stop);
});
document.addEventListener("gemeinde-vorschau", (event) => {
  pointed = (event as CustomEvent<Pointed | null>).detail;
  redraw();
});
document.addEventListener("vergleich", (event) => compareWith((event as CustomEvent<{ regions: Measured[] }>).detail.regions));
document.addEventListener("gebiet-waehlen", (event) => {
  const { level: kind, id } = (event as CustomEvent<Measured>).detail;
  const canton = kind === "canton" ? ({ kind, code: onMap({ level: kind, id }).canton as Canton } as const) : null;
  if (kind === "country") go({ level: COUNTRY });
  else if (canton && level && !compared && sameLevel(canton, level)) lookAtLevel();
  else if (canton) go({ level: canton });
  else if (kind === "municipality") go({ level: { kind: "municipality", number: Number(id), direct: false, stop: null } });
  else if (loaded) void chooseStop(loaded.stops.bfs[Number(id)]!, Number(id));
});
document.addEventListener("gemeinde-geschlossen", stepUp);
addEventListener("popstate", fromAddress);
matchMedia("(forced-colors: active)").addEventListener("change", () => {
  loaded?.painter.recolor();
  redraw();
});

function departuresByMunicipality({ bfs, new: now }: StopColumns): Map<number, number> {
  const sums = new Map<number, number>();
  bfs.forEach((number, index) => sums.set(number, (sums.get(number) ?? 0) + now.weekday[index]!));
  return sums;
}

async function start(): Promise<void> {
  try {
    const [map, stops, topology, rail, tracks, links, { gaps }] = await Promise.all([
      file<MapFile>("map.json"),
      file<MapStops>("stops.json"),
      file<Topology>("borders.topojson"),
      file<SectionFile>(sectionsOf("rail")),
      file<TrackFile>("network/tracks.json"),
      file<LinkFile>("network/links/rail.json"),
      file<NetworkIndex>("netz.json"),
      document.fonts.ready,
    ]);
    const painter = new Painter(canvas, map.extent);
    const borders = new Borders(topology);
    painter.useMap(map, departuresByMunicipality(stops));
    painter.useStops(stops);
    painter.useBorders(borders);
    painter.useStations(stationsOf(links, stops.x.length));
    painter.network.useSections("rail", rail);
    painter.network.useGaps(gaps);
    painter.network.useTracks(tracks);
    loaded = { map, stops, borders, painter, places: new Map(map.municipalities.map((one) => [one.bfs_nr, one])) };
  } catch (error) {
    status.textContent = "Die Karte ist nicht geladen. Prüfen Sie die Verbindung und laden Sie die Seite neu.";
    throw error;
  }
  canvas.hidden = false;
  linkCantons(loaded.map.municipalities);
  measure();
  if (isAddress(location.hash)) fromAddress();
  else void show({ level: COUNTRY, filters: NO_FILTERS, others: null, window: null }, []);
  paint();
  root.classList.add("drawn");
  performance.mark("karte");
}

function followPanel(): void {
  if (chosenStop && numbers.classList.contains("open")) uncover();
  else settle();
}

const observer = new ResizeObserver(() => {
  fitPath();
  measure();
  followPanel();
});
for (const part of [frame, bar, edge, numbers]) observer.observe(part);
await start();
