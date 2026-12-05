import { useEffect } from "preact/hooks";
import { books, cycleTheme, isScroll, path } from "./state.ts";
import { findBook } from "./match.ts";
import { folderAt, resolveShelf } from "./routes.ts";
import { Shelf } from "./Shelf.tsx";
import { Reader } from "./Reader.tsx";
import { Strip } from "./Strip.tsx";

export function App() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "t" && !e.ctrlKey && !e.metaKey && !e.altKey) cycleTheme();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);

  const list = books.value;
  if (!list) return null;

  const segments = path.value.split("/").filter(Boolean);
  // Each scope mounts its own shelf, so one never inherits another's scroll.
  if (segments.length === 0) return <Shelf key="" scope="" featured={null} />;
  if (segments[0] === "shelf") {
    const shelf = resolveShelf(list, segments.slice(1));
    return <Shelf key={shelf.scope} {...shelf} />;
  }

  const folder = folderAt(list, segments);
  if (folder !== undefined) return <Shelf key={folder} scope={folder} featured={null} />;

  const last = segments.at(-1)!;
  const hasPage = segments.length > 1 && /^\d+$/.test(last);
  const book = findBook(list, (hasPage ? segments.slice(0, -1) : segments).join(" "));
  if (!book) return <Shelf key="" scope="" featured={null} />;

  const page = hasPage ? Number(last) - 1 : 0;
  const clamped = Math.min(Math.max(page, 0), book.pages.length - 1);
  return isScroll(book) ? (
    <Strip key={book.slug} book={book} page={clamped} />
  ) : (
    <Reader key={book.slug} book={book} page={clamped} />
  );
}
