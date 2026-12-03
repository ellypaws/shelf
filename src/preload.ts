import { signal } from "@preact/signals";

const MAX_ACTIVE = 2;
let queue: string[] = [];
const queued = new Set<string>();
const started = new Set<string>();
const done = new Set<string>();
const fractions = new Map<string, number>();
let active = 0;
let frame = 0;
let paused = false;
const inflight = new Map<string, AbortController>();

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
const download = async (url: string, signal: AbortSignal): Promise<void> => {
  const res = await fetch(url, { signal, priority: "low" });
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
  while (!paused && active < MAX_ACTIVE && queue.length > 0) {
    const url = queue.shift()!;
    if (started.has(url)) continue;
    started.add(url);
    active++;
    const ac = new AbortController();
    inflight.set(url, ac);
    download(url, ac.signal)
      .then(() => fractions.set(url, 1))
      .catch(() => {})
      .finally(() => {
        inflight.delete(url);
        active--;
        if (ac.signal.aborted) {
          started.delete(url);
          fractions.delete(url);
          bump();
          return;
        }
        done.add(url);
        preloaded.value++;
        bump();
        decodeNearby();
        pump();
      });
  }
};

/** Holds off preloading and cancels downloads in flight, so scrubbing gets the bandwidth. */
export const pausePreload = (pause: boolean): void => {
  paused = pause;
  if (!pause) {
    pump();
    return;
  }
  for (const [url, ac] of inflight) {
    ac.abort();
    queue.unshift(url);
  }
};

/** Warms the HTTP cache with real image URLs. Urgent URLs jump the queue. */
export const preload = (urls: string[], urgent = false): void => {
  if (urgent) {
    const fresh = urls.filter((u) => !started.has(u));
    const first = new Set(fresh);
    queue = [...fresh, ...queue.filter((u) => !first.has(u))];
    for (const u of fresh) queued.add(u);
  } else {
    for (const u of urls) {
      if (queued.has(u)) continue;
      queued.add(u);
      queue.push(u);
    }
  }
  pump();
};

const decoded = new Map<string, HTMLImageElement>();
let nearby: string[] = [];

// Holding decoded copies of the pages around the reader lets a page turn paint without decoding first.
const decodeNearby = (): void => {
  for (const url of decoded.keys()) if (!nearby.includes(url)) decoded.delete(url);
  for (const url of nearby) {
    if (decoded.has(url) || !done.has(url)) continue;
    const img = new Image();
    img.src = url;
    decoded.set(url, img);
    img.decode().catch(() => {});
  }
};

/** Keeps these URLs decoded once downloaded, and lets go of any others. */
export const keepDecoded = (urls: string[]): void => {
  nearby = urls;
  decodeNearby();
};

export const whenIdle = (fn: () => void): void => {
  if ("requestIdleCallback" in window) requestIdleCallback(fn, { timeout: 3000 });
  else setTimeout(fn, 500);
};
