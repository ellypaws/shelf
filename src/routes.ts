import { signal } from "@preact/signals";
import { findBook, normalize, slugify } from "./match.ts";
import type { Book } from "./types.ts";

const decode = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** Folder names compare loosely, so `a-bee`, `a_bee` and `A%20Bee` all mean `A Bee`. */
const loose = (s: string): string => {
  const raw = decode(s);
  return normalize(raw).replaceAll(" ", "") || raw.trim().toLowerCase();
};

const segmentSlug = (name: string): string =>
  normalize(name) ? slugify(name) : encodeURIComponent(name);

/** Folders that hold other books, at any depth. */
const folderPaths = (books: Book[]): string[] => {
  const out = new Set<string>();
  for (const b of books) {
    const parts = b.path.split("/");
    for (let i = 1; i < parts.length; i++) out.add(parts.slice(0, i).join("/"));
  }
  return [...out];
};

const matchFolder = (folders: string[], segments: string[]): string | undefined => {
  const want = segments.map(loose);
  return folders.find((f) => {
    const parts = f.split("/");
    return parts.length === want.length && parts.every((p, i) => loose(p) === want[i]);
  });
};

export const inScope = (book: Book, scope: string): boolean =>
  !scope || book.path.startsWith(`${scope}/`);

export const parentScope = (scope: string): string => scope.split("/").slice(0, -1).join("/");

export const shelfHref = (scope: string, featured: Book | null): string => {
  const base = scope ? scope.split("/").map(segmentSlug).join("/") : "";
  if (featured) return base ? `/shelf/${base}/${featured.slug}` : `/shelf/${featured.slug}`;
  return `/${base}`;
};

/** The folder whose shelf was last shown, so a reader returns to it. */
export const lastScope = signal("");

export const shelfFor = (book: Book): string =>
  shelfHref(inScope(book, lastScope.value) ? lastScope.value : "", book);

/** A folder reached directly by its path, such as `/a-bee`. */
export const folderAt = (books: Book[], segments: string[]): string | undefined =>
  matchFolder(folderPaths(books), segments);

/**
 * Resolves `/shelf/<folder>/<book>`. The longest leading run of segments that names a folder
 * scopes the shelf, and the rest fuzzy-matches a book inside it to feature.
 */
export const resolveShelf = (
  books: Book[],
  segments: string[],
): { scope: string; featured: Book | null } => {
  const folders = folderPaths(books);
  for (let k = segments.length; k > 0; k--) {
    const scope = matchFolder(folders, segments.slice(0, k));
    if (scope === undefined) continue;
    const rest = segments.slice(k).join(" ");
    const featured = rest ? findBook(books.filter((b) => inScope(b, scope)), rest) : undefined;
    return { scope, featured: featured ?? null };
  }
  return { scope: "", featured: findBook(books, segments.join(" ")) ?? null };
};
