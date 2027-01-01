import { number } from "../lib/format.ts";
import type { CantonStop, StopColumns } from "../lib/map-types.ts";
import { leftOutTexts } from "../lib/left-out.ts";
import { changeAt, leftOutAt } from "../lib/marks.ts";
import { isDated, periodText } from "../lib/period.ts";
import type { DayType } from "../lib/types.ts";
import { element, find } from "./files.ts";
import { means } from "./place-panel.ts";

interface Years {
  old: number;
  new: number;
}

export class StopList {
  readonly root = find(".own-stops", HTMLElement);
  readonly #heading = find(".own-stops h2", HTMLElement);
  readonly #content = find(".own-stops-list", HTMLElement);
  readonly #years: Years;

  readonly #choose: (stop: number) => void;

  constructor(years: Years, choose: (stop: number) => void) {
    this.#choose = choose;
    this.#years = years;
  }

  get isOpen(): boolean {
    return !this.root.hidden;
  }

  close(): void {
    this.root.hidden = true;
    this.#content.replaceChildren();
  }

  open(name: string, content = ""): void {
    this.root.hidden = false;
    this.#heading.textContent = `Haltestellen in ${name}`;
    this.#content.replaceChildren(...(content === "" ? [] : [element("p", "", content)]));
  }

  show(own: CantonStop[], stops: StopColumns, dayType: DayType): void {
    const kind = ({ i, year }: CantonStop) => {
      if (stops.incomplete[i] === 1 || year?.[dayType]) return "open";
      const left = leftOutAt(stops, dayType, i);
      if (left) return left;
      const change = changeAt(stops, dayType, i);
      return change === 0 ? "same" : change < 0 ? "fewer" : "more";
    };
    const size = ({ i }: CantonStop) => Math.abs(changeAt(stops, dayType, i));
    const groups = Map.groupBy([...own].sort((a, b) => size(b) - size(a) || a.name.localeCompare(b.name, "de")), kind);
    const titles = { fewer: "Weniger Abfahrten", more: "Mehr Abfahrten", same: "Gleich viele Abfahrten", open: "Nicht eingestuft", not_compared: "Nicht verglichen", on_demand: "Nur auf Bestellung, nicht mitgezählt" } as const;
    this.#content.replaceChildren(
      ...(["fewer", "more", "same", "open", "not_compared", "on_demand"] as const).flatMap((name) => {
        const rows = groups.get(name) ?? [];
        if (rows.length === 0) return [];
        const title = `${titles[name]}: ${rows.length} ${rows.length === 1 ? "Haltestelle" : "Haltestellen"}`;
        const list = element("ul", "row-list", ...rows.map((stop) => this.#row(stop, stops, dayType)));
        const closed = name !== "fewer" && name !== "more";
        const content = name === "not_compared" || name === "on_demand" ? [list] : [this.#yearsRow(), list];
        return [element("section", "kind", ...(closed ? [element("details", "rest", element("summary", "", title), ...content)] : [element("h3", "", title), ...content]))];
      }),
    );
  }

  #yearsRow(): HTMLElement {
    const years = element("div", "pair row-years", element("p", "half old", String(this.#years.old)), element("p", "half new", String(this.#years.new)));
    years.setAttribute("aria-hidden", "true");
    return years;
  }

  #row(stop: CantonStop, stops: StopColumns, dayType: DayType): HTMLElement {
    const { i, name, year, period } = stop;
    const dated = period?.[dayType];
    const counts = leftOutAt(stops, dayType, i) === null;
    const half = (side: "old" | "new") =>
      element("p", `half ${side}`, element("span", "hidden", `${this.#years[side]}: `), element("span", "row-value", number(stops[side][dayType][i]!)));
    const mean = year?.[dayType];
    const notes = [...(isDated(dated) ? [periodText(dated, stops.old[dayType][i]!)] : []), ...(mean ? [means(mean)] : []), ...(stops.incomplete[i] === 1 ? ["In der Datei fehlen Fahrten."] : []), ...leftOutTexts(stop, [this.#years.old, this.#years.new])];
    const button = element("button", "station-link", name);
    button.type = "button";
    button.addEventListener("click", () => this.#choose(i));
    return element(
      "li",
      "",
      element("div", "row-name", element("p", "name", button), ...notes.map((note) => element("p", "small", note))),
      ...(counts ? [element("div", "row-days", element("div", "pair", half("old"), half("new")))] : []),
    );
  }
}
