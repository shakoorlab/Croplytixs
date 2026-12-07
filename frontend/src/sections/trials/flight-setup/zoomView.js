// ==============================|| FLIGHT SETUP - ZOOM VIEW ||============================== //

/**
 * The overview's zoom and pan, as pure maths: no React and no browser, so
 * `node --test` can run it. A view is { zoom, x, y }: the zoom (1 is the whole
 * overview) and the top-left corner of the visible window, in overview pixels.
 * The window is w / zoom by h / zoom, so it keeps the overview's proportions.
 */

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 16;
export const FIT = { zoom: 1, x: 0, y: 0 };

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/** The view with its zoom in range and its window inside the image. */
export function clampView({ zoom, x, y }, w, h) {
  const z = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
  return { zoom: z, x: clamp(x, 0, w - w / z), y: clamp(y, 0, h - h / z) };
}

/** Zooms by `factor` around `point` (overview pixels): the point stays where it is on screen. */
export function zoomAt(view, factor, [px, py], w, h) {
  const zoom = clamp(view.zoom * factor, MIN_ZOOM, MAX_ZOOM);
  // where the point sits in the window, as a share of its width and height
  const fx = (px - view.x) / (w / view.zoom);
  const fy = (py - view.y) / (h / view.zoom);
  return clampView({ zoom, x: px - fx * (w / zoom), y: py - fy * (h / zoom) }, w, h);
}

/** Moves the window by (dx, dy) overview pixels. */
export function panBy(view, dx, dy, w, h) {
  return clampView({ zoom: view.zoom, x: view.x + dx, y: view.y + dy }, w, h);
}

/** A view that frames [minX, minY, maxX, maxY] with a margin, centred on it. */
export function viewForBounds([minX, minY, maxX, maxY], w, h, margin = 0.5) {
  const bw = Math.max(maxX - minX, 1) * (1 + 2 * margin);
  const bh = Math.max(maxY - minY, 1) * (1 + 2 * margin);
  const zoom = clamp(Math.min(w / bw, h / bh), MIN_ZOOM, MAX_ZOOM);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  return clampView({ zoom, x: cx - w / zoom / 2, y: cy - h / zoom / 2 }, w, h);
}

/**
 * A point with the grid nudge applied, as offsetTransform (utils.js) draws it:
 * turned by rotDeg about (cx, cy), then moved by (dxCm, dyCm).
 */
export function nudgePoint([x, y], { dxCm, dyCm, rotDeg }, cmPerPx, cx, cy) {
  const angle = (rotDeg * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const rx = cx + (x - cx) * cos - (y - cy) * sin;
  const ry = cy + (x - cx) * sin + (y - cy) * cos;
  return [rx + dxCm / cmPerPx, ry + dyCm / cmPerPx];
}
