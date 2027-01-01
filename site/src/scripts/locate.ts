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

function position(): Promise<Spot | null> {
  return new Promise((done) => {
    if (!navigator.geolocation) done(null);
    else navigator.geolocation.getCurrentPosition(({ coords }) => done(coords), () => done(null), ROUGH_AND_RECENT);
  });
}

async function locate(): Promise<void> {
  const before = actions;
  const spot = await position();
  const known = spot !== null && isPreciseEnough(spot);
  const canton = known ? cantonAt(new Borders(await file<Topology>("borders.topojson")), spot) : null;
  if (actions !== before) return;
  if (canton !== null) document.dispatchEvent(new CustomEvent("gebiet-waehlen", { detail: { level: "canton", id: canton } }));
  else status.textContent = known ? "Ausserhalb der Schweiz" : "Standort nicht verfügbar";
}

for (const name of ["pointerdown", "click", "wheel", "input", "popstate"]) addEventListener(name, act, { capture: true, passive: true });
addEventListener(
  "keydown",
  ({ key }) => {
    if (key.length === 1 || key.startsWith("Arrow")) act();
  },
  true,
);
button.addEventListener("click", () => void locate());
