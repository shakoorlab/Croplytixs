import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  CSV_COLUMNS,
  compareCsv,
  comparePlots,
  csvFileName,
  defaultPair,
  differText,
  eligibleFlights,
  firstDirection,
  frameBox,
  isOver,
  modelFamily,
  parseThreshold,
  parseVersion,
  pickPair,
  pictureTitle,
  reviewerHref,
  shortDate,
  signed,
  sortRows,
  stepTo,
  summaryDiff,
  versionLabel
} from './compareText.js';

const MODELS = [
  { id: 'yam-canopy-unet-v1', label: 'Base v1', family: 'base' },
  { id: 'yam-canopy-global-v1', label: 'Global v1', family: 'global' },
  { id: 'yam-canopy-global-v2', label: 'Global v2', family: 'global' }
];

// Midday UTC, so the local date is the same in any time zone a test runs in.
const version = (n, modelId, day = 10) => ({
  version: n,
  modelId,
  modelLabel: `stored ${modelId}`,
  createdAt: `2026-12-${String(day).padStart(2, '0')}T12:00:00+00:00`
});

// ---- flights and versions ----

test('only flights with two runs or more are offered, newest first', () => {
  const flights = [
    { id: 'f1', flightDate: '2026-07-01', resultCount: 2 },
    { id: 'f2', flightDate: '2026-08-20', resultCount: 3 },
    { id: 'f3', flightDate: '2026-09-01', resultCount: 1 },
    { id: 'f4', flightDate: '2026-09-10' }
  ];
  assert.deepEqual(
    eligibleFlights(flights).map((flight) => flight.id),
    ['f2', 'f1']
  );
  assert.deepEqual(eligibleFlights(), []);
});

test('a model family comes from the list, else from its id', () => {
  assert.equal(modelFamily('yam-canopy-global-v2', MODELS), 'global');
  assert.equal(modelFamily('yam-canopy-unet-v1', []), 'base', 'Base v1, not listed');
  assert.equal(modelFamily('yam-canopy-global-v7', MODELS), 'global', 'an archived or deleted Global version');
  assert.equal(modelFamily('someone-elses-model', MODELS), null);
  assert.equal(modelFamily(undefined, MODELS), null);
});

test('a version reads "v1 · Base v1 · 15 Dec"', () => {
  assert.equal(shortDate('2026-12-15T12:00:00+00:00'), '15 Dec');
  assert.equal(shortDate(''), '');
  assert.equal(shortDate('not a date'), '');
  assert.equal(versionLabel(version(1, 'yam-canopy-unet-v1', 15), MODELS), 'v1 · Base v1 · 15 Dec');
  assert.equal(versionLabel(version(4, 'yam-canopy-global-v9', 3), MODELS), 'v4 · stored yam-canopy-global-v9 · 3 Dec', 'no longer listed');
  assert.equal(versionLabel({ version: 2, modelId: 'x' }, []), 'v2 · x');
  assert.equal(versionLabel(null, MODELS), '');
});

test('the default pair is the newest base run against the newest global run', () => {
  const mixed = [
    version(4, 'yam-canopy-global-v2'),
    version(3, 'yam-canopy-unet-v1'),
    version(2, 'yam-canopy-global-v1'),
    version(1, 'yam-canopy-unet-v1')
  ];
  assert.deepEqual(defaultPair(mixed, MODELS), { a: 3, b: 4 });
  const globalOlder = [version(3, 'yam-canopy-unet-v1'), version(2, 'yam-canopy-global-v1'), version(1, 'yam-canopy-unet-v1')];
  assert.deepEqual(defaultPair(globalOlder, MODELS), { a: 3, b: 2 });
  const baseOnly = [version(1, 'yam-canopy-unet-v1'), version(3, 'yam-canopy-unet-v1'), version(2, 'yam-canopy-unet-v1')];
  assert.deepEqual(defaultPair(baseOnly, MODELS), { a: 2, b: 3 }, 'no pair: the second newest against the newest');
  assert.equal(defaultPair([version(1, 'yam-canopy-unet-v1')], MODELS), null);
  assert.equal(defaultPair([], MODELS), null);
});

test('the URL pair is kept only when it is two different versions of the flight', () => {
  const versions = [version(3, 'yam-canopy-global-v2'), version(2, 'yam-canopy-unet-v1'), version(1, 'yam-canopy-unet-v1')];
  assert.deepEqual(pickPair(versions, '1', '3', MODELS), { a: 1, b: 3 });
  assert.deepEqual(pickPair(versions, '3', '1', MODELS), { a: 3, b: 1 }, 'either order');
  assert.deepEqual(pickPair(versions, '2', '2', MODELS), { a: 2, b: 3 }, 'the same version twice: the default');
  assert.deepEqual(pickPair(versions, '2', '9', MODELS), { a: 2, b: 3 }, 'an unknown version: the default');
  assert.deepEqual(pickPair(versions, 'x', '1.5', MODELS), { a: 2, b: 3 });
  assert.deepEqual(pickPair(versions, null, null, MODELS), { a: 2, b: 3 });
  assert.equal(parseVersion('4'), 4);
  assert.equal(parseVersion('0'), null);
  assert.equal(parseVersion(''), null);
});

// ---- plots ----

const resultA = {
  version: 1,
  plots: [
    { plotId: '1', genotype: 'TDr 1', rep: 1, cover: 40.1 },
    { plotId: '2', genotype: 'TDr 2', rep: 1, cover: 30 },
    { plotId: '10', genotype: 'TDr 3', rep: 2, cover: 12.5 },
    { plotId: 'only-a', genotype: 'TDr 4', rep: 2, cover: 8 }
  ],
  corrections: { applied: { 2: 3 } }
};
const resultB = {
  version: 2,
  plots: [
    { plotId: '1', genotype: 'TDr 1', rep: 1, cover: 45.3 },
    { plotId: '2', genotype: 'TDr 2', rep: 1, cover: 30.4 },
    { plotId: '10', genotype: 'TDr 3', rep: 2, cover: 9.4 },
    { plotId: 'only-b', genotype: 'TDr 5', rep: null, cover: 20 }
  ],
  corrections: { applied: { 10: 1 } }
};

test('plots are paired by id, with B − A rounded and the painted ones marked', () => {
  const rows = comparePlots(resultA, resultB);
  const byId = Object.fromEntries(rows.map((row) => [row.plotId, row]));
  assert.deepEqual(byId['1'], { plotId: '1', genotype: 'TDr 1', rep: 1, coverA: 40.1, coverB: 45.3, difference: 5.2, painted: false });
  assert.equal(byId['2'].difference, 0.4, 'no float noise');
  assert.equal(byId['2'].painted, true, 'painted in A');
  assert.equal(byId['10'].painted, true, 'painted in B');
  assert.equal(byId['10'].difference, -3.1);
  assert.deepEqual(byId['only-a'], {
    plotId: 'only-a',
    genotype: 'TDr 4',
    rep: 2,
    coverA: 8,
    coverB: null,
    difference: null,
    painted: false
  });
  assert.deepEqual(byId['only-b'], {
    plotId: 'only-b',
    genotype: 'TDr 5',
    rep: null,
    coverA: null,
    coverB: 20,
    difference: null,
    painted: false
  });
  assert.deepEqual(comparePlots(null, undefined), []);
});

test('rows sort by the size of the difference first, missing values last', () => {
  const rows = comparePlots(resultA, resultB);
  assert.deepEqual(
    sortRows(rows).map((row) => row.plotId),
    ['1', '10', '2', 'only-a', 'only-b']
  );
  assert.deepEqual(
    sortRows(rows, 'difference', 'asc').map((row) => row.plotId),
    ['2', '10', '1', 'only-a', 'only-b'],
    'missing stays last'
  );
  assert.deepEqual(
    sortRows(rows, 'plotId', 'asc').map((row) => row.plotId),
    ['1', '2', '10', 'only-a', 'only-b'],
    'plot ids in natural order'
  );
  assert.deepEqual(
    sortRows(rows, 'coverA', 'desc').map((row) => row.plotId),
    ['1', '2', '10', 'only-a', 'only-b']
  );
  const ties = [
    { plotId: '10', difference: 2 },
    { plotId: '2', difference: -2 }
  ];
  assert.deepEqual(
    sortRows(ties).map((row) => row.plotId),
    ['2', '10'],
    'equal sizes keep plot order'
  );
  assert.equal(firstDirection('difference'), 'desc');
  assert.equal(firstDirection('genotype'), 'asc');
});

test('the threshold highlights and counts plots in both versions', () => {
  const rows = comparePlots(resultA, resultB);
  assert.equal(parseThreshold('5'), 5);
  assert.equal(parseThreshold(' 2.5 '), 2.5);
  assert.equal(parseThreshold(''), null);
  assert.equal(parseThreshold('-1'), null);
  assert.equal(parseThreshold('abc'), null);
  assert.equal(differText(rows, 5), '1 of 3 plots differs by 5 points or more');
  assert.equal(differText(rows, 3.1), '2 of 3 plots differ by 3.1 points or more', 'at the threshold exactly');
  assert.equal(differText(rows, 1), '2 of 3 plots differ by 1 point or more');
  assert.equal(differText(rows, null), '');
  assert.equal(isOver({ difference: -5 }, 5), true);
  assert.equal(isOver({ difference: null }, 0), false);
  assert.equal(isOver({ difference: 9 }, null), false);
});

test('a difference shows its sign', () => {
  assert.equal(signed(5.2), '+5.2');
  assert.equal(signed(-3.14), '−3.1');
  assert.equal(signed(-0.04), '0.0');
  assert.equal(signed(0), '0.0');
  assert.equal(signed(12.345, 2), '+12.35');
  assert.equal(signed(null), '—');
});

test('the summary difference is B − A', () => {
  assert.deepEqual(
    summaryDiff(
      { plots: 120, meanCover: 31.2, canopyCountedM2: 410.5, flaggedTotal: 9 },
      { plots: 120, meanCover: 33.5, canopyCountedM2: 437.1, flaggedTotal: 4 }
    ),
    { plots: 0, meanCover: 2.3, canopyCountedM2: 26.6, flaggedTotal: -5 }
  );
  assert.deepEqual(summaryDiff({ plots: 3 }, null), { plots: null, meanCover: null, canopyCountedM2: null, flaggedTotal: null });
});

// ---- the picture panel ----

test('both pictures use one frame, and the arrows stop at the ends', () => {
  const boxA = [
    [0, 0],
    [1, 0],
    [1, 1]
  ];
  const boxB = [
    [5, 5],
    [6, 5],
    [6, 6]
  ];
  assert.equal(frameBox({ box: boxA }, { box: boxB }), boxA);
  assert.equal(frameBox(null, { box: boxB }), boxB);
  assert.equal(frameBox({}, null), null);
  const order = ['1', '10', '2'];
  assert.equal(stepTo(order, '10', 1), '2');
  assert.equal(stepTo(order, '10', -1), '1');
  assert.equal(stepTo(order, '2', 1), '2', 'the last stays');
  assert.equal(stepTo(order, '1', -1), '1', 'the first stays');
  assert.equal(stepTo(order, 'gone', 1), '1');
  assert.equal(stepTo([], '1', 1), null);
});

test('picture titles and the Reviewer link', () => {
  assert.equal(pictureTitle(version(2, 'yam-canopy-global-v2'), MODELS, 45.26), 'v2 · Global v2 · cover 45.3%');
  assert.equal(pictureTitle(version(1, 'yam-canopy-unet-v1'), MODELS, null), 'v1 · Base v1 · no cover');
  assert.equal(reviewerHref('godet-yam', 'flt_a', 'R1 C2'), '/trials/godet-yam/review/session?flight=flt_a&plot=R1%20C2');
});

// ---- the CSV ----

test('the CSV has the table and the pair, in the order given', () => {
  const rows = sortRows(comparePlots(resultA, resultB));
  const text = compareCsv({ trialId: 'godet-yam', flightId: 'flt_a', versionA: 1, modelA: 'Base v1', versionB: 2, modelB: 'Global v2' }, [
    ...rows,
    { plotId: '7', genotype: 'TDr "big", early', rep: 3, coverA: 1, coverB: 2, difference: 1, painted: false }
  ]);
  const lines = text.split('\r\n');
  assert.equal(lines[0], CSV_COLUMNS.join(','));
  assert.equal(lines[0], 'trialId,flightId,versionA,modelA,versionB,modelB,plotId,genotype,rep,coverA,coverB,difference,painted');
  assert.equal(lines[1], 'godet-yam,flt_a,1,Base v1,2,Global v2,1,TDr 1,1,40.1,45.3,5.2,no');
  assert.equal(lines[2], 'godet-yam,flt_a,1,Base v1,2,Global v2,10,TDr 3,2,12.5,9.4,-3.1,yes');
  assert.equal(lines[4], 'godet-yam,flt_a,1,Base v1,2,Global v2,only-a,TDr 4,2,8,,,no', 'a missing side is empty');
  assert.equal(lines[6], 'godet-yam,flt_a,1,Base v1,2,Global v2,7,"TDr ""big"", early",3,1,2,1,no');
  assert.equal(lines.length, 8, 'a header, six rows and the trailing line end');
  assert.equal(csvFileName('Godet Yam (2026)', '2026-08-20', 1, 2), 'Compare_godet-yam-2026_2026-08-20_v1-v2.csv');
  assert.equal(csvFileName('', '', 3, 4), 'Compare_trial_flight_v3-v4.csv');
});
