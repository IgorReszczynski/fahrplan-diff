import { clockText, number } from "../lib/format.ts";
import type { EvidenceFile, EvidenceRow, Side } from "../lib/types.ts";

const ROWS_AT_ONCE = 50;
const HEADERS = ["Datei", "Zeile", "Linie", "Haltestelle", "Zeit", "Tage"];
const LABEL_END = ", Quelle zeigen";

interface Download {
  file: Promise<EvidenceFile>;
  received: number;
}

interface Panel {
  button: HTMLButtonElement;
  root: HTMLElement;
  heading: HTMLElement;
  count: HTMLElement;
  body: HTMLElement;
}

const downloads = new Map<string, Download>();
let current: Panel | null = null;

function element<K extends keyof HTMLElementTagNameMap>(name: K, text = ""): HTMLElementTagNameMap[K] {
  const created = document.createElement(name);
  created.textContent = text;
  return created;
}

async function read(url: string, received: (bytes: number) => void): Promise<EvidenceFile> {
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`${url}: ${response.status}`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    text += decoder.decode(part.value, { stream: true });
    received(part.value.length);
  }
  return JSON.parse(text + decoder.decode()) as EvidenceFile;
}

function load(url: string): Download {
  const known = downloads.get(url);
  if (known) return known;
  const download: Download = {
    received: 0,
    file: read(url, (bytes) => {
      download.received += bytes;
      const bar = current?.button.dataset["source"] === url ? current.body.querySelector("progress") : null;
      if (bar) bar.value = download.received;
    }),
  };
  downloads.set(url, download);
  download.file.catch(() => downloads.delete(url));
  return download;
}

function close(): void {
  if (!current) return;
  current.root.remove();
  current.button.setAttribute("aria-expanded", "false");
  current.button.removeAttribute("aria-controls");
  current = null;
}

function closeAndReturn(): void {
  const button = current?.button;
  close();
  button?.focus();
}

function buttonWith(text: string, act: () => void): HTMLButtonElement {
  const created = element("button", text);
  created.type = "button";
  created.className = "text-button";
  created.addEventListener("click", act);
  return created;
}

function rowsFor(file: EvidenceFile, button: HTMLElement): { side: Side; row: EvidenceRow }[] {
  const keys = JSON.parse(button.dataset["keys"] ?? "[]") as string[];
  const only = button.dataset["side"];
  const line = button.dataset["line"];
  const stop = button.dataset["stop"];
  return keys.flatMap((key) => {
    const entry = file.evidence[key];
    if (!entry) throw new Error(`Beleg fehlt: ${key}`);
    return (["old", "new"] as const)
      .filter((side) => !only || only === side)
      .flatMap((side) =>
        entry[side].map((position) => {
          const row = file.rows[position];
          if (!row) throw new Error(`Zeile fehlt: ${position}`);
          return { side, row };
        }),
      )
      .filter(({ row }) => (line === undefined || row[2] === line) && (stop === undefined || row[3] === stop));
  });
}

function tableRow(file: EvidenceFile, row: EvidenceRow): HTMLTableRowElement {
  const [source, reference, line, stop, seconds, dates] = row;
  const values = [
    file.files[source]?.name,
    reference,
    line,
    stop,
    seconds === null ? null : clockText(seconds),
    dates === null ? null : number(dates),
  ];
  const created = element("tr");
  created.setAttribute("role", "row");
  values.forEach((value, position) => {
    const cell = element("td", value ?? "nicht angegeben");
    cell.setAttribute("role", "cell");
    cell.dataset["name"] = HEADERS[position] ?? "";
    created.append(cell);
  });
  return created;
}

function table(file: EvidenceFile, rows: { side: Side; row: EvidenceRow }[], count: HTMLElement): HTMLElement[] {
  const created = element("table");
  created.setAttribute("role", "table");
  const head = element("thead");
  head.setAttribute("role", "rowgroup");
  const names = element("tr");
  names.setAttribute("role", "row");
  for (const name of HEADERS) {
    const cell = element("th", name);
    cell.scope = "col";
    cell.setAttribute("role", "columnheader");
    names.append(cell);
  }
  head.append(names);
  const body = element("tbody");
  body.setAttribute("role", "rowgroup");
  created.append(head, body);
  const more = buttonWith("Weitere Zeilen zeigen", () => {
    const next = body.children.length;
    add();
    const row = body.children[next];
    if (!(row instanceof HTMLTableRowElement)) throw new Error(`Zeile fehlt: ${next}`);
    row.tabIndex = -1;
    row.focus({ preventScroll: true });
  });
  const add = () => {
    const from = body.children.length;
    body.append(...rows.slice(from, from + ROWS_AT_ONCE).map(({ row }) => tableRow(file, row)));
    const visible = body.children.length;
    count.textContent = visible < rows.length ? `${number(visible)} von ${number(rows.length)} Quellenzeilen` : `${number(rows.length)} ${rows.length === 1 ? "Quellenzeile" : "Quellenzeilen"}`;
    more.hidden = visible >= rows.length;
  };
  add();
  return [created, more];
}

async function fill(panel: Panel): Promise<void> {
  const { button, body, count, heading } = panel;
  const shut = buttonWith("Schliessen", closeAndReturn);
  const download = load(button.dataset["source"] ?? "");
  const bar = element("progress");
  bar.max = Number(button.dataset["bytes"]);
  bar.value = download.received;
  bar.setAttribute("aria-label", "Quellenzeilen");
  count.textContent = "Quellenzeilen werden geladen";
  body.replaceChildren(bar);
  button.setAttribute("aria-busy", "true");
  try {
    const file = await download.file;
    if (current === panel) body.replaceChildren(...table(file, rowsFor(file, button), count), shut);
  } catch (error) {
    console.error(error);
    if (current !== panel) return;
    count.textContent = "";
    const problem = element("div");
    problem.setAttribute("role", "alert");
    problem.append(element("strong", "Die Quellenzeilen konnten nicht geladen werden"), element("p", "Die Zahl ist davon nicht betroffen."));
    const again = buttonWith("Nochmals laden", () => {
      heading.focus();
      void fill(panel);
    });
    body.replaceChildren(problem, again, shut);
  } finally {
    button.removeAttribute("aria-busy");
  }
}

function toggle(button: HTMLButtonElement): void {
  const wasOpen = current?.button === button;
  close();
  if (wasOpen) return;
  const host = button.closest("[data-host]");
  if (!host) throw new Error("Platz für die Quellenzeilen fehlt");
  const label = button.getAttribute("aria-label") ?? "";
  if (!label.endsWith(LABEL_END)) throw new Error(`Name der Zahl fehlt: ${label}`);
  const area = element("div");
  area.id = "quellenzeilen";
  area.className = "evidence";
  area.setAttribute("role", "group");
  area.setAttribute("aria-labelledby", "quellenzeilen-zu");
  const heading = element("p", label.slice(0, -LABEL_END.length));
  heading.id = "quellenzeilen-zu";
  heading.className = "evidence-name";
  heading.tabIndex = -1;
  const count = element("p");
  count.setAttribute("role", "status");
  const body = element("div");
  area.append(heading, count, body);
  let root: HTMLElement = area;
  if (host instanceof HTMLTableRowElement) {
    root = element("tr");
    root.className = "evidence-row";
    root.setAttribute("role", "row");
    const cell = element("td");
    cell.colSpan = host.cells.length;
    cell.setAttribute("role", "cell");
    cell.append(area);
    root.append(cell);
  }
  if (host instanceof HTMLLIElement) host.append(root);
  else host.after(root);
  current = { button, root, heading, count, body };
  button.setAttribute("aria-expanded", "true");
  button.setAttribute("aria-controls", area.id);
  void fill(current);
  if (area.getBoundingClientRect().top > innerHeight * 0.75) area.scrollIntoView();
}

addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || event.isComposing || !current) return;
  const focus = document.activeElement;
  if (focus === current.button || current.root.contains(focus)) closeAndReturn();
});

for (const text of document.querySelectorAll<HTMLElement>(".num")) {
  const button = element("button", text.textContent ?? "");
  button.type = "button";
  button.className = "num";
  Object.assign(button.dataset, text.dataset);
  button.setAttribute("aria-label", text.dataset["label"] ?? "");
  button.setAttribute("aria-expanded", "false");
  button.addEventListener("click", () => toggle(button));
  text.replaceWith(button);
}
