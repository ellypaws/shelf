import { signal } from "@preact/signals";

const MAX_ACTIVE = 2;
const queue: string[] = [];
const started = new Set<string>();
const done = new Set<string>();
const fractions = new Map<string, number>();
let active = 0;
let frame = 0;

/** Bumps whenever a preload finishes, so views reading it recount progress. */
export const preloaded = signal(0);
/** Bumps at most once a frame while bytes arrive, for views that show partial progress. */
export const received = signal(0);

export const isPreloaded = (url: string): boolean => done.has(url);

/** How much of a URL has downloaded, from 0 to 1. */
export const loadedFraction = (url: string): number => fractions.get(url) ?? 0;

const bump = (): void => {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    received.value++;
  });
};

// Streams the body rather than loading an Image, so progress shows within a page, not only per page.
const download = async (url: string): Promise<void> => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  const total = Number(res.headers.get("Content-Length"));
  if (!res.body || !total) {
    await res.arrayBuffer();
    return;
  }
  const reader = res.body.getReader();
  let got = 0;
  for (;;) {
    const { done: end, value } = await reader.read();
    if (end) return;
    got += value.byteLength;
    fractions.set(url, Math.min(got / total, 1));
    bump();
  }
};

const pump = (): void => {
  while (active < MAX_ACTIVE && queue.length > 0) {
    const url = queue.shift()!;
    if (started.has(url)) continue;
    started.add(url);
    active++;
    download(url)
      .then(() => fractions.set(url, 1))
      .catch(() => {})
      .finally(() => {
        active--;
        done.add(url);
        preloaded.value++;
        bump();
        pump();
      });
  }
};

/** Warms the HTTP cache with real image URLs. Urgent URLs jump the queue. */
export const preload = (urls: string[], urgent = false): void => {
  const fresh = urls.filter((u) => !started.has(u));
  if (urgent) queue.unshift(...fresh);
  else queue.push(...fresh);
  pump();
};

export const whenIdle = (fn: () => void): void => {
  if ("requestIdleCallback" in window) requestIdleCallback(fn, { timeout: 3000 });
  else setTimeout(fn, 500);
};
