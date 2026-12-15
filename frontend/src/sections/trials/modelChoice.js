// ==============================|| TRIALS - MODEL CHOICE ||============================== //

/**
 * Pure helpers for choosing a model (GET /api/models). No React and no
 * browser, so `node --test` can run them.
 */

// Used when the models list can't be read: the upload still goes ahead, with Base v1.
export const FALLBACK_MODEL = { id: 'yam-canopy-unet-v1', label: 'Base v1', family: 'base', default: true };

const HELP = {
  base: 'The lab model. It never changes.',
  global: 'The shared model. It improves as approved plots are added.'
};

/** The one help line under the model picker. */
export function modelHelp(model) {
  return HELP[model?.family] || '';
}

/** A model's label by id: from the list when it is there, else `fallback` (a stored label), else the id. */
export function modelLabelFor(id, models = [], fallback = '') {
  return models.find((model) => model.id === id)?.label || fallback || id || '';
}

/**
 * The model "Process flight" and "Try again" use: the flight's own, or the
 * default when it has none. A model the list no longer offers is replaced by
 * the default, and `unavailable` names it, so the page can say so.
 * Before the list is read, the flight's own is sent as it is.
 */
export function processModelId(flight, models = [], defaultModel = null) {
  const wanted = flight?.modelId || null;
  const fallback = defaultModel?.id || null;
  if (!wanted) return { modelId: fallback, unavailable: null };
  if (!models.length || models.some((model) => model.id === wanted)) return { modelId: wanted, unavailable: null };
  return { modelId: fallback, unavailable: wanted };
}

/**
 * The model a flight or result names: matched by id first, then by the stored
 * label. `label` is the list's label, else the stored label, else the id.
 * `model` is null when the list does not have it (an archived model, say).
 */
export function findModel(models = [], modelId = null, storedLabel = '') {
  const model =
    (modelId && models.find((candidate) => candidate.id === modelId)) ||
    (storedLabel && models.find((candidate) => candidate.label === storedLabel)) ||
    null;
  return { model, label: model?.label || storedLabel || modelId || '' };
}
