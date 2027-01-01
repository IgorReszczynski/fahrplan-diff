import { shownDifference, natural } from "./format.ts";
import { DAY_TYPES } from "./labels.ts";
import { departuresOn, known, openDraft } from "./metrics.ts";
import { DIFFERS_FROM, shownPair, type ListRow } from "./rows.ts";
import type { DayType, DeparturesFile, MunicipalityFile, Side, StopDepartures } from "./types.ts";

export interface StopChange {
  name: string;
  dayType: DayType;
  old: number;
  new: number;
  difference: number;
}

export function stopKey(row: StopDepartures): string {
  return row.stop_number === null ? row.name : String(row.stop_number);
}

export function stopRows(file: MunicipalityFile, departures: DeparturesFile): ListRow[] {
  const open = openDraft(file);
  return [...Map.groupBy(departures.by_stop, stopKey).values()]
    .flatMap((rows) => {
      const [first] = rows;
      if (!first || rows.every((row) => row.old.value + row.new.value === 0)) return [];
      const days = DAY_TYPES.map((dayType) => {
        const row = rows.find((one) => one.day_type === dayType);
        if (!row) throw new Error(`${first.name}: ${dayType} fehlt`);
        const shown = shownPair(row.old, row.new);
        const side = (name: Side) => (known(file, dayType, name) ? shown[name] : null);
        return { dayType, old: side("old"), new: side("new"), comparable: true, evidence: [departuresOn(file, dayType).evidence] };
      });
      const without = (side: Side) => days.every((day) => day[side] === 0);
      const state = without("new") ? "Keine Abfahrten mehr" : without("old") ? "Neu mit Abfahrten" : null;
      return [
        {
          name: first.name,
          label: `Haltestelle ${first.name}, Abfahrten pro Tag`,
          notes: first.name_old ? [`früher ${first.name_old}`] : [],
          state: open ? null : state,
          days,
          nothing: { old: "kein Angebot", new: open ? "nicht im Entwurf" : "kein Angebot" },
          stop: { old: first.name_old ?? first.name, new: first.name },
        },
      ];
    })
    .sort((a, b) => natural(a.name, b.name));
}

export function leadingStops(departures: DeparturesFile): { lead: StopChange; gain: StopChange | null } | null {
  const largest = (dayType: DayType, direction: 1 | -1): StopChange | null => {
    const changes = departures.by_stop
      .filter((row) => row.day_type === dayType)
      .map((row) => {
        const shown = shownPair(row.old, row.new);
        return { name: row.name, dayType, ...shown, difference: shownDifference(shown.old, shown.new) };
      })
      .filter(({ difference }) => difference * direction >= DIFFERS_FROM);
    return changes.sort((a, b) => Math.abs(b.difference) - Math.abs(a.difference) || natural(a.name, b.name))[0] ?? null;
  };
  for (const dayType of DAY_TYPES) {
    const lead = largest(dayType, -1);
    if (lead) return { lead, gain: largest(dayType, 1) };
  }
  for (const dayType of DAY_TYPES) {
    const lead = largest(dayType, 1);
    if (lead) return { lead, gain: null };
  }
  return null;
}
