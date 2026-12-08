import { test } from 'node:test';
import assert from 'node:assert/strict';

import { labelSpot, overlayWindow, plotAt, plotOutline, plotOutlines } from './overlayGeometry.js';

// A 2000 × 1000 px field window at 2 cm per pixel, its top-left corner at (651000, 1814020) in UTM.
const FIELD = { width: 2000, height: 1000, transform: [0.02, 0, 651000, 0, -0.02, 1814020] };
const box = (x0, y0, x1, y1) => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
  [x0, y0]
];
const near = (actual, expected) =>
  actual.forEach((point, i) => point.forEach((v, k) => assert.ok(Math.abs(v - expected[i][k]) < 1e-6, `${actual} vs ${expected}`)));

test('a box maps to the image pixels for a known transform and image size', () => {
  // the image is the field scaled to half: 1000 × 500 px, 4 cm per pixel
  const window = overlayWindow(FIELD, 1000, 500);
  assert.deepEqual(window, { originX: 651000, originY: 1814020, resX: 0.04, resY: -0.04 });
  const ring = plotOutline(window, { plotId: '1-1', box: box(651004, 1814016, 651008, 1814018) });
  near(ring, [
    [100, 100],
    [200, 100],
    [200, 50],
    [100, 50],
    [100, 100]
  ]);
});

test('a scale that differs across and down still maps right', () => {
  // natural size not proportional to the field: 800 × 500 px
  const window = overlayWindow(FIELD, 800, 500);
  assert.ok(Math.abs(window.resX - 0.05) < 1e-12 && Math.abs(window.resY + 0.04) < 1e-12);
  // 4 m east and 4 m south of the corner, to 8 m east and 2 m south
  near(plotOutline(window, { box: box(651004, 1814016, 651008, 1814018) }), [
    [80, 100],
    [160, 100],
    [160, 50],
    [80, 50],
    [80, 100]
  ]);
});

test('a point inside a box hits it and one outside does not', () => {
  const window = overlayWindow(FIELD, 1000, 500);
  const outlines = plotOutlines(window, [
    { plotId: 'a', row: 1, col: 1, box: box(651004, 1814016, 651008, 1814018) },
    { plotId: 'b', row: 1, col: 2, box: box(651010, 1814016, 651014, 1814018) }
  ]);
  assert.equal(outlines[0].name, 'r1_c1');
  assert.equal(plotAt([150, 75], outlines), 'a');
  assert.equal(plotAt([300, 75], outlines), 'b');
  assert.equal(plotAt([225, 75], outlines), null); // the alley between them
  assert.equal(plotAt([150, 300], outlines), null);
});

test('where boxes overlap, the smaller one wins', () => {
  const window = overlayWindow(FIELD, 1000, 500);
  const outlines = plotOutlines(window, [
    { plotId: 'small', box: box(651005, 1814016.5, 651006, 1814017.5) },
    { plotId: 'big', box: box(651004, 1814016, 651008, 1814018) }
  ]);
  assert.equal(plotAt([137, 75], outlines), 'small');
  assert.equal(plotAt([110, 60], outlines), 'big');
});

test('a missing field, a missing box or a rotated transform draws nothing', () => {
  assert.equal(overlayWindow(null, 1000, 500), null);
  assert.equal(overlayWindow({ width: 2000, height: 1000 }, 1000, 500), null);
  assert.equal(overlayWindow({ ...FIELD, transform: [0.02, 0.001, 651000, 0, -0.02, 1814020] }, 1000, 500), null);
  assert.equal(overlayWindow({ ...FIELD, transform: [0.02, 0, 651000, 0.001, -0.02, 1814020] }, 1000, 500), null);
  assert.equal(overlayWindow(FIELD, 0, 0), null);
  const window = overlayWindow(FIELD, 1000, 500);
  assert.equal(plotOutline(window, { plotId: 'x', box: null }), null);
  assert.equal(plotOutline(null, { plotId: 'x', box: box(0, 0, 1, 1) }), null);
  assert.deepEqual(plotOutlines(window, [{ plotId: 'x', box: null }]), []);
  assert.deepEqual(plotOutlines(null, [{ plotId: 'x', box: box(0, 0, 1, 1) }]), []);
});

test('the label stays inside the picture', () => {
  const ring = box(10, 2, 30, 12); // near the top-left corner
  assert.deepEqual(labelSpot(ring, 100, 50, 40, 8, 2), [0, 14]); // no room above: below, moved in from the left edge
  assert.deepEqual(labelSpot(box(40, 30, 60, 40), 100, 50, 20, 8, 2), [40, 20]); // room above: centred above
  assert.deepEqual(labelSpot(box(90, 45, 99, 49), 100, 50, 30, 8, 2), [70, 35]); // bottom-right corner
});
