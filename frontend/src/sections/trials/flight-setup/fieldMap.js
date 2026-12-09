import { FIELD_HINTS } from './plotIdentity.js';
import { plotName } from '../reviewer/fieldGeometry.js';

// ==============================|| FLIGHT SETUP - FIELD MAP ||============================== //

/**
 * The trial's field map (plot roster): which genotype grows in which plot.
 * Pure: no React and no browser, so `node --test` can run it. The browser
 * parses the file; the API only stores the entries.
 *
 * Two layouts:
 *  - 'table': a header row with a genotype column and a plot ID column, or a
 *    row and a column column (names as plotIdentity.js FIELD_HINTS). Rep is optional.
 *  - 'matrix': no header, as the field team's planting plan. Line N, cell M
 *    holds the genotype of the plot in row N, column M. An empty cell is a gap.
 */

export const MAX_ENTRIES = 10000;

const SEPARATORS = [',', ';', '\t'];
const BLANK_WORDS = new Set(['nan', 'none']);

/** A genotype as text: trimmed, "49.0" read as "49", and "nan" or "none" (any case) read as blank. */
export function cleanGenotype(value) {
  const text = value == null ? '' : String(value).trim();
  if (BLANK_WORDS.has(text.toLowerCase())) return '';
  const whole = /^(-?\d+)\.0+$/.exec(text);
  return whole ? whole[1] : text;
}

/** The cells of one line. A cell in double quotes can hold the separator; "" in it is a quote. */
function splitCells(line, separator) {
  const cells = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (quoted) {
      if (char === '"' && line[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell.trim() === '') {
      cell = '';
      quoted = true;
    } else if (char === separator) {
      cells.push(cell);
      cell = '';
    } else cell += char;
  }
  cells.push(cell);
  return cells;
}

/** Tab for .tsv; otherwise the separator the first line uses most (comma when it uses none). */
function pickSeparator(firstLine, fileName) {
  if (/\.tsv$/i.test(fileName || '')) return '\t';
  const count = (separator) => firstLine.split(separator).length - 1;
  return SEPARATORS.reduce((best, separator) => (count(separator) > count(best) ? separator : best), SEPARATORS[0]);
}

/** The table's columns, picked as guessMapping picks them; one column serves one field only. */
function headerColumns(cells) {
  const names = cells.map((cell) => cell.trim());
  const used = new Set();
  const pick = (patterns) => {
    for (const re of patterns) {
      const index = names.findIndex((name, n) => name && !used.has(n) && re.test(name));
      if (index >= 0) {
        used.add(index);
        return index;
      }
    }
    return -1;
  };
  const columns = {};
  ['plot_id', 'row', 'col', 'genotype', 'rep'].forEach((field) => (columns[field] = pick(FIELD_HINTS[field])));
  const keyed = columns.plot_id >= 0 || (columns.row >= 0 && columns.col >= 0);
  return columns.genotype >= 0 && keyed ? columns : null;
}

/** A row or column number: a whole number from 1 up ("3" or "3.0"), else null. */
function wholeNumber(value) {
  const text = String(value ?? '').trim();
  if (!/^\d+(\.0+)?$/.test(text)) return null;
  const number = Number.parseInt(text, 10);
  return number >= 1 ? number : null;
}

// Shapefile plots carry '' for a row or column that is not mapped: that is no row or column.
const filled = (value) => value != null && String(value).trim() !== '';

/** plotName, with a blank row or column read as none. */
const nameOf = (plot) => plotName(filled(plot.row) && filled(plot.col) ? plot : { plotId: plot.plotId });

const entryKey = (entry, key) => (key === 'plot' ? entry.plotId : `${entry.row}-${entry.col}`);

/** Row, then column; plots without both after them, by name in natural order ("2" before "10"). */
function fieldOrder(a, b) {
  const aCell = filled(a.row) && filled(a.col);
  const bCell = filled(b.row) && filled(b.col);
  if (aCell && bCell) return Number(a.row) - Number(b.row) || Number(a.col) - Number(b.col);
  if (aCell !== bCell) return aCell ? -1 : 1;
  return nameOf(a).localeCompare(nameOf(b), undefined, { numeric: true });
}

/** The entries in field order, as the comparison lists them. */
export function sortEntries(entries) {
  return [...entries].sort(fieldOrder);
}

/**
 * Reads a field map file.
 *
 * Returns { format, key, entries: [{ plotId?, row?, col?, genotype, rep? }], skippedBlank }.
 * Throws an Error with a plain message when the file cannot be used.
 */
export function parseFieldMap(text, fileName = '') {
  const lines = String(text ?? '')
    .replace(/^﻿/, '')
    .split(/\r?\n/);
  const first = lines.findIndex((line) => line.trim() !== '');
  if (first < 0) throw new Error('The file is empty.');

  const separator = pickSeparator(lines[first], fileName);
  const columns = headerColumns(splitCells(lines[first], separator));
  const entries = [];
  let skippedBlank = 0;
  let format;
  let key;

  if (columns) {
    format = 'table';
    key = columns.plot_id >= 0 ? 'plot' : 'position';
    for (let n = first + 1; n < lines.length; n += 1) {
      if (lines[n].trim() === '') continue;
      const cells = splitCells(lines[n], separator);
      const cell = (index) => (index >= 0 ? String(cells[index] ?? '').trim() : '');
      const genotype = cleanGenotype(cell(columns.genotype));
      if (!genotype) {
        skippedBlank += 1;
        continue;
      }
      const entry = { genotype };
      if (key === 'plot') {
        entry.plotId = cell(columns.plot_id);
        if (!entry.plotId) throw new Error(`Line ${n + 1} has a genotype but no plot ID.`);
      } else {
        entry.row = wholeNumber(cell(columns.row));
        entry.col = wholeNumber(cell(columns.col));
        if (entry.row == null) throw new Error(`Line ${n + 1}: the row "${cell(columns.row)}" is not a whole number from 1 up.`);
        if (entry.col == null) throw new Error(`Line ${n + 1}: the column "${cell(columns.col)}" is not a whole number from 1 up.`);
      }
      const rep = cell(columns.rep);
      if (rep) entry.rep = rep;
      entries.push(entry);
    }
  } else {
    format = 'matrix';
    key = 'position';
    lines.forEach((line, n) => {
      if (line.trim() === '') return;
      splitCells(line, separator).forEach((value, m) => {
        const genotype = cleanGenotype(value);
        if (genotype) entries.push({ row: n + 1, col: m + 1, genotype });
      });
    });
  }

  if (!entries.length) throw new Error('No plots with a genotype were found in this file.');
  if (entries.length > MAX_ENTRIES) throw new Error(`This file lists ${entries.length} plots. The limit is ${MAX_ENTRIES}.`);

  const seen = new Set();
  const repeated = [];
  entries.forEach((entry) => {
    const id = entryKey(entry, key);
    if (seen.has(id) && !repeated.some((other) => entryKey(other, key) === id)) repeated.push(entry);
    seen.add(id);
  });
  if (repeated.length) {
    const names = repeated.slice(0, 3).map(nameOf).join(', ');
    throw new Error(`Some plots are listed more than once: ${names}${repeated.length > 3 ? ` and ${repeated.length - 3} more` : ''}.`);
  }

  return { format, key, entries, skippedBlank };
}

export const NO_ROWS_MESSAGE =
  'This field map lists plots by row and column, but this grid has no rows and columns yet. Map Row and Column, or use From positions.';
export const NO_PLOT_ID_MESSAGE = 'This field map lists plot IDs, but no plot ID column is mapped.';

/**
 * Compares a flight's plots (identifyPlots' plots) with the trial's field map.
 *
 * Returns { mode, matched, missing, unknown, genotypeDiffers, message? }:
 *  - mode: 'position' (joined on row and column), 'plot' (on plot ID), or
 *    'none' (no join is possible; `message` says why).
 *  - matched: the number of plots found in the field map.
 *  - missing: names of field map plots this flight does not have.
 *  - unknown: names of this flight's plots the field map does not have.
 *  - genotypeDiffers: [{ name, grid, map }], only with a genotype column mapped.
 *    A blank grid genotype reads "blank".
 * Lists are in field order.
 */
export function compareFieldMap(plots, fieldMap, { plotIdMapped = false, genotypeMapped = false } = {}) {
  const none = (message) => ({ mode: 'none', matched: 0, missing: [], unknown: [], genotypeDiffers: [], message });
  const byPosition = fieldMap.key === 'position';

  let keyOf;
  if (byPosition) {
    const cell = (plot) => {
      const row = wholeNumber(plot.row);
      const col = wholeNumber(plot.col);
      return row != null && col != null ? `${row}-${col}` : null;
    };
    if (!plots.some((plot) => cell(plot) != null)) return none(NO_ROWS_MESSAGE);
    keyOf = cell;
  } else {
    if (!plotIdMapped) return none(NO_PLOT_ID_MESSAGE);
    keyOf = (plot) => String(plot.plotId ?? '').trim() || null;
  }

  const entries = new Map(fieldMap.entries.map((entry) => [entryKey(entry, fieldMap.key), entry]));
  const found = new Set();
  const unknown = [];
  const differs = [];
  let matched = 0;

  plots.forEach((plot) => {
    const id = keyOf(plot);
    const entry = id == null ? null : entries.get(id);
    if (!entry) {
      unknown.push(plot);
      return;
    }
    matched += 1;
    found.add(id);
    if (genotypeMapped) {
      const grid = cleanGenotype(plot.genotype);
      if (grid !== cleanGenotype(entry.genotype)) differs.push({ plot, grid: grid || 'blank', map: entry.genotype });
    }
  });

  const missing = fieldMap.entries.filter((entry) => !found.has(entryKey(entry, fieldMap.key)));
  return {
    mode: byPosition ? 'position' : 'plot',
    matched,
    missing: sortEntries(missing).map(nameOf),
    unknown: sortEntries(unknown).map(nameOf),
    genotypeDiffers: [...differs]
      .sort((a, b) => fieldOrder(a.plot, b.plot))
      .map(({ plot, grid, map }) => ({ name: nameOf(plot), grid, map }))
  };
}
