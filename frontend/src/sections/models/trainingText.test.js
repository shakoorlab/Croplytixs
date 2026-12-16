import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  REPORT_COLUMNS,
  countsText,
  coverMaeOf,
  csvCell,
  decisionText,
  eventActionLabel,
  fmt,
  isActiveRun,
  parentText,
  passText,
  progressText,
  progressValue,
  reportCsv,
  runStatus,
  sitesText,
  skippedText,
  toCsv
} from './trainingText.js';

const counts = {
  sets: 2,
  train: { corrected: 8, accepted: 4, total: 12 },
  test: { corrected: 2, accepted: 1, total: 3 },
  perEpoch: { corrected: 8, accepted: 2, total: 10 },
  sites: [
    { site: 'Godet', train: { total: 9 }, test: { total: 3 } },
    { site: 'Roujol', train: { total: 3 }, test: { total: 0 } }
  ]
};

// ---- runs ----
test('a run is active while it is queued, running or scoring', () => {
  assert.deepEqual(
    ['queued', 'running', 'scoring', 'complete', 'failed'].map((status) => isActiveRun({ status })),
    [true, true, true, false, false]
  );
  assert.equal(isActiveRun(null), false);
});

test('each status has a chip, and an unknown one still shows', () => {
  assert.deepEqual(runStatus({ status: 'complete' }), { label: 'Complete', color: 'success' });
  assert.deepEqual(runStatus({ status: 'failed' }), { label: 'Failed', color: 'error' });
  assert.deepEqual(runStatus({ status: 'odd' }), { label: 'odd', color: 'secondary' });
});

test('progress: the bar and the line under it', () => {
  assert.equal(progressValue({ epoch: 10, epochs: 40 }), 25);
  assert.equal(progressValue({ epoch: 50, epochs: 40 }), 100);
  assert.equal(progressValue(null), null);
  assert.equal(progressText({ status: 'queued' }), 'Waiting for the job to start.');
  assert.equal(progressText({ status: 'running', progress: { epoch: 3, epochs: 40 } }), 'Training: epoch 3 of 40.');
  assert.equal(progressText({ status: 'running', progress: null }), 'Training: preparing the plots.');
  assert.equal(progressText({ status: 'scoring' }), 'Scoring the candidate on the test plots.');
  assert.equal(progressText({ status: 'complete' }), '');
});

// ---- counts ----
test('the counts line', () => {
  assert.equal(countsText(counts), '12 training plots (8 corrected, 4 accepted), 3 test plots, per epoch 10');
  assert.equal(
    countsText({ train: { corrected: 1, accepted: 0, total: 1 }, test: { total: 1 } }),
    '1 training plot (1 corrected, 0 accepted), 1 test plot'
  );
  assert.equal(countsText({}), '');
  assert.equal(countsText(null), '');
});

test('the sites line', () => {
  assert.equal(sitesText(counts.sites), 'Godet (9 train, 3 test), Roujol (3 train, 0 test)');
  assert.equal(sitesText([]), '');
});

test('skipped submissions', () => {
  assert.equal(
    skippedText([{ setId: 'ls_1', reason: 'Its files are missing.' }]),
    '1 approved submission was skipped: ls_1 (Its files are missing)'
  );
  assert.equal(
    skippedText([
      { setId: 'ls_1', reason: 'a' },
      { setId: 'ls_2', reason: 'b.' }
    ]),
    '2 approved submissions were skipped: ls_1 (a), ls_2 (b)'
  );
  assert.equal(skippedText([]), '');
});

test('the decision line', () => {
  assert.equal(decisionText({ action: 'promoted', modelId: 'yam-canopy-global-v2' }, 'Global v2'), 'Promoted to Global v2');
  assert.equal(decisionText({ action: 'promoted', modelId: 'yam-canopy-global-v2' }), 'Promoted to yam-canopy-global-v2');
  assert.equal(decisionText({ action: 'rejected' }), 'Rejected');
  assert.equal(decisionText(null), '');
});

// ---- scores ----
test('scores: decimals and a dash for nothing', () => {
  assert.equal(fmt(0.71249, 3), '0.712');
  assert.equal(fmt(4.25, 1), '4.3');
  assert.equal(fmt(0, 3), '0.000');
  assert.equal(fmt(null, 3), '—');
  assert.equal(fmt(Number.NaN, 1), '—');
});

test('Cover MAE: coverMae first, then coverMaePoints', () => {
  assert.equal(coverMaeOf({ coverMae: 4.2, coverMaePoints: 5.7 }), 4.2);
  assert.equal(coverMaeOf({ coverMaePoints: 5.7 }), 5.7);
  assert.equal(coverMaeOf({ coverMae: null }), null);
  assert.equal(coverMaeOf(undefined), null);
});

test('the pass line', () => {
  assert.deepEqual(passText({ passes: true, reason: 'The IoU held at all 2 counted sites.' }), {
    text: 'Passed. The IoU held at all 2 counted sites.',
    color: 'success'
  });
  assert.equal(passText({ passes: false, reason: 'The IoU fell.' }).color, 'error');
  assert.deepEqual(passText({ passes: null, reason: 'No site has enough test plots.' }), {
    text: 'No decision. No site has enough test plots.',
    color: 'warning'
  });
  assert.equal(passText(null), null);
});

// ---- the registry and the history ----
test('where a model came from', () => {
  const v1 = { family: 'global', number: 1, parent: 'yam-canopy-unet-v1' };
  assert.equal(parentText(v1, 'Base v1'), 'Copy of Base v1.');
  assert.equal(
    parentText({ family: 'global', number: 2, parent: 'yam-canopy-global-v1', run_id: 'tr_ab12' }, 'Global v1'),
    'Made from Global v1. Run tr_ab12.'
  );
  assert.equal(parentText({ family: 'global', number: 3, parent: 'yam-canopy-global-v2' }), 'Made from yam-canopy-global-v2.');
  assert.equal(parentText({ family: 'base', number: 1, parent: null }), '');
});

test('event actions in words', () => {
  assert.equal(eventActionLabel('delete-version'), 'Delete version');
  assert.equal(eventActionLabel('activate'), 'Make current');
  assert.equal(eventActionLabel('something-new'), 'something-new');
});

// ---- CSV ----
test('a cell is quoted only when it must be', () => {
  assert.equal(csvCell('Godet'), 'Godet');
  assert.equal(csvCell(0.712), '0.712');
  assert.equal(csvCell(0), '0');
  assert.equal(csvCell(null), '');
  assert.equal(csvCell(undefined), '');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('two\nlines'), '"two\nlines"');
  assert.equal(csvCell('cr\rhere'), '"cr\rhere"');
});

test('rows become lines', () => {
  assert.equal(
    toCsv([
      ['a', 'b'],
      [1, 'x,y']
    ]),
    'a,b\r\n1,"x,y"\r\n'
  );
});

test('the report CSV has one row per test plot', () => {
  const report = {
    plots: [
      {
        site: 'Godet, North',
        trialId: 'godet-yam-2026',
        flightId: 'flt_a',
        plotId: '7',
        labelSource: 'corrected',
        candidate: { iou: 0.8, dice: 0.889, truePct: 41.2, predPct: 40.1 },
        parent: { iou: 0.7, dice: 0.824, truePct: 41.2, predPct: 37.5 },
        base: { iou: 0.6, dice: 0.75, truePct: 41.2, predPct: 30 }
      },
      {
        site: 'Roujol',
        trialId: 't',
        flightId: 'f',
        plotId: '8',
        labelSource: 'accepted',
        parent: { iou: 0, dice: 0, truePct: 0, predPct: 2 }
      }
    ]
  };
  const lines = reportCsv('tr_1', report).trimEnd().split('\r\n');
  assert.equal(lines[0], REPORT_COLUMNS.join(','));
  assert.equal(
    lines[0],
    'runId,site,trialId,flightId,plotId,labelSource,truePct,candidateIou,candidateDice,candidatePredPct,parentIou,parentDice,parentPredPct,baseIou,baseDice,basePredPct'
  );
  assert.equal(lines[1], 'tr_1,"Godet, North",godet-yam-2026,flt_a,7,corrected,41.2,0.8,0.889,40.1,0.7,0.824,37.5,0.6,0.75,30');
  assert.equal(lines[2], 'tr_1,Roujol,t,f,8,accepted,0,,,,0,0,2,,,', 'missing models give empty cells; a true cover of 0 is kept');
  assert.equal(reportCsv('tr_1', {}), REPORT_COLUMNS.join(',') + '\r\n');
});
