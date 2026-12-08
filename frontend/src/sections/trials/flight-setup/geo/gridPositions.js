import { epsgToProj4 } from './crs.js';

// ==============================|| FLIGHT SETUP - GRID POSITIONS ||============================== //

/**
 * Rows and columns from where the plot boxes sit, for a grid with no row and
 * column fields. Pure: no React and no browser, so `node --test` can run it.
 *
 * Rings are in the orthophoto's CRS, in metres. A box's position is its centre
 * of area (hand-drawn trapezoids pull the mean of the vertices off centre).
 * The steps:
 *  1. The rows' direction: the circular mean of every box's long direction,
 *     from its minimum-area rectangle (angles doubled, so 1° and 179° agree).
 *     Centres are turned by minus that angle: u runs along the rows, v across
 *     them (v grows north).
 *  2. Rows: a new row starts where the gap in v is more than 0.35 of the median
 *     box width. A row that looks like two merged rows fails the method.
 *  3. Columns: gap bands along u when they are clean (an aligned grid), else a
 *     lattice fitted to u (a hand-drawn grid), with or without a stagger.
 *  4. Numbering from the origin corner.
 *  5. Checks: a fit that is too loose, or two boxes on one row and column, fail.
 *     Rows closer than 1.5 times the threshold give a warning.
 */

export const POSITION_ERRORS = {
  notMetre: 'Rows and columns from positions need an orthophoto in a metre-based coordinate system (for example UTM).',
  failed: 'Rows and columns could not be worked out from this grid. Add row and column fields to the shapefile.',
  closeRows: 'Rows are close together. Check the row labels.'
};

export const ORIGINS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];

const BAND_GAP_SHARE = 0.5; // of the median box length
const ROW_GAP_SHARE = 0.35; // of the median box width
const CLOSE_ROWS = 1.5; // smallest gap between rows under this times the threshold: a warning
const MERGED_ROW = 1.5; // a row with more than this times the median plots per row: two merged rows
const MERGED_SPLIT = [0.4, 0.6]; // a staggered row of 3 or more plots split this evenly: two merged rows
const BAND_SEPARATION = 3; // smallest gap between bands, against the largest gap inside one
const STEP_RANGE = 0.1; // ± around each trial step
const STEP_INCREMENT = 0.001;
const TIE = 0.02; // step units: closer than this, the larger step wins
const MAX_MEAN_DISTANCE = 0.15; // step units
const STAGGER_SHARE = 0.9;
const AMBIGUOUS = 0.35; // step units

const median = (values) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/** A ring's centre of area (shoelace formula); the mean of its vertices when it has no area. */
function areaCentre(ring) {
  let a = 0;
  let cx = 0;
  let cy = 0;
  ring.forEach(([x0, y0], i) => {
    const [x1, y1] = ring[(i + 1) % ring.length];
    const f = x0 * y1 - x1 * y0;
    a += f;
    cx += (x0 + x1) * f;
    cy += (y0 + y1) * f;
  });
  if (Math.abs(a) < 1e-12) return [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];
  return [cx / (3 * a), cy / (3 * a)];
}

/** True when the CRS's units are metres. */
export function isMetreCrs(epsg) {
  return /\+units=m\b/.test(epsgToProj4(epsg) || '');
}

/**
 * A ring's long direction, in radians: the long side of its minimum-area
 * bounding rectangle. One of the rectangle's sides lies along an edge of the
 * ring, so each edge's direction is tried.
 */
function ringDirection(ring) {
  let best = null;
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length];
    if (a[0] === b[0] && a[1] === b[1]) return;
    const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    ring.forEach(([x, y]) => {
      const u = x * cos + y * sin;
      const v = -x * sin + y * cos;
      minU = Math.min(minU, u);
      maxU = Math.max(maxU, u);
      minV = Math.min(minV, v);
      maxV = Math.max(maxV, v);
    });
    const area = (maxU - minU) * (maxV - minV);
    if (!best || area < best.area) best = { area, angle: maxU - minU >= maxV - minV ? angle : angle + Math.PI / 2 };
  });
  return best ? best.angle : 0;
}

/** The rows' direction, in radians: circular mean of the doubled long directions of the rings. */
function rowAngle(rings) {
  let c = 0;
  let s = 0;
  rings.forEach((ring) => {
    const angle = ringDirection(ring);
    c += Math.cos(2 * angle);
    s += Math.sin(2 * angle);
  });
  return Math.atan2(s, c) / 2;
}

/** Splits sorted values into groups wherever the gap is larger than `gap`. Returns groups of indices into `order`. */
function splitByGap(order, value, gap) {
  const groups = [];
  order.forEach((i, n) => {
    if (n === 0 || value[i] - value[order[n - 1]] > gap) groups.push([]);
    groups[groups.length - 1].push(i);
  });
  return groups;
}

/** Method A: gap bands along u. Band index per plot, or null when the bands are not clean. */
function bands(items, rowOf, gap) {
  const order = items.map((item, i) => i).sort((a, b) => items[a].u - items[b].u);
  const groups = splitByGap(
    order,
    items.map((item) => item.u),
    gap
  );
  const band = [];
  groups.forEach((group, k) => group.forEach((i) => (band[i] = k)));
  const seen = new Set();
  for (let i = 0; i < items.length; i += 1) {
    const key = `${rowOf[i]}|${band[i]}`;
    if (seen.has(key)) return null; // two plots of one row in one band
    seen.add(key);
  }
  let inside = 0;
  groups.forEach((group) => {
    for (let n = 1; n < group.length; n += 1) inside = Math.max(inside, items[group[n]].u - items[group[n - 1]].u);
  });
  let between = Infinity;
  for (let k = 1; k < groups.length; k += 1) {
    between = Math.min(between, items[groups[k][0]].u - items[groups[k - 1][groups[k - 1].length - 1]].u);
  }
  return between >= BAND_SEPARATION * inside ? { band, count: groups.length } : null;
}

/** The step near `around`, and its phase, that put the values closest to a lattice. Distances in step units. */
function fitLattice(values, around) {
  let best = null;
  for (let f = 1 - STEP_RANGE; f <= 1 + STEP_RANGE + 1e-9; f += STEP_INCREMENT) {
    const step = around * f;
    let c = 0;
    let s = 0;
    values.forEach((u) => {
      c += Math.cos((2 * Math.PI * u) / step);
      s += Math.sin((2 * Math.PI * u) / step);
    });
    const phase = (step * Math.atan2(s, c)) / (2 * Math.PI);
    let sum = 0;
    values.forEach((u) => {
      const t = (u - phase) / step;
      sum += Math.abs(t - Math.round(t));
    });
    const mean = sum / values.length;
    if (!best || mean < best.mean) best = { step, phase, mean };
  }
  return best;
}

const failure = (rings, error) => ({ ok: false, error, positions: rings.map(() => null), ambiguous: [] });

/**
 * { ok, error, method: 'bands' | 'lattice', rows, columns, staggered, stepM,
 *   angleDeg, ambiguous: [index…], positions: [{ row, col } | null…] }.
 * `rings` may hold nulls (no usable polygon): they get a null position.
 */
export function gridPositions(rings, { epsg, origin = 'top-left' } = {}) {
  if (!isMetreCrs(epsg)) return failure(rings, POSITION_ERRORS.notMetre);
  const indices = rings.map((ring, i) => (ring && ring.length >= 3 ? i : -1)).filter((i) => i >= 0);
  if (!indices.length) return failure(rings, POSITION_ERRORS.failed);

  // 1. turn the grid so its rows run along u
  const angle = rowAngle(indices.map((i) => rings[i]));
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const turn = ([x, y]) => [x * cos + y * sin, -x * sin + y * cos];
  const items = indices.map((i) => {
    // Centred on the box's own centre before turning: map coordinates are large, the boxes small.
    const [ox, oy] = rings[i][0];
    const local = rings[i].map(([x, y]) => [x - ox, y - oy]);
    const [cx, cy] = areaCentre(local);
    const [u, v] = turn([cx + ox, cy + oy]);
    const points = rings[i].map(turn);
    const us = points.map((p) => p[0]);
    const vs = points.map((p) => p[1]);
    return {
      index: i,
      u,
      v,
      length: Math.max(...us) - Math.min(...us),
      width: Math.max(...vs) - Math.min(...vs)
    };
  });
  // small numbers: the lattice fit works on u from the westmost plot
  const minU = Math.min(...items.map((item) => item.u));
  items.forEach((item) => (item.u -= minU));

  // 2. rows, south to north
  const byV = items.map((item, i) => i).sort((a, b) => items[a].v - items[b].v);
  const rowThreshold = ROW_GAP_SHARE * median(items.map((item) => item.width));
  const rowGroups = splitByGap(
    byV,
    items.map((item) => item.v),
    rowThreshold
  );
  const rowOf = [];
  rowGroups.forEach((group, r) => group.forEach((i) => (rowOf[i] = r)));
  // The rows' safety margin: the smallest gap between neighbouring rows and the
  // largest gap inside one, against the threshold.
  let rowGap = null;
  for (let r = 1; r < rowGroups.length; r += 1) {
    const gap = Math.min(...rowGroups[r].map((i) => items[i].v)) - Math.max(...rowGroups[r - 1].map((i) => items[i].v));
    rowGap = rowGap == null ? gap : Math.min(rowGap, gap);
  }
  let insideGap = 0;
  rowGroups.forEach((group) => {
    for (let n = 1; n < group.length; n += 1) insideGap = Math.max(insideGap, items[group[n]].v - items[group[n - 1]].v);
  });
  // two rows merged into one: far more plots than a row has
  const perRow = median(rowGroups.map((group) => group.length));
  if (rowGroups.some((group) => group.length > MERGED_ROW * perRow)) return failure(rings, POSITION_ERRORS.failed);

  // 3. columns: clean gap bands first, else a lattice
  let method = 'bands';
  let column = []; // 0-based, west to east
  let columns = 0;
  let staggered = false;
  let stepM = null;
  const ambiguous = [];
  const banded = bands(items, rowOf, BAND_GAP_SHARE * median(items.map((item) => item.length)));
  if (banded) {
    column = banded.band;
    columns = banded.count;
  } else {
    method = 'lattice';
    const spacings = [];
    rowGroups.forEach((group) => {
      const us = group.map((i) => items[i].u).sort((a, b) => a - b);
      for (let n = 1; n < us.length; n += 1) spacings.push(us[n] - us[n - 1]);
    });
    const d = median(spacings);
    if (!d) return failure(rings, POSITION_ERRORS.failed);
    const us = items.map((item) => item.u);
    const whole = fitLattice(us, d);
    const half = fitLattice(us, d / 2);
    const fit = half.mean < whole.mean - TIE ? half : whole;
    if (fit.mean > MAX_MEAN_DISTANCE) return failure(rings, POSITION_ERRORS.failed);
    stepM = fit.step;
    const t = us.map((u) => (u - fit.phase) / fit.step);
    let k = t.map((value) => Math.round(value));
    t.forEach((value, i) => {
      if (Math.abs(value - k[i]) > AMBIGUOUS) ambiguous.push(i);
    });
    if (fit === half) {
      // Staggered, decided over the whole grid: each row keeps to odd or to even
      // lattice positions. A row's majority parity is the one most of its plots
      // sit on; a tied row has none, and does not count either way.
      let onMajority = 0;
      let counted = 0;
      const parityOf = rowGroups.map((group) => {
        const odd = group.filter((i) => Math.abs(k[i] % 2) === 1).length;
        const even = group.length - odd;
        if (odd === even) return null;
        onMajority += Math.max(odd, even);
        counted += group.length;
        return odd > even ? 1 : 0;
      });
      if (counted && onMajority >= STAGGER_SHARE * counted) {
        staggered = true;
        // two staggered rows merged into one: odd and even about equal (a 2-plot row split 1 and 1 is only a tie)
        const merged = rowGroups.some((group) => {
          if (group.length < 3) return false;
          const odd = group.filter((i) => Math.abs(k[i] % 2) === 1).length / group.length;
          return odd >= MERGED_SPLIT[0] && odd <= MERGED_SPLIT[1];
        });
        if (merged) return failure(rings, POSITION_ERRORS.failed);
        k = k.map((value, i) => {
          const parity = parityOf[rowOf[i]];
          if (parity === null) {
            // a tied row is not snapped: its plots are left for a person to check
            if (!ambiguous.includes(i)) ambiguous.push(i);
            return value;
          }
          return Math.abs(value % 2) === parity ? value : 2 * Math.round((t[i] - parity) / 2) + parity;
        });
      }
    }
    const kMin = Math.min(...k);
    column = k.map((value) => value - kMin);
    columns = Math.max(...column) + 1;
  }

  // 4. numbering from the origin corner: top is north (largest v), left is west (smallest u)
  const fromTop = origin.startsWith('top');
  const fromLeft = origin.endsWith('left');
  const positions = rings.map(() => null);
  const taken = new Set();
  for (let i = 0; i < items.length; i += 1) {
    const row = fromTop ? rowGroups.length - rowOf[i] : rowOf[i] + 1;
    const col = fromLeft ? column[i] + 1 : columns - column[i];
    const key = `${row}-${col}`;
    // 5. two boxes on one row and column: the fit is wrong
    if (taken.has(key)) return failure(rings, POSITION_ERRORS.failed);
    taken.add(key);
    positions[items[i].index] = { row, col };
  }

  return {
    ok: true,
    error: null,
    method,
    rows: rowGroups.length,
    columns,
    staggered,
    stepM,
    angleDeg: (angle * 180) / Math.PI,
    rowGapM: rowGap,
    rowInsideGapM: insideGap,
    rowThresholdM: rowThreshold,
    warning: rowGap != null && rowGap < CLOSE_ROWS * rowThreshold ? POSITION_ERRORS.closeRows : null,
    ambiguous: ambiguous.map((i) => items[i].index),
    positions
  };
}

// Row and column values from a shapefile's fields can be text: "11" comes after "3".
const byNumber = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true });

/**
 * Automatic rep numbers: each genotype's copies in field order (by row, then
 * column, as numbered from the origin corner), 1, 2, 3… `items` are
 * [{ genotype, row, col } | null…]; a plot with no genotype or no position gets null.
 */
export function autoReps(items) {
  const reps = items.map(() => null);
  const byGenotype = new Map();
  items.forEach((item, i) => {
    const genotype = item?.genotype == null ? '' : String(item.genotype).trim();
    if (!genotype || item.row == null || item.row === '' || item.col == null || item.col === '') return;
    if (!byGenotype.has(genotype)) byGenotype.set(genotype, []);
    byGenotype.get(genotype).push(i);
  });
  byGenotype.forEach((group) => {
    group.sort((a, b) => byNumber(items[a].row, items[b].row) || byNumber(items[a].col, items[b].col));
    group.forEach((i, n) => (reps[i] = n + 1));
  });
  return reps;
}

/** Plot ids that appear more than once, nulls skipped: { count, examples } (examples in file order), or null. */
export function repeatedIds(ids) {
  const seen = new Set();
  const repeated = [];
  ids.forEach((id) => {
    if (id == null || id === '') return;
    if (seen.has(id) && !repeated.includes(id)) repeated.push(id);
    seen.add(id);
  });
  return repeated.length ? { count: repeated.length, examples: repeated.slice(0, 2) } : null;
}

/** The message for repeated plot ids, the same as the backend's (app/pipeline/grid.py). */
export const repeatedIdsMessage = ({ count, examples }) =>
  `${count} plot ID${count === 1 ? '' : 's'} appear${count === 1 ? 's' : ''} more than once (for example ${examples.join(', ')}). Map another field, or use From positions.`;
