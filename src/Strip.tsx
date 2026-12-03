import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { navigate, setStripScale, stripScale, toggleScroll, viewport } from "./state.ts";
import { isPreloaded, pausePreload, preload, whenIdle } from "./preload.ts";
import { Bar, toggleFullscreen, useControls } from "./Bar.tsx";
import { shelfFor } from "./routes.ts";
import { closeTo } from "./transition.ts";
import { sidewaysTurns, wheelDelta } from "./wheel.ts";
import { useDragScroll } from "./dragScroll.ts";
import { glide, scrubSpeed, trackSpeed } from "./scrub.ts";
import { showPage } from "./favicon.ts";
import { imageUrl, markLoaded, originalUrl, placeholder, SCREEN_WIDTH, type Book } from "./types.ts";

/** Widest a page gets in the scroll layout before zooming, so a desktop page stays readable. */
const FIT_WIDTH = 900;
const KEY_ZOOM = 1.15;
const PLACEHOLDER_RANGE = 3;
const SCROLL_STEP = 0.85;
/** The page crossing this fraction of the screen height counts as the current page. */
const READ_LINE = 0.3;

type Props = { book: Book; page: number };

/** Every page of a book joined top to bottom, for webtoons and long reads. */
export function Strip({ book, page }: Props) {
  const controls = useControls();
  const [at, setAt] = useState(page);
  const ref = useRef<HTMLElement>(null);
  const anchor = useRef<{ x: number; y: number; cx: number; cy: number } | null>(null);
  const sideways = useRef(sidewaysTurns());
  const [gliding, setGliding] = useState<number | null>(null);
  const glider = useRef({ target: 0, pos: 0, raf: 0, speed: scrubSpeed(0) });
  const lastTop = useRef(0);
  const pages = book.pages;
  const scale = stripScale.value;
  const width = Math.round(Math.min(viewport.value.w, FIT_WIDTH) * scale);
  useDragScroll(ref, "both");

  const images = (): HTMLImageElement[] => [...ref.current!.querySelectorAll<HTMLImageElement>("img")];
  const urlFor = (i: number): string => (i === 0 ? `/${book.slug}` : `/${book.slug}/${i + 1}`);

  const seek = (i: number, smooth = false): void => {
    const img = images()[Math.min(Math.max(i, 0), pages.length - 1)];
    if (img) ref.current!.scrollTo({ top: img.offsetTop, behavior: smooth ? "smooth" : "instant" });
  };

  /** Scrolls toward page i from the scrubber, following it as it keeps moving. */
  const glideTo = (i: number): void => {
    const g = glider.current;
    const to = Math.min(Math.max(i, 0), pages.length - 1);
    g.speed = trackSpeed(g.raf ? g.speed : scrubSpeed(at), to);
    g.target = to;
    setGliding(to);
    if (g.raf) return;
    g.pos = ref.current!.scrollTop;
    let last = performance.now();
    const tick = (now: number): void => {
      const el = ref.current;
      const img = el && images()[g.target];
      if (!el || !img) {
        g.raf = 0;
        setGliding(null);
        return;
      }
      g.pos = glide(g.pos, img.offsetTop, now - last, g.speed, now);
      last = now;
      if (Math.abs(img.offsetTop - g.pos) < 1) {
        el.scrollTop = img.offsetTop;
        g.raf = 0;
        setGliding(null);
        return;
      }
      el.scrollTop = g.pos;
      g.raf = requestAnimationFrame(tick);
    };
    g.raf = requestAnimationFrame(tick);
  };

  const scrollBy = (direction: number): void => {
    const el = ref.current!;
    el.scrollBy({ top: direction * el.clientHeight * SCROLL_STEP, behavior: "smooth" });
  };

  const next = (): void => seek(at + 1, true);
  const prev = (): void => {
    const img = images()[at];
    if (img && ref.current!.scrollTop > img.offsetTop + 8) seek(at, true);
    else seek(at - 1, true);
  };

  /** Changes page width while keeping the point under (cx, cy) in place. */
  const zoomTo = (value: number, cx?: number, cy?: number): void => {
    const el = ref.current!;
    const x = cx ?? el.clientWidth / 2;
    const y = cy ?? el.clientHeight / 2;
    anchor.current = {
      x: (el.scrollLeft + x) / el.scrollWidth,
      y: (el.scrollTop + y) / el.scrollHeight,
      cx: x,
      cy: y,
    };
    setStripScale(value);
  };

  useLayoutEffect(() => seek(page), []);

  useLayoutEffect(() => {
    const a = anchor.current;
    const el = ref.current;
    if (!a || !el) return;
    anchor.current = null;
    el.scrollLeft = a.x * el.scrollWidth - a.cx;
    el.scrollTop = a.y * el.scrollHeight - a.cy;
  }, [width]);

  useEffect(() => {
    document.title = book.title;
  }, [book.title]);

  useEffect(() => showPage(book, at), [book, at]);

  const isGliding = gliding !== null;
  useEffect(() => {
    if (!isGliding) return;
    pausePreload(true);
    return () => pausePreload(false);
  }, [isGliding]);

  // Touching or wheeling the strip takes over from a glide in progress.
  useEffect(() => {
    const el = ref.current!;
    const stop = (): void => {
      const g = glider.current;
      if (!g.raf) return;
      cancelAnimationFrame(g.raf);
      g.raf = 0;
      setGliding(null);
    };
    el.addEventListener("pointerdown", stop);
    el.addEventListener("wheel", stop, { passive: true });
    return () => {
      cancelAnimationFrame(glider.current.raf);
      el.removeEventListener("pointerdown", stop);
      el.removeEventListener("wheel", stop);
    };
  }, []);

  useEffect(() => {
    const urls = pages.map((p) => imageUrl(book, p));
    preload(urls.slice(page, page + 4), true);
    whenIdle(() => preload([...urls.slice(page + 4), ...urls.slice(0, page).reverse()]));
  }, [book]);

  useEffect(() => {
    const el = ref.current!;
    let frame = 0;
    const onScroll = (): void => {
      const top = el.scrollTop;
      if (top - lastTop.current > 8 && !glider.current.raf) controls.conceal();
      lastTop.current = top;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const line = el.scrollTop + el.clientHeight * READ_LINE;
        const imgs = images();
        let lo = 0;
        let hi = imgs.length - 1;
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2);
          if (imgs[mid]!.offsetTop <= line) lo = mid;
          else hi = mid - 1;
        }
        setAt(lo);
        navigate(urlFor(lo), true);
      });
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("scroll", onScroll);
    };
  }, []);

  useEffect(() => {
    const el = ref.current!;
    const onWheel = (e: WheelEvent): void => {
      const { dx, dy } = wheelDelta(e);
      if (e.ctrlKey) {
        e.preventDefault();
        zoomTo(scale * Math.exp(-dy * 0.003), e.clientX, e.clientY);
        return;
      }
      if (Math.abs(dx) <= Math.abs(dy) || el.scrollWidth > el.clientWidth) return;
      e.preventDefault();
      const turn = sideways.current(dx);
      if (turn > 0) next();
      else if (turn < 0) prev();
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const actions: Record<string, () => void> = {
        ArrowDown: () => scrollBy(1),
        j: () => scrollBy(1),
        PageDown: () => scrollBy(1),
        " ": () => scrollBy(e.shiftKey ? -1 : 1),
        ArrowUp: () => scrollBy(-1),
        k: () => scrollBy(-1),
        PageUp: () => scrollBy(-1),
        ArrowRight: next,
        d: next,
        ArrowLeft: prev,
        a: prev,
        Home: () => seek(0),
        End: () => seek(pages.length - 1),
        Escape: () => closeTo(shelfFor(book), at),
        f: toggleFullscreen,
        v: () => toggleScroll(book),
        "+": () => zoomTo(scale * KEY_ZOOM),
        "=": () => zoomTo(scale * KEY_ZOOM),
        "-": () => zoomTo(scale / KEY_ZOOM),
        "0": () => zoomTo(1),
      };
      const action = actions[e.key];
      if (!action) return;
      e.preventDefault();
      action();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  });

  return (
    <div class="reader" data-controls={controls.shown}>
      <main
        class="strip"
        ref={ref}
        onPointerMove={(e) => e.pointerType === "mouse" && controls.reveal()}
        onClick={() => (controls.shown ? controls.conceal() : controls.reveal())}
      >
        <div class="strip-column">
          {pages.map((p, i) => {
            const src = imageUrl(book, p);
            return (
              <img
                key={p.file}
                data-page={i}
                src={width * devicePixelRatio > SCREEN_WIDTH ? originalUrl(book, p) : src}
                onLoad={markLoaded}
                alt=""
                loading="lazy"
                decoding="async"
                draggable={false}
                style={{
                  width: `${width}px`,
                  aspectRatio: p.w && p.h ? `${p.w} / ${p.h}` : "2 / 3",
                  // Only pages near the reading position, so a long strip doesn't fetch every thumbnail.
                  ...(Math.abs(i - at) <= PLACEHOLDER_RANGE && !isPreloaded(src) ? placeholder(book, p) : {}),
                }}
              />
            );
          })}
        </div>
      </main>
      <Bar
        book={book}
        controls={controls}
        position={gliding ?? at}
        count={pages.length}
        onSeek={glideTo}
        page={(gliding ?? at) + 1}
      />
    </div>
  );
}
