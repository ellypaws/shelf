import type { TargetedEvent } from "preact";

export type Page = {
  file: string;
  w: number;
  h: number;
  v: string;
};

export type Book = {
  title: string;
  path: string;
  slug: string;
  rtl: boolean;
  scroll: boolean;
  pages: Page[];
  lead?: boolean;
  collection?: Collection;
  /** Disabled in the root layout: left off every shelf but still readable by its link. */
  hidden?: boolean;
};

export type Collection = {
  slug: string;
  title: string;
  path: string;
};

/** Width of the server's screen copies. Only wider pages have one. */
export const SCREEN_WIDTH = 1600;

// Phones read the screen copy and load the original only when zoomed in.
const phone = Math.min(screen.width, screen.height) < 600;

export const originalUrl = (book: Book, page: Page): string =>
  `/_img/${book.slug}/${encodeURIComponent(page.file)}?v=${page.v}`;

/** The copy this device reads at normal size, which is also what gets preloaded. */
export const imageUrl = (book: Book, page: Page): string =>
  phone && page.w > SCREEN_WIDTH
    ? `/_screen/${book.slug}/${encodeURIComponent(page.file)}?v=${page.v}`
    : originalUrl(book, page);

export const thumbUrl = (book: Book, page: Page): string =>
  `/_thumb/${book.slug}/${encodeURIComponent(page.file)}?v=${page.v}`;

/** Styles a page image with its thumbnail behind it until the image itself has loaded. */
export const placeholder = (book: Book, page: Page): Record<string, string> => ({
  "--thumb": `url("${thumbUrl(book, page)}")`,
});

export const markLoaded = (e: TargetedEvent<HTMLImageElement>): void => {
  e.currentTarget.dataset.loaded = "";
};
