import { useEffect, useRef, useState } from "preact/hooks";
import {
  Columns2,
  GalleryVertical,
  LibraryBig,
  Maximize,
  Minimize,
  MoveLeft,
  MoveRight,
  RectangleVertical,
} from "lucide-preact";
import { isRtl, isScroll, landscape, pinched, toggleScroll } from "./state.ts";
import { loadedFraction, received } from "./preload.ts";
import { ThemeButton } from "./Controls.tsx";
import { shelfFor } from "./routes.ts";
import { closeTo } from "./transition.ts";
import Counter from "./components/Counter/Counter.tsx";
import GradualBlur from "./components/GradualBlur/GradualBlur.tsx";
import { imageUrl, type Book } from "./types.ts";

const HIDE_AFTER_MS = 2500;

export const toggleFullscreen = (): void => {
  if (document.fullscreenElement) void document.exitFullscreen();
  else void document.documentElement.requestFullscreen();
};

/** Reader controls that show on activity and hide again after a pause. */
export function useControls() {
  const [shown, setShown] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  return {
    shown,
    reveal: (): void => {
      setShown(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setShown(false), HIDE_AFTER_MS);
    },
    conceal: (): void => {
      clearTimeout(timer.current);
      setShown(false);
    },
    hold: (): void => {
      clearTimeout(timer.current);
      setShown(true);
    },
  };
}

type Props = {
  book: Book;
  controls: ReturnType<typeof useControls>;
  position: number;
  count: number;
  onSeek: (index: number) => void;
  /** Called when the scrubber is let go. */
  onSeekEnd?: () => void;
  /** The page number shown, counted from 1. */
  page: number;
  /** Present in the paged reader, where direction and spreads apply. */
  paged?: { double: boolean; onDirection: () => void; onLayout: () => void };
  zoomed?: boolean;
};

const MAX_SEGMENTS = 100;

/**
 * The scrubber track, filled as far as each page's image has downloaded. Long books group pages
 * into at most MAX_SEGMENTS segments, since the track is only a few hundred pixels wide.
 */
function Loaded({ book }: { book: Book }) {
  void received.value;
  const per = Math.ceil(book.pages.length / MAX_SEGMENTS);
  const segments: { n: number; f: number }[] = [];
  for (let i = 0; i < book.pages.length; i += per) {
    const pages = book.pages.slice(i, i + per);
    const sum = pages.reduce((s, p) => s + loadedFraction(imageUrl(book, p)), 0);
    segments.push({ n: pages.length, f: sum / pages.length });
  }
  return (
    <span class="loaded">
      {segments.map(({ n, f }, i) => (
        <span key={i} style={{ "--f": f, flexGrow: n }} />
      ))}
    </span>
  );
}

/**
 * Reader controls. Landscape screens get one bar down the right edge. Portrait screens keep the
 * shelf, scrubber and page number at the bottom and move the view options to the top right.
 */
export function Bar({ book, controls, position, count, onSeek, onSeekEnd, page, paged, zoomed }: Props) {
  const [fullscreen, setFullscreen] = useState(Boolean(document.fullscreenElement));
  const rtl = Boolean(paged) && isRtl(book);
  const scroll = isScroll(book);
  const wide = landscape.value;

  useEffect(() => {
    const onChange = (): void => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const hover = {
    onPointerEnter: controls.hold,
    onPointerLeave: (e: PointerEvent) => e.pointerType === "mouse" && controls.reveal(),
    onFocusIn: controls.hold,
  };

  const options = (
    <>
      {paged && (
        <button
          type="button"
          class="icon"
          aria-label="Reading direction"
          aria-pressed={rtl}
          onClick={paged.onDirection}
        >
          {rtl ? <MoveLeft /> : <MoveRight />}
        </button>
      )}
      {paged && (
        <button
          type="button"
          class="icon"
          aria-label="Two pages"
          aria-pressed={paged.double}
          onClick={paged.onLayout}
        >
          {paged.double ? <Columns2 /> : <RectangleVertical />}
        </button>
      )}
      <button
        type="button"
        class="icon latch"
        aria-label="Vertical scroll"
        aria-pressed={scroll}
        onClick={() => toggleScroll(book)}
      >
        <GalleryVertical />
      </button>
      <ThemeButton />
      {document.fullscreenEnabled && (
        <button
          type="button"
          class="icon"
          aria-label="Fullscreen"
          aria-pressed={fullscreen}
          onClick={toggleFullscreen}
        >
          {fullscreen ? <Minimize /> : <Maximize />}
        </button>
      )}
    </>
  );

  return (
    <>
      {/* Remounted per page: Safari otherwise keeps blurring the page that was underneath before. */}
      <div key={position} class="bar-blur" data-flat={zoomed || pinched.value || undefined}>
        <GradualBlur
          position={wide ? "right" : "bottom"}
          height="100%"
          strength={1.2}
          layers={6}
          tint="var(--tint)"
          zIndex={0}
        />
      </div>
      {!wide && (
        <nav class="bar-top" {...hover}>
          {options}
        </nav>
      )}
      <nav class="bar" {...hover}>
        <button
          type="button"
          class="icon"
          aria-label="Shelf"
          onClick={() => closeTo(shelfFor(book), page - 1)}
        >
          <LibraryBig />
        </button>
        <span class="scrub" dir={rtl ? "rtl" : "ltr"}>
          <span class="rail" aria-hidden="true">
            <Loaded book={book} />
            <span class="played" style={{ "--p": count > 1 ? position / (count - 1) : 1 }} />
          </span>
          <input
            type="range"
            aria-label="Page"
            dir={rtl ? "rtl" : "ltr"}
            min={0}
            max={count - 1}
            value={position}
            onInput={(e) => onSeek(Number(e.currentTarget.value))}
            onChange={onSeekEnd}
            onPointerUp={onSeekEnd}
            onPointerCancel={onSeekEnd}
          />
        </span>
        <output class="folio" aria-label={`Page ${page} of ${book.pages.length}`}>
          <span aria-hidden="true">
            <Counter value={page} fontSize="inherit" intro={false} />
          </span>
          <span class="of" aria-hidden="true">
            {book.pages.length}
          </span>
        </output>
        {wide && options}
      </nav>
    </>
  );
}
