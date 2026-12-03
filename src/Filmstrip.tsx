import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { viewport } from "./state.ts";
import { glide, scrubSpeed, trackSpeed } from "./scrub.ts";
import { imageUrl, placeholder, thumbUrl, type Book } from "./types.ts";

/** Units drawn on each side of the one nearest the middle. */
const REACH = 3;

type Slot = { left: number; top: number; width: number; height: number; pages: number[]; widths: number[] };

/**
 * Lays every unit out edge to edge at the size the reader shows it, so a resting strip lines up
 * exactly with the page underneath.
 */
const place = (book: Book, units: number[][], rtl: boolean, vw: number, vh: number): Slot[] => {
  let x = 0;
  return units.map((unit) => {
    const pages = rtl ? unit.toReversed() : unit;
    const widths = pages.map((i) => {
      const p = book.pages[i]!;
      const r = p.w && p.h ? p.w / p.h : 2 / 3;
      return Math.min(vh, vw / pages.length / r) * r;
    });
    const width = widths.reduce((a, b) => a + b, 0);
    const height = Math.max(
      ...pages.map((i, n) => {
        const p = book.pages[i]!;
        return widths[n]! / (p.w && p.h ? p.w / p.h : 2 / 3);
      }),
    );
    const left = rtl ? -(x + width) : x;
    x += width;
    return { left, top: (vh - height) / 2, width, height, pages, widths };
  });
};

type Props = {
  book: Book;
  units: number[][];
  rtl: boolean;
  /** Unit shown when scrubbing began, where the strip starts. */
  from: number;
  /** Unit the scrubber points at. */
  target: number;
  /** True once the scrubber is let go, which zooms back in on the target. */
  released: boolean;
  onSettled: () => void;
};

/** The pages around the scrubber as one sideways strip, gliding after it while scrubbing. */
export function Filmstrip({ book, units, rtl, from, target, released, onSettled }: Props) {
  const { w: vw, h: vh } = viewport.value;
  const slots = useMemo(() => place(book, units, rtl, vw, vh), [book, units, rtl, vw, vh]);
  const trackRef = useRef<HTMLDivElement>(null);
  const pos = useRef(from);
  const goal = useRef({ target, released });
  goal.current = { target, released };
  const [near, setNear] = useState(from);
  const [resting, setResting] = useState(true);
  const [zoomingIn, setZoomingIn] = useState(false);
  const speed = useRef(scrubSpeed(from));

  useEffect(() => {
    speed.current = trackSpeed(speed.current, target);
  }, [target]);

  if (!released && zoomingIn) setZoomingIn(false);

  useEffect(() => {
    const center = (i: number): number => slots[i]!.left + slots[i]!.width / 2;
    const offset = (p: number): number => {
      const i = Math.min(Math.floor(p), slots.length - 1);
      const j = Math.min(i + 1, slots.length - 1);
      return vw / 2 - (center(i) + (center(j) - center(i)) * (p - i));
    };
    let raf = 0;
    let last = performance.now();
    const tick = (now: number): void => {
      const { target: t, released: done } = goal.current;
      pos.current = glide(pos.current, t, now - last, speed.current, now);
      last = now;
      if (Math.abs(t - pos.current) < 0.002) pos.current = t;
      trackRef.current!.style.transform = `translate3d(${offset(pos.current)}px, 0, 0)`;
      const arrived = pos.current === t;
      setNear(Math.round(pos.current));
      setResting(arrived);
      if (arrived && done) setZoomingIn(true);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [slots, vw]);

  const drawn = [];
  for (let i = Math.max(near - REACH, 0); i <= Math.min(near + REACH, slots.length - 1); i++) {
    drawn.push(i);
  }

  return (
    <div class="film">
      <div
        class="film-scale"
        data-phase={zoomingIn ? "in" : "out"}
        onAnimationEnd={(e) => e.animationName === "film-in" && onSettled()}
      >
        <div class="film-track" ref={trackRef}>
          {drawn.map((i) => {
            const s = slots[i]!;
            const sharp = resting && i === target;
            return (
              <div
                key={i}
                class="film-unit"
                style={{ left: `${s.left}px`, top: `${s.top}px`, width: `${s.width}px`, height: `${s.height}px` }}
              >
                {s.pages.map((p, n) => {
                  const page = book.pages[p]!;
                  return (
                    <img
                      key={page.file}
                      src={sharp ? imageUrl(book, page) : thumbUrl(book, page)}
                      style={{ width: `${s.widths[n]}px`, ...(sharp ? placeholder(book, page) : {}) }}
                      alt=""
                      fetchpriority="high"
                      decoding="async"
                      draggable={false}
                    />
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
