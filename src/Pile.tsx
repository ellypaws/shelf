import { useEffect, useRef, useState } from "preact/hooks";
import type { CSSProperties, TargetedMouseEvent } from "preact";
import { openFrom } from "./transition.ts";
import { thumbUrl, type Book } from "./types.ts";

const PILE_MAX = 12;
const FAN_DEG = 36;
const SETTLE_MS = 450;
const REST_DEG = 2.4;
/** Each card sits this much lower than the one above it, in card heights, plus up to `DROP_JITTER`. */
const DROP = 0.006;
const DROP_JITTER = 0.008;
/** These match `.card` in styles.css: its transform-origin and the lift of a fanned card. */
const ORIGIN = 1.6;
const FAN_LIFT = 0.03;

/**
 * How far a pile's cards reach below its box, at rest or fanned. Cards turn about a point below
 * them, so a fanned card swings its low corner down past the box.
 */
export const pileSpill = (card: { w: number; h: number }, centered: boolean): number => {
  const reach = (deg: number, drop: number): number => {
    const t = (deg * Math.PI) / 180;
    return drop + (card.w / 2) * Math.sin(t) + (ORIGIN - 1) * card.h * (1 - Math.cos(t));
  };
  const resting = reach(REST_DEG, ((PILE_MAX - 1) * DROP + DROP_JITTER) * card.h);
  const fanned = reach(centered ? FAN_DEG / 2 : FAN_DEG, -FAN_LIFT * card.h);
  return Math.max(resting, fanned, 0);
};

/** Repeatable jitter in [-1, 1] so a pile looks hand-stacked but never reshuffles. */
const jitter = (n: number): number => {
  const x = Math.sin(n * 12.9898) * 43758.5453;
  return (x - Math.floor(x)) * 2 - 1;
};

type Props = {
  book: Book;
  /** Index of the first piled page. */
  from: number;
  rtl: boolean;
  /** Fans both ways instead of away from the spread, for a pile with nothing beside it. */
  centered: boolean;
  card: { w: number; h: number };
  style: CSSProperties;
};

/**
 * The pages after the opening spread, stacked beside it. Hover fans them out away from the spread.
 * A card only lifts once the fan has settled and the pointer moves onto it, so the card that
 * happens to sit under the pointer on entry never jumps over the next page. On touch the first
 * tap fans the pile and the next tap opens a page.
 */
export function Pile({ book, from, rtl, centered, card, style }: Props) {
  const rest = book.pages.slice(from, from + PILE_MAX);
  const n = rest.length;
  const step = n > 1 ? Math.min(4.5, FAN_DEG / (n - 1)) : 0;
  const side = rtl ? -1 : 1;
  const [active, setActive] = useState<number | null>(null);
  const [fanned, setFanned] = useState(false);
  const settled = useRef(false);
  const settleTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const touched = useRef(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => () => clearTimeout(settleTimer.current), []);

  useEffect(() => {
    if (!fanned) return;
    const onDown = (e: PointerEvent): void => {
      if (!ref.current?.contains(e.target as Node)) setFanned(false);
    };
    addEventListener("pointerdown", onDown);
    return () => removeEventListener("pointerdown", onDown);
  }, [fanned]);

  const open = (e: TargetedMouseEvent<HTMLAnchorElement>, to: string, page: number): void => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    if (touched.current && !fanned) {
      setFanned(true);
      return;
    }
    openFrom(e.currentTarget.querySelector("img"), to, page);
  };

  return (
    <div
      class="pile"
      ref={ref}
      style={style}
      data-rtl={rtl || undefined}
      data-fanned={fanned || undefined}
      onPointerDown={(e) => (touched.current = e.pointerType !== "mouse")}
      onPointerEnter={(e) => {
        if (e.pointerType !== "mouse") return;
        clearTimeout(settleTimer.current);
        settleTimer.current = setTimeout(() => (settled.current = true), SETTLE_MS);
      }}
      onPointerLeave={() => {
        clearTimeout(settleTimer.current);
        settled.current = false;
        setActive(null);
      }}
    >
      {rest.map((page, k) => {
        const number = from + k + 1;
        const href = `/${book.slug}/${number}`;
        const fan = centered ? (k - (n - 1) / 2) * step : side * k * step;
        return (
          <a
            key={page.file}
            class="card"
            href={href}
            data-active={active === k || undefined}
            aria-label={`Page ${number}`}
            draggable={false}
            style={{
              width: `${card.w}px`,
              height: `${card.h}px`,
              "--z": n - k,
              "--k": k,
              "--dx": `${side * (k * card.w * 0.011 + jitter(k + 1) * card.w * 0.012)}px`,
              "--dy": `${k * card.h * DROP + jitter(k + 7) * card.h * DROP_JITTER}px`,
              "--rest": `${jitter(k + 3) * REST_DEG}deg`,
              "--fan": `${fan}deg`,
              "--from": `${-side * card.w * 0.4}px`,
            }}
            onPointerMove={(e) => e.pointerType === "mouse" && settled.current && active !== k && setActive(k)}
            onFocus={(e) => e.currentTarget.matches(":focus-visible") && setActive(k)}
            onBlur={() => setActive(null)}
            onClick={(e) => open(e, href, number - 1)}
          >
            <img src={thumbUrl(book, page)} alt="" draggable={false} />
          </a>
        );
      })}
    </div>
  );
}
