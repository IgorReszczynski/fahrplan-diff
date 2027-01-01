import { CANTON } from "../lib/labels.ts";
import type { MapFile, SearchFile, StopColumns } from "../lib/map-types.ts";
import { sameName, searchEntries, suggest, type FormerName, type SearchEntry, type Suggestion } from "../lib/search.ts";
import { element, file, find } from "./files.ts";

const box = find("[data-search]", HTMLElement);
const input = find("#gemeinde", HTMLInputElement);
const options = find("#vorschlaege", HTMLUListElement);
const status = find(".search-status", HTMLElement);
const former = JSON.parse(box.dataset["former"] ?? "") as FormerName[];

let entries: SearchEntry[] | null = null;
let shown: Suggestion[] = [];
let chosen = -1;
let waiting = false;

function say(headline: string, sentence: string): void {
  status.replaceChildren(element("strong", "", headline), element("p", "", sentence));
}

function choose(position: number): void {
  chosen = position;
  [...options.children].forEach((option, index) => option.setAttribute("aria-selected", String(index === chosen)));
  if (chosen < 0) input.removeAttribute("aria-activedescendant");
  else {
    input.setAttribute("aria-activedescendant", `vorschlag-${chosen}`);
    options.children[chosen]?.scrollIntoView({ block: "nearest" });
  }
}

function close(): void {
  options.hidden = true;
  input.setAttribute("aria-expanded", "false");
  choose(-1);
}

function open({ number, name, via, stop }: Suggestion): void {
  input.value = via ?? name;
  close();
  const event = new CustomEvent("gemeinde", { detail: { number, stop }, cancelable: true });
  if (document.dispatchEvent(event)) location.assign(`/#${number}`);
}

function option(suggestion: Suggestion, position: number): HTMLElement {
  const created = element("li", "", element("span", "", suggestion.name), " ", element("small", "", suggestion.canton));
  created.id = `vorschlag-${position}`;
  created.setAttribute("role", "option");
  created.setAttribute("aria-selected", "false");
  if (suggestion.note !== null) created.append(" ", element("small", "", suggestion.note));
  created.addEventListener("mousedown", (event) => event.preventDefault());
  created.addEventListener("click", () => open(suggestion));
  return created;
}

function update(): void {
  waiting = false;
  const text = input.value.trim();
  shown = entries ? suggest(entries, text) : [];
  options.replaceChildren(...shown.map(option));
  choose(-1);
  options.hidden = shown.length === 0;
  input.setAttribute("aria-expanded", String(shown.length > 0));
  if (text === "" || shown.length > 0) status.replaceChildren();
  else if (!entries) status.replaceChildren(element("p", "", "Die Liste wird geladen."));
  else say(`«${text}» ist nicht in der Liste`, "Suchen Sie eine Gemeinde oder eine Haltestelle in der Schweiz.");
}

async function load(): Promise<void> {
  if (entries) return;
  try {
    const [map, stops, names] = await Promise.all([file<MapFile>("map.json"), file<StopColumns>("stops.json"), file<SearchFile>("search.json")]);
    entries ??= searchEntries(map.municipalities, stops.bfs, names, former, (code) => CANTON[code]);
    if (input.value.trim() === "" || document.activeElement !== input) return;
    const pending = waiting;
    update();
    if (pending) enter();
  } catch (error) {
    say("Die Liste ist nicht geladen", "Prüfen Sie die Verbindung und klicken Sie noch einmal in das Feld.");
    throw error;
  }
}

function enter(): void {
  if (input.value.trim() === "") {
    say("Geben Sie eine Gemeinde ein", "Oder wählen Sie eine aus der Liste.");
    return;
  }
  if (options.hidden) update();
  waiting = entries === null;
  const exact = shown.filter(({ name, via }) => sameName(via ?? name, input.value));
  const target = shown[chosen] ?? (shown.length === 1 ? shown[0] : exact.length === 1 ? exact[0] : undefined);
  if (target) open(target);
  else if (shown.length > 0) choose(0);
}

input.addEventListener("focus", () => void load());
input.addEventListener("click", () => void load());
input.addEventListener("input", update);
input.addEventListener("blur", close);
input.addEventListener("keydown", (event) => {
  if (event.isComposing) return;
  if (event.key === "Enter") {
    event.preventDefault();
    enter();
  } else if (event.key === "Escape") {
    close();
  } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    if (options.hidden) update();
    if (shown.length === 0) return;
    const step = event.key === "ArrowDown" ? 1 : -1;
    choose(chosen < 0 && step < 0 ? shown.length - 1 : (chosen + step + shown.length) % shown.length);
  }
});
box.classList.add("ready");
if (document.activeElement === input) void load();
