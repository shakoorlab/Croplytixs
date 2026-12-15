import { test } from 'node:test';
import assert from 'node:assert/strict';

import { FALLBACK_MODEL, findModel, modelHelp, modelLabelFor, processModelId } from './modelChoice.js';

const BASE = { id: 'yam-canopy-unet-v1', label: 'Base v1', family: 'base', default: true };
const GLOBAL = { id: 'yam-canopy-global-v1', label: 'Global v1', family: 'global', default: false };
const MODELS = [BASE, GLOBAL];

test('each family has its help line', () => {
  assert.equal(modelHelp(BASE), 'The lab model. It never changes.');
  assert.equal(modelHelp(GLOBAL), 'The shared model. It improves as approved plots are added.');
  assert.equal(modelHelp(null), '');
});

test('the fallback model is Base v1', () => {
  assert.equal(FALLBACK_MODEL.id, BASE.id);
  assert.equal(FALLBACK_MODEL.label, 'Base v1');
});

test('a label comes from the list, then the stored label, then the id', () => {
  assert.equal(modelLabelFor(BASE.id, MODELS, 'Yam canopy U-Net · v1'), 'Base v1');
  assert.equal(modelLabelFor('old-v0', MODELS, 'Old v0'), 'Old v0');
  assert.equal(modelLabelFor('old-v0', MODELS), 'old-v0');
});

test('processing uses the flight’s model, or the default with none', () => {
  assert.deepEqual(processModelId({ modelId: GLOBAL.id }, MODELS, BASE), { modelId: GLOBAL.id, unavailable: null });
  assert.deepEqual(processModelId({}, MODELS, BASE), { modelId: BASE.id, unavailable: null });
});

test('a model no longer offered is replaced by the default and named', () => {
  assert.deepEqual(processModelId({ modelId: 'gone-v9' }, MODELS, BASE), { modelId: BASE.id, unavailable: 'gone-v9' });
});

test('before the list is read, the flight’s model is sent as it is', () => {
  assert.deepEqual(processModelId({ modelId: 'gone-v9' }, [], BASE), { modelId: 'gone-v9', unavailable: null });
});

test('findModel matches the id first, then the stored label, else keeps the stored label', () => {
  assert.deepEqual(findModel(MODELS, GLOBAL.id, 'Something old'), { model: GLOBAL, label: 'Global v1' });
  assert.deepEqual(findModel(MODELS, null, 'Base v1'), { model: BASE, label: 'Base v1' });
  assert.deepEqual(findModel(MODELS, 'gone-v9', 'Gone v9'), { model: null, label: 'Gone v9' });
  assert.deepEqual(findModel(MODELS, 'gone-v9'), { model: null, label: 'gone-v9' });
  assert.deepEqual(findModel([], null, ''), { model: null, label: '' });
});
