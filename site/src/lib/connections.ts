import { lineNumber, list, natural, shownDifference } from "./format.ts";
import { DAY_NAME, DAY_TYPES, ON_DAY, reasonText } from "./labels.ts";
import { isDraft, openDraft } from "./metrics.ts";
import { DIFFERS_FROM, changeOn, leadDay, shownPair, splitRows, type ListRow, type RowDay } from "./rows.ts";
import type { DayType, Destination, MunicipalityFile, Side, Trips } from "./types.ts";

export interface PlaceChange {
  places: string[];
  dayType: DayType;
  old: number;
  new: number;
  difference: number;
}

function pairOf(row: Destination, count: (trips: Trips) => number): Record<Side, number> {
  const total = (side: Side) => ({ value: row[side] ? count(row[side]) : 0, dates_total: row[side]?.dates_total ?? 1 });
  return shownPair(total("old"), total("new"));
}

function mostlyByLinks(row: Destination): boolean {
  if (!row.old || !row.new || row.status === "not_comparable") return false;
  const change = ({ old, new: now }: Record<Side, number>) => shownDifference(old, now);
  const all = change(pairOf(row, ({ trips }) => trips));
  const withoutLinks = change(pairOf(row, ({ trips, linked_trips }) => trips - linked_trips));
  const proven = Math.abs(withoutLinks) >= DIFFERS_FROM && Math.sign(withoutLinks) === Math.sign(all) && Math.abs(withoutLinks) > Math.abs(shownDifference(withoutLinks, all));
  return Math.abs(all) >= DIFFERS_FROM && !proven;
}

function dayOf(row: Destination | undefined, dayType: DayType): RowDay {
  if (!row) return { dayType, old: 0, new: 0, comparable: true, evidence: [] };
  const shown = pairOf(row, ({ trips }) => trips);
  const side = (name: Side) => (row[name] === null ? null : shown[name]);
  return { dayType, old: side("old"), new: side("new"), comparable: row.status !== "not_comparable" && !mostlyByLinks(row), evidence: [row.evidence] };
}

function byPlace(file: MunicipalityFile): Destination[][] {
  return [...Map.groupBy(file.direct_destinations, ({ place }) => place.id).values()];
}

function reasonsOf(rows: Destination[]): string[] {
  return [...new Set(rows.flatMap(({ reason }) => (reason ? [reasonText(reason, true)] : [])))];
}

export function sharedDraftReason(file: MunicipalityFile): string | null {
  const reasons = openDraft(file) ? reasonsOf(file.direct_destinations) : [];
  return reasons.length === 1 ? (reasons[0] ?? null) : null;
}

function allRows(file: MunicipalityFile): ListRow[] {
  const open = openDraft(file);
  const shared = sharedDraftReason(file);
  return byPlace(file)
    .flatMap((rows) => {
      const name = rows[0]?.place.name ?? "";
      if (!open && rows.every(({ status }) => status === "not_comparable")) return [];
      const days = DAY_TYPES.map((dayType) => dayOf(rows.find((row) => row.day_type === dayType), dayType));
      return [{ name, label: `Direkte Fahrten pro Tag nach ${name}`, notes: open && !shared ? reasonsOf(rows) : [], state: null, days, nothing: { old: "nicht direkt", new: open ? "nicht im Entwurf" : "nicht direkt" } }];
    })
    .sort((a, b) => natural(a.name, b.name));
}

function changesByLinks(file: MunicipalityFile, row: ListRow): boolean {
  if (openDraft(file) || row.days.some((day) => Math.abs(changeOn(day) ?? 0) >= DIFFERS_FROM)) return false;
  return file.direct_destinations.some((one) => one.place.name === row.name && mostlyByLinks(one));
}

export function connectionRows(file: MunicipalityFile): ListRow[] {
  return allRows(file).filter((row) => !changesByLinks(file, row));
}

export function rowsByLinks(file: MunicipalityFile): ListRow[] {
  return allRows(file).filter((row) => changesByLinks(file, row));
}

function largest(rows: { name: string; day: RowDay }[]): PlaceChange | null {
  const changes = rows.map(({ name, day }) => ({ name, dayType: day.dayType, old: day.old ?? 0, new: day.new ?? 0, difference: changeOn(day) ?? 0 }));
  const [first] = changes.sort((a, b) => Math.abs(b.difference) - Math.abs(a.difference) || natural(a.name, b.name));
  if (!first) return null;
  const { name: _, ...change } = first;
  const same = changes.filter((one) => one.dayType === first.dayType && one.old === first.old && one.new === first.new);
  return { ...change, places: same.map(({ name }) => name) };
}

export function leadingPlaces(file: MunicipalityFile, dayType: DayType, direction: 1 | -1): PlaceChange | null {
  return largest(
    connectionRows(file).flatMap(({ name, days }) => days.filter((day) => day.dayType === dayType && (changeOn(day) ?? 0) * direction >= DIFFERS_FROM).map((day) => ({ name, day }))),
  );
}

export function placeNames(places: string[]): string {
  const [first = "", ...others] = places;
  return others.length < 2 ? list(places) : `${first} und ${others.length} weiteren Gemeinden`;
}

export function notComparable(file: MunicipalityFile): { reason: string; places: string[] }[] {
  if (openDraft(file)) return [];
  const rows = file.direct_destinations.filter(({ status }) => status === "not_comparable");
  return [...Map.groupBy(rows, ({ reason }) => reason)].map(([reason, own]) => {
    if (!reason) throw new Error(`${file.municipality.name}: kein Grund für «nicht vergleichbar»`);
    const places = [...Map.groupBy(own, ({ place }) => place.name)].sort(([a], [b]) => natural(a, b));
    return {
      reason: reasonText(reason, isDraft(file)),
      places: places.map(([name, days]) => {
        const names = DAY_TYPES.filter((day) => days.some((row) => row.day_type === day)).map((day) => DAY_NAME[day]);
        return names.length === DAY_TYPES.length ? name : `${name} (${names.join(" und ")})`;
      }),
    };
  });
}

export function connectionsSentence(file: MunicipalityFile, headline: string[] = []): string {
  if (isDraft(file)) return "";
  const daily = (rows: Destination[], side: Side) => rows.some((row) => (dayOf(row, row.day_type)[side] ?? 0) >= DIFFERS_FROM);
  const everyDay = (status: Destination["status"], side: Side) =>
    byPlace(file).filter((rows) => rows.length === DAY_TYPES.length && rows.every((row) => row.status === status) && daily(rows, side)).length;
  const count = (places: number, word: string) =>
    places === 0 ? [] : [`${places === 1 ? "Eine Gemeinde ist" : `${places} Gemeinden sind`} ${word} ohne Umsteigen erreichbar.`];
  const fewer = splitRows(connectionRows(file)).fewer.filter((row) => !headline.includes(row.name) && row.days.some((day) => day.new !== 0));
  const rareDay = (row: ListRow) => row.days.find((day) => (changeOn(day) ?? 0) <= -DIFFERS_FROM && (day.old ?? 0) >= DIFFERS_FROM && (day.new ?? 0) > 0 && (day.new ?? 0) < DIFFERS_FROM);
  const rareRows = fewer.flatMap((row) => {
    const day = rareDay(row);
    return day ? [{ name: row.name, day }] : [];
  });
  const rare = largest(rareRows);
  const worst = largest(fewer.filter((row) => !rareDay(row)).map((row) => ({ name: row.name, day: leadDay(row) })));
  const named = (words: string, { places, dayType, old, new: now }: PlaceChange) => {
    const on = dayType === "weekday" ? "" : `${ON_DAY[dayType]} `;
    return `${words} nach ${placeNames(places)}: ${on}${now === 0 ? "keine" : lineNumber(now)} statt ${lineNumber(old)}${on ? "" : " pro Tag"}.`;
  };
  const others = rareRows.length - (rare?.places.length ?? 0);
  return [
    ...count(everyDay("lost", "old"), "nicht mehr"),
    ...count(everyDay("gained", "new"), "neu"),
    ...(rare ? [named("Fast keine direkten Fahrten mehr", rare)] : []),
    ...(others > 0 ? [`Ebenso nach ${others === 1 ? "einer weiteren Gemeinde" : `${others} weiteren Gemeinden`}.`] : []),
    ...(worst ? [named("Weniger direkte Fahrten", worst)] : []),
  ].join(" ");
}
