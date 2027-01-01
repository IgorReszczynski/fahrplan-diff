import { HALO, LARGEST_RADIUS, RING_THICKNESS, SIGN_FROM, SIGN_LENGTH, SIGN_THICKNESS, STAMPS, looksOf, placeMarks, pointedMark, type Mark, type MarkKind, type MarkLevel, type Placed } from "../lib/marks.ts";

export interface MarkView {
  scale: number;
  level: MarkLevel;
  dark: false;
}

const TOKENS = { paper: "--paper", ink: "--ink", fewer: "--old", more: "--new", dot: "--stop" } as const;
const DOT_LINE = 1;
const END_LINE = 1.75;
const LAYERS: MarkKind[] = ["open", "same", "more", "more_partly", "fewer", "fewer_partly", "end"];

type Colors = Record<keyof typeof TOKENS, string>;

interface Sheet {
  density: number;
  image: ImageBitmap;
  colors: Colors;
  at: Map<number, number>;
}

let sheet: Sheet | null = null;

function readColors(canvas: HTMLCanvasElement): Colors {
  const probe = document.createElement("span");
  probe.style.forcedColorAdjust = "none";
  (canvas.parentElement ?? document.body).append(probe);
  const read = Object.fromEntries(
    Object.entries(TOKENS).map(([name, token]) => {
      probe.style.color = `var(${token})`;
      return [name, getComputedStyle(probe).color];
    }),
  ) as Colors;
  probe.remove();
  return read;
}

function forget(): void {
  sheet?.image.close();
  sheet = null;
}

for (const query of ["(forced-colors: active)", "(prefers-color-scheme: dark)", "print"]) matchMedia(query).addEventListener("change", forget);

function whole(length: number, like: number): number {
  const rounded = Math.max(1, Math.round(length));
  return rounded % 2 === like % 2 ? rounded : length > rounded || rounded === 1 ? rounded + 1 : rounded - 1;
}

function sizeOf(kind: MarkKind, radius: number, density: number): { across: number; halo: number; thickness: number } {
  const changed = looksOf(kind) !== null;
  const signed = changed && radius >= SIGN_FROM;
  const thickness = signed ? Math.max(1, Math.round(radius * SIGN_THICKNESS * density)) : 0;
  const across = signed ? whole(2 * radius * density, thickness) : Math.max(2, Math.round(2 * radius * density));
  return { across, halo: changed || kind === "open" ? Math.max(1, Math.round((signed ? HALO.signed : HALO.plain) * density)) : 0, thickness };
}

function stamp(context: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D, left: number, top: number, kind: MarkKind, radius: number, density: number, { paper, ink, fewer, more, dot }: Colors): void {
  const { across, halo, thickness } = sizeOf(kind, radius, density);
  const looks = looksOf(kind);
  const color = looks?.way === "fewer" ? fewer : more;
  const middle = top + across / 2 + halo + 1;
  const centre = left + across / 2 + halo + 1;
  const disc = (diameter: number, fill: string) => {
    context.beginPath();
    context.arc(centre, middle, diameter / 2, 0, 2 * Math.PI);
    context.fillStyle = fill;
    context.fill();
  };
  const ring = (line: number, stroke: string) => {
    context.beginPath();
    context.arc(centre, middle, (across - line) / 2, 0, 2 * Math.PI);
    context.strokeStyle = stroke;
    context.lineWidth = line;
    context.stroke();
  };
  if (halo > 0) disc(across + 2 * halo, paper);
  if (kind === "open") disc(across, dot);
  else if (looks && !looks.ring) disc(across, color);
  else {
    disc(across, paper);
    if (looks) ring(Math.max(1, Math.round(radius * RING_THICKNESS * density)), color);
    else ring(Math.max(1, Math.round((kind === "end" ? END_LINE : DOT_LINE) * density)), kind === "end" ? ink : dot);
  }
  if (thickness > 0) {
    const length = whole(radius * SIGN_LENGTH * density, thickness);
    context.fillStyle = looks?.ring ? color : paper;
    context.fillRect(centre - length / 2, middle - thickness / 2, length, thickness);
    if (looks?.way === "more") context.fillRect(centre - thickness / 2, middle - length / 2, thickness, length);
  }
}

function nameOf(kind: MarkKind, radius: number): number {
  return LAYERS.indexOf(kind) * 100 + radius;
}

function newSheet(density: number, colors: Colors): Sheet {
  const all = LAYERS.flatMap((kind) => STAMPS[kind].map((radius) => ({ kind, radius })));
  const cell = Math.ceil(2 * (LARGEST_RADIUS + HALO.signed) * density) + 4;
  const canvas = new OffscreenCanvas(cell * all.length, cell);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas fehlt");
  const at = new Map<number, number>();
  all.forEach(({ kind, radius }, position) => {
    at.set(nameOf(kind, radius), position * cell);
    stamp(context, position * cell, 0, kind, radius, density, colors);
  });
  return { density, image: canvas.transferToImageBitmap(), colors, at };
}

function sheetFor({ canvas }: CanvasRenderingContext2D, density: number): Sheet {
  if (sheet?.density === density) return sheet;
  forget();
  return (sheet = newSheet(density, readColors(canvas)));
}

export function paintMarks<M extends Mark>(context: CanvasRenderingContext2D, marks: readonly M[], { scale }: MarkView): Placed<M>[] {
  const { a: density, e: left, f: top } = context.getTransform();
  const { image, at } = sheetFor(context, density);
  const placed = placeMarks(marks, scale);
  const groups = Map.groupBy(placed, ({ kind, radius }) => nameOf(kind, radius));
  context.save();
  context.setTransform(1, 0, 0, 1, 0, 0);
  for (const name of [...groups.keys()].sort((a, b) => a - b)) {
    const from = at.get(name);
    const group = groups.get(name)!;
    const { kind, radius } = group[0]!;
    if (from === undefined) throw new Error(`Zeichen fehlt: ${kind} ${radius}`);
    const { across, halo } = sizeOf(kind, radius, density);
    const size = across + 2 * halo + 2;
    for (const { x, y } of group) context.drawImage(image, from, 0, size, size, Math.round(left + x * density - size / 2), Math.round(top + y * density - size / 2), size, size);
  }
  context.restore();
  return placed;
}

export function paintPointed(context: CanvasRenderingContext2D, mark: Mark, scale: number): void {
  paintPlaced(context, pointedMark(mark, scale));
}

export function paintPlaced(context: CanvasRenderingContext2D, { x, y, kind, radius }: Pick<Placed, "x" | "y" | "kind" | "radius">): void {
  const { a: density, e: left, f: top } = context.getTransform();
  const { colors } = sheetFor(context, density);
  const { across, halo } = sizeOf(kind, radius, density);
  const half = across / 2 + halo + 1;
  context.save();
  context.setTransform(1, 0, 0, 1, 0, 0);
  stamp(context, Math.round(left + x * density - half), Math.round(top + y * density - half), kind, radius, density, colors);
  context.restore();
}
