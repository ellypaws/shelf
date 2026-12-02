import type { RefObject } from "preact";
import { useEffect } from "preact/hooks";

/** Pointer travel before a press counts as a drag rather than a click. */
export const DRAG_PX = 6;
/** How quickly a fling slows down, like touch scrolling. */
const FLING_MS = 325;
/** How quickly a wheel-driven glide closes on its target. */
const GLIDE_MS = 90;
const WHEEL_GAIN = 1.4;
const LINE_PX = 32;
const SAMPLE_MS = 80;
const MIN_SPEED = 0.02;
const MAX_SPEED = 6;

/** Which way the element scrolls. A sideways list also turns the vertical wheel into sideways movement. */
export type Axis = "x" | "y" | "both";

type Sample = { t: number; x: number; y: number };
type Motion = { kind: "fling"; vx: number; vy: number } | { kind: "glide"; to: number };

/**
 * Lets a mouse scroll `ref` by dragging along `axis`, with the same fling touch scrolling has.
 * The click that ends a drag is swallowed so it doesn't open whatever sits under the pointer.
 * Drags, flings and wheel glides share one animation, so none of them fights another.
 */
export function useDragScroll(ref: RefObject<HTMLElement | null>, axis: Axis): void {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ax = axis === "y" ? 0 : 1;
    const ay = axis === "x" ? 0 : 1;
    let drag: { id: number; x: number; y: number; left: number; top: number; moved: boolean } | null = null;
    let samples: Sample[] = [];
    let motion: Motion | null = null;
    // A float, since scrollLeft rounds and would stall the last pixels of a glide.
    let pos = 0;
    let frame = 0;
    let last = 0;
    let swallow = false;

    const stop = (): void => {
      cancelAnimationFrame(frame);
      frame = 0;
      motion = null;
    };

    const tick = (now: number): void => {
      const dt = Math.min(now - last, 64);
      last = now;
      if (motion?.kind === "fling") {
        const decay = Math.exp(-dt / FLING_MS);
        motion.vx *= decay;
        motion.vy *= decay;
        el.scrollBy({ left: motion.vx * dt, top: motion.vy * dt, behavior: "instant" });
        if (Math.hypot(motion.vx, motion.vy) < MIN_SPEED) motion = null;
      } else if (motion?.kind === "glide") {
        pos += (motion.to - pos) * (1 - Math.exp(-dt / GLIDE_MS));
        if (Math.abs(motion.to - pos) < 0.5) {
          pos = motion.to;
          motion = null;
        }
        el.scrollTo({ left: pos, behavior: "instant" });
      }
      frame = motion ? requestAnimationFrame(tick) : 0;
    };

    const run = (next: Motion): void => {
      motion = next;
      if (frame) return;
      last = performance.now();
      frame = requestAnimationFrame(tick);
    };

    const onWheel = (e: WheelEvent): void => {
      const max = el.scrollWidth - el.clientWidth;
      if (axis !== "x" || max <= 0 || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        stop();
        return;
      }
      e.preventDefault();
      const gliding = motion?.kind === "glide" ? motion : null;
      if (!gliding) pos = el.scrollLeft;
      const delta = e.deltaY * (e.deltaMode === WheelEvent.DOM_DELTA_LINE ? LINE_PX : 1);
      const to = (gliding?.to ?? pos) + delta * WHEEL_GAIN;
      run({ kind: "glide", to: Math.min(Math.max(to, 0), max) });
    };

    const onDown = (e: PointerEvent): void => {
      stop();
      if (e.pointerType !== "mouse" || e.button !== 0) return;
      swallow = false;
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop, moved: false };
      samples = [{ t: e.timeStamp, x: e.clientX, y: e.clientY }];
    };

    const onMove = (e: PointerEvent): void => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (!drag.moved) {
        if (Math.hypot(dx, dy) <= DRAG_PX) return;
        drag.moved = true;
        el.setPointerCapture(e.pointerId);
        el.dataset.dragging = "";
      }
      el.scrollTo({ left: drag.left - dx * ax, top: drag.top - dy * ay, behavior: "instant" });
      samples.push({ t: e.timeStamp, x: e.clientX, y: e.clientY });
      samples = samples.filter((s) => e.timeStamp - s.t <= SAMPLE_MS);
    };

    const onUp = (e: PointerEvent): void => {
      if (!drag || e.pointerId !== drag.id) return;
      const moved = drag.moved;
      drag = null;
      delete el.dataset.dragging;
      if (!moved) return;
      swallow = true;
      const first = samples[0];
      const end = samples.at(-1);
      if (!first || !end || e.timeStamp - end.t > SAMPLE_MS) return;
      const dt = Math.max(end.t - first.t, 1);
      const speed = (d: number): number => Math.min(Math.max(d / dt, -MAX_SPEED), MAX_SPEED);
      run({ kind: "fling", vx: speed(first.x - end.x) * ax, vy: speed(first.y - end.y) * ay });
    };

    const onClick = (e: MouseEvent): void => {
      if (!swallow) return;
      swallow = false;
      e.preventDefault();
      e.stopPropagation();
    };

    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onUp);
    el.addEventListener("click", onClick, true);
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      stop();
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onUp);
      el.removeEventListener("click", onClick, true);
      el.removeEventListener("wheel", onWheel);
    };
  }, [axis]);
}
