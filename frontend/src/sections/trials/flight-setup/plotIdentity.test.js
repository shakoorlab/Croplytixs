import { test } from 'node:test';
import assert from 'node:assert/strict';

import { EMPTY_MAPPING, guessMapping, identifyPlots, uploadMapping } from './plotIdentity.js';

const features = (field, values) => values.map((value) => ({ properties: { [field]: value } }));

// ---- the guessed mapping ----

test('row and column fields pick Row + column (the RoujolA grid)', () => {
  const mapping = guessMapping(['FID', 'var', 'row', 'col'], []);
  assert.equal(mapping.identity, 'grid');
  assert.equal(mapping.row, 'row');
  assert.equal(mapping.col, 'col');
  assert.equal(mapping.genotype, 'var');
});

test('a repeating id with no row and column picks From positions, and the id becomes the genotype (the Godet grid)', () => {
  const mapping = guessMapping(['id'], features('id', [126, 110, 13, 126, 110]));
  assert.equal(mapping.identity, 'position');
  assert.equal(mapping.plot_id, '');
  assert.equal(mapping.genotype, 'id');
  assert.equal(mapping.origin, 'top-left');
});

test('no id field and no row and column pick From positions', () => {
  assert.equal(guessMapping(['variety'], features('variety', ['a', 'b'])).identity, 'position');
});

test('a plot ID field that does not repeat stays Single field', () => {
  const mapping = guessMapping(['PLOT_NO', 'Genotype'], features('PLOT_NO', [1, 2, 3]));
  assert.equal(mapping.identity, 'single');
  assert.equal(mapping.plot_id, 'PLOT_NO');
});

// ---- identities ----

/** Plots as toOverviewPlots makes them; `ring` is not used here. */
const plot = (featureIndex, fields) => ({
  featureIndex,
  plotId: '',
  genotype: '',
  rep: '',
  row: '',
  col: '',
  ring: [],
  mapRing: null,
  ...fields
});

test('Row + column: automatic reps number each genotype in field order', () => {
  const plots = [
    plot(0, { plotId: '7-5', row: '7', col: '5', genotype: '126' }),
    plot(1, { plotId: '3-11', row: '3', col: '11', genotype: '126' }),
    plot(3, { plotId: '3-6', row: '3', col: '6', genotype: '126' }),
    plot(4, { plotId: '1-1', row: '1', col: '1', genotype: '40' })
  ];
  const mapping = { ...EMPTY_MAPPING, identity: 'grid', row: 'row', col: 'col', genotype: 'var' };
  const result = identifyPlots(plots, { mapping, epsg: 32620, featureCount: 5 });
  assert.equal(result.repSource, 'auto');
  assert.deepEqual(
    result.plots.map((p) => p.rep),
    ['3', '2', '1', '1']
  );
  assert.deepEqual(result.reps, [3, 2, null, 1, 1]); // file order; polygon 2 has no plot
  assert.equal(result.repeated, null);
  assert.equal(result.identified, true);
});

test('a mapped rep field overrides automatic reps', () => {
  const plots = [plot(0, { plotId: '3-6', row: '3', col: '6', genotype: '126', rep: '2' })];
  const mapping = { ...EMPTY_MAPPING, identity: 'grid', row: 'row', col: 'col', genotype: 'var', rep: 'REP' };
  const result = identifyPlots(plots, { mapping, epsg: 32620, featureCount: 1 });
  assert.equal(result.repSource, 'field');
  assert.equal(result.reps, null);
  assert.equal(result.plots[0].rep, '2');
});

test('Single field: no automatic reps, and a repeated plot ID is reported', () => {
  const plots = ['126', '110', '126', '5', '110'].map((id, i) => plot(i, { plotId: id, genotype: id }));
  const mapping = { ...EMPTY_MAPPING, identity: 'single', plot_id: 'id', genotype: 'id' };
  const result = identifyPlots(plots, { mapping, epsg: 32620, featureCount: 5 });
  assert.equal(result.repSource, null);
  assert.equal(result.repeated, '2 plot IDs appear more than once (for example 126, 110). Map another field, or use From positions.');
});

test('Row + column: a repeated pair is reported', () => {
  const plots = [plot(0, { plotId: '3-6', row: '3', col: '6' }), plot(1, { plotId: '3-6', row: '3', col: '6' })];
  const mapping = { ...EMPTY_MAPPING, identity: 'grid', row: 'row', col: 'col' };
  const result = identifyPlots(plots, { mapping, epsg: 32620, featureCount: 2 });
  assert.equal(result.repeated, '1 plot ID appears more than once (for example 3-6). Map another field, or use From positions.');
});

test('From positions: plot IDs are "row-col", and the upload sends positions and reps in file order', () => {
  // 2 rows of 3 boxes, 4 m apart along the row and 2 m across, in UTM metres; polygon 2 is not usable
  const box = (u, v) => [
    [651000 + u, 1814000 + v],
    [651003 + u, 1814000 + v],
    [651003 + u, 1814001.2 + v],
    [651000 + u, 1814001.2 + v]
  ];
  const at = [[0, 2], [4, 2], null, [0, 0], [4, 0], [8, 0], [8, 2]];
  const genotypes = ['A', 'B', '', 'A', 'C', 'B', 'D'];
  const plots = at.map((p, i) => (p ? plot(i, { genotype: genotypes[i], mapRing: box(...p) }) : null)).filter(Boolean);
  const mapping = { ...EMPTY_MAPPING, identity: 'position', genotype: 'id' };
  const result = identifyPlots(plots, { mapping, epsg: 32620, featureCount: 7 });
  assert.equal(result.grid.ok, true, result.grid.error);
  assert.equal(result.identified, true);
  assert.deepEqual(
    result.plots.map((p) => p.plotId),
    ['1-1', '1-2', '2-1', '2-2', '2-3', '1-3']
  );
  assert.deepEqual(result.positions[2], null);
  assert.deepEqual(result.reps, [1, 1, null, 2, 1, 2, 1]);

  const body = uploadMapping(mapping, result);
  assert.equal(body.identity, 'position');
  assert.equal(body.origin, 'top-left');
  assert.equal(body.positions.length, 7);
  assert.deepEqual(body.positions[0], { row: 1, col: 1 });
  assert.equal(body.repSource, 'auto');
  assert.equal(body.reps.length, 7);
});

test('the upload sends no origin, positions or reps in Single field mode', () => {
  const mapping = { ...EMPTY_MAPPING, plot_id: 'PLOT' };
  const body = uploadMapping(mapping, { positions: null, reps: null, repSource: null });
  assert.deepEqual(body, { identity: 'single', plot_id: 'PLOT', row: '', col: '', genotype: '', rep: '' });
});
