export type Pointer = "mouse" | "touch";

const WHEEL_SPEED = 0.0018;
const PINCH_SPEED = 0.01;
const LINE_HEIGHT = 33;
const LARGEST_WHEEL = 240;
const CLICK_REACH = { mouse: 4, touch: 10 };

interface Spot {
  x: number;
  y: number;
}

interface Gestures {
  move: (x: number, y: number) => void;
  zoom: (x: number, y: number, factor: number) => void;
  tap: (x: number, y: number, pointer: Pointer) => void;
  hover: (x: number, y: number) => void;
  leave: () => void;
}

export function listen(canvas: HTMLCanvasElement, { move, zoom, tap, hover, leave }: Gestures): void {
  const pointers = new Map<number, Spot>();
  let tapped: Spot | null = null;
  let pressed: (Spot & { far: boolean }) | null = null;
  const kind = (event: PointerEvent): Pointer => (event.pointerType === "mouse" ? "mouse" : "touch");
  const local = (event: MouseEvent): Spot => {
    const { left, top } = canvas.getBoundingClientRect();
    return { x: event.clientX - left, y: event.clientY - top };
  };
  const middle = (): Spot & { distance: number } => {
    const all = [...pointers.values()];
    const x = all.reduce((sum, one) => sum + one.x, 0) / all.length;
    const y = all.reduce((sum, one) => sum + one.y, 0) / all.length;
    return { x, y, distance: all.length < 2 ? 0 : Math.hypot(all[0]!.x - all[1]!.x, all[0]!.y - all[1]!.y) };
  };

  canvas.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    const at = local(event);
    pointers.set(event.pointerId, at);
    pressed = { ...at, far: pointers.size > 1 };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener("pointermove", (event) => {
    const at = local(event);
    if (!pointers.has(event.pointerId)) {
      if (kind(event) !== "mouse" || (tapped && Math.hypot(at.x - tapped.x, at.y - tapped.y) <= CLICK_REACH.mouse)) return;
      tapped = null;
      hover(at.x, at.y);
      return;
    }
    const before = middle();
    pointers.set(event.pointerId, at);
    const now = middle();
    if (pressed && !pressed.far && Math.hypot(now.x - pressed.x, now.y - pressed.y) <= CLICK_REACH[kind(event)]) return;
    if (pressed) pressed.far = true;
    move(now.x - before.x, now.y - before.y);
    if (before.distance > 0 && now.distance > 0) zoom(now.x, now.y, now.distance / before.distance);
  });
  canvas.addEventListener("pointerup", (event) => {
    const was = pressed;
    pointers.delete(event.pointerId);
    if (pointers.size > 0) return;
    pressed = null;
    if (!was || was.far) return;
    tapped = local(event);
    tap(was.x, was.y, kind(event));
  });
  canvas.addEventListener("pointercancel", (event) => {
    pointers.delete(event.pointerId);
    pressed = null;
  });
  canvas.addEventListener("pointerleave", (event) => {
    if (kind(event) === "mouse") leave();
  });
  canvas.addEventListener(
    "wheel",
    (event) => {
      event.preventDefault();
      const { x, y } = local(event);
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? LINE_HEIGHT : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? LARGEST_WHEEL : 1;
      const turn = Math.max(-LARGEST_WHEEL, Math.min(LARGEST_WHEEL, event.deltaY * unit));
      zoom(x, y, Math.exp(-turn * (event.ctrlKey ? PINCH_SPEED : WHEEL_SPEED)));
    },
    { passive: false },
  );
}
