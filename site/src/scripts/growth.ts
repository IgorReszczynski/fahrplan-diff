import { HALO, LARGEST_POINTED, type Mark } from "../lib/marks.ts";
import { paintPointed } from "./mark-painter.ts";

const MOVE = 150;
const REACH = 8;
const HALF = LARGEST_POINTED + HALO.signed + 2;

export interface StopMark extends Mark {
  stop: number;
}

interface Grown {
  mark: StopMark;
  since: number;
  left: number;
  top: number;
  side: number;
}

export class Growth {
  readonly #context: CanvasRenderingContext2D;
  readonly #behind: OffscreenCanvasRenderingContext2D;
  readonly #still = matchMedia("(prefers-reduced-motion: reduce)");
  #marks: readonly StopMark[] = [];
  #scale = 1;
  #prefersChanged = false;
  #grown: Grown | null = null;
  #waiting = 0;

  constructor(context: CanvasRenderingContext2D) {
    const behind = new OffscreenCanvas(1, 1).getContext("2d");
    if (!behind) throw new Error("Canvas fehlt");
    this.#context = context;
    this.#behind = behind;
    context.canvas.addEventListener("pointermove", ({ pointerType, buttons, offsetX, offsetY }) => this.#point(pointerType === "mouse" && buttons === 0 ? [offsetX, offsetY] : null));
    context.canvas.addEventListener("pointerleave", () => this.#point(null));
  }

  use(marks: readonly StopMark[], scale: number, prefersChanged: boolean): void {
    cancelAnimationFrame(this.#waiting);
    this.#grown = null;
    this.#marks = marks;
    this.#scale = scale;
    this.#prefersChanged = prefersChanged;
  }

  #nearest(x: number, y: number): StopMark | null {
    let best: { mark: StopMark; felt: number } | null = null;
    for (const mark of this.#marks) {
      const distance = Math.hypot(mark.x - x, mark.y - y);
      if (distance > REACH) continue;
      const felt = this.#prefersChanged && mark.change !== 0 ? distance / 2 : distance;
      if (best === null || felt < best.felt) best = { mark, felt };
    }
    return best?.mark ?? null;
  }

  #point(at: [number, number] | null): void {
    const next = at && this.#nearest(...at);
    if (next?.stop === this.#grown?.mark.stop) return;
    cancelAnimationFrame(this.#waiting);
    this.#putBack();
    this.#grown = null;
    if (next) this.#grow(next);
  }

  #grow(mark: StopMark): void {
    const { a: density, e, f } = this.#context.getTransform();
    const side = Math.ceil(2 * HALF * density);
    const [left, top] = [Math.round(e + mark.x * density - side / 2), Math.round(f + mark.y * density - side / 2)];
    this.#behind.canvas.width = side;
    this.#behind.canvas.height = side;
    this.#behind.drawImage(this.#context.canvas, left, top, side, side, 0, 0, side, side);
    this.#grown = { mark, since: performance.now(), left, top, side };
    this.#step();
  }

  #step(): void {
    if (!this.#grown) return;
    const { mark, since } = this.#grown;
    const part = this.#still.matches ? 1 : Math.min(1, (performance.now() - since) / MOVE);
    this.#putBack();
    paintPointed(this.#context, { ...mark, pointed: 1 - (1 - part) ** 2 }, this.#scale);
    if (part < 1) this.#waiting = requestAnimationFrame(() => this.#step());
  }

  #putBack(): void {
    if (!this.#grown) return;
    const { left, top, side } = this.#grown;
    this.#context.save();
    this.#context.setTransform(1, 0, 0, 1, 0, 0);
    this.#context.clearRect(left, top, side, side);
    this.#context.drawImage(this.#behind.canvas, left, top);
    this.#context.restore();
  }
}
