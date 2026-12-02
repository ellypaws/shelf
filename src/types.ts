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
};

export const imageUrl = (book: Book, page: Page): string =>
  `/_img/${book.slug}/${encodeURIComponent(page.file)}?v=${page.v}`;

export const thumbUrl = (book: Book, page: Page): string =>
  `/_thumb/${book.slug}/${encodeURIComponent(page.file)}?v=${page.v}`;
