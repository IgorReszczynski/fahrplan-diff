import { sameName, suggest, type SearchEntry, type Suggestion } from "../lib/search.ts";

function find<T extends Element>(selector: string, type: new () => T): T {
  const element = document.querySelector(selector);
  if (!(element instanceof type)) throw new Error(`Element fehlt: ${selector}`);
  return element;
}

const box = find("[data-search]", HTMLElement);
const input = find("#gemeinde", HTMLInputElement);
const options = find("#vorschlaege", HTMLUListElement);
const status = find(".search-status", HTMLElement);
const entries = JSON.parse(find("#gemeinden", HTMLScriptElement).textContent ?? "") as SearchEntry[];

let shown: Suggestion[] = [];
let chosen = -1;

function element(name: string, text: string): HTMLElement {
  const created = document.createElement(name);
  created.textContent = text;
  return created;
}

function say(headline: string, sentence: string): void {
  status.replaceChildren(element("strong", headline), element("p", sentence));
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

function open(suggestion: Suggestion): void {
  location.assign(`/g/${suggestion.number}/`);
}

function option(suggestion: Suggestion, position: number): HTMLElement {
  const created = document.createElement("li");
  created.id = `vorschlag-${position}`;
  created.setAttribute("role", "option");
  created.setAttribute("aria-selected", "false");
  created.append(element("span", suggestion.name), " ", element("small", suggestion.canton));
  if (suggestion.sentence) created.append(" ", element("small", suggestion.sentence));
  created.addEventListener("mousedown", (event) => event.preventDefault());
  created.addEventListener("click", () => open(suggestion));
  return created;
}

function update(): void {
  shown = suggest(entries, input.value);
  options.replaceChildren(...shown.map(option));
  choose(-1);
  options.hidden = shown.length === 0;
  input.setAttribute("aria-expanded", String(shown.length > 0));
  const text = input.value.trim();
  if (text === "" || shown.length > 0) status.replaceChildren();
  else {
    say(
      `«${text}» ist nicht in der Liste`,
      `Diese Vorschau enthält erst ${entries.length} Gemeinden. Suchen Sie den Namen der Gemeinde, nicht der Haltestelle.`,
    );
  }
}

function enter(): void {
  if (input.value.trim() === "") {
    say("Geben Sie eine Gemeinde ein", "Oder wählen Sie eine aus der Liste.");
    return;
  }
  if (options.hidden) update();
  const exact = shown.filter((suggestion) => sameName(suggestion.name, input.value));
  const target = shown[chosen] ?? (shown.length === 1 ? shown[0] : exact.length === 1 ? exact[0] : undefined);
  if (target) open(target);
  else if (shown.length > 0) choose(0);
}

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
