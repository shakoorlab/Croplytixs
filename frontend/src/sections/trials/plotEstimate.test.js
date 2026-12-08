import { test } from 'node:test';
import assert from 'node:assert/strict';

import { formatCm2, formatM2, formatNumber, formatRep, gridNumber, repLabel, resultMapping, sortByGrid } from './plotEstimate.js';

const ids = (plots) => plots.map((plot) => plot.plotId);

test('column 10 comes after column 2', () => {
  const plots = [
    { plotId: 'a', row: 1, col: 10 },
    { plotId: 'b', row: 1, col: 2 },
    { plotId: 'c', row: 2, col: 1 }
  ];
  assert.deepEqual(ids(sortByGrid(plots)), ['b', 'a', 'c']);
});

test('plots without a row and column come last, by plot id', () => {
  const plots = [{ plotId: 'z', row: null, col: null }, { plotId: 'm', row: 3, col: 1 }, { plotId: 'b' }, { plotId: 'k', row: 1, col: 1 }];
  assert.deepEqual(ids(sortByGrid(plots)), ['k', 'm', 'b', 'z']);
});

test('a plot with a row but no column comes last', () => {
  const plots = [
    { plotId: 'half', row: 1, col: null },
    { plotId: 'whole', row: 9, col: 9 }
  ];
  assert.deepEqual(ids(sortByGrid(plots)), ['whole', 'half']);
});

test('the same row and column are ordered by plot id', () => {
  const plots = [
    { plotId: 'p2', row: 1, col: 1 },
    { plotId: 'p1', row: 1, col: 1 }
  ];
  assert.deepEqual(ids(sortByGrid(plots)), ['p1', 'p2']);
});

test('sortByGrid returns a copy and leaves its input alone', () => {
  const plots = [
    { plotId: 'b', row: 2, col: 1 },
    { plotId: 'a', row: 1, col: 1 }
  ];
  const sorted = sortByGrid(plots);
  assert.notEqual(sorted, plots);
  assert.deepEqual(ids(plots), ['b', 'a']);
});

test('a row or column is a whole number, as the CSV reads it', () => {
  assert.equal(gridNumber(3), 3);
  assert.equal(gridNumber('3'), 3);
  assert.equal(gridNumber('3.0'), 3);
  assert.equal(gridNumber(3.5), null);
  assert.equal(gridNumber(''), null);
  assert.equal(gridNumber(null), null);
  assert.equal(gridNumber(undefined), null);
  assert.equal(gridNumber('x'), null);
});

test('cm² has 1 decimal place and comma grouping', () => {
  assert.equal(formatCm2(30250.44), '30,250.4');
  assert.equal(formatCm2(12.3), '12.3');
});

test('m² has 4 decimal places', () => {
  assert.equal(formatM2(3.025), '3.0250');
  assert.equal(formatM2(0), '0.0000');
});

test('whole numbers are grouped with commas', () => {
  assert.equal(formatNumber(30250), '30,250');
  assert.equal(formatNumber(1234567.8), '1,234,568');
});

test('a missing value shows a dash', () => {
  [null, undefined, NaN, Infinity, -Infinity, '30250'].forEach((value) => {
    assert.equal(formatNumber(value), '—');
  });
  assert.equal(formatCm2(null), '—');
  assert.equal(formatM2(undefined), '—');
});

test('a rep is a whole number, text as it is, or a dash when missing', () => {
  assert.equal(formatRep(2), '2');
  assert.equal(formatRep('2.0'), '2');
  assert.equal(formatRep('R1'), 'R1');
  assert.equal(formatRep(null), '—');
  assert.equal(formatRep(undefined), '—');
  assert.equal(formatRep(''), '—');
});

test('the Rep header follows the mapping stored with the result, not the flight’s', () => {
  const flight = { mapping: { repSource: 'auto' } };
  assert.equal(repLabel(resultMapping({ settings: { mapping: { repSource: 'auto' } } }, flight)), 'Rep (auto)');
  assert.equal(repLabel(resultMapping({ settings: { mapping: { rep: 'REP', repSource: 'field' } } }, flight)), 'Rep');
  // an older result: stored settings with no rep source
  assert.equal(repLabel(resultMapping({ settings: { watershed: {} } }, flight)), 'Rep');
  // no stored settings at all: the flight's current mapping
  assert.equal(repLabel(resultMapping({ plots: [] }, flight)), 'Rep (auto)');
  assert.equal(repLabel(resultMapping(null, null)), 'Rep');
});
