// ==============================|| TRIALS - LABEL SET TEXT ||============================== //

/**
 * Pure helpers for training-label sets (backend app/labelsets.py): count
 * lines, status and review labels, and why an action is disabled. No React
 * and no browser, so `node --test` can run them.
 *
 * Counts come in three shapes:
 *   preview and a built set   { total: { included, skipped, split }, flights }
 *   a set not built yet       { planned }
 *   a Model manager's row     { included, split } or { planned }
 */

export const NO_FLIGHT = 'Tick at least one flight.';
export const NOT_YAM = 'Only yam trials can be submitted to the Global model.';
export const NO_PLOT = 'No plot is accepted or corrected yet.';
export const NOTHING_NEW = 'These plots were already submitted. Nothing has changed since.';
export const COUNTING = 'Counting plots…';

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** "12 plots: 8 corrected, 4 accepted". */
export function includedText(included) {
  if (!included) return '';
  return `${plural(included.total || 0, 'plot')}: ${included.corrected || 0} corrected, ${included.accepted || 0} accepted`;
}

const SKIPPED = [
  ['pendingStrokes', 'pending strokes'],
  ['rejected', 'rejected'],
  ['notReviewed', 'not reviewed'],
  ['blank', 'blank'],
  ['unchanged', 'unchanged']
];

/** "2 pending strokes, 1 rejected, 3 not reviewed", zeros left out; "none" when nothing was left out. */
export function skippedText(skipped) {
  const parts = SKIPPED.filter(([key]) => skipped?.[key] > 0).map(([key, label]) => `${skipped[key]} ${label}`);
  return parts.length ? parts.join(', ') : 'none';
}

/** "3 test, 9 train". */
export function splitText(split) {
  if (!split) return '';
  return `${split.test || 0} test, ${split.train || 0} train`;
}

/** "2 new, 1 to check, 9 already submitted". The API calls "to check" plots `changed`. */
export function submittedText(submitted) {
  if (!submitted) return '';
  return `${submitted.new || 0} new, ${submitted.changed || 0} to check, ${submitted.alreadySubmitted || 0} already submitted`;
}

/** What "to check" means, when there are plots to check; else null. */
export function checkHelp(submitted) {
  if (!(submitted?.changed > 0)) return null;
  return 'Plots to check were submitted before from an older result or correction. Only plots whose mask changed are kept; the rest are left out as unchanged.';
}

/** One line for a set in a list: the plots and the split once built, the planned count before. */
export function setCountsText(counts) {
  if (!counts) return '';
  const included = counts.total?.included || counts.included;
  const split = counts.total?.split || counts.split;
  if (included) return [includedText(included), splitText(split)].filter(Boolean).join(' · ');
  if (counts.planned != null) return `${plural(counts.planned, 'plot')} planned`;
  return '';
}

/** Whether the job may still change the set. */
export const isBuilding = (set) => ['queued', 'running'].includes(set?.status);

const STATUS = {
  queued: { label: 'Building', color: 'info' },
  running: { label: 'Building', color: 'info' },
  complete: { label: 'Ready', color: 'success' },
  failed: { label: 'Failed', color: 'error' }
};

/** How a set's status reads: Building, Ready or Failed. */
export function statusLabel(status) {
  return STATUS[status] || { label: status || '—', color: 'secondary' };
}

const REVIEW = {
  pending: { label: 'Pending', color: 'warning' },
  approved: { label: 'Approved', color: 'success' },
  denied: { label: 'Denied', color: 'error' },
  revoked: { label: 'Revoked', color: 'secondary' }
};

// A Model manager writes a reason when a submission is denied or revoked; the member sees it.
const WITH_REASON = ['denied', 'revoked'];

/** How a submission's review reads, with the reason when it was denied or revoked. */
export function reviewLabel(review) {
  const known = REVIEW[review?.state];
  if (!known) return null;
  return { ...known, reason: WITH_REASON.includes(review.state) ? review.reason || '' : '' };
}

export const kindLabel = (kind) => (kind === 'submission' ? 'Global submission' : 'Export');

/** A crop that may be submitted: yam, in any case, or none set. */
export const cropAllowsSubmit = (crop) => !(crop || '').trim() || (crop || '').trim().toLowerCase() === 'yam';

/**
 * Why "Download labels" is disabled, or null. `preview` is the preview
 * route's answer; `updating` is true while it is being asked again.
 */
export function downloadBlock({ flightIds = [], preview = null, updating = false } = {}) {
  if (!flightIds.length) return NO_FLIGHT;
  if (!preview || updating) return COUNTING;
  if (!(preview.total?.included?.total > 0)) return NO_PLOT;
  return null;
}

/** Why "Submit for Global" is disabled, or null. The permission tickbox is checked apart. */
export function submitBlock({ crop = '', flightIds = [], preview = null, updating = false } = {}) {
  if (!cropAllowsSubmit(crop)) return NOT_YAM;
  const block = downloadBlock({ flightIds, preview, updating });
  if (block) return block;
  const submitted = preview.submitted || {};
  if ((submitted.new || 0) + (submitted.changed || 0) === 0) return NOTHING_NEW;
  return null;
}
