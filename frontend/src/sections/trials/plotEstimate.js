// ==============================|| TRIALS - PLOT ESTIMATE ||============================== //

/**
 * Pure helpers for the canopy estimate: number formats and the plot order. No
 * React and no browser, so `node --test` can run them.
 *
 * The order is the canopy estimate CSV's (sort_key in backend/app/export.py):
 * row, then column, as numbers, ties broken by plot id. A plot without a whole
 * row and a whole column comes last, by plot id.
 */

const MISSING = '—';
const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/; // as _NUMBER in backend/app/export.py
const formats = new Map();

/** The value with comma grouping and exactly `decimals` decimal places, in en-US whatever the browser's language. "—" when it is not a finite number. */
export function formatNumber(value, decimals = 0) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return MISSING;
  if (!formats.has(decimals)) {
    formats.set(decimals, new Intl.NumberFormat('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }));
  }
  return formats.get(decimals).format(value);
}

/** Canopy in cm², as the CSV rounds it: 1 decimal place. 30250.44 → "30,250.4". */
export const formatCm2 = (value) => formatNumber(value, 1);

/** Canopy in m², as the CSV rounds it: 4 decimal places. 3.025 → "3.0250". */
export const formatM2 = (value) => formatNumber(value, 4);

/** A row or column as a whole number, or null when it is empty or not whole. */
export function gridNumber(value) {
  let number = value;
  if (typeof value === 'string') number = NUMBER.test(value.trim()) ? Number(value.trim()) : NaN;
  return typeof number === 'number' && Number.isInteger(number) ? number : null;
}

function sortKey(plot) {
  const row = gridNumber(plot.row);
  const col = gridNumber(plot.col);
  const id = plot.plotId == null ? '' : String(plot.plotId);
  return row != null && col != null ? [0, row, col, id] : [1, 0, 0, id];
}

function compareKeys(a, b) {
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] < b[i]) return -1;
    if (a[i] > b[i]) return 1;
  }
  return 0;
}

/** A sorted copy of the plots, in the CSV's order. The array it gets is not changed. */
export function sortByGrid(plots) {
  return plots
    .map((plot) => ({ plot, key: sortKey(plot) }))
    .sort((a, b) => compareKeys(a.key, b.key))
    .map(({ plot }) => plot);
}

/** A plot's rep: a whole number as one ("2.0" → "2"), other text as it is, "—" when there is none. */
export function formatRep(value) {
  if (value == null || String(value).trim() === '') return MISSING;
  const number = gridNumber(value);
  return number != null ? String(number) : String(value).trim();
}

/**
 * The mapping a result ran with: its stored settings.mapping, so every screen
 * and both CSVs agree for one version. The flight's current mapping only when
 * the result has no stored settings.
 */
export const resultMapping = (results, flight) => (results?.settings ? results.settings.mapping || {} : flight?.mapping || {});

/** True when the result's reps were numbered automatically at upload. */
export const repIsAuto = (mapping) => mapping?.repSource === 'auto';

/** The Rep column's header for a result's mapping. */
export const repLabel = (mapping) => (repIsAuto(mapping) ? 'Rep (auto)' : 'Rep');
