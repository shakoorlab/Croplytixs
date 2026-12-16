// ==============================|| MODELS - TRAINING TEXT ||============================== //

/**
 * Pure helpers for the Models area: training runs (backend app/training),
 * the pool, the per-site report and its CSV. No React and no browser, so
 * `node --test` can run them.
 */

export const ACTIVE_STATES = ['queued', 'running', 'scoring'];
export const ROLES = ['candidate', 'parent', 'base'];
export const ROLE_LABELS = { candidate: 'Candidate', parent: 'Parent', base: 'Base' };

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The run is queued or its job is still working: no second run can start, and the list refreshes. */
export function isActiveRun(run) {
  return ACTIVE_STATES.includes(run?.status);
}

const STATUS = {
  queued: { label: 'Queued', color: 'secondary' },
  running: { label: 'Running', color: 'primary' },
  scoring: { label: 'Scoring', color: 'primary' },
  complete: { label: 'Complete', color: 'success' },
  failed: { label: 'Failed', color: 'error' }
};

/** A run's status chip: { label, color }. */
export function runStatus(run) {
  return STATUS[run?.status] || { label: run?.status || 'Unknown', color: 'secondary' };
}

/** "12 training plots (8 corrected, 4 accepted), 3 test plots, per epoch 10". Empty with no counts. */
export function countsText(counts) {
  if (!counts?.train) return '';
  const train = counts.train;
  const parts = [`${plural(train.total || 0, 'training plot')} (${train.corrected || 0} corrected, ${train.accepted || 0} accepted)`];
  parts.push(plural(counts.test?.total || 0, 'test plot'));
  if (counts.perEpoch) parts.push(`per epoch ${counts.perEpoch.total || 0}`);
  return parts.join(', ');
}

/** "Godet (9 train, 3 test), Roujol (4 train, 1 test)". Empty with no sites. */
export function sitesText(sites) {
  if (!Array.isArray(sites) || !sites.length) return '';
  return sites.map((s) => `${s.site} (${s.train?.total || 0} train, ${s.test?.total || 0} test)`).join(', ');
}

/** "1 approved submission was skipped: ls_1 (Its files are missing)". Empty when none was. */
export function skippedText(skipped) {
  if (!Array.isArray(skipped) || !skipped.length) return '';
  const what = skipped.map((s) => `${s.setId} (${String(s.reason || '').replace(/\.$/, '')})`).join(', ');
  return `${plural(skipped.length, 'approved submission')} ${skipped.length === 1 ? 'was' : 'were'} skipped: ${what}`;
}

/** "Promoted to Global v2" or "Rejected"; empty with no decision. `label` names the promoted version. */
export function decisionText(decision, label) {
  if (decision?.action === 'promoted') return `Promoted to ${label || decision.modelId}`;
  if (decision?.action === 'rejected') return 'Rejected';
  return '';
}

/** A number with `digits` decimals, or a dash. */
export function fmt(value, digits) {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : '—';
}

/** Cover MAE in points: promoted versions store `coverMae`, Base `coverMaePoints`. Null when neither is a number. */
export function coverMaeOf(scores) {
  if (typeof scores?.coverMae === 'number') return scores.coverMae;
  if (typeof scores?.coverMaePoints === 'number') return scores.coverMaePoints;
  return null;
}

/** The per-site check's outcome as a line: { text, color }. Null with no report. */
export function passText(report) {
  if (!report) return null;
  const reason = report.reason || '';
  if (report.passes === true) return { text: `Passed. ${reason}`.trim(), color: 'success' };
  if (report.passes === false) return { text: `Did not pass. ${reason}`.trim(), color: 'error' };
  return { text: `No decision. ${reason}`.trim(), color: 'warning' };
}

/** How far training is, 0 to 100, from progress {epoch, epochs}; null before the first epoch is recorded. */
export function progressValue(progress) {
  if (!progress?.epochs) return null;
  return Math.max(0, Math.min(100, (100 * (progress.epoch || 0)) / progress.epochs));
}

/** One line under a working run's bar. */
export function progressText(run) {
  if (run?.status === 'queued') return 'Waiting for the job to start.';
  if (run?.status === 'scoring') return 'Scoring the candidate on the test plots.';
  if (run?.status === 'running') {
    const p = run.progress;
    return p?.epochs ? `Training: epoch ${p.epoch || 0} of ${p.epochs}.` : 'Training: preparing the plots.';
  }
  return '';
}

/**
 * Where a model came from: "Made from Global v1. Run tr_x." for a promoted
 * version. Empty for Global v1: its Trained on line already says it is a copy of Base v1.
 */
export function parentText(model, parentLabel) {
  if (!model?.parent) return '';
  if (model.family === 'global' && (model.number || 1) < 2) return '';
  const name = parentLabel || model.parent;
  return model.run_id ? `Made from ${name}. Run ${model.run_id}.` : `Made from ${name}.`;
}

// Base v1 and Global v1 are defined in the backend's code (app/model_registry.py), with the lab's scores.
const BASE_V1_ID = 'yam-canopy-unet-v1';
const GLOBAL_V1_ID = 'yam-canopy-global-v1';
const FIXED_SCORES = {
  [BASE_V1_ID]: 'Scores: 5-fold cross-validation, out of fold, on the 75 Roujol A plots (lab handoff).',
  [GLOBAL_V1_ID]: 'Scores: same as Base v1 (5-fold cross-validation on Roujol A).'
};

/** Where a card's scores come from. Empty when the model does not say. */
export function scoresText(model) {
  if (FIXED_SCORES[model?.id]) return FIXED_SCORES[model.id];
  const method = model?.scores?.method;
  return method ? `Scores: ${method}.` : '';
}

/**
 * One line that compares a promoted Global version with its parent on the
 * same held-out test plots (scores.compared). Base is added only when the
 * parent is other weights than Base's: the same weights would only repeat the
 * parent's figures. Empty when there is no comparison (versions promoted
 * before it was stored) or no test plot.
 */
export function comparisonText(model) {
  const scores = model?.scores || {};
  const compared = scores.compared;
  if (!(compared?.testPlots > 0)) return '';
  const parent = compared.parent || {};
  const base = compared.base;
  const parentName = parent.label || parent.id || 'the parent';
  const sites = compared.sites?.length ? ` (${compared.sites.join(', ')})` : '';
  const head = `On ${plural(compared.testPlots, 'held-out test plot')}${sites}:`;
  const iou = `IoU ${fmt(scores.iou, 3)} vs ${fmt(parent.iou, 3)} for ${parentName}`;
  const cover = `cover error ${fmt(scores.coverMae, 1)} vs ${fmt(parent.coverMae, 1)} points`;
  if (!base || base.sha256 === parent.sha256) return `${head} ${iou} · ${cover}.`;
  const baseName = base.label || base.id;
  return `${head} ${iou} and ${fmt(base.iou, 3)} for ${baseName} · ${cover} for ${parentName} and ${fmt(base.coverMae, 1)} for ${baseName}.`;
}

const EVENT_ACTIONS = {
  promote: 'Promote',
  reject: 'Reject',
  'delete-run': 'Delete run',
  activate: 'Make current',
  archive: 'Archive',
  unarchive: 'Unarchive',
  'delete-version': 'Delete version',
  'reset-global': 'Reset Global'
};

/** An audit event's action in words. */
export function eventActionLabel(action) {
  return EVENT_ACTIONS[action] || action || '';
}

// ---- CSV ----

/** One CSV cell: empty for null, quoted when it holds a comma, a quote or a line break. */
export function csvCell(value) {
  if (value === null || value === undefined) return '';
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Rows (arrays of cells) to CSV text, one line per row. */
export function toCsv(rows) {
  return rows.map((cells) => cells.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export const REPORT_COLUMNS = [
  'runId',
  'site',
  'trialId',
  'flightId',
  'plotId',
  'labelSource',
  'truePct',
  ...ROLES.flatMap((role) => [`${role}Iou`, `${role}Dice`, `${role}PredPct`])
];

/**
 * A run's full report (GET /api/model-runs/{id}/report) as CSV: one row per
 * test plot. The true cover is the same for every model, so it is taken from
 * the first model that has it.
 */
export function reportCsv(runId, report) {
  const plots = Array.isArray(report?.plots) ? report.plots : [];
  const rows = plots.map((plot) => {
    const truePct = ROLES.map((role) => plot[role]?.truePct).find((value) => value !== undefined && value !== null);
    return [
      runId,
      plot.site,
      plot.trialId,
      plot.flightId,
      plot.plotId,
      plot.labelSource,
      truePct,
      ...ROLES.flatMap((role) => [plot[role]?.iou, plot[role]?.dice, plot[role]?.predPct])
    ];
  });
  return toCsv([REPORT_COLUMNS, ...rows]);
}
