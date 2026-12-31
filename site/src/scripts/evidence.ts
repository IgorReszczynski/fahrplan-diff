import { clockText, number } from "../lib/format.ts";
import type { EvidenceFile, EvidenceRow, Side } from "../lib/types.ts";

const ROWS_AT_ONCE = 50;
const HEADERS = ["Datei", "Zeile", "Linie", "Haltestelle", "Zeit", "Tage"];
const loaded = new Map<string, Promise<EvidenceFile>>();
let current: { button: HTMLButtonElement; panel: HTMLElement; root: HTMLElement } | null = null;

function element<K extends keyof HTMLElementTagNameMap>(name: K, text = ""): HTMLElementTagNameMap[K] {
  const created = document.createElement(name);
  created.textContent = text;
  return created;
}

function load(url: string): Promise<EvidenceFile> {
  const known = loaded.get(url);
  if (known) return known;
  const request = fetch(url).then((response) => {
    if (!response.ok) throw new Error(`${url}: ${response.status}`);
    return response.json() as Promise<EvidenceFile>;
  });
  loaded.set(url, request);
  request.catch(() => loaded.delete(url));
  return request;
}

function close(): void {
  if (!current) return;
  current.root.remove();
  current.button.setAttribute("aria-expanded", "false");
  current.button.removeAttribute("aria-controls");
  current = null;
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
      .filter(({ row }) => line === undefined || row[2] === line);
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

function table(file: EvidenceFile, rows: { side: Side; row: EvidenceRow }[]): HTMLElement[] {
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
  const count = element("p");
  const more = buttonWith("Weitere Zeilen zeigen", () => add());
  const add = () => {
    const from = body.children.length;
    body.append(...rows.slice(from, from + ROWS_AT_ONCE).map(({ row }) => tableRow(file, row)));
    const visible = body.children.length;
    count.textContent = visible < rows.length ? `${number(visible)} von ${number(rows.length)} Quellenzeilen` : `${number(rows.length)} ${rows.length === 1 ? "Quellenzeile" : "Quellenzeilen"}`;
    more.hidden = visible >= rows.length;
  };
  add();
  return [count, created, more];
}

async function fill(button: HTMLButtonElement, panel: HTMLElement): Promise<void> {
  const shut = buttonWith("Schliessen", () => {
    close();
    button.focus();
  });
  button.setAttribute("aria-busy", "true");
  try {
    const file = await load(button.dataset["source"] ?? "");
    if (current?.panel === panel) panel.replaceChildren(...table(file, rowsFor(file, button)), shut);
  } catch (error) {
    console.error(error);
    if (current?.panel !== panel) return;
    const problem = element("div");
    problem.setAttribute("role", "alert");
    problem.append(element("strong", "Die Quellenzeilen konnten nicht geladen werden"), element("p", "Die Zahl ist davon nicht betroffen."));
    panel.replaceChildren(problem, buttonWith("Nochmals laden", () => void fill(button, panel)), shut);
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
  const panel = element("div");
  panel.id = "quellenzeilen";
  panel.className = "evidence";
  panel.setAttribute("role", "group");
  panel.setAttribute("aria-label", "Quellenzeilen");
  let root: HTMLElement = panel;
  if (host instanceof HTMLTableRowElement) {
    root = element("tr");
    root.className = "evidence-row";
    root.setAttribute("role", "row");
    const cell = element("td");
    cell.colSpan = host.cells.length;
    cell.setAttribute("role", "cell");
    cell.append(panel);
    root.append(cell);
  }
  if (host instanceof HTMLLIElement) host.append(root);
  else host.after(root);
  current = { button, panel, root };
  button.setAttribute("aria-expanded", "true");
  button.setAttribute("aria-controls", panel.id);
  void fill(button, panel);
}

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
