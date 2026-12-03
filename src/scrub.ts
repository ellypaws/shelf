/** Time constant of the glide toward the scrubber, in milliseconds. Lower follows tighter. */
const GLIDE_MS = 45;
/** Above this scrub speed, in pages a second, views jump to the target instead of gliding. */
const SNAP_SPEED = 30;
/** How fast a measured scrub speed fades once the scrubber stops moving, in milliseconds. */
const SPEED_DECAY_MS = 150;

export type ScrubSpeed = { value: number; target: number; at: number };

export const scrubSpeed = (target: number): ScrubSpeed => ({ value: 0, target, at: -Infinity });

/** Folds a new scrubber target into the running speed estimate. */
export const trackSpeed = (s: ScrubSpeed, target: number): ScrubSpeed => {
  const now = performance.now();
  const v = (Math.abs(target - s.target) * 1000) / Math.max(now - s.at, 8);
  return { value: (current(s, now) + v) / 2, target, at: now };
};

const current = (s: ScrubSpeed, now: number): number => s.value * Math.exp(-(now - s.at) / SPEED_DECAY_MS);

/**
 * Moves `from` toward `to` over a frame of `dt` milliseconds. Fast scrubbing jumps straight there,
 * so flicking back and forth swaps pages instantly instead of trailing behind.
 */
export const glide = (from: number, to: number, dt: number, s: ScrubSpeed, now: number): number => {
  if (current(s, now) > SNAP_SPEED) return to;
  return from + (to - from) * (1 - Math.exp(-dt / GLIDE_MS));
};
