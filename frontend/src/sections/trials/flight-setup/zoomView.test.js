import { test } from 'node:test';
import assert from 'node:assert/strict';

import { FIT, MAX_ZOOM, clampView, nudgePoint, panBy, viewForBounds, zoomAt } from './zoomView.js';

const W = 1200;
const H = 800;
const near = (a, b) => Math.abs(a - b) < 1e-9;

/** Where an overview point shows on screen, as a share of the frame. */
const onScreen = (view, [x, y]) => [(x - view.x) / (W / view.zoom), (y - view.y) / (H / view.zoom)];

test('zooming around a point keeps it fixed on screen', () => {
  const point = [300, 500];
  let view = FIT;
  for (const factor of [2, 1.5, 3]) {
    const before = onScreen(view, point);
    view = zoomAt(view, factor, point, W, H);
    const after = onScreen(view, point);
    assert.ok(near(before[0], after[0]) && near(before[1], after[1]), `${before} → ${after}`);
  }
  assert.ok(near(view.zoom, 9));
});

test('the zoom stays between 1 and 16', () => {
  assert.equal(zoomAt(FIT, 100, [600, 400], W, H).zoom, MAX_ZOOM);
  assert.equal(zoomAt({ zoom: 2, x: 0, y: 0 }, 0.01, [600, 400], W, H).zoom, 1);
});

test('the pan clamp keeps the image in the frame', () => {
  for (const zoom of [1, 2, 7.5, 16]) {
    for (const [x, y] of [
      [-500, -500],
      [5000, 5000],
      [100, 50]
    ]) {
      const view = clampView({ zoom, x, y }, W, H);
      assert.ok(view.x >= 0 && view.y >= 0, `zoom ${zoom}: left or top edge inside the frame`);
      assert.ok(view.x + W / zoom <= W + 1e-9 && view.y + H / zoom <= H + 1e-9, `zoom ${zoom}: right or bottom edge inside the frame`);
    }
  }
  assert.deepEqual(panBy({ zoom: 2, x: 0, y: 0 }, 9999, -9999, W, H), { zoom: 2, x: 600, y: 0 });
});

test('Fit is zoom 1 with no pan', () => {
  assert.deepEqual(FIT, { zoom: 1, x: 0, y: 0 });
  assert.deepEqual(clampView({ zoom: 1, x: 300, y: 200 }, W, H), FIT);
});

test('a pair of boxes is framed and centred', () => {
  const view = viewForBounds([590, 390, 610, 410], W, H);
  assert.equal(view.zoom, MAX_ZOOM);
  const [fx, fy] = onScreen(view, [600, 400]);
  assert.ok(near(fx, 0.5) && near(fy, 0.5));
});

test('a nudged point matches the SVG transform: rotate about the centre, then move', () => {
  const [x, y] = nudgePoint([700, 400], { dxCm: 20, dyCm: -10, rotDeg: 90 }, 2, 600, 400);
  // 90° clockwise on screen (y down): (100, 0) from the centre turns to (0, 100); then +10, −5 px
  assert.ok(near(x, 610) && near(y, 495), `${x}, ${y}`);
});
