import type { Book } from "./types.ts";

export const normalize = (s: string): string =>
  s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

export const slugify = (s: string): string => normalize(s).replaceAll(" ", "-") || "book";

const levenshtein = (a: string, b: string): number => {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(
        prev[j]! + 1,
        row[j - 1]! + 1,
        prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = row;
  }
  return prev[b.length]!;
};

const similarity = (a: string, b: string): number =>
  1 - levenshtein(a, b) / Math.max(a.length, b.length, 1);

// A query word scores against a title word as a whole or as a typo'd prefix of it.
const wordScore = (q: string, t: string): number => {
  if (t.startsWith(q)) return 1;
  return Math.max(similarity(q, t), similarity(q, t.slice(0, q.length)) * 0.9);
};

const score = (query: string, title: string): number => {
  if (query === title) return 1;
  const qc = query.replaceAll(" ", "");
  const tc = title.replaceAll(" ", "");
  if (qc === tc) return 0.99;
  if (tc.startsWith(qc)) return 0.95;
  const tWords = title.split(" ");
  const qWords = query.split(" ");
  if (tc.includes(qc)) return 0.9;
  if (tWords.length > 1 && qc === tWords.map((w) => w[0]).join("")) return 0.85;
  const perWord =
    qWords.reduce((sum, q) => sum + Math.max(...tWords.map((t) => wordScore(q, t))), 0) /
    qWords.length;
  return Math.max(perWord * 0.85, similarity(qc, tc) * 0.8);
};

const MIN_SCORE = 0.4;

export const findBook = (books: Book[], raw: string): Book | undefined => {
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {}
  const query = normalize(decoded);
  if (!query) return undefined;
  let best: Book | undefined;
  let bestScore = MIN_SCORE;
  for (const book of books) {
    const s = Math.max(
      score(query, normalize(book.title)),
      score(query, normalize(book.slug)),
      score(query, normalize(book.path)) * 0.98,
    );
    if (s > bestScore) {
      best = book;
      bestScore = s;
    }
  }
  return best;
};
