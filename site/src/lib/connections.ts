import { lineNumber, natural } from "./format.ts";
import { DAY_NAME, DAY_TYPES, ON_DAY, reasonText } from "./labels.ts";
import { isDraft, openDraft } from "./metrics.ts";
import { DIFFERS_FROM, leadDay, shownPair, splitRows, type ListRow, type RowDay } from "./rows.ts";
import type { Destination, MunicipalityFile, Side } from "./types.ts";

function dayOf(row: Destination | undefined, dayType: RowDay["dayType"]): RowDay {
  if (!row) return { dayType, old: 0, new: 0, comparable: true, evidence: [] };
  const total = (side: Side) => ({ value: row[side]?.trips ?? 0, dates_total: row[side]?.dates_total ?? 1 });
  const shown = shownPair(total("old"), total("new"));
  const side = (name: Side) => (row[name] === null ? null : shown[name]);
  return { dayType, old: side("old"), new: side("new"), comparable: row.status !== "not_comparable", evidence: [row.evidence] };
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

export function connectionRows(file: MunicipalityFile): ListRow[] {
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

export function connectionsSentence(file: MunicipalityFile): string {
  if (isDraft(file)) return "";
  const daily = (rows: Destination[], side: Side) => rows.some((row) => (dayOf(row, row.day_type)[side] ?? 0) >= DIFFERS_FROM);
  const everyDay = (status: Destination["status"], side: Side) =>
    byPlace(file).filter((rows) => rows.length === DAY_TYPES.length && rows.every((row) => row.status === status) && daily(rows, side)).length;
  const count = (places: number, word: string) =>
    places === 0 ? [] : [`${places === 1 ? "Eine Gemeinde ist" : `${places} Gemeinden sind`} ${word} ohne Umsteigen erreichbar.`];
  const [worst] = splitRows(connectionRows(file)).fewer.filter((row) => row.days.some((day) => day.new !== 0));
  const named = (row: ListRow) => {
    const day = leadDay(row);
    const left = day.new ? lineNumber(day.new) : "keine";
    const on = day.dayType === "weekday" ? "" : `${ON_DAY[day.dayType]} `;
    return `Weniger direkte Fahrten nach ${row.name}: ${on}${left} statt ${lineNumber(day.old ?? 0)}${on ? "" : " pro Tag"}.`;
  };
  return [...count(everyDay("lost", "old"), "nicht mehr"), ...count(everyDay("gained", "new"), "neu"), ...(worst ? [named(worst)] : [])].join(" ");
}
