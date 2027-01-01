import type { StopBeside } from "../lib/beside.ts";
import type { Place } from "../lib/direct.ts";
import { number } from "../lib/format.ts";
import { everyText, hasLost, hoursOf, largestHour, movedFrom, perHour, rowToExplain, rowsAt, spanText, togetherWith, type HourOfDay, type LineRow, type RowGroup } from "../lib/frequency.ts";
import { onDemandText } from "../lib/left-out.ts";
import type { Mode, PlaceFile } from "../lib/map-types.ts";
import type { DayType } from "../lib/types.ts";
import { element } from "./files.ts";

const SVG = "http://www.w3.org/2000/svg";
const WIDTH = 300;
const TALLEST = 34;
const LABELS = 15;
const LABEL_EVERY = 3;
const ROWS_WITHOUT_SEARCH = 20;
const HOURS = 24;

export interface StillServed {
  stop: number;
  name: string;
  metres: number;
}

export interface StopLines {
  place: Place;
  stop: number;
  dayType: DayType;
  years: [number, number];
  municipality: string;
  unsure: boolean;
  expected: { old: number; new: number };
  leftOut: string[];
  beside: HTMLElement[];
  nearest: ReadonlyMap<string, StillServed>;
  onDemand: ReadonlyMap<string, number>;
  open: (stop: number) => void;
  choose: (line: { line: string; mode: Mode } | null) => void;
}

export function shortName(name: string, municipality: string): string {
  if (name.startsWith(`${municipality}, `)) return name.slice(municipality.length + 2);
  const rest = name.startsWith(`${municipality} `) ? name.slice(municipality.length + 1) : "";
  return /^[A-Z]{2}\b/.test(rest) || rest === "" ? name : rest;
}

function shape<K extends keyof SVGElementTagNameMap>(name: K, attributes: Record<string, string | number>, text = ""): SVGElementTagNameMap[K] {
  const created = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) created.setAttribute(key, String(value));
  created.textContent = text;
  return created;
}

function strip(hours: HourOfDay[], most: number, colored: boolean): SVGSVGElement {
  const drawing = shape("svg", { class: "stop-strip", viewBox: `0 0 ${WIDTH} ${TALLEST + 1 + LABELS}`, "aria-hidden": "true" });
  const column = WIDTH / hours.length;
  const width = Math.min(column * 0.74, 14);
  const bar = (className: string, position: number, count: number, inset: number) => {
    const height = (count / most) * TALLEST;
    return shape("rect", { class: className, x: (position + 0.5) * column - width / 2 + inset, y: TALLEST + 1 - height + inset, width: width - 2 * inset, height: Math.max(0, height - inset), rx: 1.5 });
  };
  for (const [position, { old, new: now }] of hours.entries()) {
    const kind = !colored || old === now ? "steady" : now < old ? "falls" : "rises";
    if (now > 0) drawing.append(bar(`now ${kind}`, position, now, 0));
    if (old !== now && old > 0) drawing.append(bar(`before ${kind}`, position, old, 0.5));
  }
  drawing.append(shape("path", { d: `M0 ${TALLEST + 1.5}H${WIDTH}` }));
  for (const [position, { hour }] of hours.entries()) {
    if (hour % LABEL_EVERY === 0) drawing.append(shape("text", { x: (position + 0.5) * column, y: TALLEST + 12.5 }, String(hour % HOURS)));
  }
  return drawing;
}

export function timetable({ times }: Pick<LineRow, "times">, years: [number, number]): HTMLElement {
  const head = (scope: "col" | "row", text: string) => {
    const cell = element("th", "", text);
    cell.scope = scope;
    return cell;
  };
  const minutes = (all: number[], hour: number) => all.filter((time) => Math.floor(time / 60) === hour).map((time) => String(time % 60).padStart(2, "0")).join(" ") || "–";
  const hours = [...new Set([...times.old, ...times.new].map((time) => Math.floor(time / 60)))].sort((a, b) => a - b);
  return element(
    "table",
    "stop-times",
    element("thead", "", element("tr", "", head("col", "Uhr"), ...years.map((year) => head("col", String(year))))),
    element("tbody", "", ...hours.map((hour) => element("tr", "", head("row", String(hour % HOURS)), element("td", "old", minutes(times.old, hour)), element("td", "new", minutes(times.new, hour))))),
  );
}

export function leftOutGroup(texts: string[]): HTMLElement[] {
  if (texts.length === 0) return [];
  return [element("section", "stop-group", element("h3", "", "Nicht mitgezählt"), element("ul", "", ...texts.map((text) => element("li", "left-out", text))))];
}

function comparedDates({ days }: Pick<PlaceFile, "days">, dayType: DayType): string {
  return [days[dayType].old, days[dayType].new].map((iso) => iso.split("-").reverse().map(Number).join(".")).join(" und ");
}

export function datesText(file: Pick<PlaceFile, "days">, dayType: DayType): string {
  return `Zeiten vom ${comparedDates(file, dayType)}.`;
}

export function unusualText({ unusual }: Pick<PlaceFile, "unusual">, dayType: DayType): string {
  return unusual?.[dayType] ? " Der Vergleichstag ist hier kein gewöhnlicher Tag." : "";
}

function stopLink(target: number, text: string, open: StopLines["open"]): HTMLButtonElement {
  const link = element("button", "station-link", text);
  link.type = "button";
  link.addEventListener("click", () => open(target));
  return link;
}

export function besideGroup(beside: StopBeside[], municipality: string, open: StopLines["open"]): HTMLElement[] {
  if (beside.length === 0) return [];
  const signOf = ({ name, ended }: StopBeside["lines"][number]) =>
    element("span", `stop-sign${ended ? " ended" : ""}`, name, ...(ended ? [element("span", "hidden", ", keine Abfahrt mehr")] : []));
  const items = beside.map(({ stop, metres, name, lines }) =>
    element("li", "", stopLink(stop, shortName(name, municipality), open), element("span", "beside-metres", ` ${metres} m`), element("div", "beside-lines", ...lines.flatMap((line) => [signOf(line), " "]))),
  );
  return [element("section", "stop-group beside", element("h3", "", "Direkt daneben"), element("ul", "", ...items))];
}

export function linesOf({ place, stop, dayType, years, municipality, unsure, expected, leftOut, beside, nearest, onDemand, open, choose }: StopLines): Node[] {
  const rows = rowsAt(place, stop, dayType, unsure);
  const moved = movedFrom(place, stop, dayType);
  if (rows.length + moved.length === 0) return [element("p", "region-note", `Am ${comparedDates(place.file, dayType)} keine Abfahrt`), ...leftOutGroup(leftOut), ...beside];
  const hours = hoursOf(rows);
  const most = Math.max(...rows.flatMap((row) => perHour(row, hours).flatMap(({ old, new: now }) => [old, now])));
  const name = (at: number) => shortName(place.name(at), municipality);
  const titles: Record<RowGroup, string> = { changed: `Anders als ${years[0]}`, same: `Wie ${years[0]}`, gone: "Fällt weg", open: "Nicht eingestuft" };
  const goalOf = ({ goal }: LineRow) => (goal.new ?? goal.old!).named;
  const headed = ({ line, mode }: LineRow, terminus: number) => `${mode} ${line} ${terminus}`;
  const alike = Map.groupBy(rows, (row) => headed(row, goalOf(row).terminus));
  const withOnDemand = new Set([...onDemand.keys()].map((line) => rowToExplain(rows, line)));
  let opened: HTMLButtonElement | null = null;

  const movedRow = ({ line, to, metres, trips, all }: (typeof moved)[number]) => {
    const target = place.file.stops[to]![0];
    const sign = element("span", "stop-sign", line);
    return element("li", "moved", element("div", "stop-line", sign, " ", element("span", "stop-words", element("span", "stop-to", `${all ? "hält" : trips === 1 ? "1 Fahrt hält" : `${number(trips)} Fahrten halten`} jetzt ${metres} m weiter`, " ", element("i", "", target === null ? name(to) : stopLink(target, name(to), open))))));
  };

  const toggles = new Map<HTMLButtonElement, (open: boolean) => void>();
  const rowOf = (row: LineRow): HTMLElement => {
    const { line, mode, former, serves, times, every, group, formerTerminus } = row;
    const { terminus, next } = goalOf(row);
    const change = times.new.length - times.old.length;
    const way = group === "open" || change === 0 || group === "same" ? "" : change < 0 ? "falls" : "rises";
    const notes = [
      ...(terminus === stop || alike.get(headed(row, terminus))!.length > 1 ? [`über ${name(next)}`] : []),
      ...(former === null ? [] : [`bisher ${former}`]),
      ...(formerTerminus === null ? [] : [`bisher ${name(formerTerminus)}`]),
    ];
    const [now, before] = [everyText(every.new), everyText(every.old)];
    const was = times.old.length === 0 ? (group === "open" ? "" : "neu") : times.new.length > 0 && now === before ? "" : `bisher ${before}`;
    const button = element(
      "button",
      "stop-line",
      element("span", `stop-sign${serves ? "" : " ended"}`, line),
      " ",
      element(
        "span",
        "stop-words",
        element("span", "stop-to", terminus === stop ? "Rundkurs" : name(terminus), ...notes.flatMap((note) => [" ", element("i", "", note)])),
        " ",
        element("span", "stop-every", element("b", way, group === "gone" ? "keine Abfahrt mehr" : now), ...(was === "" ? [] : [" ", element("i", "", was)])),
      ),
    );
    button.type = "button";
    button.setAttribute("aria-expanded", "false");
    const item = element("li", group, button);
    const span = spanText(times.new.length > 0 ? every.new : every.old);
    const peak = largestHour(row);
    const aside = peak ? element("span", peak.new < peak.old ? "peak falls" : "peak rises", `${peak.hour % HOURS} Uhr: ${peak.old} → ${peak.new} pro Stunde`) : element("span", "", span);
    const totals = element("p", "stop-sum", element("span", "", `${number(times.old.length)} → ${number(times.new.length)} am Tag`), " ", aside);
    const together = togetherWith(row, rows);
    const details: Node[] = [strip(perHour(row, hours), most, change !== 0 && group !== "open"), totals];
    if (peak && span !== "") details.push(element("p", "stop-span", span));
    if (together) details.push(element("p", "stop-together", `${together.lines.slice(0, -1).join(", ")} und ${together.lines.at(-1)} zusammen ${number(together.old)} → ${number(together.new)} am Tag`));
    const near = hasLost(row) ? nearest.get(line) : undefined;
    if (near) details.push(element("p", "stop-together", `hält ${years[1]} ${serves ? "auch" : "noch"}: `, stopLink(near.stop, shortName(near.name, municipality), open), `, ${near.metres} m entfernt`));
    const booked = withOnDemand.has(row) ? [element("p", "stop-together", onDemandText(onDemand.get(line)!, rows.some((one) => one.line === line && one.times.new.length > 0)))] : [];
    const always = group === "changed" || group === "gone";
    if (always) item.append(...details);
    else if (span !== "") item.append(element("p", "stop-span", span));
    item.append(...booked);
    toggles.set(button, (open) => {
      button.setAttribute("aria-expanded", String(open));
      item.classList.toggle("opened", open);
      if (open) item.append(...(always ? [] : details), timetable(row, years));
      else {
        item.querySelector(".stop-times")?.remove();
        if (!always) for (const part of details) part.parentNode?.removeChild(part);
      }
    });
    button.addEventListener("click", () => {
      const before_ = opened;
      if (before_) toggles.get(before_)!(false);
      opened = before_ === button ? null : button;
      if (opened) toggles.get(button)!(true);
      choose(opened ? { line, mode } : null);
      button.scrollIntoView({ block: "nearest" });
    });
    return item;
  };

  const sections = [...Map.groupBy(rows, ({ group }) => group)].map(([group, some]) => element("section", "stop-group", element("h3", "", titles[group]), element("ul", "", ...some.map(rowOf))));
  if (moved.length > 0) sections.splice(rows.at(-1)?.group === "gone" ? -1 : sections.length, 0, element("section", "stop-group", element("h3", "", "Verlegt"), element("ul", "", ...moved.map(movedRow))));
  const sum = (side: "old" | "new") => rows.reduce((total, { times }) => total + times[side].length, 0);
  const shown = { old: sum("old") + moved.reduce((total, { trips }) => total + trips, 0), new: sum("new") };
  const differs = shown.old !== expected.old || shown.new !== expected.new;
  const foot = element(
    "p",
    "stop-foot",
    `Abfahrten pro Stunde. ${datesText(place.file, dayType)}${differs ? ` An diesen Tagen ${number(shown.old)} und ${number(shown.new)} Abfahrten.` : ""}${unusualText(place.file, dayType)}`,
  );
  return [...(rows.length > ROWS_WITHOUT_SEARCH ? [lineSearch(sections)] : []), ...sections, ...leftOutGroup(leftOut), ...beside, foot];
}

function lineSearch(sections: HTMLElement[]): HTMLElement {
  const input = element("input", "stop-search");
  input.type = "search";
  input.placeholder = "Linie oder Ziel";
  input.setAttribute("aria-label", "Linie oder Ziel");
  input.autocomplete = "off";
  input.addEventListener("input", () => {
    const wanted = input.value.trim().toLocaleLowerCase("de");
    for (const section of sections) {
      const items = [...section.querySelectorAll("li")];
      for (const item of items) {
        const sign = item.querySelector(".stop-sign")!.textContent.toLocaleLowerCase("de");
        item.hidden = wanted !== "" && !sign.startsWith(wanted) && !item.querySelector(".stop-to")!.textContent.toLocaleLowerCase("de").includes(wanted);
      }
      section.hidden = items.every((item) => item.hidden);
    }
  });
  return input;
}

export function stopTotal({ old, new: now, change }: { old: number; new: number; change: number }, years: [number, number]): HTMLElement[] {
  const total = element("p", "stop-total");
  if (change === 0) total.append(element("b", "", "Gleich viele"), " Abfahrten am Tag ");
  else total.append(element("b", change < 0 ? "falls" : "rises", `${change < 0 ? "−" : "+"}${number(Math.abs(change))}`), " Abfahrten am Tag ");
  total.append(element("span", "", `${number(old)} → `, element("strong", "", number(now))));
  const key = element("p", "stop-key", ...[["before", String(years[0])], ["now", String(years[1])], ["falls", "weniger"], ["rises", "mehr"]].map(([kind, text]) => element("span", "", element("i", kind), text!)));
  return [total, key];
}
