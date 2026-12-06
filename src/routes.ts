import { signal } from "@preact/signals";
import { findBook, normalize, slugify } from "./match.ts";
import { books as library } from "./state.ts";
import type { Book, Collection } from "./types.ts";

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

const collections = (books: Book[]): Collection[] => [
  ...new Map(books.flatMap((b) => (b.collection ? [[b.collection.slug, b.collection] as const] : []))).values(),
];

/** The collection whose own shelf `scope` is, if any. */
export const collectionAt = (scope: string): Collection | undefined =>
  scope ? library.value?.find((b) => b.collection?.path === scope)?.collection : undefined;

const collectionNamed = (books: Book[], segment: string): Collection | undefined =>
  collections(books).find((c) => loose(c.slug) === loose(segment));

/** True when `scope` shows the collection's books folded into one entry. */
export const folds = (c: Collection, scope: string): boolean =>
  c.path !== scope && !scope.startsWith(`${c.path}/`);

/**
 * A folder's shelf is `/<folder>` and featuring something on it is `/shelf/<folder>/<slug>`. A
 * collection's own shelf is `/<collection>`. A book of a folded collection features the whole
 * collection, or itself inside the collection when `inside` is set.
 */
export const shelfHref = (scope: string, featured: Book | null, inside = false): string => {
  const own = collectionAt(scope);
  const base = own ? own.slug : scope ? scope.split("/").map(segmentSlug).join("/") : "";
  if (!featured) return `/${base}`;
  const c = featured.collection;
  const slug = c && folds(c, scope) && !inside ? c.slug : featured.slug;
  return base ? `/shelf/${base}/${slug}` : `/shelf/${slug}`;
};

/** The folder whose shelf was last shown, so a reader returns to it. */
export const lastScope = signal("");

export const shelfFor = (book: Book): string =>
  shelfHref(inScope(book, lastScope.value) ? lastScope.value : "", book, true);

/** A folder reached directly by its path, such as `/a-bee`. */
export const folderAt = (books: Book[], segments: string[]): string | undefined =>
  (segments.length === 1 ? collectionNamed(books, segments[0]!)?.path : undefined) ??
  matchFolder(folderPaths(books), segments);

/**
 * Resolves `/shelf/<folder>/<book>`. The longest leading run of segments that names a folder
 * scopes the shelf, and the rest fuzzy-matches a book inside it to feature. A collection named
 * first scopes its own shelf, and one named last is featured. A book of a folded collection named
 * by its own slug is featured inside the collection.
 */
export const resolveShelf = (
  books: Book[],
  segments: string[],
): { scope: string; featured: Book | null; inside: boolean } => {
  const within = (scope: string, featured: Book | null) => ({
    scope,
    featured,
    inside: !!featured?.collection && folds(featured.collection, scope),
  });
  const own = segments.length > 1 ? collectionNamed(books, segments[0]!) : undefined;
  if (own) {
    const rest = segments.slice(1).join(" ");
    return within(own.path, findBook(books.filter((b) => inScope(b, own.path)), rest) ?? null);
  }
  const folders = folderPaths(books);
  const last = collectionNamed(books, segments.at(-1) ?? "");
  if (last) {
    const scope = segments.length > 1 ? matchFolder(folders, segments.slice(0, -1)) : "";
    if (scope !== undefined && folds(last, scope)) {
      const members = books.filter((b) => b.collection?.slug === last.slug);
      return { scope, featured: members.find((b) => b.lead) ?? members[0] ?? null, inside: false };
    }
  }
  for (let k = segments.length; k > 0; k--) {
    const scope = matchFolder(folders, segments.slice(0, k));
    if (scope === undefined) continue;
    const rest = segments.slice(k).join(" ");
    const featured = rest ? findBook(books.filter((b) => inScope(b, scope)), rest) : undefined;
    return within(scope, featured ?? null);
  }
  return within("", findBook(books, segments.join(" ")) ?? null);
};
