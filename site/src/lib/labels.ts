import type { Mode } from "./map-types.ts";
import type { Canton, DayType } from "./types.ts";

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
