import { test } from 'node:test';
import assert from 'node:assert/strict';

import { canDeleteFlight, flightDeleteText, nameMatches, trialDeleteText } from './deleteRules.js';

test('the typed name must match exactly', () => {
  assert.equal(nameMatches('Roujol A 2026', 'Roujol A 2026'), true);
  assert.equal(nameMatches('roujol a 2026', 'Roujol A 2026'), false);
  assert.equal(nameMatches('Roujol A 2026 ', 'Roujol A 2026'), false);
  assert.equal(nameMatches('Roujol A', 'Roujol A 2026'), false);
  assert.equal(nameMatches('', ''), false);
  assert.equal(nameMatches('', undefined), false);
});

test('a flight a job is working on cannot be deleted', () => {
  assert.equal(canDeleteFlight({ status: 'complete' }), true);
  assert.equal(canDeleteFlight({ status: 'failed', processing: { state: 'failed' } }), true);
  assert.equal(canDeleteFlight({ status: 'uploaded', ingest: { state: 'complete' } }), true);
  assert.equal(canDeleteFlight({ status: 'awaiting_upload' }), true);
  assert.equal(canDeleteFlight({ status: 'queued' }), false);
  assert.equal(canDeleteFlight({ status: 'running' }), false);
  assert.equal(canDeleteFlight({ status: 'uploaded', ingest: { state: 'running' } }), false);
  assert.equal(canDeleteFlight({ status: 'uploaded', ingest: { state: 'queued' } }), false);
  assert.equal(canDeleteFlight({ status: 'complete', processing: { state: 'queued' } }), false);
  assert.equal(canDeleteFlight(null), false);
});

test('the dialogs say what goes', () => {
  assert.equal(trialDeleteText({ flightDates: 3 }), "3 flights, their results, reviews and brush corrections. This can't be undone.");
  assert.equal(trialDeleteText({ flightDates: 1 }), "1 flight, their results, reviews and brush corrections. This can't be undone.");
  assert.equal(flightDeleteText({ resultCount: 2 }), "Its files, 2 result versions, reviews and brush corrections. This can't be undone.");
  assert.equal(
    flightDeleteText({ result: { version: 1 } }),
    "Its files, 1 result version, reviews and brush corrections. This can't be undone."
  );
  assert.equal(flightDeleteText({}), "Its files, 0 result versions, reviews and brush corrections. This can't be undone.");
});
