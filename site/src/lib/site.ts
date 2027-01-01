import { loadMap } from "./load-map.ts";
import { DataError, loadSite } from "./load.ts";

export const site = loadSite(process.env["FAHRPLAN_DATA"]);
export const country = loadMap(process.env["FAHRPLAN_MAP"], site.comparisons);

const exampleNumber = process.env["FAHRPLAN_EXAMPLE"] ?? "363";
const found = site.municipalities.find((entry) => String(entry.entry.bfs_nr) === exampleNumber);
if (!found?.draft) throw new DataError(`Das Beispiel ${exampleNumber} braucht einen Entwurf und einen definitiven Fahrplan`);

export const example = { ...found, draft: found.draft };
export const AUDIT = "https://github.com/IgorReszczynski/fahrplan-diff/blob/main/docs/data-audit-results.adoc";
