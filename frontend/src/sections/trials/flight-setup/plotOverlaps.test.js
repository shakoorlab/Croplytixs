import { test } from 'node:test';
import assert from 'node:assert/strict';

import { findPlotOverlaps } from './plotOverlaps.js';

const CM_PER_PX = 2; // 2 cm of ground per overview pixel: 2 cm shrink = 1 px, 10 cm = 5 px

/** An axis-aligned box as toOverviewPlots draws it: four corners, not closed. */
const rect = (x, y, w, h) => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h]
];

/** A w by h box centred on (cx, cy), turned by `deg`. */
const turned = (cx, cy, w, h, deg) => {
  const a = (deg * Math.PI) / 180;
  return [
    [-w / 2, -h / 2],
    [w / 2, -h / 2],
    [w / 2, h / 2],
    [-w / 2, h / 2]
  ].map(([x, y]) => [cx + x * Math.cos(a) - y * Math.sin(a), cy + x * Math.sin(a) + y * Math.cos(a)]);
};

test('two separate boxes give nothing', () => {
  const found = findPlotOverlaps([rect(0, 0, 50, 25), rect(70, 0, 50, 25)], CM_PER_PX);
  assert.deepEqual(found, { overlaps: [], overlapCount: 0, duplicateGroups: [] });
});

test('two boxes that share an edge give nothing', () => {
  const found = findPlotOverlaps([rect(0, 0, 50, 25), rect(50, 0, 50, 25), rect(0, 25, 50, 25)], CM_PER_PX);
  assert.deepEqual(found.overlaps, []);
  assert.deepEqual(found.duplicateGroups, []);
});

test('a partial overlap gives one pair', () => {
  const found = findPlotOverlaps([rect(0, 0, 50, 25), rect(40, 10, 50, 25)], CM_PER_PX);
  assert.deepEqual(found.overlaps, [[0, 1]]);
  assert.equal(found.overlapCount, 2);
  assert.deepEqual(found.duplicateGroups, []);
});

test('a box inside another gives one pair', () => {
  const found = findPlotOverlaps([rect(0, 0, 100, 60), rect(30, 20, 20, 10)], CM_PER_PX);
  assert.deepEqual(found.overlaps, [[0, 1]]);
});

test('two near-identical boxes are one duplicate, not an overlap', () => {
  const found = findPlotOverlaps([rect(0, 0, 50, 25), rect(1, 1, 50.5, 25)], CM_PER_PX);
  assert.deepEqual(found.duplicateGroups, [[0, 1]]);
  assert.deepEqual(found.overlaps, []);
});

test('three copies of one box are one group', () => {
  const found = findPlotOverlaps([rect(0, 0, 50, 25), rect(200, 0, 50, 25), rect(0, 0, 50, 25), rect(0.5, 0, 50, 25)], CM_PER_PX);
  assert.deepEqual(found.duplicateGroups, [[0, 2, 3]]);
  assert.deepEqual(found.overlaps, []);
});

test('rotated boxes that overlap give one pair, and touching rotated boxes none', () => {
  const crossing = findPlotOverlaps([turned(100, 100, 60, 20, 30), turned(140, 100, 60, 20, -30)], CM_PER_PX);
  assert.deepEqual(crossing.overlaps, [[0, 1]]);
  // two boxes turned by 30°, side by side along their short axis: they share an edge
  const a = (30 * Math.PI) / 180;
  const step = [-20 * Math.sin(a), 20 * Math.cos(a)];
  const touching = findPlotOverlaps([turned(100, 100, 60, 20, 30), turned(100 + step[0], 100 + step[1], 60, 20, 30)], CM_PER_PX);
  assert.deepEqual(touching.overlaps, []);
});

test('a grid of 2,000 separate boxes is quick and clean', () => {
  const rings = [];
  for (let r = 0; r < 40; r += 1) for (let c = 0; c < 50; c += 1) rings.push(rect(c * 30, r * 15, 28, 13));
  const started = Date.now();
  const found = findPlotOverlaps(rings, CM_PER_PX);
  const took = Date.now() - started;
  assert.deepEqual(found, { overlaps: [], overlapCount: 0, duplicateGroups: [] });
  assert.ok(took < 1000, `took ${took} ms`);
});

test('no ground scale means no check', () => {
  assert.deepEqual(findPlotOverlaps([rect(0, 0, 50, 25), rect(0, 0, 50, 25)], null).duplicateGroups, []);
});
