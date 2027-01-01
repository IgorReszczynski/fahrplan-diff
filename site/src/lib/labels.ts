import { date } from "./format.ts";
import type { Mode } from "./map-types.ts";
import type { Canton, CoverageStatus, DayType, EventType, Line, Reason } from "./types.ts";

export const DAY_TYPES: DayType[] = ["weekday", "saturday", "sunday"];

export const DAY_NAME: Record<DayType, string> = { weekday: "Montag bis Freitag", saturday: "Samstag", sunday: "Sonntag" };
export const DAY_SHORT: Record<DayType, string> = { weekday: "Mo–Fr", saturday: "Sa", sunday: "So" };
export const ON_DAY: Record<DayType, string> = { weekday: "von Montag bis Freitag", saturday: "am Samstag", sunday: "am Sonntag" };

export const CANTON: Record<Canton, string> = {
  AG: "Aargau",
  AI: "Appenzell Innerrhoden",
  AR: "Appenzell Ausserrhoden",
  BE: "Bern",
  BL: "Basel-Landschaft",
  BS: "Basel-Stadt",
  FR: "Freiburg",
  GE: "Genf",
  GL: "Glarus",
  GR: "Graubünden",
  JU: "Jura",
  LU: "Luzern",
  NE: "Neuenburg",
  NW: "Nidwalden",
  OW: "Obwalden",
  SG: "St. Gallen",
  SH: "Schaffhausen",
  SO: "Solothurn",
  SZ: "Schwyz",
  TG: "Thurgau",
  TI: "Tessin",
  UR: "Uri",
  VD: "Waadt",
  VS: "Wallis",
  ZG: "Zug",
  ZH: "Zürich",
};

export const MODE: Record<Mode, string> = { rail: "Zug", tram: "Tram", bus: "Bus", ship: "Schiff", cable: "Seilbahn", other: "anderes" };

export const HOLIDAYS = "Feiertage sind nicht enthalten, ausser sie fallen auf einen Sonntag.";

const REASON: Record<Reason, string> = {
  source_missing: "Für ein Jahr fehlen die Daten.",
  outside_draft_coverage: "Mindestens eine Linie ist nicht im Entwurf.",
  trips_may_be_missing: "Im Entwurf können Fahrten fehlen.",
  replacement_not_in_draft: "Eine Linie, die eine alte ersetzt, fehlt im Entwurf.",
  unconfirmed: "Mindestens eine Linie ist nicht bestätigt.",
  low_match_confidence: "Eine Linie können wir nicht sicher zuordnen.",
  interval_only_in_one_feed: "Ein Fahrplan nennt Abfahrten, der andere nur einen Takt.",
  link_only_in_one_feed: "Nur ein Fahrplan nennt, dass die Fahrt ohne Umsteigen weitergeht.",
  differs_between_dates: "Der Wert ist von Tag zu Tag zu verschieden.",
};

export function reasonText(reason: Reason, draft: boolean): string {
  return reason === "outside_draft_coverage" && !draft ? "Mindestens eine Linie fehlt in den neuen Daten." : REASON[reason];
}

const COVERAGE: Record<Exclude<CoverageStatus, "complete" | "absent_unexplained">, string> = {
  unconfirmed: "im Entwurf, nicht bestätigt",
  trips_may_be_missing: "im Entwurf, Fahrten können fehlen",
  replacement_not_in_draft: "Ersatzlinie fehlt im Entwurf",
  absent_voluntary: "nicht im Entwurf, wie in früheren Jahren",
  line_match_uncertain: "Zuordnung unsicher",
};

export function coverageText(line: Line, draft: boolean): string {
  if (line.coverage === null) return draft ? "neu in den Daten, nicht bestätigt" : "neu in den Daten";
  const { status, confirmation } = line.coverage;
  if (status === "complete") return confirmation ? `bestätigt am ${date(confirmation.on)}` : "sicher zugeordnet";
  if (status === "absent_unexplained") return draft ? "nicht im Entwurf" : "nicht in den Daten";
  return COVERAGE[status];
}

export const EVENT: Record<EventType, string> = {
  trip_removed: "Fahrt fällt weg",
  trip_replaced: "Fahrt ersetzt, andere Zeit",
  trip_added: "Neue Fahrt",
  trip_shifted: "Fahrt zu anderer Zeit",
  trip_faster: "Fahrt dauert weniger lang",
  trip_slower: "Fahrt dauert länger",
  trip_dates_moved: "Fahrt an anderen Tagen",
  trip_extended: "Fahrt auf längerer Strecke",
  trip_shortened: "Fahrt auf kürzerer Strecke",
  call_removed: "Halt fällt weg",
  call_added: "Neuer Halt",
  call_use_changed: "Ein- und Aussteigen geändert",
  through_running_added: "Neu ohne Umsteigen",
  through_running_removed: "Neu mit Umsteigen",
  line_removed: "Linie fällt weg",
  line_added: "Neue Linie",
  line_renumbered: "Linie mit neuer Nummer",
  stop_closed: "Haltestelle aufgehoben",
  stop_opened: "Neue Haltestelle",
  stop_moved: "Haltestelle verschoben",
  stop_renamed: "Haltestelle mit neuem Namen",
  not_in_draft: "Nicht im Entwurf enthalten",
  nearest_trip_differs: "Nächste Fahrt im Entwurf zu anderer Zeit",
};

export const LOSSES: ReadonlySet<EventType> = new Set([
  "trip_removed",
  "trip_shortened",
  "call_removed",
  "through_running_removed",
  "line_removed",
  "stop_closed",
]);

export const NEW_IN_DRAFT: ReadonlySet<EventType> = new Set(["trip_added", "line_added"]);
