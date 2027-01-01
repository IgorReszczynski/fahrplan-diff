import { loadMap } from "./load-map.ts";
import { DataError, loadSite } from "./load.ts";

export const site = loadSite(process.env["FAHRPLAN_DATA"]);
export const country = loadMap(process.env["FAHRPLAN_MAP"], site.comparisons);

function publicAddress(): URL | null {
  const text = process.env["FAHRPLAN_ADDRESS"];
  if (!text) {
    if (process.env["FAHRPLAN_PUBLIC"] === "1") throw new DataError("FAHRPLAN_ADDRESS fehlt. Der öffentliche Build braucht die Adresse der Website, zum Beispiel https://fahrplan.example");
    return null;
  }
  const address = URL.parse(text);
  if (address?.protocol !== "https:" || address.href !== `${address.origin}/`) throw new DataError(`FAHRPLAN_ADDRESS ist keine Adresse wie https://fahrplan.example: ${text}`);
  return address;
}

export const address = publicAddress();

const exampleNumber = process.env["FAHRPLAN_EXAMPLE"] ?? "363";
const found = site.municipalities.find((entry) => String(entry.entry.bfs_nr) === exampleNumber);
if (!found?.draft) throw new DataError(`Das Beispiel ${exampleNumber} braucht einen Entwurf und einen definitiven Fahrplan`);

export const example = { ...found, draft: found.draft };
export const ISSUES = "https://github.com/IgorReszczynski/fahrplan-diff/issues";
export const AUDIT = "https://github.com/IgorReszczynski/fahrplan-diff/blob/main/docs/data-audit-results.adoc";
