import { NO_FILTERS, type Filters } from "../lib/address.ts";
import type { Direct, Place } from "../lib/direct.ts";
import { date, number } from "../lib/format.ts";
import { CANTON, DAY_TYPES, MODE, ON_DAY } from "../lib/labels.ts";
import { lengthStep } from "../lib/longest.ts";
import type { CantonStop, MapMunicipality, Mode } from "../lib/map-types.ts";
import { listed, summary, type Group, type Row } from "../lib/place-list.ts";
import type { Canton, DayType } from "../lib/types.ts";
import { element, find } from "./files.ts";

const ROWS_SHOWN = 5;
const MOST_BOLD_STOPS = 6;
const CLOSED_GROUPS: ReadonlySet<Group> = new Set(["moved", "open", "same"]);
const TITLE: Record<Group, string> = {
  gone: "Nicht mehr direkt erreichbar",
  fewer: "Weniger direkte Fahrten",
  new: "Neu direkt erreichbar",
  more: "Mehr direkte Fahrten",
  moved: "Haltestelle verlegt",
  open: "Nicht vergleichbar",
  same: "Gleich viele direkte Fahrten",
};
const OPEN_REASON = "Ein Fahrplan nennt, dass eine Fahrt ohne Umsteigen weitergeht, der andere nicht. Ob sich wirklich etwas ändert, wissen wir nicht.";
const OTHER_DATES = "An anderen Tagen direkt erreichbar. Am gezeigten Tag fehlt die Verbindung in einem der beiden Jahre.";
const UNEVEN = "Diese Haltestellen fahren nicht an allen Tagen gleich, darum sind sie nicht eingestuft.";
const WEEKDAY: Record<DayType, (iso: string) => string> = {
  weekday: (iso) => `${["Sonntag", "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag"][new Date(`${iso}T12:00:00Z`).getUTCDay()]}, ${date(iso)}`,
  saturday: (iso) => `Samstag, ${date(iso)}`,
  sunday: (iso) => `Sonntag, ${date(iso)}`,
};

interface Years {
  old: number;
  new: number;
}

interface Events {
  filter: (filters: Filters) => void;
  say: (text: string) => void;
  station: (stop: number) => void;
  more: () => void;
}

export class PlacePanel {
  readonly root = find(".direct", HTMLElement);
  readonly heading = find("#ort", HTMLElement);
  readonly #sentence = find(".place-sentence", HTMLElement);
  readonly #list = find(".place-list", HTMLElement);
  readonly #uneven = find(".place-uneven", HTMLElement);
  #unevenOf = "";
  readonly #days = find(".place-days", HTMLElement);
  readonly #moreButton = find("[data-more]", HTMLButtonElement);
  readonly #reset = find("[data-reset]", HTMLButtonElement);
  readonly #form = find(".filters", HTMLFormElement);
  readonly #fields = find(".place-filters", HTMLElement);
  readonly #announcement = find(".place-announcement", HTMLElement);
  readonly #cantons = find(".cantons", HTMLElement);
  readonly #say: (text: string) => void;
  readonly #station: (stop: number) => void;
  #nameOf: (stop: number) => string = String;
  #isAbroad: (stop: number) => boolean = () => true;
  readonly #years: Years;
  #filters: Filters = NO_FILTERS;

  constructor(years: Years, { filter, say, station, more }: Events) {
    this.#station = station;
    this.#years = years;
    this.#say = say;
    this.#form.addEventListener("submit", (event) => event.preventDefault());
    this.#form.addEventListener("change", () => filter(this.#read()));
    this.#reset.addEventListener("click", () => {
      filter({ ...NO_FILTERS, dayType: this.#filters.dayType });
      find("input[name=zeigen]", HTMLInputElement, this.#form).focus();
    });
    this.#moreButton.addEventListener("click", more);
  }

  #radio(name: string): string {
    return find(`input[name="${name}"]:checked`, HTMLInputElement, this.#form).value;
  }

  #check(name: string, value: string): void {
    find(`input[name="${name}"][value="${value}"]`, HTMLInputElement, this.#form).checked = true;
  }

  #select(name: string): HTMLSelectElement {
    return find(`select[name="${name}"]`, HTMLSelectElement, this.#form);
  }

  #read(): Filters {
    const value = (name: string) => this.#select(name).value || null;
    const show = this.#radio("zeigen");
    return {
      dayType: DAY_TYPES.find((one) => one === this.#radio("tag")) ?? this.#filters.dayType,
      from: Number(this.#select("von").value),
      to: Number(this.#select("bis").value),
      stop: null,
      mode: value("mit"),
      line: value("linie"),
      show: show === "gone" || show === "new" ? show : "all",
    };
  }

  #offer(name: string, every: string, values: string[], chosen: string | null, text: (value: string) => string = String): void {
    const select = this.#select(name);
    select.replaceChildren(
      ...["", ...values].map((value) => {
        const option = element("option", "", value === "" ? every : text(value));
        option.value = value;
        return option;
      }),
    );
    select.value = chosen ?? "";
    select.hidden = values.length < 2 && chosen === null;
  }

  fill(filters: Filters): void {
    this.#filters = filters;
    this.#check("tag", filters.dayType);
    this.#check("zeigen", filters.show);
    this.#select("von").value = String(filters.from);
    this.#select("bis").value = String(filters.to);
    this.#select("von").classList.toggle("set", filters.from !== NO_FILTERS.from);
    this.#select("bis").classList.toggle("set", filters.to !== NO_FILTERS.to);
    this.#select("mit").classList.toggle("set", filters.mode !== null);
    this.#select("linie").classList.toggle("set", filters.line !== null);
    this.#moreButton.classList.toggle("set", filters.from !== NO_FILTERS.from || filters.to !== NO_FILTERS.to || filters.mode !== null || filters.line !== null);
  }

  open(own: MapMunicipality | undefined, direct: boolean, canton: Canton | null, filters: Filters): void {
    this.root.hidden = !own || !direct;
    this.#cantons.hidden = own !== undefined;
    for (const part of this.#cantons.querySelectorAll<HTMLDetailsElement>("[data-canton]")) {
      part.hidden = canton !== null && part.dataset["canton"] !== canton;
      if (canton !== null && !part.hidden) part.open = true;
    }
    this.#fields.hidden = true;
    this.heading.textContent = own ? `Direkt ab ${own.name}` : "";
    this.#sentence.textContent = "";
    this.#announcement.textContent = own?.name ?? (canton ? `Kanton ${CANTON[canton]}` : "");
    this.#list.replaceChildren();
    this.#days.textContent = "";
    this.#uneven.replaceChildren();
    this.#unevenOf = "";
    this.fill(filters);
  }

  #tell(text: string): void {
    this.#sentence.textContent = text;
    this.#say(text);
  }

  failed(): void {
    this.#tell("Die Verbindungen sind nicht geladen. Prüfen Sie Ihre Verbindung und laden Sie die Seite neu.");
  }

  show(place: Place, direct: Direct, filters: Filters, municipalityOf: (bfs: number) => string): void {
    const { modes, lines } = place.choices(filters.dayType);
    this.#nameOf = (stop) => place.name(stop);
    this.#isAbroad = (stop) => place.file.stops[stop]![0] === null;
    this.#fields.hidden = false;
    this.#offer("mit", "Alle Verkehrsmittel", modes, filters.mode, (mode) => MODE[mode as Mode]);
    this.#offer("linie", "Alle Linien", lines, filters.line, (line) => `Linie ${line}`);
    this.fill(filters);
    const filtered = (["mode", "line", "show", "from", "to"] as const).some((name) => filters[name] !== NO_FILTERS[name]);
    this.#reset.hidden = !filtered;

    if (direct.destinations.length > 0) {
      const text = sentence(direct, this.#years, filters);
      this.#sentence.textContent = text;
      this.#announcement.textContent = `${this.heading.textContent}. ${text}`;
    } else {
      this.#announcement.textContent = "";
      this.#tell(
        filtered
          ? "Mit diesen Filtern gibt es keine direkte Verbindung."
          : `${ON_DAY[filters.dayType].replace(/^./, (letter) => letter.toUpperCase())} gibt es hier keine direkte Verbindung.`,
      );
    }
    this.#list.replaceChildren(...listed(place, direct, municipalityOf).map(({ group, stops: count, rows }) => this.#group(group, count, rows)));
    const days = place.file.days[filters.dayType];
    this.#days.textContent = `Gezeigt sind ${WEEKDAY[filters.dayType](days.old)}, und ${WEEKDAY[filters.dayType](days.new)}.${place.file.unusual?.[filters.dayType] ? " Der Vergleichstag ist hier kein gewöhnlicher Tag." : ""}`;
  }

  showUneven({ bfs_nr, uneven }: MapMunicipality, dayType: DayType, load: () => Promise<CantonStop[]>): void {
    const key = `${bfs_nr} ${dayType}`;
    if (key === this.#unevenOf) return;
    this.#unevenOf = key;
    this.#uneven.replaceChildren();
    const count = uneven[dayType];
    if (count === 0) return;
    const content = element("div", "");
    content.setAttribute("role", "status");
    const details = element("details", "rest", element("summary", "", `Nicht eingestuft: ${count} ${count === 1 ? "Haltestelle" : "Haltestellen"} der Gemeinde`), element("p", "small", UNEVEN), content);
    details.addEventListener("toggle", () => {
      if (!details.open || content.childElementCount > 0) return;
      content.textContent = "Die Haltestellen werden geladen.";
      load().then(
        (stops) => content.replaceChildren(element("ul", "uneven-list", ...stops.map(({ name, year }) => element("li", "", element("p", "name", name), element("p", "small", means(year![dayType]!)))))),
        (error: unknown) => {
          content.textContent = "Die Haltestellen sind nicht geladen. Prüfen Sie Ihre Verbindung, schliessen Sie den Abschnitt und öffnen Sie ihn noch einmal.";
          throw error;
        },
      );
    });
    this.#uneven.append(details);
  }

  #group(group: Group, count: number, rows: Row[]): HTMLElement {
    const title = `${TITLE[group]}: ${count} ${count === 1 ? "Haltestelle" : "Haltestellen"}`;
    const list = (some: Row[]) => element("ul", "row-list", ...some.map((row) => this.#row(row)));
    const section = element("section", `kind ${group}`);
    if (CLOSED_GROUPS.has(group)) {
      const parts = group === "open" ? [[OPEN_REASON, rows.filter((row) => !row.otherDates)], [OTHER_DATES, rows.filter((row) => row.otherDates)]] as const : [["", rows]] as const;
      const shown = parts.filter(([, some]) => some.length > 0).flatMap(([reason, some]) => [...(reason ? [element("p", "small", reason)] : []), this.#yearsRow(), list(some)]);
      section.append(element("details", "rest", element("summary", "", title), ...shown));
      return section;
    }
    section.append(element("h3", "", title), this.#yearsRow(), list(rows.slice(0, ROWS_SHOWN)));
    const rest = rows.length - ROWS_SHOWN;
    if (rest > 0) section.append(element("details", "rest", element("summary", "", rest === 1 ? "Eine weitere Zeile" : `${rest} weitere Zeilen`), list(rows.slice(ROWS_SHOWN))));
    return section;
  }

  #yearsRow(): HTMLElement {
    const years = element("div", "pair row-years", element("p", "half old", String(this.#years.old)), element("p", "half new", String(this.#years.new)));
    years.setAttribute("aria-hidden", "true");
    return years;
  }

  #opener(stop: number, text: string): HTMLElement | string {
    if (this.#isAbroad(stop)) return text;
    const button = element("button", "station-link", text);
    button.type = "button";
    button.addEventListener("click", () => this.#station(stop));
    return button;
  }

  #row({ title, municipality, lines, old, new: now, notes, stops }: Row): HTMLElement {
    const half = (side: "old" | "new", [least, most]: [number, number]) => {
      const value = most === 0 ? "nicht direkt" : least === most ? number(most) : `${number(least)} bis ${number(most)}`;
      return element("p", `half ${side}`, element("span", "hidden", `${this.#years[side]}: `), element("span", `row-value${most === 0 ? " word" : least === most ? "" : " range"}`, value));
    };
    const small = [municipality !== null && !title.startsWith(municipality) ? `Gemeinde ${municipality}` : "", `${lines.length === 1 ? "Linie" : "Linien"} ${lines.join(", ")}`].filter(Boolean);
    return element(
      "li",
      "",
      element("div", "row-name", element("p", stops.length > MOST_BOLD_STOPS ? "name many" : `name ${lengthStep(title)}`, ...(stops.length === 1 ? [this.#opener(stops[0]!, title)] : [title])), element("p", "small", small.join(". ")), ...notes.map((note) => element("p", "small", note)), ...(stops.length > 1 ? [element("p", "small", ...stops.flatMap((stop, position) => [position === 0 ? "Wege: " : ", ", this.#opener(stop, this.#nameOf(stop))]))] : [])),
      element("div", "row-days", element("div", "pair", half("old", old), half("new", now))),
    );
  }
}

export function means([old, now]: [number, number]): string {
  const [before, after] = [number(old), number(now)];
  return before === after ? `Im Jahresmittel in beiden Jahren ${after} Abfahrten pro Tag.` : `Im Jahresmittel ${after} statt ${before} Abfahrten pro Tag.`;
}

function sentence(direct: Direct, years: Years, { show }: Filters): string {
  const count = direct.destinations.length;
  const stops = count === 1 ? "Eine Haltestelle ist" : `${count} Haltestellen sind`;
  if (show === "gone") return `${stops} nicht mehr direkt erreichbar.`;
  return show === "new" ? `${stops} neu direkt erreichbar.` : summary(direct, years);
}
