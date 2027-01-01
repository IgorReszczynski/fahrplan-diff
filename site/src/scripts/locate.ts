import { readAddress } from "../lib/address.ts";
import { cantonAt, isPreciseEnough, type Spot } from "../lib/locate.ts";
import type { Topology } from "../lib/map-types.ts";
import { Borders } from "../lib/topology.ts";
import { file, find } from "./files.ts";

const ROUGH_AND_RECENT: PositionOptions = { enableHighAccuracy: false, timeout: 8000, maximumAge: 3_600_000 };
const button = find("[data-locate]", HTMLButtonElement);
const status = find(".map-status", HTMLElement);
let actions = 0;

function act(): void {
  actions++;
}

function opensTheCountry(): boolean {
  const { level, wrong } = readAddress(location.hash);
  return level.kind === "country" && wrong.length === 0;
}

function position(): Promise<Spot | null> {
  return new Promise((done) => {
    if (!navigator.geolocation) done(null);
    else navigator.geolocation.getCurrentPosition(({ coords }) => done(coords), () => done(null), ROUGH_AND_RECENT);
  });
}

async function locate(pressed: boolean): Promise<void> {
  const before = pressed ? actions : 0;
  const isWanted = () => actions === before && (pressed || opensTheCountry());
  if (!isWanted()) return;
  const spot = await position();
  const known = spot !== null && isPreciseEnough(spot);
  const canton = known ? cantonAt(new Borders(await file<Topology>("borders.topojson")), spot) : null;
  if (!isWanted()) return;
  if (canton !== null) document.dispatchEvent(new CustomEvent("gebiet-waehlen", { detail: { level: "canton", id: canton } }));
  else if (pressed) status.textContent = known ? "Ausserhalb der Schweiz" : "Standort nicht verfügbar";
}

for (const name of ["pointerdown", "click", "wheel", "input"]) addEventListener(name, act, { capture: true, passive: true });
addEventListener(
  "keydown",
  ({ key }) => {
    if (key.length === 1 || key.startsWith("Arrow")) act();
  },
  true,
);
button.addEventListener("click", () => void locate(true));
addEventListener("DOMContentLoaded", () => void locate(false));
