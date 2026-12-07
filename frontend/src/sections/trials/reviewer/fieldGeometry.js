// ==============================|| REVIEWER - FIELD GEOMETRY ||============================== //

/**
 * Pure geometry for the Reviewer's pictures: no React and no browser, so
 * `node --test` can run it. Map coordinates are in the orthophoto's CRS
 * (metres); a window is what api/map.js readWindow returns:
 * { originX, originY, resX, resY }, with resY < 0 because rows run south.
 */

const FIELD_MARGIN_SHARE = 0.03; // of the field's longer side
const FIELD_MIN_MARGIN = 1; // map units (metres)
const EDGE = 1e-9;

/** [minX, minY, maxX, maxY] of a ring of [x, y] points. */
export function ringBounds(ring) {
  const xs = ring.map((point) => point[0]);
  const ys = ring.map((point) => point[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** The bounding box of all rings, with a small margin on every side. Null when there is no ring. */
export function fieldBounds(rings, { marginShare = FIELD_MARGIN_SHARE, minMargin = FIELD_MIN_MARGIN } = {}) {
  if (!rings.length) return null;
  const bounds = rings.map(ringBounds);
  const minX = Math.min(...bounds.map((b) => b[0]));
  const minY = Math.min(...bounds.map((b) => b[1]));
  const maxX = Math.max(...bounds.map((b) => b[2]));
  const maxY = Math.max(...bounds.map((b) => b[3]));
  const margin = Math.max(minMargin, marginShare * Math.max(maxX - minX, maxY - minY));
  return [minX - margin, minY - margin, maxX + margin, maxY + margin];
}

/** Map coordinates to picture pixels. */
export function toPixel(window, [x, y]) {
  return [(x - window.originX) / window.resX, (y - window.originY) / window.resY];
}

/** Picture pixels to map coordinates. */
export function toMap(window, [i, j]) {
  return [window.originX + i * window.resX, window.originY + j * window.resY];
}

/** How a picture fits a frame without stretching (object-fit: contain): its scale and the letterbox offsets. */
export function fitContain(width, height, frameWidth, frameHeight) {
  const scale = Math.min(frameWidth / width, frameHeight / height);
  return { scale, left: (frameWidth - width * scale) / 2, top: (frameHeight - height * scale) / 2 };
}

function onSegment([px, py], [ax, ay], [bx, by]) {
  const cross = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
  const scale = Math.max(1, Math.hypot(bx - ax, by - ay));
  if (Math.abs(cross) > EDGE * scale * scale) return false;
  return px >= Math.min(ax, bx) - EDGE && px <= Math.max(ax, bx) + EDGE && py >= Math.min(ay, by) - EDGE && py <= Math.max(ay, by) + EDGE;
}

/** True when the point is inside the ring or on its edge. The ring may be rotated or closed (last point = first). */
export function pointInRing(point, ring) {
  const [px, py] = point;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const a = ring[i];
    const b = ring[j];
    if (onSegment(point, a, b)) return true;
    if (a[1] > py !== b[1] > py && px < ((b[0] - a[0]) * (py - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

/**
 * The plot whose box holds the point, as drawn: plots in their order, the
 * current plot last. Where boxes touch or overlap, the one drawn on top wins.
 */
export function boxAt(point, plots, currentId = null) {
  const current = currentId != null ? plots.find((plot) => plot.plotId === currentId) : null;
  if (current?.box && pointInRing(point, current.box)) return current;
  for (let k = plots.length - 1; k >= 0; k -= 1) {
    const plot = plots[k];
    if (plot.box && pointInRing(point, plot.box)) return plot;
  }
  return null;
}

/** The plot's name on the field: r<row>_c<col>, or its id when it has no row and column. */
export function plotName(plot) {
  return plot.row != null && plot.col != null ? `r${plot.row}_c${plot.col}` : String(plot.plotId);
}

/**
 * The plot's review state: `rejected`, `corrected`, `accepted`, `pending`
 * (flagged, needs review) or `passed` (no flag, nobody has looked).
 */
export function reviewState(plot) {
  if (plot.qc === 'rejected') return 'rejected';
  if (plot.qc === 'accepted') return plot.decision?.edited || plot.corrected ? 'corrected' : 'accepted';
  if (plot.qc === 'pending') return 'pending';
  return 'passed';
}

/**
 * Where the Reviewer goes when a plot is picked on the field. A plot in the
 * queue: its position. Any other plot: put in right after the current
 * position, so the next step continues with the rest of the queue.
 */
export function jumpTo(queue, index, plotId) {
  const position = queue.indexOf(plotId);
  if (position >= 0) return { queue, index: position };
  const at = queue.length ? Math.min(index + 1, queue.length) : 0;
  return { queue: [...queue.slice(0, at), plotId, ...queue.slice(at)], index: at };
}
