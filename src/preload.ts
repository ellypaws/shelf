import { signal } from "@preact/signals";

const MAX_ACTIVE = 2;
const queue: string[] = [];
const started = new Set<string>();
const done = new Set<string>();
let active = 0;

/** Bumps whenever a preload finishes, so views reading it recount progress. */
export const preloaded = signal(0);

export const isPreloaded = (url: string): boolean => done.has(url);

const pump = (): void => {
  while (active < MAX_ACTIVE && queue.length > 0) {
    const url = queue.shift()!;
    if (started.has(url)) continue;
    started.add(url);
    active++;
    const img = new Image();
    img.decoding = "async";
    img.onload = img.onerror = () => {
      active--;
      done.add(url);
      preloaded.value++;
      pump();
    };
    img.src = url;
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
