import { number } from "../lib/format.ts";
import type { Size } from "../lib/viewport.ts";
import { element, find } from "./files.ts";

const REST = 90;
const GAP = 12;

interface Content {
  name: string;
  old: number;
  new: number;
  instead?: string;
  period?: string;
}

export class StopLabel {
  readonly #box = find(".stop-label", HTMLElement);
  #key: string | null = null;
  #timer = 0;

  close(): void {
    clearTimeout(this.#timer);
    this.#key = null;
    this.#box.hidden = true;
  }

  show(key: string, at: readonly [number, number], size: Size, load: () => Promise<Content>): void {
    if (key === this.#key) return;
    this.close();
    this.#key = key;
    this.#timer = window.setTimeout(
      () =>
        void load().then(({ name, old, new: now, instead = `${number(old)} → ${number(now)}`, period }) => {
          if (this.#key !== key) return;
          this.#box.replaceChildren(element("b", "", name), ` ${instead}`, ...(period === undefined ? [] : [element("span", "period", period)]));
          this.#box.hidden = false;
          this.#move(at, size);
        }),
      REST,
    );
  }

  #move([x, y]: readonly [number, number], size: Size): void {
    const box = this.#box;
    const { width, height } = box.getBoundingClientRect();
    const left = x + GAP + width > size.width ? x - GAP - width : x + GAP;
    const top = y - GAP - height < 0 ? y + GAP : y - GAP - height;
    box.style.left = `${Math.max(GAP / 2, Math.min(size.width - width - GAP / 2, left))}px`;
    box.style.top = `${Math.max(GAP / 2, Math.min(size.height - height - GAP / 2, top))}px`;
  }
}
