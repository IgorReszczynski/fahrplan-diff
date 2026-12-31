import type { Scale } from "./drawing.ts";
import type { MunicipalityFile } from "./types.ts";

export function caption(file: MunicipalityFile, scale: Scale): string {
  const counted = `Gezählt wird jede Abfahrt an jeder Haltestelle in ${file.municipality.name}. Ein Bus, der hier an drei Haltestellen hält, zählt dreimal.`;
  const years = `Links ${file.timetables.old.timetable_year}, rechts ${file.timetables.new.timetable_year}.`;
  if (scale.form === "marks") {
    return `${years} Jeder Strich ist eine Abfahrt. Kürzere Striche fahren nicht an allen Tagen. Je breiter, desto mehr Abfahrten um diese Zeit. ${counted}`;
  }
  if (scale.form === "field") {
    return `${years} Je breiter die Fläche, desto mehr Abfahrten pro Tag. Oben ist die erste Abfahrt, unten die letzte. Wie sich die Abfahrten über den Tag verteilen, zeigt die Fläche nicht. ${counted}`;
  }
  return `${years} Je breiter die Fläche, desto mehr Abfahrten pro Tag. ${counted}`;
}
