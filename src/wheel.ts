const TURN_PX = 40;
const QUIET_MS = 250;

/** Wheel deltas in pixels, whatever unit the device reports. */
export const wheelDelta = (e: WheelEvent): { dx: number; dy: number } => {
  const unit = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 32 : 1;
  return { dx: e.deltaX * unit, dy: e.deltaY * unit };
};

/**
 * Turns sideways wheel input into at most one page turn per gesture, so a tilt click or a
 * trackpad swipe moves one page however many events it sends. Returns 1, -1 or 0.
 */
export const sidewaysTurns = (): ((dx: number) => number) => {
  let sum = 0;
  let last = 0;
  let turned = false;
  return (dx) => {
    const now = performance.now();
    if (now - last > QUIET_MS) {
      sum = 0;
      turned = false;
    }
    last = now;
    if (turned) return 0;
    sum += dx;
    if (Math.abs(sum) < TURN_PX) return 0;
    turned = true;
    return Math.sign(sum);
  };
};
