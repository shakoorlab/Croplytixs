import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  COUNTING,
  NO_FLIGHT,
  NO_PLOT,
  NOT_YAM,
  NOTHING_NEW,
  checkHelp,
  cropAllowsSubmit,
  downloadBlock,
  includedText,
  isBuilding,
  kindLabel,
  reviewLabel,
  setCountsText,
  skippedText,
  splitText,
  statusLabel,
  submitBlock,
  submittedText
} from './labelSetText.js';

const total = (included, submitted) => ({
  total: { included: { corrected: 1, accepted: included - 1, total: included }, split: { test: 1, train: included - 1 } },
  ...(submitted && { submitted })
});

// ---- counts ----

test('included, skipped, split and submitted lines', () => {
  assert.equal(includedText({ corrected: 8, accepted: 4, total: 12 }), '12 plots: 8 corrected, 4 accepted');
  assert.equal(includedText({ corrected: 1, accepted: 0, total: 1 }), '1 plot: 1 corrected, 0 accepted');
  assert.equal(
    skippedText({ pendingStrokes: 2, rejected: 1, notReviewed: 0, blank: 3, unchanged: 0 }),
    '2 pending strokes, 1 rejected, 3 blank'
  );
  assert.equal(skippedText({ rejected: 0 }), 'none');
  assert.equal(splitText({ test: 3, train: 9 }), '3 test, 9 train');
  assert.equal(submittedText({ new: 2, changed: 1, alreadySubmitted: 9 }), '2 new, 1 to check, 9 already submitted');
  assert.equal(submittedText(null), '');
});

test('checkHelp explains plots to check, and only when there are some', () => {
  assert.match(checkHelp({ new: 0, changed: 406, alreadySubmitted: 0 }), /^Plots to check were submitted before/);
  assert.match(checkHelp({ changed: 1 }), /left out as unchanged\.$/);
  assert.equal(checkHelp({ new: 3, changed: 0, alreadySubmitted: 2 }), null);
  assert.equal(checkHelp(null), null);
});

test('a set’s counts read the same from a member’s set and a manager’s row', () => {
  const built = { total: { included: { corrected: 2, accepted: 1, total: 3 }, split: { test: 1, train: 2 } } };
  assert.equal(setCountsText(built), '3 plots: 2 corrected, 1 accepted · 1 test, 2 train');
  assert.equal(setCountsText({ included: built.total.included, split: built.total.split }), setCountsText(built));
  assert.equal(setCountsText({ planned: 1 }), '1 plot planned');
  assert.equal(setCountsText({}), '');
  assert.equal(setCountsText(null), '');
});

// ---- labels ----

test('status, review and kind labels', () => {
  assert.equal(statusLabel('queued').label, 'Building');
  assert.equal(statusLabel('running').label, 'Building');
  assert.deepEqual(statusLabel('complete'), { label: 'Ready', color: 'success' });
  assert.deepEqual(statusLabel('failed'), { label: 'Failed', color: 'error' });
  assert.deepEqual(reviewLabel({ state: 'denied', reason: 'Blurry.' }), { label: 'Denied', color: 'error', reason: 'Blurry.' });
  assert.deepEqual(reviewLabel({ state: 'approved', reason: 'ignored' }), { label: 'Approved', color: 'success', reason: '' });
  assert.deepEqual(reviewLabel({ state: 'revoked', reason: 'The plot ids were shifted.', approvedBy: 'm@example.com' }), {
    label: 'Revoked',
    color: 'secondary',
    reason: 'The plot ids were shifted.'
  });
  assert.deepEqual(reviewLabel({ state: 'revoked' }), { label: 'Revoked', color: 'secondary', reason: '' });
  assert.equal(reviewLabel(undefined), null);
  assert.equal(kindLabel('submission'), 'Global submission');
  assert.equal(kindLabel('export'), 'Export');
  assert.equal(isBuilding({ status: 'running' }), true);
  assert.equal(isBuilding({ status: 'complete' }), false);
});

// ---- disable reasons ----

test('a crop may be submitted when it is yam in any case, or not set', () => {
  assert.equal(cropAllowsSubmit('Yam'), true);
  assert.equal(cropAllowsSubmit(' YAM '), true);
  assert.equal(cropAllowsSubmit(''), true);
  assert.equal(cropAllowsSubmit(undefined), true);
  assert.equal(cropAllowsSubmit('Cassava'), false);
});

test('download is blocked with no flight, while counting, and with no plot', () => {
  assert.equal(downloadBlock({ flightIds: [] }), NO_FLIGHT);
  assert.equal(downloadBlock({ flightIds: ['f'], preview: null }), COUNTING);
  assert.equal(downloadBlock({ flightIds: ['f'], preview: total(3), updating: true }), COUNTING);
  assert.equal(downloadBlock({ flightIds: ['f'], preview: total(0) }), NO_PLOT);
  assert.equal(downloadBlock({ flightIds: ['f'], preview: total(3) }), null);
});

test('submit is blocked for another crop, no flight, no plot, or nothing new', () => {
  const fresh = total(3, { new: 3, changed: 0, alreadySubmitted: 0 });
  assert.equal(submitBlock({ crop: 'Cassava', flightIds: ['f'], preview: fresh }), NOT_YAM);
  assert.equal(submitBlock({ crop: 'Yam', flightIds: [] }), NO_FLIGHT);
  assert.equal(submitBlock({ crop: 'Yam', flightIds: ['f'], preview: total(0, { new: 0, changed: 0, alreadySubmitted: 0 }) }), NO_PLOT);
  assert.equal(submitBlock({ crop: 'Yam', flightIds: ['f'], preview: total(3, { new: 0, changed: 0, alreadySubmitted: 3 }) }), NOTHING_NEW);
  assert.equal(submitBlock({ crop: 'Yam', flightIds: ['f'], preview: total(3, { new: 0, changed: 1, alreadySubmitted: 2 }) }), null);
  assert.equal(submitBlock({ crop: '', flightIds: ['f'], preview: fresh }), null);
});
