// ==============================|| TRIALS - COMPARE TEXT ||============================== //

/**
 * Pure helpers for the Compare tab: two result versions of one flight, plot
 * by plot. No React and no browser, so `node --test` can run them.
 *
 * A version is an entry of the results answer's `versions[]`:
 * { version, createdAt, modelId, modelLabel, plots, meanCover, current }.
 * A result is the whole answer for one version: { version, plots, summary,
 * corrections: { applied: { plotId: revision } } }.
 */

import { toCsv } from '../models/trainingText.js';
import { modelLabelFor } from './modelChoice.js';

export const BASE_V1_ID = 'yam-canopy-unet-v1';
export const GLOBAL_PREFIX = 'yam-canopy-global-';
export const DEFAULT_THRESHOLD = 5;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const round2 = (value) => Math.round(value * 100) / 100;
const naturally = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true });

// ---- flights and versions ----

/** The flights with at least two runs, newest flight date first. A failed run counts here; the versions decide later. */
export function eligibleFlights(flights = []) {
  return flights.filter((flight) => (flight.resultCount || 0) >= 2).sort((a, b) => naturally(b.flightDate || '', a.flightDate || ''));
}

/**
 * A model's family: from the models offered now, else from its id. A model no
 * longer listed is base when it is Base v1 and global when its id is a Global
 * version's. Null when neither says.
 */
export function modelFamily(modelId, models = []) {
  const listed = models.find((model) => model.id === modelId);
  if (listed?.family) return listed.family;
  if (modelId === BASE_V1_ID) return 'base';
  if (typeof modelId === 'string' && modelId.startsWith(GLOBAL_PREFIX)) return 'global';
  return null;
}

/** "15 Dec", in local time. Empty for a missing or unreadable date. */
export function shortDate(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getDate()} ${MONTHS[date.getMonth()]}`;
}

/** A version's model label: the list's, else the stored one, else the id. */
export function versionModel(version, models = []) {
  return modelLabelFor(version?.modelId, models, version?.modelLabel);
}

/** "v1 · Base v1 · 15 Dec". */
export function versionLabel(version, models = []) {
  if (!version) return '';
  return [`v${version.version}`, versionModel(version, models), shortDate(version.createdAt)].filter(Boolean).join(' · ');
}

const newestFirst = (versions = []) => [...versions].sort((a, b) => b.version - a.version);

/**
 * The pair to compare first: A is the newest version made with a base model,
 * B the newest made with a global model. With no such pair, A is the second
 * newest and B the newest. Null with fewer than two versions.
 */
export function defaultPair(versions = [], models = []) {
  const ordered = newestFirst(versions);
  if (ordered.length < 2) return null;
  const base = ordered.find((version) => modelFamily(version.modelId, models) === 'base');
  const global = ordered.find((version) => modelFamily(version.modelId, models) === 'global');
  if (base && global) return { a: base.version, b: global.version };
  return { a: ordered[1].version, b: ordered[0].version };
}

/** A version number from the URL, or null. */
export function parseVersion(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

/** The pair the URL asks for when both are versions of the flight and not the same; the default pair otherwise. */
export function pickPair(versions = [], a = null, b = null, models = []) {
  const known = new Set(versions.map((version) => version.version));
  const first = parseVersion(a);
  const second = parseVersion(b);
  if (first && second && first !== second && known.has(first) && known.has(second)) return { a: first, b: second };
  return defaultPair(versions, models);
}

// ---- plots ----

/**
 * One row per plot id in either version: { plotId, genotype, rep, coverA,
 * coverB, difference, painted }. `difference` is B − A in points, rounded to
 * 2 decimals, and null when a side has no cover. A plot is painted when its
 * brush strokes went into either version (corrections.applied).
 */
export function comparePlots(resultA, resultB) {
  const appliedA = resultA?.corrections?.applied || {};
  const appliedB = resultB?.corrections?.applied || {};
  const rows = new Map();
  const take = (plots, side) =>
    (plots || []).forEach((plot) => {
      const row = rows.get(plot.plotId) || { plotId: plot.plotId, genotype: null, rep: null, coverA: null, coverB: null };
      if (row.genotype == null) row.genotype = plot.genotype ?? null;
      if (row.rep == null) row.rep = plot.rep ?? null;
      row[side] = isNumber(plot.cover) ? plot.cover : null;
      rows.set(plot.plotId, row);
    });
  take(resultA?.plots, 'coverA');
  take(resultB?.plots, 'coverB');
  return [...rows.values()].map((row) => ({
    ...row,
    difference: row.coverA != null && row.coverB != null ? round2(row.coverB - row.coverA) : null,
    painted: Object.hasOwn(appliedA, row.plotId) || Object.hasOwn(appliedB, row.plotId)
  }));
}

/** The direction a column sorts in on its first click: largest first for the numbers that matter most. */
export function firstDirection(key) {
  return ['coverA', 'coverB', 'difference'].includes(key) ? 'desc' : 'asc';
}

const sortValue = (row, key) => {
  if (key === 'difference') return row.difference == null ? null : Math.abs(row.difference);
  return row[key] ?? null;
};

/**
 * Rows sorted by `key`: plotId, genotype, rep, coverA, coverB, or difference
 * (by its size, whatever its sign). A missing value is last either way; equal
 * values keep plot order (2 before 10).
 */
export function sortRows(rows = [], key = 'difference', direction = 'desc') {
  const sign = direction === 'asc' ? 1 : -1;
  return [...rows].sort((x, y) => {
    const vx = sortValue(x, key);
    const vy = sortValue(y, key);
    if (vx == null || vy == null) {
      if (vx == null && vy == null) return naturally(x.plotId, y.plotId);
      return vx == null ? 1 : -1;
    }
    const order = isNumber(vx) && isNumber(vy) ? vx - vy : naturally(vx, vy);
    return order ? sign * order : naturally(x.plotId, y.plotId);
  });
}

/** The threshold typed in, in points: a number of 0 or more, else null (no highlight). */
export function parseThreshold(text) {
  if (text === null || text === undefined || String(text).trim() === '') return null;
  const number = Number(text);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

/** The plot differs by at least `threshold` points. */
export function isOver(row, threshold) {
  return threshold != null && row.difference != null && Math.abs(row.difference) >= threshold;
}

/** "3 of 120 plots differ by 5 points or more". Only plots in both versions count. Empty with no threshold. */
export function differText(rows = [], threshold) {
  if (threshold == null) return '';
  const compared = rows.filter((row) => row.difference != null);
  const over = compared.filter((row) => isOver(row, threshold)).length;
  const plots = compared.length === 1 ? 'plot' : 'plots';
  const verb = over === 1 ? 'differs' : 'differ';
  return `${over} of ${compared.length} ${plots} ${verb} by ${threshold} ${threshold === 1 ? 'point' : 'points'} or more`;
}

/** A difference with its sign: "+5.2", "−3.1", "0.0"; a dash when there is none. */
export function signed(value, digits = 1) {
  if (!isNumber(value)) return '—';
  const text = Math.abs(value).toFixed(digits);
  if (Number(text) === 0) return text;
  return `${value > 0 ? '+' : '−'}${text}`;
}

// ---- summary ----

const SUMMARY_KEYS = ['plots', 'meanCover', 'canopyCountedM2', 'flaggedTotal'];

/** B − A for each summary number; null where a side has none. */
export function summaryDiff(summaryA, summaryB) {
  return Object.fromEntries(
    SUMMARY_KEYS.map((key) => {
      const a = summaryA?.[key];
      const b = summaryB?.[key];
      return [key, isNumber(a) && isNumber(b) ? round2(b - a) : null];
    })
  );
}

// ---- the picture panel ----

/** The box both pictures are framed on, so they show the same ground at the same scale: A's, else B's. */
export function frameBox(plotA, plotB) {
  return plotA?.box || plotB?.box || null;
}

/** The plot `delta` rows away in the table's order, stopping at the ends. The first plot when `currentId` is not in it. */
export function stepTo(order = [], currentId, delta) {
  if (!order.length) return null;
  const index = order.indexOf(currentId);
  if (index < 0) return order[0];
  return order[Math.max(0, Math.min(order.length - 1, index + delta))];
}

/** "v1 · Base v1 · cover 42.3%", over one picture. */
export function pictureTitle(version, models, cover) {
  if (!version) return '';
  const head = `v${version.version} · ${versionModel(version, models)}`;
  return isNumber(cover) ? `${head} · cover ${cover.toFixed(1)}%` : `${head} · no cover`;
}

/** Where the Reviewer opens on this plot. It shows the flight's current version. */
export function reviewerHref(trialId, flightId, plotId) {
  return `/trials/${trialId}/review/session?flight=${encodeURIComponent(flightId)}&plot=${encodeURIComponent(plotId)}`;
}

// ---- the CSV ----

export const CSV_COLUMNS = [
  'trialId',
  'flightId',
  'versionA',
  'modelA',
  'versionB',
  'modelB',
  'plotId',
  'genotype',
  'rep',
  'coverA',
  'coverB',
  'difference',
  'painted'
];

/** The table as CSV, rows in the order given. `context`: { trialId, flightId, versionA, modelA, versionB, modelB }. */
export function compareCsv(context, rows = []) {
  const { trialId, flightId, versionA, modelA, versionB, modelB } = context;
  return toCsv([
    CSV_COLUMNS,
    ...rows.map((row) => [
      trialId,
      flightId,
      versionA,
      modelA,
      versionB,
      modelB,
      row.plotId,
      row.genotype,
      row.rep,
      row.coverA,
      row.coverB,
      row.difference,
      row.painted ? 'yes' : 'no'
    ])
  ]);
}

/** "Compare_godet-yam-2026_2026-08-20_v1-v2.csv". */
export function csvFileName(trialName, flightDate, a, b) {
  const slug =
    (trialName || 'trial')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'trial';
  return `Compare_${slug}_${flightDate || 'flight'}_v${a}-v${b}.csv`;
}
