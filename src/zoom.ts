export type Rect = { l: number; t: number; r: number; b: number };

/** Scale and offset applied to the spread, plus the frame they were clamped against. */
export type Zoom = { s: number; x: number; y: number; bounds: Rect; vw: number; vh: number };

export const MAX_SCALE = 6;
export const NAVIGATOR_SCALE = 1.5;

export const unzoomed = (bounds: Rect, vw: number, vh: number): Zoom => ({
  s: 1,
  x: 0,
  y: 0,
  bounds,
  vw,
  vh,
});

const clampAxis = (offset: number, s: number, lo: number, hi: number, size: number): number => {
  if ((hi - lo) * s <= size) return (size - (lo + hi) * s) / 2;
  return Math.min(Math.max(offset, size - hi * s), -lo * s);
};

/** Keeps the pages covering the view when larger than it, and centred when smaller. */
export const clampZoom = (z: Zoom): Zoom => {
  const s = Math.min(Math.max(z.s, 1), MAX_SCALE);
  if (s === 1) return unzoomed(z.bounds, z.vw, z.vh);
  return {
    ...z,
    s,
    x: clampAxis(z.x, s, z.bounds.l, z.bounds.r, z.vw),
    y: clampAxis(z.y, s, z.bounds.t, z.bounds.b, z.vh),
  };
};

/** Scales by factor while keeping the screen point (px, py) fixed. */
export const zoomAt = (z: Zoom, px: number, py: number, factor: number): Zoom => {
  const s = Math.min(Math.max(z.s * factor, 1), MAX_SCALE);
  const k = s / z.s;
  return clampZoom({ ...z, s, x: px - (px - z.x) * k, y: py - (py - z.y) * k });
};

/** Moves the view so the unscaled content point (cx, cy) sits in the middle of the screen. */
export const centerOn = (z: Zoom, cx: number, cy: number): Zoom =>
  clampZoom({ ...z, x: z.vw / 2 - z.s * cx, y: z.vh / 2 - z.s * cy });

/** The visible part of the content in unscaled coordinates. */
export const visibleRect = (z: Zoom): Rect => ({
  l: -z.x / z.s,
  t: -z.y / z.s,
  r: (z.vw - z.x) / z.s,
  b: (z.vh - z.y) / z.s,
});

/** Where the image actually draws inside an object-fit: contain box. */
export const imageRect = (img: HTMLImageElement, align: "left" | "right" | "center"): Rect => {
  const boxW = img.offsetWidth;
  const boxH = img.offsetHeight;
  const natW = img.naturalWidth || Number(img.getAttribute("width")) || boxW;
  const natH = img.naturalHeight || Number(img.getAttribute("height")) || boxH;
  const k = Math.min(boxW / natW, boxH / natH);
  const w = natW * k;
  const h = natH * k;
  const dx = align === "left" ? 0 : align === "right" ? boxW - w : (boxW - w) / 2;
  const l = img.offsetLeft + dx;
  const t = img.offsetTop + (boxH - h) / 2;
  return { l, t, r: l + w, b: t + h };
};
