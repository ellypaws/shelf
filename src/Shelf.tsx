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
import { useHold } from "./hold.ts";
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
/** Books beside a featured one step back to this share of its cover width. */
const STEP_BACK = 0.62;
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
  /** Beside a book featured inside its collection: the other leads, and the collection's other books. */
  covers?: Box[];
  others?: { box: Box; card: { w: number; h: number } };
  /** The part to scroll into view, when it isn't the whole item. */
  focus?: Box;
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

const shift = (box: Box, dx: number): Box => ({ ...box, x: box.x + dx });

/**
 * A book featured inside its collection opens as `open`, the same as a featured book on the shelf.
 * The other leads stand beside it, stepped back, with the book at index `at` among them, then the
 * collection's other books pile up before the arrow. A vertical shelf piles every other book below.
 */
const insideItem = (open: Item, covers: number[], at: number, piled: boolean, a: number, vertical: boolean): Item => {
  const { w: fw, h: fh } = open.book;
  const focus = { x: 0, y: 0, w: open.w, h: open.h };
  if (vertical) {
    const top = open.h + fw * COLUMN_GAP;
    const card = { h: fh * PILE_BELOW, w: (fh * PILE_BELOW) / a };
    const pw = piled ? card.w * BOOK_SPREAD : 0;
    const px = (open.w - pw - OPENER_VERTICAL) / 2;
    return {
      ...open,
      h: top + (piled ? card.h + pileSpill(card, true) : OPENER_VERTICAL),
      others: piled ? { box: { x: px, y: top, w: pw, h: card.h }, card } : undefined,
      open: { x: px + pw, y: top, w: OPENER_VERTICAL, h: piled ? card.h : OPENER_VERTICAL },
      focus,
    };
  }

  const sw = fw * STEP_BACK;
  const gap = fw * GAP * 0.6;
  let x = 0;
  const cover = (ca: number): Box => {
    const box = { x, y: (fh - sw * ca) / 2, w: sw, h: sw * ca };
    x += sw;
    return box;
  };
  const boxes = covers.slice(0, at).map(cover);
  if (at > 0) x += gap;
  const ox = x;
  x += open.w;
  if (at < covers.length) x += gap;
  boxes.push(...covers.slice(at).map(cover));
  let others: Item["others"];
  if (piled) {
    x += gap;
    const card = { w: sw * PILE_CARD, h: sw * PILE_CARD * a };
    others = { box: { x, y: (fh - card.h) / 2, w: card.w * BOOK_SPREAD, h: card.h }, card };
    x += others.box.w;
  }
  return {
    w: x + OPENER,
    h: open.h,
    book: shift(open.book, ox),
    pile: open.pile && { ...open.pile, box: shift(open.pile.box, ox) },
    meta: open.meta && shift(open.meta, ox),
    open: { x, y: 0, w: OPENER, h: fh },
    covers: boxes,
    others,
    focus: shift(focus, ox),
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
  /** The featured book belongs to a folded collection and shows on its own inside it. */
  inside?: boolean;
};

/** Where each shelf, by scope, was last scrolled to. */
const scrolled = new Map<string, { left: number; top: number }>();

/** One shelf item: a book, or a collection folded into its lead books. */
type Entry = { key: string; cover: Book; books: Book[]; leads: Book[]; collection?: Collection };

/** A collection's books as it shows them featured: leads first. */
const members = (e: Entry): Book[] => [...e.leads, ...e.books.filter((b) => !e.leads.includes(b))];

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

export function Shelf({ scope, featured, inside = false }: Props) {
  const list = (books.value ?? []).filter((b) => b.pages.length > 0 && !b.hidden && inScope(b, scope));
  const entries = entriesFor(list, scope);
  const feature = (book: Book | null, within = false): void => navigate(shelfHref(scope, book, within), true);
  const [opened, setOpened] = useState<string | null>(null);
  const shelfRef = useRef<HTMLElement>(null);
  const featuredRef = useRef<HTMLDivElement>(null);
  const settled = useRef(new Set<string>());
  const scheduled = useRef(false);
  const hold = useHold();
  const total = entries.reduce(
    (n, e) => n + (e.collection ? e.leads.length : Math.min(e.cover.pages.length, 2)),
    0,
  );
  const featuredSlug = featured?.slug ?? null;
  const featuredEntry = entries.find((e) => e.books.some((b) => b.slug === featuredSlug));
  const featuredKey = featuredEntry?.key ?? null;
  /** The book featured on its own inside its featured collection. */
  const inner = inside && featuredEntry?.collection ? featured : null;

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
  const toggleMember = (e: Entry, book: Book): void =>
    book === inner ? feature(e.cover) : feature(book, true);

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
    navigate(shelfHref(scope, featured, inside), true);
  }, [here, scope, featured, inside]);

  const title = (inner ? null : featuredEntry?.collection?.title) ?? featured?.title;
  useEffect(() => {
    document.title = title ?? (collectionAt(scope)?.title || scope.split("/").at(-1) || "Read");
  }, [title, scope]);

  useEffect(() => (featured ? showPage(featured, 0) : showStaticIcon()), [featured]);

  useEffect(() => {
    if (featured) preload(fullPages(featured, featured.pages.length), true);
  }, [featured]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const at = entries.findIndex((en) => en.key === featuredKey);
      const step = (d: number): void => {
        if (inner && featuredEntry) {
          const list = members(featuredEntry);
          const next = list[list.indexOf(inner) + d];
          if (next) return feature(next, true);
        }
        const i = at < 0 ? (d > 0 ? 0 : entries.length - 1) : at + d;
        const entry = entries[i];
        if (entry) feature(entry.cover);
      };
      const actions: Record<string, () => void> = {
        ArrowRight: () => step(1),
        ArrowLeft: () => step(-1),
        ArrowDown: () => step(1),
        ArrowUp: () => step(-1),
        Escape: () =>
          inner && featuredEntry
            ? feature(featuredEntry.cover)
            : featured || !scope
              ? feature(null)
              : navigate(shelfHref(parentScope(scope), null)),
      };
      const focused = document.activeElement;
      if (featured && e.key === "Enter" && !(focused instanceof HTMLAnchorElement || focused instanceof HTMLButtonElement)) {
        const c = inner ? undefined : featuredEntry?.collection;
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
  const bookFeature = (book: Book): Item => {
    const leaves = shownLeaves(book, vertical);
    const piled = book.pages.length > leaves;
    return featureItem(
      { a: coverAspect(book), leaves, piled, spread: PILE_SPREAD, rtl: isRtl(book), opener: 0 },
      cw,
      ch,
      vertical,
    );
  };
  const featureFor = (e: Entry): Item => {
    const a = coverAspect(e.cover);
    if (!e.collection) return bookFeature(e.cover);
    if (inner) {
      const covers = e.leads.filter((b) => b !== inner);
      const at = e.leads.includes(inner) ? e.leads.indexOf(inner) : covers.length;
      const piled = vertical ? e.books.length > 1 : e.books.some((b) => b !== inner && !e.leads.includes(b));
      return insideItem(bookFeature(inner), covers.map(coverAspect), at, piled, a, vertical);
    }
    const leaves = vertical ? 1 : e.leads.length;
    const piled = e.books.length > leaves;
    return featureItem({ a, leaves, piled, spread: BOOK_SPREAD, rtl: false, opener: vertical ? OPENER_VERTICAL : OPENER }, cw, ch, vertical);
  };
  const items = entries.map((e) => (e.key === featuredKey ? featureFor(e) : null));
  const featuredItem = items.find((it) => it !== null);
  // Other books step back while one is featured, so it stands out even when it can't grow.
  const width = featuredItem ? Math.min(base, featuredItem.book.w * STEP_BACK) : base;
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

  const focusOf = (it: Item): Box => it.focus ?? { x: 0, y: 0, w: it.w, h: it.h };

  const placed = useRef(false);
  const focusOn = (behavior: ScrollBehavior = "smooth"): void => {
    const el = shelfRef.current;
    if (!el || featureAt < 0) return;
    const before = layout.slice(0, featureAt);
    const f = focusOf(layout[featureAt]!);
    if (vertical) {
      const top = pad + before.reduce((y, it) => y + it.h + gap, 0) + f.y;
      const h = f.h;
      // Too tall to centre means the cover would be cut, so the cover's top edge leads instead.
      const y = h + pad * 2 > el.clientHeight ? top - pad : top + h / 2 - el.clientHeight / 2;
      el.scrollTo({ top: Math.max(0, y), behavior });
      return;
    }
    const center = edge + before.reduce((x, it) => x + it.w + gap, 0) + f.x + f.w / 2;
    el.scrollTo({ left: Math.max(0, center - el.clientWidth / 2), behavior });
  };

  /** Scrolls the least distance that shows the whole featured item, or its start when it can't fit. */
  const bringIntoView = (el: HTMLElement): void => {
    if (featureAt < 0) return;
    const before = layout.slice(0, featureAt);
    const f = focusOf(layout[featureAt]!);
    const [start, size, view, at] = vertical
      ? [pad + before.reduce((y, b) => y + b.h + gap, 0) + f.y, f.h, el.clientHeight, el.scrollTop]
      : [edge + before.reduce((x, b) => x + b.w + gap, 0) + f.x, f.w, el.clientWidth, el.scrollLeft];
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
  }, [featuredKey, featuredSlug, inside, vw, vh, vertical]);

  // Reading the signal re-renders the shelf as preloads finish.
  void preloaded.value;
  const progress = featured
    ? fullPages(featured, featured.pages.length).filter(isPreloaded).length / featured.pages.length
    : 0;

  const pressProps = (entry: Entry) => ({
    ...hold.bind(() => toggle(entry)),
    onFocus: (e: TargetedFocusEvent<HTMLAnchorElement>) => {
      if (e.currentTarget.matches(":focus-visible") && entry.key !== featuredKey) feature(entry.cover);
    },
  });

  /** True when a plain click on a shelf link is ours to handle rather than the browser's. */
  const claimClick = (e: TargetedMouseEvent<HTMLAnchorElement>): boolean => {
    if (hold.held()) {
      e.preventDefault();
      return false;
    }
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return false;
    e.preventDefault();
    return true;
  };

  /** A book's cover, and its second page as the leaf that opens beside it. */
  const face = (book: Book, leaf: boolean) => {
    const cover = book.pages[0]!;
    const second = leaf ? book.pages[1] : undefined;
    const coverThumb = thumbUrl(book, cover);
    const coverFull = imageUrl(book, cover);
    const secondThumb = second && thumbUrl(book, second);
    const secondFull = second && imageUrl(book, second);
    return (
      <>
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
      </>
    );
  };

  /** The featured book's pages piled beside its spread, and its preload progress and page count. */
  const bookParts = (book: Book, item: Item) => {
    const rtl = isRtl(book);
    return (
      <>
        {item.pile && (
          <Pile
            key={`pages/${book.slug}`}
            cards={pageCards(book, shownLeaves(book, vertical))}
            kind="pages"
            rtl={rtl}
            centered={vertical}
            card={item.pile.card}
            style={place(item.pile.box)}
          />
        )}
        {item.meta && (
          <div key="meta" class="meta" style={place(item.meta)} data-rtl={rtl || undefined}>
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
      </>
    );
  };

  /**
   * A collection stacks its lead covers, and a click features it so its issues are easy to browse.
   * Featured, the leads stand side by side, its other books pile beside them, and an arrow after
   * the pile opens the collection's own shelf. Holding any of its books features that book inside
   * it, opened like a featured book, with the other leads stepped back beside it.
   */
  const renderCollection = (entry: Entry, c: Collection, item: Item, i: number, isFeatured: boolean) => {
    const open = isFeatured ? inner : null;
    const leads = open
      ? vertical
        ? [open]
        : entry.leads.includes(open)
          ? entry.leads
          : [...entry.leads, open]
      : isFeatured && vertical
        ? entry.leads.slice(0, 1)
        : entry.leads;
    const piled = members(entry).filter((b) => !leads.includes(b));
    const pileBox = open ? item.others : item.pile;
    const href = shelfHref(c.path, null);
    let stepped = 0;
    const boxOf = (book: Book, k: number): Box => {
      if (book === open) return item.book;
      if (open) return item.covers![stepped++]!;
      if (isFeatured) return { ...item.book, x: item.book.x + item.book.w * k };
      return stackBox(item.book, k, leads.length);
    };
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
          const isOpen = book === open;
          const full = imageUrl(book, book.pages[0]!);
          return (
            <a
              key={book.slug}
              class="book"
              data-stacked={isOpen ? undefined : ""}
              data-open={(isOpen && !vertical) || undefined}
              data-rtl={(isOpen && isRtl(book)) || undefined}
              href={isFeatured ? `/${book.slug}` : shelfHref(scope, entry.cover)}
              aria-label={isFeatured ? book.title : c.title}
              draggable={false}
              style={{ ...place(boxOf(book, k)), "--z": leads.length - k, rotate: isFeatured ? "0deg" : `${(k % 2 ? -1 : 1) * k * 1.2}deg` }}
              {...(isFeatured ? hold.bind(() => toggleMember(entry, book)) : pressProps(entry))}
              onClick={(e: TargetedMouseEvent<HTMLAnchorElement>) => {
                if (!claimClick(e)) return;
                if (isFeatured) openFrom(e.currentTarget.querySelector(".cover"), `/${book.slug}`, 0);
                else feature(entry.cover);
              }}
              onPointerEnter={(e) => e.pointerType !== "touch" && preload([full], true)}
            >
              {face(book, isOpen)}
            </a>
          );
        })}
        {isFeatured && pileBox && piled.length > 0 && (
          <Pile
            key="books"
            cards={bookCards(piled)}
            kind="books"
            rtl={false}
            centered={vertical}
            card={pileBox.card}
            style={place(pileBox.box)}
            onHold={(k) => toggleMember(entry, piled[k]!)}
          />
        )}
        {open && bookParts(open, item)}
        {isFeatured && !open && item.meta && (
          <div key="meta" class="meta" style={place(item.meta)}>
            <span class="count">
              <Library aria-hidden="true" />
              <Counter value={entry.books.length} fontSize="inherit" fade={0.25} />
            </span>
          </div>
        )}
        {isFeatured && item.open && (
          <a
            key="opener"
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
              const rtl = isRtl(book);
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
                    translate: `${shiftAt(i) * width}px 0`,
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
                    {face(book, true)}
                  </a>
                  {isFeatured && bookParts(book, item)}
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

