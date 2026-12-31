import { countDifference, date, list, number, shownDifference, shownPerDay } from "./format.ts";
import { DAY_NAME, DAY_TYPES, ON_DAY, reasonText } from "./labels.ts";
import type { DayType, Metric, MunicipalityFile } from "./types.ts";

export const ALMOST_EQUAL_BELOW = 1;

export type Direction = "fewer" | "more" | "mixed" | "almost_equal";

export interface Statement {
  headline: string;
  sentence: string | null;
}

interface Day {
  dayType: DayType;
  metric: Metric;
  old: number;
  new: number;
}

export function isDraft(file: MunicipalityFile): boolean {
  return file.timetables.new.kind === "draft";
}

export function departuresOf(file: MunicipalityFile): Metric[] {
  return DAY_TYPES.map((dayType) => {
    const metric = file.metrics.find((row) => row.metric === "stop_departures" && row.day_type === dayType);
    if (!metric) throw new Error(`${file.municipality.name}, ${file.timetables.comparison_id}: stop_departures fehlt für ${dayType}`);
    return metric;
  });
}

export function hasNamedEvent(file: MunicipalityFile): boolean {
  return file.changes.some(({ type }) => type !== "not_in_draft" && type !== "nearest_trip_differs");
}

function knownDays(file: MunicipalityFile): Day[] | null {
  if (file.headline === "no_stop") return null;
  const metrics = departuresOf(file);
  if (metrics.some((metric) => metric.old.state === "unknown" || metric.new.state === "unknown")) return null;
  return metrics.map((metric) => {
    const shown = shownPerDay(metric.old, metric.new);
    return { dayType: metric.day_type, metric, old: shown.old ?? 0, new: shown.new ?? 0 };
  });
}

function step(day: Day): -1 | 0 | 1 {
  const served = { old: day.metric.old.state === "value", new: day.metric.new.state === "value" };
  if (served.old !== served.new) return served.new ? 1 : -1;
  const difference = shownDifference(day.old, day.new);
  return Math.abs(difference) < ALMOST_EQUAL_BELOW ? 0 : difference > 0 ? 1 : -1;
}

function directionOf(days: Day[]): Direction {
  const steps = new Set(days.map(step));
  if (steps.has(1) && steps.has(-1)) return "mixed";
  return steps.has(1) ? "more" : steps.has(-1) ? "fewer" : "almost_equal";
}

export function direction(file: MunicipalityFile): Direction | null {
  const days = knownDays(file);
  if (!days) return null;
  if (!isDraft(file) && days.some((day) => !day.metric.comparable)) return null;
  return directionOf(days);
}

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function firstReason(file: MunicipalityFile, metrics: Metric[]): string {
  const reason = metrics.find((metric) => metric.reason)?.reason;
  if (!reason) throw new Error(`${file.municipality.name}, ${file.timetables.comparison_id}: kein Grund für «nicht vergleichbar»`);
  return reasonText(reason, isDraft(file));
}

function serviceChange(day: Day, year: number): string | null {
  const served = { old: day.metric.old.state === "value", new: day.metric.new.state === "value" };
  if (served.old === served.new) return null;
  return `${capital(ON_DAY[day.dayType])} ${served.old ? `fährt ${year} nichts mehr` : "gibt es neu Abfahrten"}`;
}

function verb(amount: number): string {
  return amount === 1 ? "ist es" : "sind es";
}

function firstChange(day: Day, year: number): { headline: string; sentences: string[] } {
  const service = serviceChange(day, year);
  const difference = shownDifference(day.old, day.new);
  if (service && difference === 0) return { headline: service, sentences: [] };
  const amount = Math.abs(difference);
  const words = [capital(ON_DAY[day.dayType]), `${number(amount)}\u00a0${amount === 1 ? "Abfahrt" : "Abfahrten"}`, difference > 0 ? "mehr" : "weniger"];
  if (day.dayType === "weekday") words.push("pro Tag");
  return { headline: words.join(" "), sentences: [service ? `${service}.` : `Im Schnitt ${verb(day.new)} ${number(day.new)} statt ${number(day.old)}.`] };
}

function result(day: Day): string {
  if (step(day) !== 0) return countDifference(day.old, day.new);
  return day.old === day.new ? "gleich viele" : "fast gleich viele";
}

function verbOf(day: Day): string {
  return verb(Math.abs(shownDifference(day.old, day.new)));
}

function otherDays(days: Day[], year: number): string[] {
  const service = days.flatMap((day) => serviceChange(day, year) ?? []).map((sentence) => `${sentence}.`);
  const [first, second] = days.filter((day) => day.metric.old.state === "value" && day.metric.new.state === "value");
  if (!first) return service;
  const one = ON_DAY[first.dayType];
  if (!second) return [`${capital(one)} ${verbOf(first)} ${result(first)}.`, ...service];
  if (step(first) === 0 && result(first) === result(second)) {
    const two = first.dayType === "saturday" ? DAY_NAME[second.dayType] : ON_DAY[second.dayType];
    return [`${capital(one)} und ${two} sind es ${result(first)}.`];
  }
  const again = verbOf(first) === verbOf(second) ? "" : `${verbOf(second)} `;
  return [`${capital(one)} ${verbOf(first)} ${result(first)}, ${ON_DAY[second.dayType]} ${again}${result(second)}.`];
}

function openLines(file: MunicipalityFile): string {
  return list(file.lines.filter((line) => line.coverage?.status !== "complete").map((line) => line.name));
}

function lastConfirmation(file: MunicipalityFile): string {
  const days = file.lines.flatMap((line) => line.coverage?.confirmation?.on ?? []).sort();
  const last = days.at(-1);
  if (!last) throw new Error(`${file.municipality.name}: bestätigter Entwurf ohne Datum der Bestätigung`);
  return date(last);
}

export function mainStatement(file: MunicipalityFile): Statement {
  const old = file.timetables.old.timetable_year;
  const now = file.timetables.new.timetable_year;
  const draft = isDraft(file);

  if (file.headline === "no_stop") {
    return {
      headline: `Keine Haltestelle in ${file.municipality.name}`,
      sentence: "In dieser Gemeinde liegt keine Haltestelle. Haltestellen in Nachbargemeinden zählen wir hier nicht.",
    };
  }
  if (file.headline === "unchanged") {
    const lines = file.lines.length === 1 ? "Die einzige Linie ist verglichen." : `Alle ${file.lines.length} Linien sind verglichen.`;
    return { headline: "Keine Änderung gefunden", sentence: `${lines} Alle Werte auf dieser Seite sind gleich wie ${old}.` };
  }
  if (file.headline === "unchanged_where_comparable") {
    return {
      headline: "Keine Änderung auf den vergleichbaren Linien",
      sentence: `Nicht vergleichen können wir: ${openLines(file)}.`,
    };
  }

  const metrics = departuresOf(file);
  const days = knownDays(file);
  const towards = days && directionOf(days);

  if (draft && towards && metrics.some((metric) => metric.confirmation === "not_confirmed")) {
    if (towards === "fewer") {
      return {
        headline: "Der Entwurf zeigt weniger Abfahrten, nicht bestätigt",
        sentence: "Im Entwurf können Linien oder Fahrten fehlen. Ob das Angebot wirklich kleiner wird, ist offen.",
      };
    }
    if (towards === "more") {
      return {
        headline: "Der Entwurf zeigt mehr Abfahrten, nicht bestätigt",
        sentence: "Ob diese Abfahrten wirklich kommen, ist offen. Der Entwurf kann noch ändern.",
      };
    }
    return {
      headline:
        towards === "mixed"
          ? "Der Entwurf zeigt je nach Tag mehr oder weniger Abfahrten, nicht bestätigt"
          : "Der Entwurf zeigt fast gleich viele Abfahrten, nicht bestätigt",
      sentence: "Im Entwurf können Linien oder Fahrten fehlen.",
    };
  }

  const comparable = metrics.every((metric) => metric.comparable);
  if (draft && comparable && (towards === "fewer" || towards === "more")) {
    return {
      headline: `${towards === "fewer" ? "Weniger" : "Mehr"} Abfahrten im Entwurf, bestätigt`,
      sentence: `Für alle bisherigen Linien liegt eine Bestätigung vor, die letzte vom ${lastConfirmation(file)}. Der Entwurf kann noch ändern.`,
    };
  }
  if (file.headline === "not_comparable") {
    return {
      headline: draft ? "Mit diesem Entwurf nicht vergleichbar" : "Diese zwei Fahrpläne sind nicht vergleichbar",
      sentence: `${firstReason(file, [...metrics, ...file.metrics])} Die Werte für ${old} stehen unten.`,
    };
  }
  if (!comparable || !days) {
    return { headline: "Änderungen gefunden, Gesamtzahl nicht vergleichbar", sentence: firstReason(file, metrics) };
  }

  const served = days.find((day) => day.metric.old.state === "value");
  if (served && days.every((day) => day.metric.new.state === "no_service")) {
    return {
      headline: `Keine Abfahrten mehr im Fahrplan ${now}`,
      sentence: `${old} waren es ${ON_DAY[served.dayType]} im Schnitt ${number(served.old)} pro Tag.`,
    };
  }
  const first = days.find((day) => step(day) !== 0);
  if (first) {
    const { headline, sentences } = firstChange(first, now);
    const others = otherDays(days.filter((day) => day !== first), now);
    return { headline, sentence: [...sentences, ...others].join(" ") || null };
  }
  const rest =
    hasNamedEvent(file) || file.unexplained
      ? "Was sich ändert, steht weiter unten."
      : "Er kann daher kommen, dass die zwei Jahre nicht gleich viele Montage oder Freitage haben.";
  return {
    headline: `Fast gleich viele Abfahrten wie ${old}`,
    sentence: `Der Unterschied ist an jedem Tag kleiner als eine Abfahrt. ${rest}`,
  };
}

export function lookBack(draft: MunicipalityFile, final: MunicipalityFile): Statement {
  const before = direction(draft);
  const after = direction(final);
  const old = final.timetables.old.timetable_year;
  const less = `Der Entwurf vom ${date(draft.timetables.new.published_on)} zeigte weniger Abfahrten als ${old}.`;
  const why = "Warum, sagen die Daten nicht.";

  if (before === "fewer" && after === "almost_equal") {
    return { headline: "Dieser Rückgang kam nicht", sentence: `${less} Der definitive Fahrplan hat fast gleich viele. ${why}` };
  }
  if (before === "fewer" && after === "more") {
    return { headline: "Dieser Rückgang kam nicht", sentence: `${less} Der definitive Fahrplan hat nicht weniger. ${why}` };
  }
  if ((before === "fewer" || before === "more") && before === after) {
    return {
      headline: `Auch der definitive Fahrplan hat ${before === "fewer" ? "weniger" : "mehr"} Abfahrten`,
      sentence: "Die Zahlen können sich trotzdem unterscheiden.",
    };
  }
  if (before === "more" && after === "almost_equal") {
    return {
      headline: "Die zusätzlichen Abfahrten kamen nicht",
      sentence: `Der definitive Fahrplan hat fast gleich viele Abfahrten wie ${old}. ${why}`,
    };
  }
  if (before === "more" && after === "fewer") {
    return {
      headline: "Die zusätzlichen Abfahrten kamen nicht",
      sentence: `Der definitive Fahrplan hat nicht mehr Abfahrten als ${old}. ${why}`,
    };
  }
  return { headline: "Was der Entwurf zeigte", sentence: null };
}
