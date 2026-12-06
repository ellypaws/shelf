import { navigate } from "./state.ts";

const NAME = "page";
const DECODE_WAIT_MS = 300;

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Navigates with one image morphing into its counterpart on the next screen while everything
 * else crossfades. The counterpart is usually preloaded, so it decodes in time for the snapshot.
 */
const morph = (from: Element | null, href: string, target: () => HTMLImageElement | null): void => {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!(from instanceof HTMLElement) || !document.startViewTransition || reduced) {
    navigate(href);
    return;
  }
  from.style.viewTransitionName = NAME;
  let to: HTMLElement | null = null;
  const transition = document.startViewTransition(async () => {
    from.style.viewTransitionName = "";
    navigate(href);
    // Preact commits on a microtask, so the next screen is in the DOM after one task.
    await wait(0);
    const img = target();
    if (!img) return;
    to = img;
    img.style.viewTransitionName = NAME;
    await Promise.race([img.decode().catch(() => undefined), wait(DECODE_WAIT_MS)]);
  });
  void transition.finished.finally(() => {
    to?.style.removeProperty("view-transition-name");
  });
};

/** Opens a reader route from an image on the shelf, which grows into page `page`. */
export const openFrom = (from: Element | null, href: string, page: number): void =>
  morph(from, href, () => document.querySelector(`img[data-page="${page}"]`));

/** Returns from the reader to a shelf featuring the book, with page `page` settling onto its cover. */
export const closeTo = (href: string, page: number): void =>
  morph(document.querySelector(`.reader img[data-page="${page}"]`), href, () =>
    // A book open inside a featured collection is the one unstacked cover there.
    document.querySelector(".item[data-featured] .book:not([data-stacked]) .cover") ??
      document.querySelector(".item[data-featured] .cover"),
  );
