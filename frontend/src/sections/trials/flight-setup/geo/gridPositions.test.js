import { test } from 'node:test';
import assert from 'node:assert/strict';

import { POSITION_ERRORS, autoReps, gridPositions, repeatedIds, repeatedIdsMessage } from './gridPositions.js';

// ---- made-up grids ----
// Field frame: u along the rows (east), v across them (north). Row 1 is the northern row.

const DEG = Math.PI / 180;
const ORIGIN = [651000, 1814000]; // UTM 20N, near the trials

/** A small repeatable random source. */
function seeded(seed) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

const rect = (length, width) => [
  [-length / 2, -width / 2],
  [length / 2, -width / 2],
  [length / 2, width / 2],
  [-length / 2, width / 2]
];

/** Puts a local shape (around 0, 0) at field position (u, v), with the field turned by `angle` degrees. */
function place(shape, u, v, angle) {
  const c = Math.cos(angle * DEG);
  const s = Math.sin(angle * DEG);
  return shape.map(([x, y]) => {
    const fu = u + x;
    const fv = v + y;
    return [ORIGIN[0] + fu * c - fv * s, ORIGIN[1] + fu * s + fv * c];
  });
}

/** An aligned grid: equal plots in straight rows and columns, with a wider alley after column 4. */
function bandGrid({ rows = 6, cols = 8, angle = 15 } = {}) {
  const rings = [];
  const truth = [];
  for (let r = 1; r <= rows; r += 1) {
    for (let c = 1; c <= cols; c += 1) {
      rings.push(place(rect(3, 1.2), (c - 1) * 4 + (c > 4 ? 2 : 0), (rows - r) * 2, angle));
      truth.push({ row: r, col: c });
    }
  }
  return { rings, truth };
}

/**
 * A staggered hand-drawn grid like Godet: 25 rows 1.7 m apart, a 2.57 m
 * lattice, odd rows on odd positions and even rows on even ones, 34 positions,
 * every plot moved by up to `jitter` metres. Each row is drawn by hand, so rows
 * 1, 5, 9… sit `drift` metres east and rows 3, 7, 11… `drift` metres west
 * (rows 2, 4, 6… stay on the marks). `shape(rand)` draws each box.
 */
function staggeredGrid({
  rows = 25,
  positions = 34,
  step = 2.57,
  jitter = 0.25,
  drift = 0.4,
  angle = 2.1,
  seed = 7,
  shape = () => rect(3.5, 1.5)
} = {}) {
  const rand = seeded(seed);
  const rings = [];
  const truth = [];
  for (let r = 1; r <= rows; r += 1) {
    for (let c = 1; c <= positions; c += 1) {
      if (c % 2 !== r % 2) continue;
      const du = (rand() * 2 - 1) * jitter + [0, drift, 0, -drift][r % 4];
      const dv = (rand() * 2 - 1) * jitter;
      rings.push(place(shape(rand), (c - 1) * step + du, (rows - r) * 1.7 + dv, angle));
      truth.push({ row: r, col: c });
    }
  }
  return { rings, truth };
}

const indexOf = (truth, row, col) => truth.findIndex((t) => t.row === row && t.col === col);
const fieldPosition = (ring, angle) => {
  // the ring's vertex mean, back in the field frame
  const c = Math.cos(angle * DEG);
  const s = Math.sin(angle * DEG);
  const [x, y] = [
    ring.reduce((a, p) => a + p[0], 0) / ring.length - ORIGIN[0],
    ring.reduce((a, p) => a + p[1], 0) / ring.length - ORIGIN[1]
  ];
  return [x * c + y * s, -x * s + y * c];
};
const shift = (ring, du, angle) => ring.map(([x, y]) => [x + du * Math.cos(angle * DEG), y + du * Math.sin(angle * DEG)]);

// ---- gap bands ----

test('an aligned grid turned 15° with a wider alley reads as gap bands', () => {
  const { rings, truth } = bandGrid();
  const result = gridPositions(rings, { epsg: 32620 });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.method, 'bands');
  assert.equal(result.rows, 6);
  assert.equal(result.columns, 8);
  assert.equal(result.staggered, false);
  assert.ok(Math.abs(result.angleDeg - 15) < 0.01, `angle ${result.angleDeg}`);
  assert.deepEqual(result.positions, truth);
});

test('each origin corner numbers the same grid', () => {
  const { rings, truth } = bandGrid();
  const flip = {
    'top-left': (t) => t,
    'top-right': (t) => ({ row: t.row, col: 9 - t.col }),
    'bottom-left': (t) => ({ row: 7 - t.row, col: t.col }),
    'bottom-right': (t) => ({ row: 7 - t.row, col: 9 - t.col })
  };
  Object.entries(flip).forEach(([origin, expected]) => {
    assert.deepEqual(gridPositions(rings, { epsg: 32620, origin }).positions, truth.map(expected), origin);
  });
});

// ---- lattice ----

test('a staggered hand-drawn grid reads as a lattice', () => {
  const { rings, truth } = staggeredGrid();
  const result = gridPositions(rings, { epsg: 32620 });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.method, 'lattice');
  assert.equal(result.staggered, true);
  assert.equal(result.rows, 25);
  assert.equal(result.columns, 34);
  assert.ok(Math.abs(result.stepM - 2.57) < 0.03, `step ${result.stepM}`);
  assert.deepEqual(result.positions, truth);
  assert.deepEqual(result.ambiguous, []);
  assert.equal(result.warning, null);
  assert.ok(result.rowGapM > result.rowThresholdM && result.rowInsideGapM < result.rowThresholdM);
});

test('a plot 0.48 step from its mark is snapped into its column and listed as ambiguous', () => {
  const { rings, truth } = staggeredGrid({ jitter: 0 });
  const i = indexOf(truth, 12, 18);
  rings[i] = shift(rings[i], 0.48 * 2.57, 2.1);
  const result = gridPositions(rings, { epsg: 32620 });
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.positions[i], { row: 12, col: 18 });
  assert.deepEqual(result.ambiguous, [i]);
});

test('a staggered row with 2 of 17 plots on the wrong parity is snapped (the Godet row 20 case)', () => {
  const { rings, truth } = staggeredGrid({ jitter: 0.1 });
  const moved = [indexOf(truth, 20, 10), indexOf(truth, 20, 24)];
  // 0.6 step east: rounding alone would put them on an even position
  moved.forEach((i) => (rings[i] = shift(rings[i], 0.6 * 2.57, 2.1)));
  const result = gridPositions(rings, { epsg: 32620 });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.staggered, true);
  assert.deepEqual(result.positions, truth);
  moved.forEach((i) => assert.ok(result.ambiguous.includes(i)));
});

test('a 2-plot row split 1 and 1 is not snapped and is listed as ambiguous', () => {
  const { rings, truth } = staggeredGrid({ jitter: 0 });
  // a short extra row south of row 25, one plot on an odd position and one on an even one
  const extra = [rings.length, rings.length + 1];
  rings.push(place(rect(3.5, 1.5), 4 * 2.57, -1.7, 2.1), place(rect(3.5, 1.5), 9 * 2.57, -1.7, 2.1));
  const result = gridPositions(rings, { epsg: 32620 });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.staggered, true);
  assert.deepEqual(result.positions.slice(0, truth.length), truth);
  assert.deepEqual(result.positions[extra[0]], { row: 26, col: 5 });
  assert.deepEqual(result.positions[extra[1]], { row: 26, col: 10 });
  extra.forEach((i) => assert.ok(result.ambiguous.includes(i)));
});

test('a plot missing in the middle of a row leaves the others in their columns', () => {
  const { rings, truth } = staggeredGrid();
  const gone = indexOf(truth, 12, 18);
  rings[gone] = null;
  const result = gridPositions(rings, { epsg: 32620 });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.positions[gone], null);
  assert.deepEqual(
    result.positions.filter((p, i) => i !== gone),
    truth.filter((t, i) => i !== gone)
  );
});

test('skewed trapezoids are placed by their centre of area', () => {
  // a 3.5 m base, a 1 m top pushed 0.9 m east or west at random, 1.5 m high, centred on its centre of area
  const trapezoid = (rand) => {
    const skew = (rand() < 0.5 ? -1 : 1) * 0.9;
    const ring = [
      [-1.75, 0],
      [1.75, 0],
      [0.5 + skew, 1.5],
      [-0.5 + skew, 1.5]
    ];
    if (rand() < 0.5) ring.forEach((p) => (p[1] = 1.5 - p[1])); // some upside down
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
    return ring.map(([x, y]) => [x - cx / (3 * a), y - cy / (3 * a)]);
  };
  const { rings, truth } = staggeredGrid({ jitter: 0.15, shape: trapezoid });
  // across the rows, the mean of the vertices is well off the centre of area
  const shapes = staggeredGrid({ jitter: 0, drift: 0, angle: 0, shape: trapezoid }).rings;
  const [, v] = fieldPosition(shapes[indexOf(truth, 5, 5)], 0);
  assert.ok(Math.abs(v - 20 * 1.7) > 0.1, `off by ${Math.abs(v - 20 * 1.7)} m`);
  const result = gridPositions(rings, { epsg: 32620 });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.rows, 25);
  assert.deepEqual(result.positions, truth);
});

test('trapezoid boxes give the rows’ angle within 0.2°', () => {
  const trapezoid = () => [
    [-1.75, -0.75],
    [1.75, -0.75],
    [1.2, 0.75],
    [-1.75, 0.75]
  ];
  for (const angle of [-12, 3.5, 21]) {
    const { rings } = staggeredGrid({ angle, jitter: 0, shape: trapezoid });
    const result = gridPositions(rings, { epsg: 32620 });
    assert.ok(Math.abs(result.angleDeg - angle) < 0.2, `${angle}° read as ${result.angleDeg}°`);
  }
});

// ---- failures ----

test('curved rows fail with the block message', () => {
  const { rings } = staggeredGrid({ jitter: 0 });
  const bent = rings.map((ring) => {
    const [u] = fieldPosition(ring, 2.1);
    const sag = 0.005 * (u - 42) ** 2; // metres north, 9 m at the ends
    return ring.map(([x, y]) => [x - sag * Math.sin(2.1 * DEG), y + sag * Math.cos(2.1 * DEG)]);
  });
  const result = gridPositions(bent, { epsg: 32620 });
  assert.equal(result.ok, false);
  assert.equal(result.error, POSITION_ERRORS.failed);
  assert.ok(result.positions.every((p) => p === null));
});

test('two rows merged into one fail with the block message', () => {
  const { rings, truth } = staggeredGrid({ jitter: 0 });
  // move row 13 next to row 12: their plots now sit 0.2 m apart across the rows
  const merged = rings.map((ring, i) =>
    truth[i].row === 13 ? ring.map(([x, y]) => [x - 1.5 * -Math.sin(2.1 * DEG), y - 1.5 * Math.cos(2.1 * DEG)]) : ring
  );
  const result = gridPositions(merged, { epsg: 32620 });
  assert.equal(result.ok, false);
  assert.equal(result.error, POSITION_ERRORS.failed);
});

test('an orthophoto in degrees cannot be used', () => {
  const { rings } = bandGrid();
  const result = gridPositions(rings, { epsg: 4326 });
  assert.equal(result.ok, false);
  assert.equal(result.error, POSITION_ERRORS.notMetre);
});

// ---- automatic reps ----

test('a genotype’s copies are numbered in field order', () => {
  const items = [
    { genotype: '126', row: 7, col: 5 },
    { genotype: '126', row: 3, col: 11 },
    { genotype: 126, row: 3, col: 6 },
    { genotype: '40', row: 1, col: 1 },
    { genotype: '', row: 2, col: 2 },
    null
  ];
  assert.deepEqual(autoReps(items), [3, 2, 1, 1, null, null]);
});

// ---- repeated plot identity ----

test('a repeated plot ID and a repeated row and column pair are reported', () => {
  const ids = repeatedIds(['126', '110', '126', '5', '110', '110', null, null, '']);
  assert.deepEqual(ids, { count: 2, examples: ['126', '110'] });
  assert.equal(
    repeatedIdsMessage(ids),
    '2 plot IDs appear more than once (for example 126, 110). Map another field, or use From positions.'
  );
  const pairs = repeatedIds(['3-6', '3-11', '3-6', null]);
  assert.deepEqual(pairs, { count: 1, examples: ['3-6'] });
  assert.equal(repeatedIdsMessage(pairs), '1 plot ID appears more than once (for example 3-6). Map another field, or use From positions.');
  assert.equal(repeatedIds(['1-1', '1-2', null, null]), null);
});
