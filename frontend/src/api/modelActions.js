import useSWR, { mutate } from 'swr';

import { apiDownload, apiFetch, fetcher } from './client';
import { isActiveRun, reportCsv } from 'sections/models/trainingText';

// ==============================|| API - MODEL MANAGER ||============================== //

/**
 * The Model manager's reads and actions on Global versions (backend
 * app/routers/models.py) and training runs (app/routers/model_runs.py).
 *
 * Each action takes (id, { dryRun }). A dry run always answers 200 with
 * { action, target, allowed, changes, blockedBy, warnings, message } and
 * changes nothing. A real run that is blocked answers 409, and one that fails
 * 500, with the same body in err.body (api/client.js).
 *
 * The list of runs refreshes every few seconds while a run is queued, running
 * or scoring, and stops when none is.
 */
const opts = { revalidateOnFocus: false };
const RUNS_POLL_MS = 5000;

export const MODELS_KEY = '/api/models';
export const ALL_MODELS_KEY = '/api/models/all';
export const RUNS_KEY = '/api/model-runs';
export const POOL_KEY = '/api/model-runs/pool';
export const EVENTS_KEY = '/api/model-events';

const withDryRun = (path, dryRun) => (dryRun ? `${path}?dryRun=true` : path);
const modelPath = (id) => `${MODELS_KEY}/${encodeURIComponent(id)}`;
const runPath = (id) => `${RUNS_KEY}/${encodeURIComponent(id)}`;
const post = (path, dryRun) => apiFetch(withDryRun(path, dryRun), { method: 'POST' });
const remove = (path, dryRun) => apiFetch(withDryRun(path, dryRun), { method: 'DELETE' });

// ---- reads ------------------------------------------------------------------

/** Every Base and Global version, archived ones too. `enabled` false fetches nothing. */
export function useAllModels(enabled = true) {
  return useSWR(enabled ? ALL_MODELS_KEY : null, fetcher, opts);
}

/** Every training run, newest first. */
export function useModelRuns(enabled = true) {
  return useSWR(enabled ? RUNS_KEY : null, fetcher, {
    ...opts,
    refreshInterval: (runs) => (Array.isArray(runs) && runs.some(isActiveRun) ? RUNS_POLL_MS : 0)
  });
}

/** What a run started now would train on: { ready, reason?, warnings, currentGlobal, ...counts }. */
export function useTrainingPool(enabled = true) {
  return useSWR(enabled ? POOL_KEY : null, fetcher, opts);
}

/** The audit trail of the Model manager's actions, newest first. */
export function useModelEvents(enabled = true) {
  return useSWR(enabled ? EVENTS_KEY : null, fetcher, opts);
}

/** Reads the models, the runs, the pool and the events again, after an action. */
export function refreshModelKeys() {
  return mutate(
    (key) =>
      typeof key === 'string' &&
      (key === MODELS_KEY || key === ALL_MODELS_KEY || key === EVENTS_KEY || key === RUNS_KEY || key.startsWith(`${RUNS_KEY}/`))
  );
}

// ---- Global versions --------------------------------------------------------

export const activateModel = (id, { dryRun = false } = {}) => post(`${modelPath(id)}/activate`, dryRun);
export const archiveModel = (id, { dryRun = false } = {}) => post(`${modelPath(id)}/archive`, dryRun);
export const unarchiveModel = (id, { dryRun = false } = {}) => post(`${modelPath(id)}/unarchive`, dryRun);
export const deleteModel = (id, { dryRun = false } = {}) => remove(modelPath(id), dryRun);
/** Global v1 current again, every other Global version archived. It has no id. */
export const resetGlobal = ({ dryRun = false } = {}) => post(`${MODELS_KEY}/reset-global`, dryRun);

// ---- training runs ----------------------------------------------------------

export const promoteRun = (id, { dryRun = false } = {}) => post(`${runPath(id)}/promote`, dryRun);
export const rejectRun = (id, { dryRun = false } = {}) => post(`${runPath(id)}/reject`, dryRun);
export const deleteRun = (id, { dryRun = false } = {}) => remove(runPath(id), dryRun);

/** POST /api/model-runs. An empty note is not sent. Answers the run, queued. */
export function startTrainingRun(note) {
  const text = (note || '').trim();
  return apiFetch(RUNS_KEY, { method: 'POST', json: text ? { note: text } : {} });
}

/** Saves a Blob under `name` through a temporary link, as apiDownload does. */
function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/** A complete run's report.json, saved as the server sends it. */
export function downloadRunReportJson(runId) {
  return apiDownload(`${runPath(runId)}/report`, `${runId}-report.json`);
}

/** A complete run's report as CSV, one row per test plot, built here. */
export async function downloadRunReportCsv(runId) {
  const report = await apiFetch(`${runPath(runId)}/report`);
  saveBlob(new Blob([reportCsv(runId, report)], { type: 'text/csv;charset=utf-8' }), `${runId}-report.csv`);
}
