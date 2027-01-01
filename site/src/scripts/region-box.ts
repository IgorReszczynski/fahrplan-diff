import { stopsNear, withLines } from "../lib/beside.ts";
import { number } from "../lib/format.ts";
import { nearestServed } from "../lib/frequency.ts";
import { DAY_NAME } from "../lib/labels.ts";
import { Place } from "../lib/direct.ts";
import type { CantonFile, CantonStop, MapFile, MapStops, SearchFile, StopColumns } from "../lib/map-types.ts";
import { leftOutTexts, nowOnDemand } from "../lib/left-out.ts";
import { changesOn, type Changes } from "../lib/marks.ts";
import { isDated, partlyText, periodText } from "../lib/period.ts";
import {
  COUNTRY,
  KINDS,
  KIND_NAME,
  MOST_REGIONS,
  average,
  changeOf,
  difference,
  findRegions,
  gapName,
  gapText,
  isLeftOut,
  largest,
  leftOutLines,
  membersOf,
  regionName,
  sameRegion,
  share,
  shownTotals,
  stateText,
  stopIndex,
  stopNumbers,
  stopsInBar,
  summarise,
  type Difference,
  type Region,
  type Summary,
} from "../lib/regions.ts";
import type { DayType } from "../lib/types.ts";
import { SWINGS, YEARLY, yearlyMeans } from "../lib/yearly.ts";
import { element, file, find, placeFile } from "./files.ts";
import { besideGroup, leftOutGroup, linesOf, shortName, stopTotal } from "./stop-panel.ts";
import { waysSection } from "./ways-here.ts";

interface Loaded {
  map: MapFile;
  stops: MapStops;
}

interface View {
  region: Region;
  name: string;
  summary: Summary;
  losses: number[];
  gains: number[];
}

const WIDE = "(min-width: 48em)";
const root = find("[data-region-box]", HTMLElement);
const tab = find(".region-tab", HTMLButtonElement, root);
const panel = find(".region-panel", HTMLElement, root);
const title = find(".region-name", HTMLElement, root);
const day = find(".region-day", HTMLElement, root);
const closing = find(".region-close", HTMLButtonElement, root);
const body = find(".region-body", HTMLElement, root);
const searching = find(".region-search", HTMLElement, root);
const input = find("#gebiet-suche", HTMLInputElement, root);
const options = find("#gebiet-vorschlaege", HTMLUListElement, root);
const status = find(".region-status", HTMLElement, root);
const comparing = find(".region-compare", HTMLButtonElement, root);

let loaded: Loaded | null = null;
let names: Map<number, string> | null = null;
let region: Region = COUNTRY;
let dayType: DayType = "weekday";
let compared: Region[] | null = null;
let shown: ReturnType<typeof findRegions> = [];
let chosen = -1;
let drawing = 0;
let openedByItself = false;
let takesFocus = false;
const changes = new Map<DayType, Changes>();

function send(name: string, detail: unknown): void {
  document.dispatchEvent(new CustomEvent(name, { detail }));
}

function changesNow(stops: StopColumns): Changes {
  const known = changes.get(dayType) ?? changesOn(stops, dayType);
  changes.set(dayType, known);
  return known;
}

function nameOf(index: number): string {
  const name = names?.get(index);
  if (name === undefined) throw new Error(`Die Haltestelle ${index} hat keinen Namen`);
  return name;
}

function hidden(text: string): HTMLElement {
  return element("span", "hidden", text);
}

function viewOf({ map, stops }: Loaded, one: Region): View {
  const now = changesNow(stops);
  const belongs = membersOf(map, stops, one);
  const { fewer, more } = largest(now, belongs);
  return { region: one, name: regionName(map, one), summary: summarise(stops, now, dayType, belongs), losses: fewer, gains: more };
}

function departures(summary: Summary, value: number): string {
  return isLeftOut(summary) ? "–" : number(value);
}

function changeLine(change: Difference | string, className: string): HTMLElement {
  if (typeof change === "string") return element("p", `${className} none`, change);
  const { direction, value, word } = change;
  return element("p", `${className} ${direction}`, element("b", "", value), " ", element("span", "", word));
}

function lineText(change: Difference | string): string {
  return typeof change === "string" ? change : change.direction === "same" ? change.word : change.value;
}

function pair(years: [number, number], values: [string, string]): HTMLElement {
  return element(
    "dl",
    "region-pair",
    ...years.map((year, side) => element("div", side === 0 ? "old" : "new", element("dt", "", String(year)), element("dd", "", values[side]!))),
  );
}

function bar(summary: Summary): HTMLElement {
  const created = element("div", "region-bar");
  created.setAttribute("aria-hidden", "true");
  for (const kind of KINDS) {
    if (summary.kinds[kind] === 0) continue;
    const part = element("span", kind);
    part.style.setProperty("--part", String(summary.kinds[kind]));
    created.append(part);
  }
  return created;
}

function key(kind: (typeof KINDS)[number]): HTMLElement {
  const created = element("span", `region-key ${kind}`);
  created.setAttribute("aria-hidden", "true");
  return created;
}

function ringKey(kind: "fewer" | "more"): HTMLElement {
  const created = key(kind);
  created.classList.add("partly");
  return created;
}

function goTo(target: Region): void {
  send("gebiet-waehlen", target);
}

function stopRow(stops: MapStops, years: [number, number], index: number): HTMLElement {
  const button = element(
    "button",
    "region-stop",
    element("span", "name", nameOf(index), ...(stops.partly[dayType][index] === 1 ? [" ", element("i", "", "nicht das ganze Jahr")] : [])),
    element("span", "old", hidden(`, ${years[0]}: `), number(stops.old[dayType][index]!)),
    element("span", "new", hidden(`, ${years[1]}: `), number(stops.new[dayType][index]!)),
  );
  button.type = "button";
  button.addEventListener("click", () => goTo({ level: "stop", id: index }));
  return element("li", "", button);
}

function stopList(stops: MapStops, years: [number, number], found: number[]): HTMLElement {
  if (!names) return element("p", "region-wait", "Wird geladen");
  return found.length === 0 ? element("p", "region-wait", "keine") : element("ul", "region-stops", ...found.map((index) => stopRow(stops, years, index)));
}

function block(heading: string, ...content: (Node | string)[]): HTMLElement {
  return element("section", "region-block", element("h3", "", heading), ...content);
}

function departuresName(views: View[]): string {
  return views.some(({ summary }) => summary.missing + summary.not_compared + summary.on_demand > 0) ? "Abfahrten an allen gezählten Haltestellen pro Tag" : "Abfahrten an allen Haltestellen pro Tag";
}

function gapNote(map: MapFile, missing: number): HTMLElement[] {
  return missing === 0 ? [] : [element("p", "region-note", gapText(map, missing))];
}

function partlyNote({ partly }: Summary): HTMLElement[] {
  return partly === 0 ? [] : [element("p", "region-partly", ringKey("fewer"), ringKey("more"), partlyText(partly))];
}

const OPEN_NOTE = `Nicht eingestuft: ${SWINGS}`;

function yearlyNote(summary: Summary): (Node | string)[] {
  return shownTotals(summary).overYear ? [" ", element("i", "", YEARLY)] : [];
}

function notes(summary: Summary): HTMLElement[] {
  const { uneven, moved } = summary;
  const lines = [
    ...leftOutLines(summary),
    uneven > 0 ? OPEN_NOTE : "",
    moved === 0 ? "" : `${number(Math.abs(moved))} Abfahrten ${moved < 0 ? "in eine Nachbargemeinde" : "aus einer Nachbargemeinde"} verlegt`,
  ];
  return lines.filter((line) => line !== "").map((line) => element("p", "region-note", line));
}

function averages(view: View, country: View, years: [number, number]): HTMLElement {
  const head = element("tr", "", headCell("col", "Abfahrten pro Haltestelle"), ...years.map((year) => headCell("col", String(year))));
  const rows = (view.region.level === "country" ? [view] : [view, country]).map(({ name, summary }) => {
    const { old, new: now } = shownTotals(summary);
    return element("tr", "", headCell("row", name, ...yearlyNote(summary)), element("td", "old", average(summary, old)), element("td", "new", average(summary, now)));
  });
  return element("table", "region-averages", element("thead", "", head), element("tbody", "", ...rows));
}

function listBlock(heading: string, years: [number, number], list: HTMLElement): HTMLElement {
  const columns = years.map((year) => {
    const column = element("span", "region-year", String(year));
    column.setAttribute("aria-hidden", "true");
    return column;
  });
  return element("section", "region-block", element("div", "region-columns", element("h3", "", heading), ...columns), list);
}

function headCell(scope: "col" | "row" | "rowgroup", ...content: (Node | string)[]): HTMLTableCellElement {
  const cell = element("th", "", ...content);
  cell.scope = scope;
  return cell;
}

function drawRegion({ map, stops }: Loaded, view: View, country: View, years: [number, number]): Node[] {
  const { summary } = view;
  const { old, new: now, overYear } = shownTotals(summary);
  const total = stopsInBar(summary);
  if (isLeftOut(summary)) {
    const silent = summary.silent > 0 ? [element("p", "region-note", `${number(summary.silent)} weitere ohne Abfahrten an diesem Tag`)] : [];
    return [block(departuresName([view]), changeLine(changeOf(summary), "region-change"), ...notes(summary), ...silent), element("section", "region-block", averages(view, country, years))];
  }
  const legend = element("ul", "region-legend", ...KINDS.map((kind) => element("li", "", key(kind), element("span", "", KIND_NAME[kind]), " ", element("b", "", number(summary.kinds[kind])))));
  return [
    block(`${departuresName([view])}${overYear ? `, ${YEARLY}` : ""}`, changeLine(changeOf(summary), "region-change"), pair(years, [number(old), number(now)])),
    ...(total + summary.silent === 0 ? [] : [block(`${number(total)} ${total === 1 ? "Haltestelle" : "Haltestellen"}`, bar(summary), legend, ...partlyNote(summary), ...gapNote(map, summary.missing))]),
    element("section", "region-block", averages(view, country, years)),
    listBlock("Grösste Rückgänge", years, stopList(stops, years, view.losses)),
    listBlock("Grösste Zunahmen", years, stopList(stops, years, view.gains)),
    ...(summary.silent > 0 ? [element("p", "region-note", `${number(summary.silent)} weitere ohne Abfahrten an diesem Tag`)] : []),
    ...notes(summary),
  ];
}

async function cantonStop(all: Loaded, index: number): Promise<CantonStop | undefined> {
  return (await file<CantonFile>(`stops/${ownerOf(all, index).canton}.json`)).stops.find(({ i }) => i === index);
}

async function drawStop({ map, stops }: Loaded, index: number, years: [number, number]): Promise<Node[]> {
  const { old, new: now, change, moved, state } = stopNumbers(stops, changesNow(stops), dayType, index);
  const heading = "Abfahrten pro Tag";
  if (state === "not_compared" || state === "on_demand") return [];
  if (state === "silent") return [element("p", "region-note", "An diesem Tag keine Abfahrt")];
  if (state === "missing") return [block(heading, changeLine("nicht vergleichbar", "region-change"), pair(years, [number(old), number(now)])), element("p", "region-note", gapText(map, 1))];
  if (state === "uneven") {
    const mean = yearlyMeans(stops, dayType).get(index)!;
    return [block(`${heading}, ${YEARLY}`, changeLine(SWINGS, "region-change"), pair(years, [number(mean.old), number(mean.new)]))];
  }
  const line = moved === 0 ? [] : [element("p", "region-note", moved < 0 ? `${number(-moved)} Abfahrten an eine Haltestelle daneben verlegt, nicht gezählt` : `${number(moved)} der Abfahrten ${years[0]} hielten an der Haltestelle daneben`)];
  const counted = old + moved;
  const shownDay = dayType;
  const period = (await cantonStop({ map, stops }, index))?.period?.[shownDay];
  if ((stops.partly[shownDay][index] === 1) !== isDated(period)) throw new Error(`Für die Haltestelle ${index} fehlt der Zeitraum der Änderung`);
  const dated = period ? [element("p", "stop-period", ...(isDated(period) ? [ringKey(change < 0 ? "fewer" : "more")] : []), periodText(period, old))] : [];
  return [...(counted + now === 0 ? [] : stopTotal({ old: counted, new: now, change }, years)), ...dated, ...line];
}

function ownerOf({ map, stops }: Loaded, index: number): MapFile["municipalities"][number] {
  const owner = map.municipalities.find(({ bfs_nr }) => bfs_nr === stops.bfs[index]);
  if (!owner) throw new Error(`Gemeinde fehlt: ${stops.bfs[index]}`);
  return owner;
}

async function linesAt(all: Loaded, index: number, years: [number, number]): Promise<Node[]> {
  const { map, stops } = all;
  const owner = ownerOf(all, index);
  const shownDay = dayType;
  const { old, new: now, moved, state } = stopNumbers(stops, changesNow(stops), shownDay, index);
  const near = stopsNear(stops, index, shownDay, map.near_m);
  const cantons = new Set([owner.canton, ...near.map(({ stop }) => ownerOf(all, stop).canton)]);
  const known = (await Promise.all([...cantons].map((code) => file<CantonFile>(`stops/${code}.json`)))).flatMap(({ stops: some }) => some);
  const own = known.find(({ i }) => i === index);
  const leftOut = own ? leftOutTexts(own, years) : [];
  const open = (target: number) => goTo({ level: "stop", id: target });
  const beside = besideGroup(withLines(near, known, shownDay), owner.name, open);
  const ways = state === "not_compared" || state === "on_demand" ? [] : [waysSection({ map, stops, stop: index, dayType: shownDay, years, allCounted: state !== "missing" && leftOut.length === 0 })];
  if (old + now === 0) return [...leftOutGroup(leftOut), ...beside, ...ways];
  const data = await placeFile(owner.bfs_nr);
  const lines = linesOf({
    nearest: new Map([...nearestServed(own?.lines ?? [], shownDay)].map(([line, [near, metres]]) => [line, { stop: near, metres, name: nameOf(near) }])),
    onDemand: own ? nowOnDemand(own, shownDay) : new Map(),
    open,
    place: new Place(data, stops, map.near_m),
    stop: data.stops.findIndex(([global]) => global === index),
    dayType: shownDay,
    years,
    municipality: owner.name,
    unsure: state !== "sure",
    leftOut,
    beside,
    expected: { old: old + Math.max(0, moved), new: now },
    choose: (line) => send("linie", line),
  });
  return [...lines, ...ways];
}

function group(heading: (Node | string)[], views: View[], cell: (view: View) => (Node | string)[]): HTMLElement {
  const head = headCell("rowgroup", ...heading);
  head.colSpan = views.length;
  return element("tbody", "", element("tr", "", head), element("tr", "", ...views.map((view) => element("td", view.region.level === "country" ? "country" : "", ...cell(view)))));
}

function oldAndNew(years: [number, number], old: string, now: string): (Node | string)[] {
  return [element("span", "old", hidden(`${years[0]}: `), old), " ", element("span", "new", hidden(`${years[1]}: `), now)];
}

function drawComparison({ map, stops }: Loaded, views: View[], years: [number, number]): Node[] {
  const both = `${years[0]}, darunter ${years[1]}`;
  const columns = views.map(({ region: one, name }) => {
    const head = headCell("col", element("span", "", name));
    if (one.level === "country" || placesOf(compared).length < 2) return head;
    const remove = element("button", "region-remove", element("span", "region-cross"));
    remove.type = "button";
    remove.setAttribute("aria-label", `${name} entfernen`);
    remove.addEventListener("click", () => {
      takesFocus = true;
      send("vergleich", { regions: placesOf(compared).filter((other) => !sameRegion(other, one)) });
    });
    head.append(remove);
    return head;
  });
  const legend = element("span", "region-legend", ...KINDS.map((kind) => element("span", "", key(kind), KIND_NAME[kind])));
  const table = element(
    "table",
    "region-table",
    element("caption", "hidden", `Vergleich, ${DAY_NAME[dayType]}`),
    element("thead", "", element("tr", "", ...columns)),
    group(["Abfahrten, Veränderung"], views, ({ summary }) => [changeLine(changeOf(summary), "region-change")]),
    group([`Abfahrten pro Haltestelle, ${both}`], views, ({ summary }) => {
      const { old, new: now } = shownTotals(summary);
      return [...oldAndNew(years, average(summary, old), average(summary, now)), ...yearlyNote(summary)];
    }),
    group(["Anteil der Haltestellen", legend], views, ({ summary }) => [
      bar(summary),
      element("ul", "region-shares", ...KINDS.map((kind) => element("li", "", key(kind), hidden(`${KIND_NAME[kind]}: `), share(summary.kinds[kind], stopsInBar(summary))))),
    ]),
    group([`${departuresName(views)}, ${both}`], views, ({ summary }) => {
      const { old, new: now } = shownTotals(summary);
      return [...oldAndNew(years, departures(summary, old), departures(summary, now)), ...yearlyNote(summary)];
    }),
    group(["Haltestellen"], views, ({ summary }) => [departures(summary, stopsInBar(summary))]),
    ...(views.some(({ summary }) => summary.partly > 0) ? [group([ringKey("fewer"), ringKey("more"), "Änderungen ab oder bis zu einem Datum"], views, ({ summary }) => [number(summary.partly)])] : []),
    ...(views.some(({ summary }) => summary.missing > 0) ? [group([`Haltestellen nicht gezählt, ${gapName(map)}`], views, ({ summary }) => [number(summary.missing)])] : []),
    ...(views.some(({ summary }) => summary.not_compared > 0) ? [group(["Haltestellen nicht verglichen"], views, ({ summary }) => [number(summary.not_compared)])] : []),
    ...(views.some(({ summary }) => summary.on_demand > 0) ? [group(["Haltestellen nur auf Bestellung, nicht mitgezählt"], views, ({ summary }) => [number(summary.on_demand)])] : []),
    group([`Grösste Rückgänge, ${years[0]} und ${years[1]}`], views, ({ losses }) => [stopList(stops, years, losses)]),
    group([`Grösste Zunahmen, ${years[0]} und ${years[1]}`], views, ({ gains }) => [stopList(stops, years, gains)]),
  );
  return [table, ...(views.some(({ summary }) => summary.uneven > 0) ? [element("p", "region-note", OPEN_NOTE)] : [])];
}

async function draw(): Promise<void> {
  const own = ++drawing;
  if (!loaded) return;
  const { map, stops } = loaded;
  const years: [number, number] = [map.timetables.old.timetable_year, map.timetables.new.timetable_year];
  const country = viewOf(loaded, COUNTRY);
  const stop = compared === null && region.level === "stop" ? stopIndex(stops, region.id) : null;
  if (stop !== null && !names) await loadNames();
  const content = compared ? drawComparison(loaded, [...compared.filter(({ level }) => level !== "country").map((one) => viewOf(loaded!, one)), country], years) : null;
  let name = compared ? "Vergleich" : "";
  let change = "";
  let parts = content ?? [];
  if (stop !== null) {
    parts = await drawStop(loaded, stop, years);
    name = nameOf(stop);
    const { old, moved, change: difference_, state } = stopNumbers(stops, changesNow(stops), dayType, stop);
    change = state === "sure" ? lineText(difference(old + moved, difference_)) : state === "uneven" ? SWINGS : stateText({ missing: Number(state === "missing"), not_compared: Number(state === "not_compared"), on_demand: Number(state === "on_demand") });
  } else if (!compared) {
    const view = region.level === "country" ? country : viewOf(loaded, region);
    parts = drawRegion(loaded, view, country, years);
    name = view.name;
    change = lineText(changeOf(view.summary));
  }
  if (own !== drawing) return;
  const lines = stop === null ? null : element("div", "stop-lines", element("p", "region-wait", "Wird geladen"));
  if (lines && stop !== null) {
    const owner = ownerOf(loaded, stop);
    name = shortName(name, owner.name);
    parts = [...parts, lines];
  }
  find(".region-tab-name", HTMLElement, tab).textContent = name;
  find(".region-tab-change", HTMLElement, tab).textContent = change;
  title.textContent = name;
  day.textContent = stop === null ? DAY_NAME[dayType] : `${ownerOf(loaded, stop).name} · ${DAY_NAME[dayType]}`;
  root.classList.toggle("at-stop", stop !== null);
  body.replaceChildren(...parts);
  root.classList.toggle("comparing", compared !== null);
  comparing.hidden = compared !== null;
  searching.hidden = compared === null || full();
  if (!panel.hidden && !names) void loadNames().then(redraw, fail);
  if (takesFocus) {
    takesFocus = false;
    (title.checkVisibility() ? title : tab).focus({ preventScroll: true });
  }
  if (!lines || stop === null) return;
  try {
    const content = await linesAt(loaded, stop, years);
    if (own === drawing) lines.replaceChildren(...content);
  } catch (error) {
    if (own === drawing) lines.replaceChildren(element("p", "region-note", "Die Linien sind nicht geladen. Prüfen Sie Ihre Verbindung und laden Sie die Seite neu."));
    reportError(error);
  }
}

function redraw(): void {
  draw().catch(fail);
}

function fail(error: unknown): never {
  root.hidden = false;
  body.replaceChildren(element("p", "region-note", "Die Zahlen sind nicht geladen."));
  find(".region-tab-name", HTMLElement, tab).textContent = "Zahlen nicht geladen";
  find(".region-tab-change", HTMLElement, tab).textContent = "";
  throw error;
}

async function loadNames(): Promise<void> {
  names ??= new Map((await file<SearchFile>("search.json")).map(([name, index]) => [index, name]));
}

function placesOf(regions: Region[] | null): Region[] {
  return (regions ?? []).filter(({ level }) => level !== "country");
}

function full(): boolean {
  return placesOf(compared).length >= MOST_REGIONS;
}

function regionToCompare(one: Region): Region {
  return one.level === "stop" ? { level: "municipality", id: loaded!.stops.bfs[stopIndex(loaded!.stops, one.id)]! } : one;
}

function add(one: Region): void {
  const next = regionToCompare(one);
  const known = placesOf(compared);
  if (next.level === "country" || full() || known.some((other) => sameRegion(other, next))) return;
  send("vergleich", { regions: [...known, next] });
}

function open(wanted: boolean): void {
  panel.hidden = !wanted;
  root.classList.toggle("open", wanted);
  tab.setAttribute("aria-expanded", String(wanted));
  if (wanted && !names) redraw();
}

function choose(position: number): void {
  chosen = position;
  [...options.children].forEach((option, index) => option.setAttribute("aria-selected", String(index === chosen)));
  if (chosen < 0) input.removeAttribute("aria-activedescendant");
  else {
    input.setAttribute("aria-activedescendant", `gebiet-vorschlag-${chosen}`);
    options.children[chosen]?.scrollIntoView({ block: "nearest" });
  }
}

function closeOptions(): void {
  options.hidden = true;
  input.setAttribute("aria-expanded", "false");
  choose(-1);
}

function take(position: number): void {
  const found = shown[position];
  if (!found) return;
  input.value = "";
  closeOptions();
  add(found.region);
  (full() ? title : input).focus();
}

function update(): void {
  const text = input.value.trim();
  shown = loaded && text !== "" ? findRegions(loaded.map, text, compared ?? []) : [];
  options.replaceChildren(
    ...shown.map(({ name, note }, position) => {
      const option = element("li", "", element("span", "", name), " ", element("small", "", note));
      option.id = `gebiet-vorschlag-${position}`;
      option.setAttribute("role", "option");
      option.addEventListener("mousedown", (event) => event.preventDefault());
      option.addEventListener("click", () => take(position));
      return option;
    }),
  );
  choose(-1);
  options.hidden = shown.length === 0;
  input.setAttribute("aria-expanded", String(shown.length > 0));
  status.textContent = text !== "" && shown.length === 0 ? `«${text}» ist nicht in der Liste` : "";
}

input.addEventListener("input", update);
input.addEventListener("blur", closeOptions);
input.addEventListener("keydown", (event) => {
  if (event.isComposing) return;
  if (event.key === "Enter") {
    event.preventDefault();
    if (shown.length > 0 && !options.hidden) take(Math.max(chosen, 0));
  } else if (event.key === "Escape" && !options.hidden) {
    event.stopPropagation();
    closeOptions();
  } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    if (options.hidden) update();
    if (shown.length === 0) return;
    const step = event.key === "ArrowDown" ? 1 : -1;
    choose(chosen < 0 && step < 0 ? shown.length - 1 : (chosen + step + shown.length) % shown.length);
  }
});

tab.addEventListener("click", () => {
  open(panel.hidden === true);
  if (!panel.hidden && matchMedia(WIDE).matches) closing.focus();
});
closing.addEventListener("click", () => {
  open(false);
  tab.focus();
});
comparing.addEventListener("click", () => {
  if (!loaded) return;
  send("vergleich", { regions: [regionToCompare(region)] });
  searching.hidden = false;
  input.focus();
});

document.addEventListener("gebiet", (event) => {
  const { level, id, dayType: next, compared: regions, focus } = (event as CustomEvent<Region & { dayType: DayType; compared: Region[] | null; focus: boolean }>).detail;
  const isOther = !sameRegion(region, { level, id }) || (compared === null) !== (regions === null);
  region = { level, id };
  compared = regions;
  takesFocus ||= focus;
  status.textContent = full() ? `Höchstens ${MOST_REGIONS} Gebiete` : "";
  if (!compared) {
    input.value = "";
    closeOptions();
  }
  if (isOther) body.scrollTop = 0;
  const needed = level === "stop" || compared !== null;
  if (needed && panel.hidden !== false) {
    openedByItself = true;
    open(true);
  } else if (!needed && openedByItself) {
    openedByItself = false;
    open(false);
  }
  dayType = next;
  redraw();
});
document.addEventListener("gebiet-dazu", (event) => {
  if (!compared || !loaded) return;
  add((event as CustomEvent<Region>).detail);
});

Promise.all([file<MapFile>("map.json"), file<MapStops>("stops.json")]).then(([map, stops]) => {
  loaded = { map, stops };
  root.hidden = false;
  open(matchMedia(WIDE).matches);
  redraw();
}, fail);
