import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { CSSProperties, TargetedFocusEvent, TargetedMouseEvent } from "preact";
import { ArrowRight, Layers, Library } from "lucide-preact";
import { books, canHover, fromHistory, isRtl, navigate, path, portrait, viewport } from "./state.ts";
import { isPreloaded, preload, preloaded, whenIdle } from "./preload.ts";
import { imageUrl, thumbUrl, type Book, type Collection, type Page } from "./types.ts";
import { ThemeButton } from "./Controls.tsx";
import { collectionAt, inScope, lastScope, parentScope, shelfHref } from "./routes.ts";
import { openFrom } from "./transition.ts";
import { useDragScroll } from "./dragScroll.ts";
import { showPage, showStaticIcon } from "./favicon.ts";
import { BOOK_SPREAD, Pile, pileSpill, type PileCard } from "./Pile.tsx";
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
/** Room for the arrow that opens a collection, in the row and in the vertical shelf. */
const OPENER = 128;
const OPENER_VERTICAL = 64;

type Box = { x: number; y: number; w: number; h: number };

type Item = {
  w: number;
  h: number;
  book: Box;
  pile?: { box: Box; card: { w: number; h: number } };
  meta?: Box;
  open?: Box;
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

type Feature = {
  /** Cover aspect, height over width. */
  a: number;
  leaves: number;
  piled: boolean;
  /** Width of the pile's box in card widths. */
  spread: number;
  rtl: boolean;
  /** Room after the pile, or after the spread without one, for the arrow that opens a collection. */
  opener: number;
};

/**
 * The featured book opens to its first spread with the remaining pages piled beside it, or below
 * it when the screen is too narrow for that, whichever lets the spread grow larger. A vertical
 * shelf shows the cover alone and piles every other page below it.
 */
const featureItem = (
  { a, leaves, piled, spread, rtl, opener }: Feature,
  cw: number,
  ch: number,
  vertical: boolean,
): Item => {
  if (vertical) {
    const fw = columnWidth(cw, ch, a);
    const fh = fw * a;
    const card = { h: fh * PILE_BELOW, w: (fh * PILE_BELOW) / a };
    const pw = piled ? card.w * spread : 0;
    const px = (fw - pw - opener) / 2;
    const top = fh + META;
    return {
      w: fw,
      h: top + (piled ? card.h + pileSpill(card, true) : opener),
      book: { x: 0, y: 0, w: fw, h: fh },
      pile: piled ? { box: { x: px, y: top, w: pw, h: card.h }, card } : undefined,
      meta: { x: 0, y: fh, w: fw, h: META },
      open: opener ? { x: px + pw, y: top, w: opener, h: piled ? card.h : opener } : undefined,
    };
  }

  const pileSide = piled ? PILE_CARD * spread + GAP : 0;
  const side = Math.min((ch - META * 2) / a, (cw * 0.98 - opener) / (leaves + pileSide));
  // The spill grows with the cover, so its share of one cover height sizes the whole column.
  const spill = pileSpill({ h: PILE_BELOW, w: PILE_BELOW / a }, false);
  const below = piled
    ? Math.min(cw / leaves, (ch - META * 1.5) / (a * (1 + PILE_BELOW + spill)))
    : 0;

  if (!piled || side >= below * 0.85) {
    const fw = side;
    const fh = fw * a;
    const open = fw * leaves;
    const gap = fw * GAP * 0.6;
    const card = { w: fw * PILE_CARD, h: fw * PILE_CARD * a };
    const pw = piled ? card.w * spread : 0;
    const w = open + (piled ? gap + pw : 0) + opener;
    return {
      w,
      h: fh,
      book: { x: rtl ? w - fw : 0, y: 0, w: fw, h: fh },
      pile: piled ? { box: { x: rtl ? opener : open + gap, y: (fh - card.h) / 2, w: pw, h: card.h }, card } : undefined,
      meta: { x: rtl ? w - open : 0, y: fh, w: open, h: META },
      open: opener ? { x: rtl ? 0 : w - opener, y: 0, w: opener, h: fh } : undefined,
    };
  }

  const fw = below;
  const fh = fw * a;
  const w = fw * leaves;
  const card = { h: fh * PILE_BELOW, w: (fh * PILE_BELOW) / a };
  const pw = card.w * spread;
  const px = (w - pw - opener) / 2;
  return {
    w,
    h: fh + META + card.h + fh * spill,
    book: { x: rtl ? w - fw : 0, y: 0, w: fw, h: fh },
    pile: { box: { x: px, y: fh + META, w: pw, h: card.h }, card },
    meta: { x: 0, y: fh, w, h: META },
    open: opener ? { x: px + pw, y: fh + META, w: opener, h: card.h } : undefined,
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

/** Where each shelf, by scope, was last scrolled to. */
const scrolled = new Map<string, { left: number; top: number }>();

/** One shelf item: a book, or a collection folded into its lead books. */
type Entry = { key: string; cover: Book; books: Book[]; leads: Book[]; collection?: Collection };

const entriesFor = (list: Book[], scope: string): Entry[] => {
  const out: Entry[] = [];
  for (const b of list) {
    const c = b.collection;
    if (!c || c.path === scope || scope.startsWith(`${c.path}/`)) {
      out.push({ key: b.slug, cover: b, books: [b], leads: [b] });
      continue;
    }
    const last = out.at(-1);
    if (last?.collection?.slug === c.slug) last.books.push(b);
    else out.push({ key: `/${c.slug}`, cover: b, books: [b], leads: [], collection: c });
  }
  for (const e of out) {
    if (!e.collection) continue;
    e.leads = e.books.filter((b) => b.lead);
    if (e.leads.length === 0) e.leads = e.books.slice(0, 1);
    e.cover = e.leads[0]!;
  }
  return out;
};

const STACK_SPREAD = 0.16;

/** Lead covers fanned slightly inside `box`, first on top. */
const stackBox = (box: Box, k: number, n: number): Box => {
  const w = box.w * (1 - STACK_SPREAD);
  const step = n > 1 ? (box.w - w) / (n - 1) : 0;
  return { x: box.x + step * (n - 1 - k), y: box.y + (box.h - w * (box.h / box.w)) / 2, w, h: w * (box.h / box.w) };
};

/** The full image once it has preloaded, the thumbnail until then. */
const sharpest = (book: Book, page: Page): string => {
  const full = imageUrl(book, page);
  return isPreloaded(full) ? full : thumbUrl(book, page);
};

const pageCards = (book: Book, from: number): PileCard[] =>
  book.pages.slice(from).map((p, k) => ({
    key: p.file,
    href: `/${book.slug}/${from + k + 1}`,
    src: sharpest(book, p),
    label: `Page ${from + k + 1}`,
    page: from + k,
  }));

const bookCards = (list: Book[]): PileCard[] =>
  list.map((b) => ({ key: b.slug, href: `/${b.slug}`, src: sharpest(b, b.pages[0]!), label: b.title, page: 0 }));

export function Shelf({ scope, featured }: Props) {
  const list = (books.value ?? []).filter((b) => b.pages.length > 0 && !b.hidden && inScope(b, scope));
  const entries = entriesFor(list, scope);
  const feature = (book: Book | null): void => navigate(shelfHref(scope, book), true);
  const [opened, setOpened] = useState<string | null>(null);
  const shelfRef = useRef<HTMLElement>(null);
  const featuredRef = useRef<HTMLDivElement>(null);
  const settled = useRef(new Set<string>());
  const scheduled = useRef(false);
  const press = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
  const pressed = useRef(false);
  const total = entries.reduce(
    (n, e) => n + (e.collection ? e.leads.length : Math.min(e.cover.pages.length, 2)),
    0,
  );
  const featuredSlug = featured?.slug ?? null;
  const featuredEntry = entries.find((e) => e.books.some((b) => b.slug === featuredSlug));
  const featuredKey = featuredEntry?.key ?? null;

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
    if (!vertical && book.pages.length > 1 && book.slug !== featuredKey) setOpened(book.slug);
  };

  const toggle = (e: Entry): void => feature(e.key === featuredKey ? null : e.cover);

  const cancelPress = (): void => {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
  };

  // Back, forward and returning from a book restore where this shelf was. Opening a shelf inside
  // the last one starts it at the beginning.
  const [restore] = useState(() => {
    const prev = lastScope.peek();
    const deeper = scope !== prev && (prev === "" || scope.startsWith(`${prev}/`));
    return fromHistory() || !deeper;
  });

  const here = path.value;
  useLayoutEffect(() => {
    lastScope.value = scope;
    navigate(shelfHref(scope, featured), true);
  }, [here, scope, featured]);

  useEffect(() => {
    document.title =
      featuredEntry?.collection?.title ?? featured?.title ?? (collectionAt(scope)?.title || scope.split("/").at(-1) || "Read");
  }, [featuredEntry?.collection?.title, featured?.title, scope]);

  useEffect(() => (featured ? showPage(featured, 0) : showStaticIcon()), [featured]);

  useEffect(() => {
    if (featured) preload(fullPages(featured, featured.pages.length), true);
  }, [featured]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const at = entries.findIndex((en) => en.key === featuredKey);
      const step = (d: number): void => {
        const i = at < 0 ? (d > 0 ? 0 : entries.length - 1) : at + d;
        const entry = entries[Math.min(Math.max(i, 0), entries.length - 1)];
        if (entry) feature(entry.cover);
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
        const c = featuredEntry?.collection;
        actions.Enter = () => navigate(c ? shelfHref(c.path, null) : `/${featured.slug}`);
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
  const aspect = Math.min(Math.max(1, ...entries.map((e) => coverAspect(e.cover))), 2);
  const row = vertical
    ? { width: columnWidth(cw, ch, aspect), fits: false }
    : bookWidth(entries.length, aspect, cw, ch, hover);
  const base = row.width;
  const featureFor = (e: Entry): Item => {
    const a = coverAspect(e.cover);
    if (e.collection) {
      const leaves = vertical ? 1 : e.leads.length;
      const piled = e.books.length > leaves;
      return featureItem({ a, leaves, piled, spread: BOOK_SPREAD, rtl: false, opener: vertical ? OPENER_VERTICAL : OPENER }, cw, ch, vertical);
    }
    const leaves = shownLeaves(e.cover, vertical);
    const piled = e.cover.pages.length > leaves;
    return featureItem({ a, leaves, piled, spread: PILE_SPREAD, rtl: isRtl(e.cover), opener: 0 }, cw, ch, vertical);
  };
  const items = entries.map((e) => (e.key === featuredKey ? featureFor(e) : null));
  const featuredItem = items.find((it) => it !== null);
  // Other books step back while one is featured, so it stands out even when it can't grow.
  const width = featuredItem ? Math.min(base, featuredItem.book.w * 0.62) : base;
  const layout = items.map((it, i) => it ?? plain(width, coverAspect(entries[i]!.cover)));
  const gap = width * (vertical ? COLUMN_GAP : GAP);
  const openAt = entries.findIndex((e) => e.key === opened && e.key !== featuredKey);
  // A row that fits keeps an opened spread centred. A scrolling row only ever pushes books
  // right, since anything moved left of the start could not be scrolled back into view.
  const edge = pad + (hover && row.fits ? width / 2 : 0);
  const trailing = pad + (hover ? (row.fits ? width / 2 : width) : 0);
  const openRtl = openAt >= 0 && isRtl(entries[openAt]!.cover);
  const shiftAt = (i: number): number => {
    if (openAt < 0) return 0;
    if (row.fits) return i < openAt ? -0.5 : i > openAt ? 0.5 : openRtl ? 0.5 : -0.5;
    return i > openAt || (i === openAt && openRtl) ? 1 : 0;
  };
  const featureAt = entries.findIndex((e) => e.key === featuredKey);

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

  /** Scrolls the least distance that shows the whole featured item, or its start when it can't fit. */
  const bringIntoView = (el: HTMLElement): void => {
    if (featureAt < 0) return;
    const before = layout.slice(0, featureAt);
    const it = layout[featureAt]!;
    const [start, size, view, at] = vertical
      ? [pad + before.reduce((y, b) => y + b.h + gap, 0), it.h, el.clientHeight, el.scrollTop]
      : [edge + before.reduce((x, b) => x + b.w + gap, 0), it.w, el.clientWidth, el.scrollLeft];
    const end = start + size + pad;
    const to = start - pad < at || end - start + pad > view ? start - pad : end > at + view ? end - view : at;
    el.scrollTo({ [vertical ? "top" : "left"]: Math.max(0, to), behavior: "instant" });
  };

  // A shelf that opens already featuring a book starts on it rather than scrolling there.
  useLayoutEffect(() => {
    const shelf = shelfRef.current;
    const saved = placed.current || !restore ? undefined : scrolled.get(scope);
    if (shelf && saved) {
      shelf.scrollTo({ ...saved, behavior: "instant" });
      bringIntoView(shelf);
    } else {
      focusOn(placed.current ? "smooth" : "instant");
    }
    if (shelf && !placed.current) scrolled.set(scope, { left: shelf.scrollLeft, top: shelf.scrollTop });
    placed.current = true;
    const el = featuredRef.current;
    if (!el) return;
    const onEnd = (e: TransitionEvent): void => {
      if (e.target === el && e.propertyName === "width") focusOn();
    };
    el.addEventListener("transitionend", onEnd);
    return () => el.removeEventListener("transitionend", onEnd);
  }, [featuredKey, vw, vh, vertical]);

  // Reading the signal re-renders the shelf as preloads finish.
  void preloaded.value;
  const progress = featured
    ? fullPages(featured, featured.pages.length).filter(isPreloaded).length / featured.pages.length
    : 0;

  const pressProps = (entry: Entry) => ({
    onContextMenu: (e: TargetedMouseEvent<HTMLAnchorElement>) => {
      e.preventDefault();
      if (pressed.current) return;
      toggle(entry);
    },
    onPointerDown: (e: PointerEvent) => {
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
          toggle(entry);
        }, LONG_PRESS_MS),
      };
    },
    onPointerMove: (e: PointerEvent) => {
      const p = press.current;
      if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > PRESS_SLOP) cancelPress();
    },
    onPointerUp: cancelPress,
    onPointerCancel: cancelPress,
    onFocus: (e: TargetedFocusEvent<HTMLAnchorElement>) => {
      if (e.currentTarget.matches(":focus-visible") && entry.key !== featuredKey) feature(entry.cover);
    },
  });

  /** True when a plain click on a shelf link is ours to handle rather than the browser's. */
  const claimClick = (e: TargetedMouseEvent<HTMLAnchorElement>): boolean => {
    if (pressed.current) {
      pressed.current = false;
      e.preventDefault();
      return false;
    }
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return false;
    e.preventDefault();
    return true;
  };

  /**
   * A collection stacks its lead covers, and a click features it so its issues are easy to browse.
   * Featured, the leads stand side by side, its other books pile beside them, and an arrow after
   * the pile opens the collection's own shelf.
   */
  const renderCollection = (entry: Entry, c: Collection, item: Item, i: number, isFeatured: boolean) => {
    const leads = isFeatured && vertical ? entry.leads.slice(0, 1) : entry.leads;
    const others = entry.books.filter((b) => !leads.includes(b));
    const href = shelfHref(c.path, null);
    return (
      <div
        key={entry.key}
        ref={isFeatured ? featuredRef : undefined}
        class="item"
        data-featured={isFeatured || undefined}
        style={{
          width: `${item.w}px`,
          height: `${item.h}px`,
          translate: `${shiftAt(i) * width}px 0`,
          "--i": Math.min(i, 12),
        }}
      >
        {leads.map((book, k) => {
          const box = isFeatured
            ? { ...item.book, x: item.book.x + item.book.w * k }
            : stackBox(item.book, k, leads.length);
          const thumb = thumbUrl(book, book.pages[0]!);
          const full = imageUrl(book, book.pages[0]!);
          return (
            <a
              key={book.slug}
              class="book"
              data-stacked=""
              href={isFeatured ? `/${book.slug}` : shelfHref(scope, entry.cover)}
              aria-label={isFeatured ? book.title : c.title}
              draggable={false}
              style={{ ...place(box), "--z": leads.length - k, rotate: isFeatured ? "0deg" : `${(k % 2 ? -1 : 1) * k * 1.2}deg` }}
              {...pressProps(entry)}
              onClick={(e: TargetedMouseEvent<HTMLAnchorElement>) => {
                if (!claimClick(e)) return;
                if (isFeatured) openFrom(e.currentTarget.querySelector(".cover"), `/${book.slug}`, 0);
                else feature(entry.cover);
              }}
              onPointerEnter={(e) => e.pointerType !== "touch" && preload([full], true)}
            >
              <img
                class="cover"
                src={isPreloaded(full) ? full : thumb}
                decoding="async"
                alt=""
                draggable={false}
                onLoad={() => settle(thumb)}
                onError={() => settle(thumb)}
              />
            </a>
          );
        })}
        {isFeatured && item.pile && others.length > 0 && (
          <Pile
            cards={bookCards(others)}
            kind="books"
            rtl={false}
            centered={vertical}
            card={item.pile.card}
            style={place(item.pile.box)}
          />
        )}
        {isFeatured && item.meta && (
          <div class="meta" style={place(item.meta)}>
            <span class="count">
              <Library aria-hidden="true" />
              <Counter value={entry.books.length} fontSize="inherit" fade={0.25} />
            </span>
          </div>
        )}
        {isFeatured && item.open && (
          <a
            class="opener"
            href={href}
            aria-label={`Open ${c.title}`}
            style={place(item.open)}
            onClick={(e: TargetedMouseEvent<HTMLAnchorElement>) => {
              if (claimClick(e)) navigate(href);
            }}
          >
            <ArrowRight aria-hidden="true" />
          </a>
        )}
      </div>
    );
  };

  return (
    <>
      <div class="shelf-frame">
        <main
          class="shelf"
          ref={shelfRef}
          data-vertical={vertical || undefined}
          onScroll={(e) => scrolled.set(scope, { left: e.currentTarget.scrollLeft, top: e.currentTarget.scrollTop })}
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
            {entries.map((entry, i) => {
              const item = layout[i]!;
              const isFeatured = entry.key === featuredKey;
              if (entry.collection) return renderCollection(entry, entry.collection, item, i, isFeatured);
              const book = entry.cover;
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
                    {...pressProps(entry)}
                    onClick={(e: TargetedMouseEvent<HTMLAnchorElement>) => {
                      if (!claimClick(e)) return;
                      openFrom(e.currentTarget.querySelector(".cover"), `/${book.slug}`, 0);
                    }}
                    onPointerEnter={(e) => e.pointerType !== "touch" && reveal(book)}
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
                      cards={pageCards(book, shownLeaves(book, vertical))}
                      kind="pages"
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

