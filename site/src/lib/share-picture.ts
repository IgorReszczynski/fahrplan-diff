import { readFileSync } from "node:fs";
import { join } from "node:path";
import { create } from "fontkitten";
import sharp from "sharp";
import type { MapData } from "./load-map.ts";
import { picture, token } from "./picture.ts";

export const SHARE_SIZE = { width: 1200, height: 630 };
const MAP = { left: 330, top: 30, width: 840, height: 570 };
const LEFT = 48;

type Weight = 400 | 700;

interface Words {
  text: string;
  weight: Weight;
  size: number;
  baseline: number;
  color: "ink" | "ink-soft";
}

function fontOf(weight: Weight) {
  const font = create(readFileSync(join(process.cwd(), "public", "fonts", `atkinson-hyperlegible-next-${weight}.woff2`)));
  if (font.isCollection) throw new Error("Eine Schrift erwartet, eine Sammlung gefunden");
  return font;
}

function outlined({ text, weight, size, baseline, color }: Words, css: string): string {
  const font = fontOf(weight);
  const scale = size / font.unitsPerEm;
  let x = 0;
  const letters = font.glyphsForString(text).map((glyph) => {
    const letter = `<path transform="translate(${x} 0)" d="${glyph.path.toSVG()}"/>`;
    x += glyph.advanceWidth;
    return letter;
  });
  return `<g fill="${token(css, color)}" transform="translate(${LEFT} ${baseline}) scale(${scale} ${-scale})">${letters.join("")}</g>`;
}

export async function sharePicture(country: MapData, css: string): Promise<Buffer<ArrayBuffer>> {
  const { old, new: now } = country.map.timetables;
  const words: Words[] = [
    { text: "Fahrplan-Diff", weight: 700, size: 76, baseline: 104, color: "ink" },
    { text: `Fahrplan ${old.timetable_year} und ${now.timetable_year},`, weight: 400, size: 32, baseline: 158, color: "ink" },
    { text: "Haltestelle für Haltestelle", weight: 400, size: 32, baseline: 198, color: "ink" },
    { text: "Inoffizielle Vorschau", weight: 400, size: 24, baseline: 562, color: "ink-soft" },
    { text: "opentransportdata.swiss, ©swisstopo", weight: 400, size: 20, baseline: 590, color: "ink-soft" },
  ];
  const { width, height } = SHARE_SIZE;
  const text = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${words.map((one) => outlined(one, css)).join("")}</svg>`;
  const map = await sharp(Buffer.from(picture(country, css))).resize({ width: MAP.width, height: MAP.height, fit: "contain", background: "#0000" }).png().toBuffer();
  const made = await sharp({ create: { width, height, channels: 3, background: token(css, "paper") } })
    .composite([{ input: map, left: MAP.left, top: MAP.top }, { input: Buffer.from(text) }])
    .png({ palette: true, colours: 128 })
    .toBuffer();
  return Buffer.from(made);
}
