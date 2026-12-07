import { insetRing, ringCentroid } from './utils.js';

// ==============================|| FLIGHT SETUP - PLOT OVERLAPS ||============================== //

/**
 * Plot boxes that overlap, and boxes that are in the grid more than once.
 * Pure: no React and no browser, so `node --test` can run it.
 *
 * Rings are in overview pixels; `cmPerPx` turns the ground tolerances into
 * pixels. Each ring is shrunk by 2 cm toward its centroid before the overlap
 * test, so boxes that only touch or share an edge, and rounding, never count.
 * Two boxes whose centroids are within 10 cm and whose areas are within 10% are
 * the same box twice: a duplicate, not an overlap.
 *
 * Only boxes whose bounding boxes meet are compared (a sweep along x), so a
 * grid of a few thousand boxes stays fast.
 */

const SHRINK_CM = 2;
const DUPLICATE_CM = 10;
const DUPLICATE_AREA_SHARE = 0.1;

const NONE = { overlaps: [], overlapCount: 0, duplicateGroups: [] };

function area(ring) {
  let sum = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) sum += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  return Math.abs(sum) / 2;
}

function bounds(ring) {
  const xs = ring.map((p) => p[0]);
  const ys = ring.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
const within = (p, a, b) =>
  Math.min(a[0], b[0]) <= p[0] && p[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= p[1] && p[1] <= Math.max(a[1], b[1]);

/** True when the segments ab and cd meet, touching included. */
function segmentsMeet(a, b, c, d) {
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  return (d1 === 0 && within(a, c, d)) || (d2 === 0 && within(b, c, d)) || (d3 === 0 && within(c, a, b)) || (d4 === 0 && within(d, a, b));
}

function inside([px, py], ring) {
  let result = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) result = !result;
  }
  return result;
}

/** True when two simple polygons share area: an edge of one crosses the other, or one holds the other. */
function polygonsMeet(a, b) {
  for (let i = 0, j = a.length - 1; i < a.length; j = i, i += 1) {
    for (let k = 0, l = b.length - 1; k < b.length; l = k, k += 1) {
      if (segmentsMeet(a[j], a[i], b[l], b[k])) return true;
    }
  }
  return inside(a[0], b) || inside(b[0], a);
}

/** Joins pairs into connected groups, each sorted, in order of their first box. */
function groupsOf(pairs) {
  const parent = new Map();
  const find = (i) => {
    while (parent.get(i) !== i) {
      parent.set(i, parent.get(parent.get(i)));
      i = parent.get(i);
    }
    return i;
  };
  pairs.forEach(([i, j]) => {
    if (!parent.has(i)) parent.set(i, i);
    if (!parent.has(j)) parent.set(j, j);
    const ri = find(i);
    const rj = find(j);
    if (ri !== rj) parent.set(Math.max(ri, rj), Math.min(ri, rj));
  });
  const groups = new Map();
  [...parent.keys()].forEach((i) => {
    const root = find(i);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(i);
  });
  return [...groups.values()].map((group) => group.sort((x, y) => x - y)).sort((x, y) => x[0] - y[0]);
}

/**
 * { overlaps: [[i, j]…], overlapCount, duplicateGroups: [[i, j, …]…] }, by
 * index into `rings`. `overlapCount` is the number of different boxes in the
 * overlapping pairs.
 */
export function findPlotOverlaps(rings, cmPerPx) {
  if (!rings.length || !Number.isFinite(cmPerPx) || cmPerPx <= 0) return NONE;

  const duplicatePx = DUPLICATE_CM / cmPerPx;
  const boxes = rings.map((ring) => ({
    ring,
    bounds: bounds(ring),
    centroid: ringCentroid(ring),
    area: area(ring),
    shrunk: null // made when first needed
  }));
  const shrunk = (box) => {
    if (!box.shrunk) box.shrunk = insetRing(box.ring, SHRINK_CM / cmPerPx);
    return box.shrunk;
  };

  const order = boxes.map((box, i) => i).sort((i, j) => boxes[i].bounds[0] - boxes[j].bounds[0]);
  const overlaps = [];
  const duplicates = [];
  for (let s = 0; s < order.length; s += 1) {
    const a = boxes[order[s]];
    for (let t = s + 1; t < order.length; t += 1) {
      const b = boxes[order[t]];
      if (b.bounds[0] > a.bounds[2]) break; // sorted by left edge: nothing further right can meet `a`
      if (b.bounds[1] > a.bounds[3] || b.bounds[3] < a.bounds[1]) continue;
      const pair = order[s] < order[t] ? [order[s], order[t]] : [order[t], order[s]];
      const apart = Math.hypot(a.centroid[0] - b.centroid[0], a.centroid[1] - b.centroid[1]);
      if (apart <= duplicatePx && Math.abs(a.area - b.area) <= DUPLICATE_AREA_SHARE * Math.max(a.area, b.area)) duplicates.push(pair);
      else if (polygonsMeet(shrunk(a), shrunk(b))) overlaps.push(pair);
    }
  }

  const byIndex = (p, q) => p[0] - q[0] || p[1] - q[1];
  overlaps.sort(byIndex);
  return { overlaps, overlapCount: new Set(overlaps.flat()).size, duplicateGroups: groupsOf(duplicates) };
}
