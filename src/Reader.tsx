import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { canHover, isRtl, layout, navigate, toggleLayout, toggleRtl, toggleScroll } from "./state.ts";
import { isPreloaded, keepDecoded, pausePreload, preload, whenIdle } from "./preload.ts";
import { Navigator } from "./Navigator.tsx";
import { Filmstrip } from "./Filmstrip.tsx";
import { Bar, toggleFullscreen, useControls } from "./Bar.tsx";
import { shelfFor } from "./routes.ts";
import { closeTo } from "./transition.ts";
import { sidewaysTurns, wheelDelta } from "./wheel.ts";
import { DRAG_PX } from "./dragScroll.ts";
import { showPage } from "./favicon.ts";
import {
  imageUrl,
  markLoaded,
  originalUrl,
  placeholder,
  thumbUrl,
  type Book,
  type Page,
} from "./types.ts";
import {
  centerOn,
  clampZoom,
  imageRect,
  MAX_SCALE,
  NAVIGATOR_SCALE,
  unzoomed,
  zoomAt,
  type Zoom,
} from "./zoom.ts";

const isWide = (p: Page): boolean => p.w > p.h;

/** Groups page indexes into what is shown at once. Cover and landscape pages stand alone. */
const spreads = (pages: Page[], double: boolean): number[][] => {
  if (!double) return pages.map((_, i) => [i]);
  const out = [[0]];
  for (let i = 1; i < pages.length; ) {
    const a = pages[i]!;
    const b = pages[i + 1];
    if (b && !isWide(a) && !isWide(b)) {
      out.push([i, i + 1]);
      i += 2;
    } else {
      out.push([i]);
      i++;
    }
  }
  return out;
};

const NAV_IDLE_MS = 1500;
const SWIPE_PX = 40;
const KEY_ZOOM = 1.4;
/** How long a held scrubber must rest before its page becomes the current one. */
const SCRUB_COMMIT_MS = 300;

type Point = { x: number; y: number };

type Gesture =
  | { kind: "pinch"; d0: number; mx: number; my: number; z0: Zoom }
  | { kind: "drag"; x0: number; y0: number; z0: Zoom | null; moved: boolean };

const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

const unlessUnzoomed = (z: Zoom): Zoom | null => (z.s === 1 ? null : z);

type Props = { book: Book; page: number };

export function Reader({ book, page }: Props) {
  const double = layout.value === "double";
  const rtl = isRtl(book);
  const units = spreads(book.pages, double);
  const at = Math.max(0, units.findIndex((u) => u.includes(page)));
  const unit = units[at]!;
  const first = unit[0]!;

  const controls = useControls();
  const [turn, setTurn] = useState<"next" | "prev" | null>(null);
  const [zoom, setZoom] = useState<Zoom | null>(null);
  const [moving, setMoving] = useState(false);
  const [navAwake, setNavAwake] = useState(false);
  const [scrub, setScrub] = useState<{ from: number; target: number; released: boolean } | null>(null);
  const scrubTarget = useRef(0);
  const scrubTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const navTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const navHeld = useRef(false);
  const stageRef = useRef<HTMLElement>(null);
  const spreadRef = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, Point>());
  const gesture = useRef<Gesture | null>(null);
  const lastGesture = useRef(0);
  const sideways = useRef(sidewaysTurns());

  /** Where the pages draw on screen while unzoomed. */
  const frame = (): Zoom => {
    const stage = stageRef.current!;
    const rects = [...spreadRef.current!.querySelectorAll<HTMLImageElement>("img.page")].map(
      (img) => {
        const side = img.dataset.side;
        return imageRect(img, side === "left" ? "right" : side === "right" ? "left" : "center");
      },
    );
    const bounds = rects.reduce((u, r) => ({
      l: Math.min(u.l, r.l),
      t: Math.min(u.t, r.t),
      r: Math.max(u.r, r.r),
      b: Math.max(u.b, r.b),
    }));
    return unzoomed(bounds, stage.clientWidth, stage.clientHeight);
  };

  const zoomBy = (factor: number, px = innerWidth / 2, py = innerHeight / 2): void =>
    setZoom((prev) => unlessUnzoomed(zoomAt(prev ?? frame(), px, py, factor)));
  const resetZoom = (): void => setZoom(null);

  const urlFor = (index: number): string =>
    index === 0 ? `/${book.slug}` : `/${book.slug}/${index + 1}`;
  const go = (i: number): void => {
    const to = Math.min(Math.max(i, 0), units.length - 1);
    if (to === at) return;
    setZoom(null);
    setTurn(to > at ? "next" : "prev");
    navigate(urlFor(units[to]![0]!), true);
  };
  const commit = (i: number): void => {
    setZoom(null);
    setTurn(null);
    navigate(urlFor(units[i]![0]!), true);
  };
  const scrubTo = (i: number): void => {
    const to = Math.min(Math.max(i, 0), units.length - 1);
    scrubTarget.current = to;
    setScrub((s) => ({ from: s?.from ?? at, target: to, released: false }));
    clearTimeout(scrubTimer.current);
    scrubTimer.current = setTimeout(() => commit(to), SCRUB_COMMIT_MS);
  };
  const endScrub = (): void => {
    if (!scrub) return;
    clearTimeout(scrubTimer.current);
    setScrub((s) => s && { ...s, released: true });
    commit(scrubTarget.current);
  };
  const next = (): void => go(at + 1);
  const prev = (): void => go(at - 1);
  const toLeft = rtl ? next : prev;
  const toRight = rtl ? prev : next;
  const switchLayout = (): void => {
    setZoom(null);
    toggleLayout();
  };
  const switchDirection = (): void => {
    setZoom(null);
    toggleRtl(book);
  };

  /** Restarts the navigator's idle countdown without bringing it back once hidden. */
  const idleNav = (): void => {
    clearTimeout(navTimer.current);
    if (!navHeld.current) navTimer.current = setTimeout(() => setNavAwake(false), NAV_IDLE_MS);
  };

  useEffect(() => () => clearTimeout(navTimer.current), []);

  // Every zoom, pan, pinch and minimap drag lands here, and those are what wake the navigator.
  useEffect(() => {
    if (!zoom || zoom.s < NAVIGATOR_SCALE) {
      navHeld.current = false;
      clearTimeout(navTimer.current);
      setNavAwake(false);
      return;
    }
    setNavAwake(true);
    idleNav();
  }, [zoom]);

  // Not useEffect: a pending one replays an older page's URL on the next render and loops forever.
  useLayoutEffect(() => {
    navigate(urlFor(first), true);
  }, [book.slug, first]);

  useEffect(() => {
    document.title = book.title;
  }, [book.title]);

  useEffect(() => showPage(book, first), [book, first]);

  const scrubbing = scrub !== null;
  useEffect(() => {
    if (!scrubbing) return;
    pausePreload(true);
    return () => pausePreload(false);
  }, [scrubbing]);

  useEffect(() => {
    if (scrubbing) return;
    const urls = (indexes: number[]): string[] =>
      indexes.flatMap((i) => units[i] ?? []).map((p) => imageUrl(book, book.pages[p]!));
    preload(urls([at, at + 1, at + 2, at - 1, at + 3, at + 4]), true);
    keepDecoded(urls([at, at + 1, at - 1, at + 2]));
    const rest = Array.from({ length: units.length }, (_, n) => (at + 5 + n) % units.length);
    whenIdle(() => preload(urls(rest)));
  }, [book, at, double, scrubbing]);

  useEffect(
    () => () => {
      keepDecoded([]);
      clearTimeout(scrubTimer.current);
    },
    [],
  );

  useEffect(() => {
    addEventListener("resize", resetZoom);
    return () => removeEventListener("resize", resetZoom);
  }, []);

  useEffect(() => {
    const stage = stageRef.current!;
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      const { dx, dy } = wheelDelta(e);
      if (Math.abs(dx) <= Math.abs(dy)) {
        zoomBy(Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX, e.clientY);
        return;
      }
      if (zoom) {
        setZoom((z) => z && clampZoom({ ...z, x: z.x - dx }));
        return;
      }
      const turn = sideways.current(dx);
      if (turn > 0) toRight();
      else if (turn < 0) toLeft();
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const actions: Record<string, () => void> = {
        ArrowRight: toRight,
        ArrowLeft: toLeft,
        d: toRight,
        a: toLeft,
        " ": e.shiftKey ? prev : next,
        PageDown: next,
        ArrowDown: next,
        j: next,
        PageUp: prev,
        ArrowUp: prev,
        k: prev,
        Home: () => go(0),
        End: () => go(units.length - 1),
        Escape: () => closeTo(shelfFor(book), first),
        f: toggleFullscreen,
        s: switchLayout,
        r: switchDirection,
        v: () => toggleScroll(book),
        "+": () => zoomBy(KEY_ZOOM),
        "=": () => zoomBy(KEY_ZOOM),
        "-": () => zoomBy(1 / KEY_ZOOM),
        "0": resetZoom,
      };
      const action = actions[e.key];
      if (!action) return;
      e.preventDefault();
      action();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  });

  const endPointer = (id: number, x: number, y: number): void => {
    if (!pointers.current.delete(id)) return;
    const g = gesture.current;
    if (g?.kind === "pinch") {
      lastGesture.current = performance.now();
      const rest = [...pointers.current.values()][0];
      gesture.current = rest
        ? { kind: "drag", x0: rest.x, y0: rest.y, z0: zoom, moved: true }
        : null;
    } else if (g?.kind === "drag") {
      gesture.current = null;
      if (g.moved) lastGesture.current = performance.now();
      const dx = x - g.x0;
      const dy = y - g.y0;
      if (!g.z0 && Math.abs(dx) >= SWIPE_PX && Math.abs(dx) > Math.abs(dy)) {
        if (dx < 0) toRight();
        else toLeft();
      }
    }
    if (pointers.current.size === 0) setMoving(false);
  };

  const shown = rtl ? unit.toReversed() : unit;
  const enterFrom = turn === null ? undefined : (turn === "next") !== rtl ? "right" : "left";

  return (
    <div class="reader" data-controls={controls.shown}>
      <main
        class="stage"
        ref={stageRef}
        data-count={shown.length}
        data-enter={enterFrom}
        data-zoomed={zoom !== null || undefined}
        data-moving={moving || undefined}
        onPointerDown={(e) => {
          if (e.pointerType === "mouse" && e.button !== 0) return;
          // A mouse is one pointer, so anything left over is a release this element never saw.
          if (e.pointerType === "mouse") pointers.current.clear();
          pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          const [a, b] = [...pointers.current.values()];
          gesture.current =
            a && b
              ? {
                  kind: "pinch",
                  d0: distance(a, b),
                  mx: (a.x + b.x) / 2,
                  my: (a.y + b.y) / 2,
                  z0: zoom ?? frame(),
                }
              : {
                  kind: "drag",
                  x0: e.clientX,
                  y0: e.clientY,
                  z0: zoom,
                  moved: false,
                };
        }}
        onPointerMove={(e) => {
          if (!pointers.current.has(e.pointerId)) {
            if (e.pointerType === "mouse") {
              controls.reveal();
              if (navAwake) idleNav();
            }
            return;
          }
          pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          const g = gesture.current;
          if (g?.kind === "pinch") {
            const [a, b] = [...pointers.current.values()];
            if (!a || !b) return;
            const s = Math.min(Math.max((g.z0.s * distance(a, b)) / g.d0, 1), MAX_SCALE);
            const k = s / g.z0.s;
            const mx = (a.x + b.x) / 2;
            const my = (a.y + b.y) / 2;
            setMoving(true);
            setZoom(
              unlessUnzoomed(
                clampZoom({ ...g.z0, s, x: mx - (g.mx - g.z0.x) * k, y: my - (g.my - g.z0.y) * k }),
              ),
            );
            return;
          }
          if (g?.kind !== "drag") return;
          const dx = e.clientX - g.x0;
          const dy = e.clientY - g.y0;
          if (!g.moved && Math.hypot(dx, dy) > DRAG_PX) {
            g.moved = true;
            e.currentTarget.setPointerCapture(e.pointerId);
          }
          if (g.moved && g.z0) {
            setMoving(true);
            setZoom(clampZoom({ ...g.z0, x: g.z0.x + dx, y: g.z0.y + dy }));
          }
        }}
        onPointerUp={(e) => endPointer(e.pointerId, e.clientX, e.clientY)}
        onPointerCancel={(e) => endPointer(e.pointerId, e.clientX, e.clientY)}
        onClick={(e) => {
          if (performance.now() - lastGesture.current < 350) return;
          const x = e.clientX / innerWidth;
          if (zoom === null && x < 1 / 3) toLeft();
          else if (zoom === null && x > 2 / 3) toRight();
          else if (controls.shown) controls.conceal();
          else controls.reveal();
        }}
      >
        <div
          class="spread"
          ref={spreadRef}
          style={
            zoom
              ? { transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.s})` }
              : undefined
          }
        >
          {shown.map((i, n) => {
            const p = book.pages[i]!;
            const side = shown.length === 2 ? (n === 0 ? "left" : "right") : undefined;
            const src = imageUrl(book, p);
            return (
              <img
                key={p.file}
                class="page"
                data-side={side}
                data-page={i}
                style={{
                  "--r": p.w && p.h ? p.w / p.h : 2 / 3,
                  ...(isPreloaded(src) ? {} : placeholder(book, p)),
                }}
                src={zoom ? originalUrl(book, p) : src}
                decoding="async"
                onLoad={markLoaded}
                width={p.w || undefined}
                height={p.h || undefined}
                alt=""
                draggable={false}
              />
            );
          })}
        </div>
        {scrub && (
          <Filmstrip
            book={book}
            units={units}
            rtl={rtl}
            from={scrub.from}
            target={scrub.target}
            released={scrub.released}
            onSettled={() => setScrub(null)}
          />
        )}
      </main>
      {canHover.value && zoom && zoom.s >= NAVIGATOR_SCALE && (
        <Navigator
          zoom={zoom}
          visible={navAwake}
          onHold={(held) => {
            navHeld.current = held;
            idleNav();
          }}
          thumbs={shown.map((i) => thumbUrl(book, book.pages[i]!))}
          onCenter={(cx, cy, dragging) => {
            setMoving(dragging);
            setZoom((z) => z && centerOn(z, cx, cy));
          }}
          onReset={resetZoom}
        />
      )}
      <Bar
        book={book}
        controls={controls}
        position={scrub ? scrub.target : at}
        count={units.length}
        onSeek={scrubTo}
        onSeekEnd={endScrub}
        page={(scrub ? units[scrub.target]![0]! : first) + 1}
        zoomed={zoom !== null}
        paged={{ double, onDirection: switchDirection, onLayout: switchLayout }}
      />
    </div>
  );
}
