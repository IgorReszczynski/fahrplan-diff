import type { MapFile, SearchFile, StopColumns } from "../lib/map-types.ts";
import { onlyIn } from "../lib/marks.ts";
import { search, searchIndex, type Kind, type Result, type SearchIndex } from "../lib/search.ts";
import { element, file, find } from "./files.ts";

interface Target {
  number: number;
  stop: number | null;
}

interface Place {
  number: number;
  name: string;
}

const KIND: Record<Kind, string> = { place: "Gemeinde", stop: "Haltestelle" };
const PAUSE_BEFORE_COUNT = 700;
const ROOM_BELOW_LIST = 8;
const LEAST_LIST_HEIGHT = 132;
const NO_TEXT = "button, [type=radio], [type=checkbox], [type=button], [type=submit], [type=reset], [type=range]";

const input = find("#gemeinde", HTMLInputElement);
const clearButton = find(".search-clear", HTMLButtonElement);
const list = find("#vorschlaege", HTMLUListElement);
const status = find(".search-status", HTMLElement);
const count = find(".search-count", HTMLElement);

let index: SearchIndex | null = null;
let onlyYear: (stop: number) => number | null = () => null;
let loading = false;
let failed = false;
let results: Result[] = [];
let marked = -1;
let pointed = -1;
let previewed: Result | null = null;
let place: Place | null = null;
let typing = false;
let entered = false;
let counting = 0;

const target = ({ number, stop }: Target): Target => ({ number, stop });

function preview(): void {
  const next = results[pointed] ?? results[marked] ?? null;
  if (next === previewed) return;
  previewed = next;
  document.dispatchEvent(new CustomEvent<Target | null>("gemeinde-vorschau", { detail: next && target(next) }));
}

function mark(position: number): void {
  marked = position;
  pointed = -1;
  [...list.children].forEach((option, at) => option.setAttribute("aria-selected", String(at === marked)));
  const option = list.children[marked];
  if (option) {
    input.setAttribute("aria-activedescendant", option.id);
    option.scrollIntoView({ block: "nearest" });
  } else input.removeAttribute("aria-activedescendant");
  preview();
}

function write(text: string): void {
  input.value = text;
  clearButton.hidden = text === "";
}

function say(text: string): void {
  status.textContent = text;
  status.hidden = text === "";
}

function announce(text: string, pause: number): void {
  clearTimeout(counting);
  count.textContent = "";
  if (text !== "") counting = window.setTimeout(() => (count.textContent = text), pause);
}

function close(): void {
  results = [];
  entered = false;
  list.hidden = true;
  list.replaceChildren();
  input.setAttribute("aria-expanded", "false");
  say("");
  announce("", 0);
  mark(-1);
}

function choose(result: Result): void {
  typing = false;
  close();
  write(result.name);
  if (matchMedia("(pointer: coarse)").matches) input.blur();
  const event = new CustomEvent<Target>("gemeinde", { detail: target(result), cancelable: true });
  if (document.dispatchEvent(event)) location.assign(`/#${result.number}`);
}

function clear(): void {
  const closed = place !== null;
  typing = false;
  place = null;
  close();
  write("");
  if (!closed || document.activeElement === clearButton) input.focus();
  if (closed) document.dispatchEvent(new CustomEvent("gemeinde-geschlossen"));
}

function sign(kind: Kind): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#zeichen-${kind}`);
  svg.setAttribute("class", "search-sign");
  svg.setAttribute("aria-hidden", "true");
  svg.append(use);
  return svg;
}

function named({ shown, bold }: Result): HTMLElement {
  const created = element("span", "search-name");
  let at = 0;
  for (const [from, to] of bold) {
    created.append(shown.slice(at, from), element("b", "", shown.slice(from, to)));
    at = to;
  }
  created.append(shown.slice(at));
  return created;
}

function option(result: Result, position: number): HTMLElement {
  const year = result.stop === null ? null : onlyYear(result.stop);
  const where = element("span", "search-where", element("span", "hidden", `${KIND[result.kind]}, `), year === null ? result.where : `${result.where}, nur ${year}`);
  const created = element("li", "", sign(result.kind), named(result), " ", where);
  created.id = `vorschlag-${position}`;
  created.setAttribute("role", "option");
  created.setAttribute("aria-selected", "false");
  created.addEventListener("click", () => choose(result));
  return created;
}

function fitList(): void {
  if (list.hidden) return;
  const { visualViewport: visible } = window;
  const bottom = visible ? visible.offsetTop + visible.height : window.innerHeight;
  const room = bottom - list.getBoundingClientRect().top - ROOM_BELOW_LIST;
  list.style.maxHeight = `${Math.max(room, LEAST_LIST_HEIGHT)}px`;
}

function update(): void {
  const text = input.value.trim();
  close();
  if (text === "") return;
  if (!index) {
    say(failed ? "Die Liste ist nicht geladen. Prüfen Sie die Verbindung." : "Die Liste wird geladen.");
    announce(status.textContent, 0);
    return;
  }
  results = search(index, text);
  list.replaceChildren(...results.map(option));
  list.hidden = results.length === 0;
  input.setAttribute("aria-expanded", String(results.length > 0));
  fitList();
  say(results.length === 0 ? "Nichts gefunden" : "");
  announce(results.length === 0 ? "Nichts gefunden" : results.length === 1 ? "1 Ergebnis" : `${results.length} Ergebnisse`, PAUSE_BEFORE_COUNT);
}

async function load(): Promise<void> {
  if (index || loading) return;
  loading = true;
  failed = false;
  try {
    const [map, stops, names] = await Promise.all([file<MapFile>("map.json"), file<StopColumns>("stops.json"), file<SearchFile>("search.json")]);
    index = searchIndex(map.municipalities, stops, names);
    onlyYear = (stop) => {
      const side = onlyIn(stops, stop);
      return side && map.timetables[side].timetable_year;
    };
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    loading = false;
    const waiting = entered;
    if (typing) update();
    else if (failed) say("Die Liste ist nicht geladen. Prüfen Sie die Verbindung.");
    if (waiting && index) enter();
  }
}

function enter(): void {
  if (list.hidden) update();
  const result = results[marked] ?? results[0];
  if (result) choose(result);
  else entered = index === null;
}

function move(step: number): void {
  if (list.hidden) update();
  const { length } = results;
  if (length > 0) mark(marked < 0 ? (step > 0 ? 0 : length - 1) : (marked + step + length) % length);
}

function escape(event: KeyboardEvent): void {
  if (list.hidden && status.hidden && input.value === "") return;
  event.preventDefault();
  event.stopPropagation();
  if (list.hidden && status.hidden) clear();
  else close();
}

function takesText(at: EventTarget | null): boolean {
  return at instanceof HTMLElement && (at.isContentEditable || (at.matches("input, textarea, select") && !at.matches(NO_TEXT)));
}

input.addEventListener("focus", () => void load());
input.addEventListener("click", () => {
  if (!typing && place) input.select();
  void load();
});
input.addEventListener("input", () => {
  typing = true;
  clearButton.hidden = input.value === "";
  void load();
  update();
});
input.addEventListener("blur", () => {
  typing = false;
  close();
  if (place) write(place.name);
});
input.addEventListener("keydown", (event) => {
  if (event.isComposing) return;
  if (event.key === "Enter") {
    event.preventDefault();
    enter();
  } else if (event.key === "Escape") escape(event);
  else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    move(event.key === "ArrowDown" ? 1 : -1);
  }
});
clearButton.addEventListener("mousedown", (event) => event.preventDefault());
clearButton.addEventListener("click", clear);
list.addEventListener("mousedown", (event) => event.preventDefault());
list.addEventListener("pointermove", ({ target: at, pointerType }) => {
  if (pointerType === "touch") return;
  pointed = at instanceof Element ? [...list.children].indexOf(at.closest("[role=option]")!) : -1;
  preview();
});
list.addEventListener("pointerleave", () => {
  pointed = -1;
  preview();
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "/" || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || takesText(event.target)) return;
  event.preventDefault();
  input.focus();
  input.select();
});
document.addEventListener("gemeinde-gewaehlt", (event) => {
  place = (event as CustomEvent<Place | null>).detail;
  if (!typing) write(place?.name ?? "");
});
window.visualViewport?.addEventListener("resize", fitList);
if (document.activeElement === input) void load();
