import { Place, type Direct } from "../lib/direct.ts";
import type { MapFile, StopColumns } from "../lib/map-types.ts";
import { MOST_LETTERS, search, type Result } from "../lib/search.ts";
import type { Way } from "../lib/station.ts";
import type { DayType } from "../lib/types.ts";
import { durationText, noWayText, onMap, tripsText, waysHere } from "../lib/ways-here.ts";
import { element, placeFile, placesIndex } from "./files.ts";
import { datesText, shortName, timetable, unusualText } from "./stop-panel.ts";

const ROWS_AT_FIRST = 8;

export interface Goal {
  map: MapFile;
  stops: StopColumns;
  stop: number;
  dayType: DayType;
  years: [number, number];
  allCounted: boolean;
}

export interface DrawnWay {
  place: Place;
  direct: Direct;
}

export interface WayChange {
  pointed?: DrawnWay | null;
  opened?: DrawnWay | null;
}

let start: Result | null = null;
let isOpen = false;

function tell(change: WayChange): void {
  document.dispatchEvent(new CustomEvent("weg", { detail: change }));
}

function rowOf(way: Way, place: Place, municipality: string, { stop, years }: Goal, toggle: (row: HTMLButtonElement, show: (open: boolean) => void) => boolean): HTMLElement {
  const { line, from } = way.legs[0]!;
  const button = element(
    "button",
    "stop-line",
    element("span", "stop-sign", line),
    " ",
    element(
      "span",
      "stop-words",
      element("span", "stop-to", `ab ${shortName(place.name(from), municipality)}`),
      " ",
      element("span", "stop-every", element("b", "", durationText(way.minutes)), " ", element("i", "", tripsText(way))),
    ),
  );
  button.type = "button";
  button.setAttribute("aria-expanded", "false");
  const item = element("li", "", button);
  const drawn: DrawnWay = { place, direct: onMap(way, place, stop) };
  const show = (open: boolean) => {
    button.setAttribute("aria-expanded", String(open));
    if (open) item.append(timetable({ times: way.departures }, years));
    else item.querySelector(".stop-times")!.remove();
  };
  button.addEventListener("click", () => {
    const before = button.getBoundingClientRect().top;
    tell({ opened: toggle(button, show) ? drawn : null });
    button.closest(".region-body")!.scrollTop += button.getBoundingClientRect().top - before;
  });
  button.addEventListener("pointerenter", ({ pointerType }) => pointerType !== "touch" && tell({ pointed: drawn }));
  button.addEventListener("pointerleave", () => tell({ pointed: null }));
  button.addEventListener("focus", () => button.matches(":focus-visible") && tell({ pointed: drawn }));
  button.addEventListener("blur", () => tell({ pointed: null }));
  return item;
}

function listOf(ways: Way[], place: Place, municipality: string, goal: Goal): Node[] {
  let opened: { row: HTMLButtonElement; show: (open: boolean) => void } | null = null;
  const toggle = (row: HTMLButtonElement, show: (open: boolean) => void): boolean => {
    const before = opened;
    before?.show(false);
    opened = before?.row === row ? null : { row, show };
    opened?.show(true);
    return opened !== null;
  };
  const asRow = (way: Way) => rowOf(way, place, municipality, goal, toggle);
  const list = element("ul", "", ...ways.slice(0, ROWS_AT_FIRST).map(asRow));
  if (ways.length <= ROWS_AT_FIRST) return [list];
  const more = element("button", "way-more", `Alle ${ways.length} zeigen`);
  more.type = "button";
  more.addEventListener("click", () => {
    const rest = ways.slice(ROWS_AT_FIRST).map(asRow);
    list.append(...rest);
    more.remove();
    rest[0]!.querySelector("button")!.focus();
  });
  return [list, more];
}

async function foundFrom({ number, stop: from }: Result, goal: Goal): Promise<Node[]> {
  const { map, stops, stop, dayType, allCounted } = goal;
  const municipality = map.municipalities.find(({ bfs_nr }) => bfs_nr === number);
  if (!municipality) throw new Error(`Gemeinde fehlt: ${number}`);
  const place = new Place(await placeFile(number), stops, map.near_m);
  const ways = waysHere(place, from, stop, dayType);
  const shown = ways.length === 0 ? [element("p", "region-note", noWayText(allCounted))] : listOf(ways, place, municipality.name, goal);
  return [...shown, element("p", "stop-foot", `${datesText(place.file, dayType)}${unusualText(place.file, dayType)}`)];
}

function startField(goal: number, chosen: (result: Result) => void): HTMLElement {
  const label = element("label", "", "Von Gemeinde oder Haltestelle");
  const input = element("input");
  const options = element("ul");
  const status = element("p", "way-status");
  input.id = "weg-von";
  input.type = "text";
  input.maxLength = MOST_LETTERS;
  input.autocomplete = "off";
  input.spellcheck = false;
  input.value = start?.name ?? "";
  label.htmlFor = input.id;
  options.id = "weg-vorschlaege";
  options.hidden = true;
  options.setAttribute("role", "listbox");
  options.setAttribute("aria-label", "Start");
  status.setAttribute("role", "status");
  for (const [name, value] of [["role", "combobox"], ["aria-autocomplete", "list"], ["aria-expanded", "false"], ["aria-controls", options.id]] as const) input.setAttribute(name, value);

  let results: Result[] = [];
  let marked = -1;
  let typed = 0;
  const mark = (position: number) => {
    marked = position;
    [...options.children].forEach((option, at) => option.setAttribute("aria-selected", String(at === marked)));
    const option = options.children[marked];
    if (option) {
      input.setAttribute("aria-activedescendant", option.id);
      option.scrollIntoView({ block: "nearest" });
    } else input.removeAttribute("aria-activedescendant");
  };
  const show = (found: Result[]) => {
    results = found;
    options.replaceChildren(
      ...results.map((result, position) => {
        const option = element("li", "", element("span", "", result.shown), " ", element("small", "", result.where));
        option.id = `weg-vorschlag-${position}`;
        option.setAttribute("role", "option");
        option.addEventListener("click", () => take(result));
        return option;
      }),
    );
    options.hidden = results.length === 0;
    input.setAttribute("aria-expanded", String(results.length > 0));
    const panel = options.closest(".region-body");
    if (panel && !options.hidden && options.getBoundingClientRect().bottom > panel.getBoundingClientRect().bottom) panel.scrollTop += label.getBoundingClientRect().top - panel.getBoundingClientRect().top;
    mark(-1);
  };
  const take = (result: Result) => {
    typed += 1;
    show([]);
    status.textContent = "";
    input.value = result.name;
    chosen(result);
  };
  const update = async () => {
    const own = ++typed;
    const text = input.value.trim();
    status.textContent = "";
    if (text === "") return show([]);
    try {
      const found = search(await placesIndex(), text).filter(({ stop }) => stop !== goal);
      if (own !== typed) return;
      show(found);
      status.textContent = found.length === 0 ? "Nichts gefunden" : "";
    } catch (error) {
      if (own === typed) status.textContent = "Die Liste ist nicht geladen. Prüfen Sie die Verbindung.";
      reportError(error);
    }
  };

  options.addEventListener("mousedown", (event) => event.preventDefault());
  input.addEventListener("input", () => void update());
  input.addEventListener("blur", () => {
    typed += 1;
    show([]);
    input.value = start?.name ?? "";
  });
  input.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      const result = results[Math.max(marked, 0)];
      if (result) take(result);
    } else if (event.key === "Escape" && !options.hidden) {
      event.preventDefault();
      event.stopPropagation();
      typed += 1;
      show([]);
    } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && results.length > 0) {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      mark(marked < 0 && step < 0 ? results.length - 1 : (marked + step + results.length) % results.length);
    }
  });
  return element("div", "way-search", label, input, options, status);
}

export function waysSection(goal: Goal): HTMLElement {
  const found = element("div", "way-list");
  let drawing = 0;
  const draw = async () => {
    const own = ++drawing;
    tell({ pointed: null, opened: null });
    if (!start || !isOpen) return;
    found.replaceChildren(element("p", "region-wait", "Wird geladen"));
    try {
      const content = await foundFrom(start, goal);
      if (own === drawing) found.replaceChildren(...content);
    } catch (error) {
      if (own === drawing) found.replaceChildren(element("p", "region-note", "Die Wege sind nicht geladen. Prüfen Sie Ihre Verbindung und laden Sie die Seite neu."));
      reportError(error);
    }
  };
  const field = startField(goal.stop, (result) => {
    start = result;
    void draw();
  });
  const section = element("details", "stop-group ways-here", element("summary", "", "Wege hierher, nur direkt"), field, found);
  section.open = isOpen;
  section.addEventListener("toggle", () => {
    if (isOpen === section.open) return;
    isOpen = section.open;
    void draw();
  });
  void draw();
  return section;
}
