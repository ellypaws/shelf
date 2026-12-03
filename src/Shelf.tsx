import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { CSSProperties, TargetedFocusEvent, TargetedMouseEvent } from "preact";
import { Layers } from "lucide-preact";
import { books, canHover, isRtl, navigate, path, portrait, viewport } from "./state.ts";
import { isPreloaded, preload, preloaded, whenIdle } from "./preload.ts";
import { imageUrl, thumbUrl, type Book } from "./types.ts";
import { ThemeButton } from "./Controls.tsx";
import { inScope, lastScope, parentScope, shelfHref } from "./routes.ts";
import { openFrom } from "./transition.ts";
import { useDragScroll } from "./dragScroll.ts";
import { showPage, showStaticIcon } from "./favicon.ts";
import { Pile, pileSpill } from "./Pile.tsx";
import Counter from "./components/Counter/Counter.tsx";
import GradualBlur from "./components/GradualBlur/GradualBlur.tsx";

const GAP = 0.18;
const COLUMN_GAP = 0.06;
const META = 36;
const PILE_CARD = 0.72;
const PILE_SPREAD = 1.2;
const PILE_BELOW = 0.42;
const LONG_PRESS_MS = 450;
const PRESS_SLOP = 10;

type Box = { x: number; y: number; w: number; h: number };

type Item = {
  w: number;
  h: number;
  book: Box;
  pile?: { box: Box; card: { w: number; h: number } };
  meta?: Box;
};

/**
 * Sizes books so the whole row fits when it can. When it can't, books take the full height,
 * narrow enough that the next one peeks in, and the row scrolls sideways. Hover devices reserve
 * one book width so an opened leaf never overlaps its neighbours.
 */
const bookWidth = (
  count: number,
  aspect: number,
  cw: number,
  ch: number,
  hover: boolean,
): { width: number; fits: boolean } => {
  const largest = ch / aspect;
  const comfortable = Math.min(largest, cw * 0.8);
  const fitAll = cw / (count + (hover ? 1 : 0) + (count - 1) * GAP);
  return fitAll >= comfortable
    ? { width: Math.min(fitAll, largest), fits: true }
    : { width: comfortable, fits: false };
};

const coverAspect = (book: Book): number => {
  const cover = book.pages[0]!;
  return cover.w && cover.h ? cover.h / cover.w : 1.5;
};

const plain = (w: number, aspect: number): Item => {
  const box = { x: 0, y: 0, w, h: w * aspect };
  return { w, h: box.h, book: box };
};

/**
 * The featured book opens to its first spread with the remaining pages piled beside it, or below
 * it when the screen is too narrow for that, whichever lets the spread grow larger. A vertical
 * shelf shows the cover alone and piles every other page below it.
 */
const featureItem = (book: Book, rtl: boolean, cw: number, ch: number, vertical: boolean): Item => {
  const a = coverAspect(book);
  const leaves = shownLeaves(book, vertical);
  const piled = book.pages.length > leaves;

  if (vertical) {
    const fw = columnWidth(cw, ch, a);
    const fh = fw * a;
    const card = { h: fh * PILE_BELOW, w: (fh * PILE_BELOW) / a };
    const pw = card.w * PILE_SPREAD;
    return {
      w: fw,
      h: fh + META + (piled ? card.h + pileSpill(card, true) : 0),
      book: { x: 0, y: 0, w: fw, h: fh },
      pile: piled ? { box: { x: (fw - pw) / 2, y: fh + META, w: pw, h: card.h }, card } : undefined,
      meta: { x: 0, y: fh, w: fw, h: META },
    };
  }

  const pileSide = piled ? PILE_CARD * PILE_SPREAD + GAP : 0;
  const side = Math.min((ch - META * 2) / a, (cw * 0.98) / (leaves + pileSide));
  // The spill grows with the cover, so its share of one cover height sizes the whole column.
  const spill = pileSpill({ h: PILE_BELOW, w: PILE_BELOW / a }, false);
  const below = piled
    ? Math.min(cw / leaves, (ch - META * 1.5) / (a * (1 + PILE_BELOW + spill)))
    : 0;

  if (!piled || side >= below * 0.85) {
    const fw = side;
    const fh = fw * a;
    const spread = fw * leaves;
    const gap = fw * GAP * 0.6;
    const card = { w: fw * PILE_CARD, h: fw * PILE_CARD * a };
    const pw = piled ? card.w * PILE_SPREAD : 0;
    const w = spread + (piled ? gap + pw : 0);
    return {
      w,
      h: fh,
      book: { x: rtl ? w - fw : 0, y: 0, w: fw, h: fh },
      pile: piled ? { box: { x: rtl ? 0 : spread + gap, y: (fh - card.h) / 2, w: pw, h: card.h }, card } : undefined,
      meta: { x: rtl ? w - spread : 0, y: fh, w: spread, h: META },
    };
  }

  const fw = below;
  const fh = fw * a;
  const w = fw * leaves;
  const card = { h: fh * PILE_BELOW, w: (fh * PILE_BELOW) / a };
  const pw = card.w * PILE_SPREAD;
  return {
    w,
    h: fh + META + card.h + fh * spill,
    book: { x: rtl ? w - fw : 0, y: 0, w: fw, h: fh },
    pile: { box: { x: (w - pw) / 2, y: fh + META, w: pw, h: card.h }, card },
    meta: { x: 0, y: fh, w, h: META },
  };
};

/** The widest a book gets in the vertical shelf, leaving the next one room to peek in. */
const columnWidth = (cw: number, ch: number, aspect: number): number => Math.min(cw, (ch * 0.92) / aspect);

const shownLeaves = (book: Book, vertical: boolean): number =>
  !vertical && book.pages.length > 1 ? 2 : 1;

const place = (box: Box): CSSProperties => ({
  left: `${box.x}px`,
  top: `${box.y}px`,
  width: `${box.w}px`,
  height: `${box.h}px`,
});

const fullPages = (book: Book, count = 2): string[] =>
  book.pages.slice(0, count).map((p) => imageUrl(book, p));

type Props = {
  /** Folder path whose books, at any depth, the shelf shows. Empty for every book. */
  scope: string;
  featured: Book | null;
};

export function Shelf({ scope, featured }: Props) {
  const list = (books.value ?? []).filter((b) => b.pages.length > 0 && inScope(b, scope));
  const feature = (book: Book | null): void => navigate(shelfHref(scope, book), true);
  const [opened, setOpened] = useState<string | null>(null);
  const shelfRef = useRef<HTMLElement>(null);
  const featuredRef = useRef<HTMLDivElement>(null);
  const settled = useRef(new Set<string>());
  const scheduled = useRef(false);
  const press = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
  const pressed = useRef(false);
  const total = list.reduce((n, b) => n + Math.min(b.pages.length, 2), 0);
  const featuredSlug = featured?.slug ?? null;

  const settle = (url: string): void => {
    settled.current.add(url);
    if (scheduled.current || settled.current.size < total) return;
    scheduled.current = true;
    whenIdle(() => preload(list.flatMap((b) => fullPages(b))));
  };

  const vertical = portrait.value;
  useDragScroll(shelfRef, vertical ? "y" : "x");

  const reveal = (book: Book): void => {
    preload(fullPages(book), true);
    if (!vertical && book.pages.length > 1 && book.slug !== featuredSlug) setOpened(book.slug);
  };

  const toggle = (book: Book): void => feature(book.slug === featuredSlug ? null : book);

  const cancelPress = (): void => {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
  };

  const here = path.value;
  useLayoutEffect(() => {
    lastScope.value = scope;
    navigate(shelfHref(scope, featured), true);
  }, [here, scope, featured]);

  useEffect(() => {
    document.title = featured?.title ?? (scope.split("/").at(-1) || "Read");
  }, [featured?.title, scope]);

  useEffect(() => (featured ? showPage(featured, 0) : showStaticIcon()), [featured]);

  useEffect(() => {
    if (featured) preload(fullPages(featured, featured.pages.length), true);
  }, [featured]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const at = list.findIndex((b) => b.slug === featuredSlug);
      const step = (d: number): void => {
        const i = at < 0 ? (d > 0 ? 0 : list.length - 1) : at + d;
        const book = list[Math.min(Math.max(i, 0), list.length - 1)];
        if (book) feature(book);
      };
      const actions: Record<string, () => void> = {
        ArrowRight: () => step(1),
        ArrowLeft: () => step(-1),
        ArrowDown: () => step(1),
        ArrowUp: () => step(-1),
        Escape: () =>
          featured || !scope ? feature(null) : navigate(shelfHref(parentScope(scope), null)),
      };
      const focused = document.activeElement;
      if (featured && e.key === "Enter" && !(focused instanceof HTMLAnchorElement || focused instanceof HTMLButtonElement)) {
        actions.Enter = () => navigate(`/${featured.slug}`);
      }
      const action = actions[e.key];
      if (!action) return;
      e.preventDefault();
      action();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  });

  const hover = canHover.value && !vertical;
  const { w: vw, h: vh } = viewport.value;
  const pad = Math.min(Math.max(8, Math.min(vw, vh) * 0.025), 20);
  const cw = vw - pad * 2;
  const ch = vh - pad * 2;
  const aspect = Math.min(Math.max(1, ...list.map(coverAspect)), 2);
  const row = vertical
    ? { width: columnWidth(cw, ch, aspect), fits: false }
    : bookWidth(list.length, aspect, cw, ch, hover);
  const base = row.width;
  const items = list.map((b) =>
    b.slug === featuredSlug ? featureItem(b, isRtl(b), cw, ch, vertical) : null,
  );
  const featuredItem = items.find((it) => it !== null);
  // Other books step back while one is featured, so it stands out even when it can't grow.
  const width = featuredItem ? Math.min(base, featuredItem.book.w * 0.62) : base;
  const layout = items.map((it, i) => it ?? plain(width, coverAspect(list[i]!)));
  const gap = width * (vertical ? COLUMN_GAP : GAP);
  const openAt = list.findIndex((b) => b.slug === opened && b.slug !== featuredSlug);
  // A row that fits keeps an opened spread centred. A scrolling row only ever pushes books
  // right, since anything moved left of the start could not be scrolled back into view.
  const edge = pad + (hover && row.fits ? width / 2 : 0);
  const trailing = pad + (hover ? (row.fits ? width / 2 : width) : 0);
  const openRtl = openAt >= 0 && isRtl(list[openAt]!);
  const shiftAt = (i: number): number => {
    if (openAt < 0) return 0;
    if (row.fits) return i < openAt ? -0.5 : i > openAt ? 0.5 : openRtl ? 0.5 : -0.5;
    return i > openAt || (i === openAt && openRtl) ? 1 : 0;
  };
  const featureAt = list.findIndex((b) => b.slug === featuredSlug);

  const placed = useRef(false);
  const focusOn = (behavior: ScrollBehavior = "smooth"): void => {
    const el = shelfRef.current;
    if (!el || featureAt < 0) return;
    const before = layout.slice(0, featureAt);
    if (vertical) {
      const top = pad + before.reduce((y, it) => y + it.h + gap, 0);
      const h = layout[featureAt]!.h;
      // Too tall to centre means the cover would be cut, so the cover's top edge leads instead.
      const y = h + pad * 2 > el.clientHeight ? top - pad : top + h / 2 - el.clientHeight / 2;
      el.scrollTo({ top: Math.max(0, y), behavior });
      return;
    }
    const center = edge + before.reduce((x, it) => x + it.w + gap, 0) + layout[featureAt]!.w / 2;
    el.scrollTo({ left: Math.max(0, center - el.clientWidth / 2), behavior });
  };

  // A shelf that opens already featuring a book starts centred on it rather than scrolling there.
  useLayoutEffect(() => {
    focusOn(placed.current ? "smooth" : "instant");
    placed.current = true;
    const el = featuredRef.current;
    if (!el) return;
    const onEnd = (e: TransitionEvent): void => {
      if (e.target === el && e.propertyName === "width") focusOn();
    };
    el.addEventListener("transitionend", onEnd);
    return () => el.removeEventListener("transitionend", onEnd);
  }, [featuredSlug, vw, vh, vertical]);

  // Reading the signal re-renders the shelf as preloads finish.
  void preloaded.value;
  const progress = featured
    ? fullPages(featured, featured.pages.length).filter(isPreloaded).length / featured.pages.length
    : 0;

  return (
    <>
      <div class="shelf-frame">
        <main
          class="shelf"
          ref={shelfRef}
          data-vertical={vertical || undefined}
          onClick={(e) => {
            const target = e.target as Element;
            if (target === e.currentTarget || target.classList.contains("track")) feature(null);
          }}
        >
          <div
            class="track"
            style={{ gap: `${gap}px`, padding: `${pad}px ${trailing}px ${pad}px ${edge}px` }}
            onPointerLeave={() => setOpened(null)}
          >
            {list.map((book, i) => {
              const item = layout[i]!;
              const isFeatured = book.slug === featuredSlug;
              const cover = book.pages[0]!;
              const second = book.pages[1];
              const rtl = isRtl(book);
              const shift = shiftAt(i);
              const coverThumb = thumbUrl(book, cover);
              const secondThumb = second && thumbUrl(book, second);
              const coverFull = imageUrl(book, cover);
              const secondFull = second && imageUrl(book, second);
              return (
                <div
                  key={book.slug}
                  ref={isFeatured ? featuredRef : undefined}
                  class="item"
                  data-featured={isFeatured || undefined}
                  data-open={openAt === i || undefined}
                  style={{
                    width: `${item.w}px`,
                    height: `${item.h}px`,
                    translate: `${shift * width}px 0`,
                    "--i": Math.min(i, 12),
                  }}
                >
                  <a
                    class="book"
                    href={`/${book.slug}`}
                    aria-label={book.title}
                    draggable={false}
                    data-rtl={rtl || undefined}
                    data-open={(isFeatured && !vertical) || openAt === i || undefined}
                    style={place(item.book)}
                    onClick={(e: TargetedMouseEvent<HTMLAnchorElement>) => {
                      if (pressed.current) {
                        pressed.current = false;
                        e.preventDefault();
                        return;
                      }
                      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                      e.preventDefault();
                      openFrom(e.currentTarget.querySelector(".cover"), `/${book.slug}`, 0);
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      if (pressed.current) return;
                      toggle(book);
                    }}
                    onPointerDown={(e) => {
                      pressed.current = false;
                      if (e.pointerType !== "touch") return;
                      cancelPress();
                      press.current = {
                        x: e.clientX,
                        y: e.clientY,
                        timer: setTimeout(() => {
                          press.current = null;
                          pressed.current = true;
                          navigator.vibrate?.(8);
                          toggle(book);
                        }, LONG_PRESS_MS),
                      };
                    }}
                    onPointerMove={(e) => {
                      const p = press.current;
                      if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > PRESS_SLOP) cancelPress();
                    }}
                    onPointerUp={cancelPress}
                    onPointerCancel={cancelPress}
                    onPointerEnter={(e) => e.pointerType !== "touch" && reveal(book)}
                    onFocus={(e: TargetedFocusEvent<HTMLAnchorElement>) => {
                      if (e.currentTarget.matches(":focus-visible")) feature(book);
                    }}
                  >
                    <img
                      class="cover"
                      src={isPreloaded(coverFull) ? coverFull : coverThumb}
                      decoding="async"
                      alt=""
                      draggable={false}
                      onLoad={() => settle(coverThumb)}
                      onError={() => settle(coverThumb)}
                    />
                    {secondThumb && (
                      <span class="leaf">
                        <img
                          src={secondFull && isPreloaded(secondFull) ? secondFull : secondThumb}
                          decoding="async"
                          alt=""
                          draggable={false}
                          onLoad={() => settle(secondThumb)}
                          onError={() => settle(secondThumb)}
                        />
                      </span>
                    )}
                  </a>
                  {isFeatured && item.pile && (
                    <Pile
                      book={book}
                      from={shownLeaves(book, vertical)}
                      rtl={rtl}
                      centered={vertical}
                      card={item.pile.card}
                      style={place(item.pile.box)}
                    />
                  )}
                  {isFeatured && item.meta && (
                    <div class="meta" style={place(item.meta)} data-rtl={rtl || undefined}>
                      <span
                        class="progress"
                        role="progressbar"
                        aria-label="Preloaded"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={Math.round(progress * 100)}
                        data-done={progress >= 1 || undefined}
                      >
                        <span style={{ transform: `scaleX(${progress})` }} />
                      </span>
                      <span class="count">
                        <Layers aria-hidden="true" />
                        <Counter value={book.pages.length} fontSize="inherit" fade={0.25} />
                      </span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </main>
        {(vertical ? (["top", "bottom"] as const) : (["left", "right"] as const)).map((edgeSide) => (
          <GradualBlur
            key={edgeSide}
            position={edgeSide}
            height={pad + 32}
            strength={1}
            layers={6}
            autoHide
            zIndex={3}
          />
        ))}
      </div>
      <nav class="corner">
        <ThemeButton />
      </nav>
    </>
  );
}

