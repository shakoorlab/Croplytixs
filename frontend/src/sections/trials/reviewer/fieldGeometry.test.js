import { test } from 'node:test';
import assert from 'node:assert/strict';

import { boxAt, fieldBounds, fitContain, jumpTo, plotName, pointInRing, reviewState, ringBounds, toMap, toPixel } from './fieldGeometry.js';

const square = (x, y, side = 2) => [
  [x, y],
  [x + side, y],
  [x + side, y + side],
  [x, y + side],
  [x, y]
];

// A 2 m square turned 45° about (10, 10): a diamond with corners 1.414 m from the centre.
const r = Math.SQRT2;
const diamond = [
  [10, 10 - r],
  [10 + r, 10],
  [10, 10 + r],
  [10 - r, 10],
  [10, 10 - r]
];

test('ringBounds gives the box of a ring', () => {
  assert.deepEqual(ringBounds(square(1, 2, 3)), [1, 2, 4, 5]);
});

test('the field is every box plus a margin', () => {
  // 100 m across: 3 % is 3 m, more than the 1 m minimum.
  assert.deepEqual(fieldBounds([square(0, 0), square(98, 18)]), [-3, -3, 103, 23]);
  // 4 m across: 3 % is 0.12 m, so the 1 m minimum wins.
  assert.deepEqual(fieldBounds([square(0, 0), square(2, 0)]), [-1, -1, 5, 3]);
  assert.equal(fieldBounds([]), null);
});

test('map and pixel coordinates convert both ways', () => {
  const window = { originX: 500000, originY: 1200000, resX: 0.05, resY: -0.05 };
  assert.deepEqual(toPixel(window, [500010, 1199995]), [200, 100]);
  const [x, y] = toMap(window, [200, 100]);
  assert.ok(Math.abs(x - 500010) < 1e-6 && Math.abs(y - 1199995) < 1e-6);
  const [i, j] = toPixel(window, toMap(window, [37.5, 812.25]));
  assert.ok(Math.abs(i - 37.5) < 1e-6 && Math.abs(j - 812.25) < 1e-6);
});

test('a picture fits its frame without stretching', () => {
  assert.deepEqual(fitContain(2000, 1000, 800, 800), { scale: 0.4, left: 0, top: 200 });
  assert.deepEqual(fitContain(1000, 2000, 800, 800), { scale: 0.4, left: 200, top: 0 });
});

test('a point is inside or outside a rotated box', () => {
  assert.ok(pointInRing([10, 10], diamond));
  assert.ok(pointInRing([10.6, 10.6], diamond));
  // Inside the diamond's bounding box but outside the diamond.
  assert.ok(!pointInRing([10.9, 10.9], diamond));
  assert.ok(!pointInRing([20, 10], diamond));
  // On the edge counts as inside.
  assert.ok(pointInRing([10 + r / 2, 10 - r / 2], diamond));
});

test('where two boxes touch, the box drawn on top wins', () => {
  const plots = [{ plotId: 'a', box: square(0, 0) }, { plotId: 'b', box: square(2, 0) }, { plotId: 'old' }];
  assert.equal(boxAt([2, 1], plots).plotId, 'b');
  assert.equal(boxAt([2, 1], plots, 'a').plotId, 'a');
  assert.equal(boxAt([1, 1], plots, 'b').plotId, 'a');
  assert.equal(boxAt([9, 9], plots), null);
});

test('a plot is named by row and column, or by its id', () => {
  assert.equal(plotName({ plotId: '101', row: 3, col: 7 }), 'r3_c7');
  assert.equal(plotName({ plotId: '101', row: null, col: 7 }), '101');
});

test('a plot reads as its review state', () => {
  assert.equal(reviewState({ qc: 'accepted' }), 'accepted');
  assert.equal(reviewState({ qc: 'accepted', decision: { edited: true } }), 'corrected');
  assert.equal(reviewState({ qc: 'accepted', corrected: true }), 'corrected');
  assert.equal(reviewState({ qc: 'rejected' }), 'rejected');
  assert.equal(reviewState({ qc: 'pending' }), 'pending');
  assert.equal(reviewState({ qc: 'passed' }), 'passed');
});

test('a plot in the queue is jumped to where it is', () => {
  const queue = ['a', 'b', 'c', 'd'];
  const next = jumpTo(queue, 1, 'd');
  assert.equal(next.queue, queue);
  assert.equal(next.index, 3);
});

test('a plot not in the queue goes right after the current one, and the queue continues', () => {
  const next = jumpTo(['a', 'b', 'c', 'd'], 1, 'x');
  assert.deepEqual(next.queue, ['a', 'b', 'x', 'c', 'd']);
  assert.equal(next.index, 2);
  // Arrow right from the inserted plot continues with the rest of the queue.
  assert.equal(next.queue[next.index + 1], 'c');
});

test('a finished queue gets the plot at its end; an empty queue gets it first', () => {
  assert.deepEqual(jumpTo(['a', 'b'], 1, 'x'), { queue: ['a', 'b', 'x'], index: 2 });
  assert.deepEqual(jumpTo([], 0, 'x'), { queue: ['x'], index: 0 });
});
