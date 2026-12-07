import { computed, effect, signal } from "@preact/signals";
import type { Book } from "./types.ts";

const read = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

const write = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value);
  } catch {}
};

const media = (query: string) => {
  const list = matchMedia(query);
  const s = signal(list.matches);
  list.addEventListener("change", (e) => (s.value = e.matches));
  return s;
};

export const canHover = media("(hover: hover) and (pointer: fine)");
export const landscape = media("(orientation: landscape)");
export const portrait = media("(orientation: portrait)");

const viewportSize = () => ({ w: document.documentElement.clientWidth, h: innerHeight });
export const viewport = signal(viewportSize());
addEventListener("resize", () => (viewport.value = viewportSize()));

/** True while the browser's own pinch zoom has the page scaled. */
export const pinched = signal(false);
visualViewport?.addEventListener("resize", () => (pinched.value = visualViewport!.scale > 1.01));

export const books = signal<Book[] | null>(null);

let inflight: AbortController | undefined;

export const loadBooks = async (): Promise<void> => {
  inflight?.abort();
  const controller = new AbortController();
  inflight = controller;
  try {
    const res = await fetch("/_api/books", { signal: controller.signal });
    books.value = (await res.json()) as Book[];
  } catch (err) {
    if (!controller.signal.aborted) throw err;
  }
};

export const path = signal(location.pathname);

// Safari throws after 100 history changes in 30 seconds, so the app follows `path` and the address
// bar catches up once replacements pause.
const URL_SETTLE_MS = 400;
let pendingUrl: string | null = null;
let urlTimer: ReturnType<typeof setTimeout> | undefined;

const writeUrl = (to: string, push: boolean): void => {
  try {
    if (push) history.pushState(null, "", to);
    else history.replaceState(null, "", to);
  } catch {}
};

const flushUrl = (): void => {
  clearTimeout(urlTimer);
  if (pendingUrl !== null && pendingUrl !== location.pathname) writeUrl(pendingUrl, false);
  pendingUrl = null;
};

let popped = false;

/** True when the current route came from the browser's back or forward buttons. */
export const fromHistory = (): boolean => popped;

addEventListener("pagehide", flushUrl);
addEventListener("popstate", () => {
  clearTimeout(urlTimer);
  pendingUrl = null;
  popped = true;
  path.value = location.pathname;
});

export const navigate = (to: string, replace = false): void => {
  if (to === path.value) return;
  if (replace) {
    pendingUrl = to;
    clearTimeout(urlTimer);
    urlTimer = setTimeout(flushUrl, URL_SETTLE_MS);
  } else {
    flushUrl();
    writeUrl(to, true);
    popped = false;
  }
  path.value = to;
};

const THEMES = ["light", "dark", "paper"] as const;
export type Theme = (typeof THEMES)[number];
const isTheme = (v: string | null): v is Theme => THEMES.some((t) => t === v);

const systemDark = media("(prefers-color-scheme: dark)");
const storedTheme = read("theme");
const themePref = signal<Theme | null>(isTheme(storedTheme) ? storedTheme : null);
export const theme = computed<Theme>(() => themePref.value ?? (systemDark.value ? "dark" : "light"));

export const cycleTheme = (): void => {
  const next = THEMES[(THEMES.indexOf(theme.value) + 1) % THEMES.length]!;
  themePref.value = next;
  write("theme", next);
};

effect(() => {
  document.documentElement.dataset.theme = theme.value;
});

const parseFlags = (raw: string | null): Record<string, boolean> => {
  try {
    const v: unknown = JSON.parse(raw ?? "{}");
    if (typeof v !== "object" || v === null) return {};
    return Object.fromEntries(Object.entries(v).filter(([, b]) => typeof b === "boolean"));
  } catch {
    return {};
  }
};

/** Remembered switches by id. An override is dropped once it is toggled back to the default. */
const switches = (key: string) => {
  const prefs = signal(parseFlags(read(key)));
  const get = (id: string, fallback: boolean): boolean => prefs.value[id] ?? fallback;
  const toggle = (id: string, fallback: boolean): void => {
    const { [id]: current, ...rest } = prefs.value;
    const next = !(current ?? fallback);
    prefs.value = next === fallback ? rest : { ...rest, [id]: next };
    write(key, JSON.stringify(prefs.value));
  };
  return { get, toggle };
};

type Layout = "single" | "double";
const wideScreen = media("(min-width: 800px) and (min-aspect-ratio: 1/1)");
/** Two-page spreads, kept per screen shape so turning a device returns to that shape's default. */
const spreadPrefs = switches("layout");
const screenShape = computed(() => (wideScreen.value ? "wide" : "narrow"));
export const layout = computed<Layout>(() =>
  spreadPrefs.get(screenShape.value, wideScreen.value) ? "double" : "single",
);

export const toggleLayout = (): void => spreadPrefs.toggle(screenShape.value, wideScreen.value);

/** A per-book switch that starts from the book's marker file. */
const bookFlag = (key: string, marker: (book: Book) => boolean) => {
  const prefs = switches(key);
  return {
    get: (book: Book): boolean => prefs.get(book.slug, marker(book)),
    toggle: (book: Book): void => prefs.toggle(book.slug, marker(book)),
  };
};

const rtl = bookFlag("rtl", (b) => b.rtl);
export const isRtl = rtl.get;
export const toggleRtl = rtl.toggle;

const scroll = bookFlag("scroll", (b) => b.scroll);
export const isScroll = scroll.get;
export const toggleScroll = scroll.toggle;

const STRIP_MIN = 0.4;
const STRIP_MAX = 3;
const storedStrip = Number(read("strip"));
/** Page width in the scroll layout, relative to the default fit. */
export const stripScale = signal(storedStrip > 0 ? storedStrip : 1);

export const setStripScale = (value: number): void => {
  const next = Math.min(Math.max(value, STRIP_MIN), STRIP_MAX);
  stripScale.value = next;
  write("strip", String(next));
};
