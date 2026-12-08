import { clampView, viewForBounds } from './flight-setup/zoomView.js';
import { plotName, pointInRing, ringBounds, toPixel } from './reviewer/fieldGeometry.js';

// ==============================|| TRIALS - OVERLAY GEOMETRY ||============================== //

/**
 * Pure geometry for the flight page's field picture (the result's overlay
 * image): no React and no browser, so `node --test` can run it.
 *
 * The overlay is the result's field window (`field`: width, height and its
 * rasterio transform [a, b, c, d, e, f]) scaled down to the image's natural
 * size, so a pixel of the image is a × width / naturalWidth map units across
 * and e × height / naturalHeight down. Orthos are north-up, so b and d are 0;
 * anything else draws nothing.
 */

/** The window toPixel needs, or null when the field, its transform or the image size is missing, or the transform is rotated. */
export function overlayWindow(field, naturalWidth, naturalHeight) {
  const transform = field?.transform;
  if (!Array.isArray(transform) || transform.length < 6 || !field.width || !field.height || !naturalWidth || !naturalHeight) return null;
  const [a, b, c, d, e, f] = transform;
  if (b !== 0 || d !== 0 || !a || !e) return null;
  return { originX: c, originY: f, resX: (a * field.width) / naturalWidth, resY: (e * field.height) / naturalHeight };
}

/** The plot's box in image pixels, or null with no window or no box. */
export function plotOutline(window, plot) {
  if (!window || !Array.isArray(plot?.box) || plot.box.length < 3) return null;
  return plot.box.map((point) => toPixel(window, point));
}

/** Every plot's outline in image pixels, with its bounds and area, for drawing and hit tests. Plots without one are left out. */
export function plotOutlines(window, plots) {
  if (!window) return [];
  return plots.flatMap((plot) => {
    const ring = plotOutline(window, plot);
    return ring ? [{ plotId: plot.plotId, name: plotName(plot), ring, bounds: ringBounds(ring), area: ringArea(ring) }] : [];
  });
}

/** A ring's area (shoelace formula), whatever its direction. */
export function ringArea(ring) {
  let sum = 0;
  ring.forEach(([x0, y0], i) => {
    const [x1, y1] = ring[(i + 1) % ring.length];
    sum += x0 * y1 - x1 * y0;
  });
  return Math.abs(sum) / 2;
}

/**
 * The plot ID whose outline holds the point (image pixels), or null on empty
 * ground. Where outlines overlap, the smaller one wins. Each outline's bounds
 * are checked first, so a pointer move over a large trial stays fast.
 */
export function plotAt([x, y], outlines) {
  let best = null;
  outlines.forEach((outline) => {
    const [minX, minY, maxX, maxY] = outline.bounds || ringBounds(outline.ring);
    if (x < minX || x > maxX || y < minY || y > maxY) return;
    if (!pointInRing([x, y], outline.ring)) return;
    const area = outline.area ?? ringArea(outline.ring);
    if (!best || area < best.area) best = { plotId: outline.plotId, area };
  });
  return best ? best.plotId : null;
}

/**
 * Where a label of `labelWidth` × `labelHeight` (image pixels) goes: centred
 * above the box, below it when there is no room above, and moved in from the
 * picture's edges. Returns its top-left corner.
 */
export function labelSpot(ring, width, height, labelWidth, labelHeight, gap = 0) {
  const [minX, minY, maxX, maxY] = ringBounds(ring);
  const clamp = (value, low, high) => Math.min(Math.max(value, low), Math.max(low, high));
  const x = clamp((minX + maxX) / 2 - labelWidth / 2, 0, width - labelWidth);
  const above = minY - gap - labelHeight;
  const y = above >= 0 ? above : clamp(maxY + gap, 0, height - labelHeight);
  return [x, y];
}

/**
 * The view (zoomView.js: { zoom, x, y }) that frames a plot's bounds with
 * `margin` plot widths on each side. The zoom stops at `maxZoom`: the overlay
 * is stored at most 2000 px wide, so more zoom only shows blur.
 */
export function plotView(bounds, w, h, { margin = 1, maxZoom = 6 } = {}) {
  const view = viewForBounds(bounds, w, h, margin);
  if (view.zoom <= maxZoom) return view;
  const [minX, minY, maxX, maxY] = bounds;
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  return clampView({ zoom: maxZoom, x: cx - w / maxZoom / 2, y: cy - h / maxZoom / 2 }, w, h);
}

/** The image pixel under a pointer at (fx, fy), each a share (0 to 1) of the shown frame, in `view`. */
export function pointInView(view, fx, fy, w, h) {
  return [view.x + (fx * w) / view.zoom, view.y + (fy * h) / view.zoom];
}

/**
 * The ID `delta` steps from `currentId` in `ids`, or null past either end (no
 * wrap). With no current ID, or one not in the list, a step forward gives the
 * first ID and a step back the last.
 */
export function stepPlot(ids, currentId, delta) {
  if (!ids.length) return null;
  const index = currentId == null ? -1 : ids.indexOf(currentId);
  if (index < 0) return delta > 0 ? ids[0] : ids[ids.length - 1];
  return ids[index + delta] ?? null;
}

/** labelSpot, but kept inside the visible window of `view`, not the whole picture. */
export function windowLabelSpot(ring, view, w, h, labelWidth, labelHeight, gap = 0) {
  const shifted = ring.map(([x, y]) => [x - view.x, y - view.y]);
  const [x, y] = labelSpot(shifted, w / view.zoom, h / view.zoom, labelWidth, labelHeight, gap);
  return [x + view.x, y + view.y];
}
