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
