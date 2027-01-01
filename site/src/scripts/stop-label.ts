import type { Destination } from "../lib/direct.ts";
import { number, natural } from "../lib/format.ts";
import type { CantonStop, StopColumns, StopLine } from "../lib/map-types.ts";
import { changeAt } from "../lib/marks.ts";
import type { DayType } from "../lib/types.ts";
import type { Size } from "../lib/viewport.ts";
import { element, find } from "./files.ts";
import { means } from "./place-panel.ts";

const REST = 90;
const TOUCH_STAYS = 8000;
const GAP = 12;

type Content = (Node | string)[];

interface Years {
  old: number;
  new: number;
}

function difference(change: number): HTMLElement {
  return element("b", change < 0 ? "fewer" : "more", `${change < 0 ? "−" : "+"}${number(Math.abs(change))}`);
}

function numbers(old: number, now: number, change: number | null, years: Years, unit: string): HTMLElement {
  return element(
    "p",
    "stop-numbers",
    element("span", "", `${years.old}: `, element("b", "", number(old))),
    element("span", "", `${years.new}: `, element("b", "", number(now))),
    element("span", "", unit),
    ...(change ? [difference(change)] : []),
  );
}

function named(word: string, lines: string[]): HTMLElement[] {
  return lines.length === 0 ? [] : [element("p", "", `${word} ${lines.join(", ")}`)];
}

function running(lines: string[]): HTMLElement[] {
  return named(lines.length === 1 ? "Linie" : "Linien", lines);
}

export function destinationLabel(name: string, { kind, old, new: now, lines }: Destination, years: Years): Content {
  return [element("p", "stop-name", name), numbers(old, now, kind === "open" ? null : now - old, years, now === 1 ? "direkte Fahrt" : "direkte Fahrten"), ...running(lines)];
}

export function stopLabel({ i, name, year, lines }: CantonStop, stops: StopColumns, dayType: DayType, years: Years): Content {
  const total = (same: StopLine[], side: "old" | "new") => same.reduce((sum, line) => sum + line[side][dayType], 0);
  const groups = [...Map.groupBy(lines, (line) => line.name)].map(([line, same]) => {
    const former = same.find((one) => one.name_old !== undefined)?.name_old;
    return { line: former ? `${line} (bisher ${former})` : line, old: total(same, "old"), now: total(same, "new"), unclear: same.some((one) => one.uncertain || one.incomplete) };
  });
  const only = (wanted: (group: (typeof groups)[number]) => boolean) =>
    groups
      .filter((group) => group.old + group.now > 0 && wanted(group))
      .map(({ line }) => line)
      .sort(natural);
  const oneSided = ({ old, now }: (typeof groups)[number]) => old === 0 || now === 0;
  const moved = stops.moved[dayType][i]!;
  const mean = year?.[dayType];
  return [
    element("p", "stop-name", name),
    numbers(stops.old[dayType][i]!, stops.new[dayType][i]!, stops.incomplete[i] === 1 ? null : changeAt(stops, dayType, i), years, "Abfahrten"),
    ...running(only((group) => !oneSided(group))),
    ...named("weg", only((group) => group.now === 0 && !group.unclear)),
    ...named("neu", only((group) => group.old === 0 && !group.unclear)),
    ...named("unklar", only((group) => oneSided(group) && group.unclear)),
    ...(stops.incomplete[i] === 1 ? [element("p", "", "In der Datei fehlen Fahrten.")] : []),
    ...(moved === 0 ? [] : [element("p", "", moved > 0 ? `${number(moved)} davon bisher an einer Haltestelle daneben` : `${number(-moved)} neu an einer Haltestelle daneben`)]),
    ...(mean ? [element("p", "", means(mean))] : []),
  ];
}

export class StopLabel {
  readonly #box = find(".stop-label", HTMLElement);
  #key: string | null = null;
  #timer = 0;
  #pinned = false;
  #at: readonly [number, number] = [0, 0];

  get open(): boolean {
    return !this.#box.hidden;
  }

  get pinned(): boolean {
    return this.#pinned;
  }

  close(): void {
    clearTimeout(this.#timer);
    this.#pinned = false;
    this.#key = null;
    this.#box.hidden = true;
  }

  show(key: string, at: readonly [number, number], size: Size, content: Content | (() => Promise<Content>), pointer: "mouse" | "touch", pinned: boolean): void {
    if (key === this.#key && pinned === this.#pinned) return;
    this.close();
    this.#key = key;
    this.#pinned = pinned;
    this.#at = at;
    const open = (parts: Content) => {
      if (this.#key !== key) return;
      this.#box.replaceChildren(...parts);
      this.#box.hidden = false;
      this.move(this.#at, size);
      if (pointer === "touch") this.#timer = window.setTimeout(() => this.close(), TOUCH_STAYS);
    };
    if (typeof content !== "function") {
      open(content);
      return;
    }
    this.#timer = window.setTimeout(
      () =>
        void content().then(open, (error: unknown) => {
          open([element("p", "", "Die Haltestelle ist nicht geladen.")]);
          throw error;
        }),
      pinned ? 0 : REST,
    );
  }

  move(at: readonly [number, number], size: Size): void {
    this.#at = at;
    const [x, y] = at;
    const box = this.#box;
    const { width, height } = box.getBoundingClientRect();
    const left = x + GAP + width > size.width ? x - GAP - width : x + GAP;
    const top = y - GAP - height < 0 ? y + GAP : y - GAP - height;
    box.style.left = `${Math.max(GAP / 2, Math.min(size.width - width - GAP / 2, left))}px`;
    box.style.top = `${Math.max(GAP / 2, Math.min(size.height - height - GAP / 2, top))}px`;
  }
}
