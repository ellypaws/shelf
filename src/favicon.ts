import { isRtl } from "./state.ts";
import { thumbUrl, type Book } from "./types.ts";

const SIZE = 64;
// Waits out scrubs and fast scrolling so only the page that settles gets drawn.
const SETTLE_MS = 150;
const SLIDE_MS = 260;

const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]')!;
const staticIcon = { href: link.href, type: link.type };

const canvas = document.createElement("canvas");
canvas.width = canvas.height = SIZE;
const ctx = canvas.getContext("2d")!;
ctx.imageSmoothingQuality = "high";

// The outgoing frame, so a slide that interrupts another starts from what the tab shows.
const before = document.createElement("canvas");
before.width = before.height = SIZE;
const beforeCtx = before.getContext("2d")!;

const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

let shown: { url: string; slug: string; index: number } | null = null;
let token = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let frame = 0;

const publish = (): void => {
  link.type = "image/png";
  link.href = canvas.toDataURL("image/png");
};

/** Draws `img` fitted inside the square, shifted right by `dx`. */
const drawPage = (img: HTMLImageElement, dx: number): void => {
  const s = Math.min(SIZE / img.naturalWidth, SIZE / img.naturalHeight);
  const w = img.naturalWidth * s;
  const h = img.naturalHeight * s;
  ctx.drawImage(img, (SIZE - w) / 2 + dx, (SIZE - h) / 2, w, h);
};

const slide = (img: HTMLImageElement, dir: number): void => {
  cancelAnimationFrame(frame);
  beforeCtx.clearRect(0, 0, SIZE, SIZE);
  beforeCtx.drawImage(canvas, 0, 0);
  const start = performance.now();
  const step = (now: number): void => {
    const t = Math.min((now - start) / SLIDE_MS, 1);
    const eased = 1 - (1 - t) ** 3;
    ctx.clearRect(0, 0, SIZE, SIZE);
    ctx.drawImage(before, -dir * eased * SIZE, 0);
    drawPage(img, dir * (1 - eased) * SIZE);
    publish();
    if (t < 1) frame = requestAnimationFrame(step);
  };
  frame = requestAnimationFrame(step);
};

const draw = async (book: Book, index: number, url: string, t: number): Promise<void> => {
  const img = new Image();
  img.src = url;
  try {
    await img.decode();
  } catch {
    return;
  }
  if (t !== token) return;

  const from = shown;
  shown = { url, slug: book.slug, index };
  const forward = from?.slug !== book.slug || index >= from.index;
  const dir = (forward ? 1 : -1) * (isRtl(book) ? -1 : 1);

  if (!from || reducedMotion.matches || document.hidden) {
    cancelAnimationFrame(frame);
    ctx.clearRect(0, 0, SIZE, SIZE);
    drawPage(img, 0);
    publish();
    return;
  }
  slide(img, dir);
};

/** Shows a page of `book` as the tab icon, sliding it in over the previous one. */
export const showPage = (book: Book, index: number): void => {
  const page = book.pages[index];
  if (!page) return;
  const url = thumbUrl(book, page);
  const t = ++token;
  clearTimeout(timer);
  if (url === shown?.url) return;
  timer = setTimeout(() => void draw(book, index, url, t), shown ? SETTLE_MS : 0);
};

export const showStaticIcon = (): void => {
  token++;
  clearTimeout(timer);
  cancelAnimationFrame(frame);
  if (!shown) return;
  shown = null;
  link.type = staticIcon.type;
  link.href = staticIcon.href;
};
