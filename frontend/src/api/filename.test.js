import { test } from 'node:test';
import assert from 'node:assert/strict';

import { filenameFromDisposition } from './filename.js';

test('the server names a CSV download', () => {
  assert.equal(
    filenameFromDisposition('attachment; filename="CanopyEstimate_RoujolA_2024-11-20_v6.csv"'),
    'CanopyEstimate_RoujolA_2024-11-20_v6.csv'
  );
  assert.equal(filenameFromDisposition('inline; filename=ortho.tif'), 'ortho.tif');
});

test('an encoded name wins over the plain one', () => {
  assert.equal(filenameFromDisposition(`attachment; filename="a.csv"; filename*=UTF-8''Roujol%20A.csv`), 'Roujol A.csv');
});

test('no name means the caller keeps its fallback', () => {
  assert.equal(filenameFromDisposition(null), null);
  assert.equal(filenameFromDisposition('attachment'), null);
  assert.equal(filenameFromDisposition('attachment; filename=""'), null);
});
