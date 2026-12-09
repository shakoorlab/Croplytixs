import { test } from 'node:test';
import assert from 'node:assert/strict';

import { NO_PLOT_ID_MESSAGE, NO_ROWS_MESSAGE, cleanGenotype, compareFieldMap, parseFieldMap, sortEntries } from './fieldMap.js';

const at = (parsed, row, col) => parsed.entries.find((entry) => entry.row === row && entry.col === col);

// ---- cleaning a genotype ----

test('cleanGenotype trims, drops ".0" and reads nan and none as blank', () => {
  assert.equal(cleanGenotype(' 224 '), '224');
  assert.equal(cleanGenotype('49.0'), '49');
  assert.equal(cleanGenotype('49.00'), '49');
  assert.equal(cleanGenotype('49.5'), '49.5');
  assert.equal(cleanGenotype('NaN'), '');
  assert.equal(cleanGenotype('None'), '');
  assert.equal(cleanGenotype(''), '');
  assert.equal(cleanGenotype(null), '');
  assert.equal(cleanGenotype('Florido'), 'Florido');
});

// ---- reading a file ----

test('a matrix with a BOM and gaps: line is the row, cell is the column (the Godet planting plan)', () => {
  const parsed = parseFieldMap('﻿,,224,,75\r\n,,,220,\r\n', 'Godet25.csv');
  assert.equal(parsed.format, 'matrix');
  assert.equal(parsed.key, 'position');
  assert.equal(parsed.entries.length, 3);
  assert.deepEqual(at(parsed, 1, 3), { row: 1, col: 3, genotype: '224' });
  assert.equal(at(parsed, 1, 5).genotype, '75');
  assert.equal(at(parsed, 2, 4).genotype, '220');
  assert.equal(parsed.skippedBlank, 0);
});

test('a blank line in a matrix still counts as a row', () => {
  const parsed = parseFieldMap('1,2\n\n3,4\n', 'm.csv');
  assert.equal(at(parsed, 3, 1).genotype, '3');
});

test('a table with plot IDs is keyed by plot', () => {
  const parsed = parseFieldMap('plot_id,genotype,rep\n101,A,1\n102,B,1\n103,,1\n', 'roster.csv');
  assert.equal(parsed.format, 'table');
  assert.equal(parsed.key, 'plot');
  assert.deepEqual(parsed.entries, [
    { plotId: '101', genotype: 'A', rep: '1' },
    { plotId: '102', genotype: 'B', rep: '1' }
  ]);
  assert.equal(parsed.skippedBlank, 1);
});

test('a table with row, column and rep is keyed by position', () => {
  const parsed = parseFieldMap('Row,Col,Variety,Rep\n1,1,A,1\n1,2,B,2.0\n2,1,C,\n', 'map.csv');
  assert.equal(parsed.key, 'position');
  assert.deepEqual(parsed.entries, [
    { row: 1, col: 1, genotype: 'A', rep: '1' },
    { row: 1, col: 2, genotype: 'B', rep: '2.0' },
    { row: 2, col: 1, genotype: 'C' }
  ]);
});

test('semicolons are found as the separator', () => {
  const parsed = parseFieldMap('row;col;genotype\n1;1;A\n1;2;B\n', 'map.csv');
  assert.equal(parsed.entries.length, 2);
  assert.equal(at(parsed, 1, 2).genotype, 'B');
});

test('a .tsv file is split on tabs', () => {
  const parsed = parseFieldMap('plot\tgenotype\n7\tA, early\n', 'map.tsv');
  assert.deepEqual(parsed.entries, [{ plotId: '7', genotype: 'A, early' }]);
});

test('a quoted cell can hold the separator and a quote', () => {
  const parsed = parseFieldMap('plot_id,genotype\n1,"Kponan, ""white"""\n', 'map.csv');
  assert.equal(parsed.entries[0].genotype, 'Kponan, "white"');
});

test('genotypes are cleaned in a table and a matrix', () => {
  assert.equal(parseFieldMap('plot_id,genotype\n1,49.0\n2,nan\n', 'a.csv').entries.length, 1);
  assert.equal(parseFieldMap('plot_id,genotype\n1,49.0\n', 'a.csv').entries[0].genotype, '49');
  assert.deepEqual(parseFieldMap('49.0,NONE,nan\n', 'b.csv').entries, [{ row: 1, col: 1, genotype: '49' }]);
});

// ---- refusals ----

test('an empty file is refused', () => {
  assert.throws(() => parseFieldMap('﻿ \r\n\r\n', 'a.csv'), /empty/);
});

test('a file with no genotypes is refused', () => {
  assert.throws(() => parseFieldMap('plot_id,genotype\n1,\n2,nan\n', 'a.csv'), /No plots/);
});

test('a repeated plot is refused, naming up to three', () => {
  assert.throws(() => parseFieldMap('plot_id,genotype\n1,A\n1,B\n', 'a.csv'), /more than once: 1\./);
  const text = 'row,col,genotype\n' + [1, 2, 3, 4].flatMap((r) => [`${r},1,A`, `${r},1,B`]).join('\n');
  assert.throws(() => parseFieldMap(text, 'a.csv'), /r1_c1, r2_c1, r3_c1 and 1 more\./);
});

test('more than 10,000 plots are refused', () => {
  const line = Array.from({ length: 101 }, () => 'A').join(',');
  const text = Array.from({ length: 100 }, () => line).join('\n');
  assert.throws(() => parseFieldMap(text, 'a.csv'), /10100 plots\. The limit is 10000/);
});

test('a row or column that is not a whole number is refused, naming the line', () => {
  assert.throws(() => parseFieldMap('row,col,genotype\n1,1,A\nx,2,B\n', 'a.csv'), /Line 3: the row "x"/);
  assert.throws(() => parseFieldMap('row,col,genotype\n1,1.5,A\n', 'a.csv'), /Line 2: the column "1.5"/);
  assert.throws(() => parseFieldMap('row,col,genotype\n1,,A\n', 'a.csv'), /Line 2: the column ""/);
  assert.throws(() => parseFieldMap('row,col,genotype\n0,1,A\n', 'a.csv'), /Line 2: the row "0"/);
});

test('a plot ID table row with a genotype and no plot ID is refused', () => {
  assert.throws(() => parseFieldMap('plot_id,genotype\n,A\n', 'a.csv'), /Line 2 has a genotype but no plot ID/);
});

// ---- comparing a flight's plots ----

const map = parseFieldMap('A,B\nC,D\n', 'm.csv'); // r1_c1 A, r1_c2 B, r2_c1 C, r2_c2 D
const cell = (row, col, genotype) => ({ plotId: `${row}-${col}`, row, col, genotype });

test('every plot found: all matched', () => {
  const plots = [cell(1, 1, 'A'), cell(1, 2, 'B'), cell(2, 1, 'C'), cell(2, 2, 'D')];
  const result = compareFieldMap(plots, map, { genotypeMapped: true });
  assert.deepEqual(result, { mode: 'position', matched: 4, missing: [], unknown: [], genotypeDiffers: [] });
});

test('field map plots the flight does not have are missing, in field order', () => {
  const result = compareFieldMap([cell(1, 2, 'B')], map);
  assert.equal(result.matched, 1);
  assert.deepEqual(result.missing, ['r1_c1', 'r2_c1', 'r2_c2']);
});

test('flight plots the field map does not have, or with no row and column, are unknown', () => {
  const plots = [cell(1, 1, 'A'), cell(3, 1, 'X'), { plotId: '007', row: '', col: '', genotype: 'Y' }];
  const result = compareFieldMap(plots, map);
  assert.deepEqual(result.unknown, ['r3_c1', '007']);
});

test('shapefile rows and columns as text join too', () => {
  const result = compareFieldMap([{ plotId: '1-1', row: '1', col: '1', genotype: 'A' }], map);
  assert.equal(result.matched, 1);
});

test('a different genotype is listed with both values', () => {
  const result = compareFieldMap([cell(2, 2, 'D'), cell(1, 1, 'Z')], map, { genotypeMapped: true });
  assert.deepEqual(result.genotypeDiffers, [{ name: 'r1_c1', grid: 'Z', map: 'A' }]);
});

test('a blank grid genotype differs and reads "blank"; a cleaned value matches', () => {
  const numbers = parseFieldMap('49,50\n', 'n.csv');
  const result = compareFieldMap([cell(1, 1, '49.0'), cell(1, 2, ' ')], numbers, { genotypeMapped: true });
  assert.deepEqual(result.genotypeDiffers, [{ name: 'r1_c2', grid: 'blank', map: '50' }]);
});

test('genotypes are not compared without a genotype column mapped', () => {
  assert.deepEqual(compareFieldMap([cell(1, 1, 'Z')], map).genotypeDiffers, []);
});

const roster = parseFieldMap('plot_id,genotype\n10,A\n2,B\n1,C\n', 'r.csv');

test('a plot ID field map joins on the trimmed plot ID, in natural order', () => {
  const plots = [
    { plotId: ' 2', row: '', col: '', genotype: 'B' },
    { plotId: '99', row: '', col: '', genotype: 'A' }
  ];
  const result = compareFieldMap(plots, roster, { plotIdMapped: true, genotypeMapped: true });
  assert.equal(result.mode, 'plot');
  assert.equal(result.matched, 1);
  assert.deepEqual(result.missing, ['1', '10']);
  assert.deepEqual(result.unknown, ['99']);
});

test('a plot ID field map does not join without a mapped plot ID column (never the padded index)', () => {
  const result = compareFieldMap([{ plotId: '001', row: '', col: '', genotype: 'A' }], roster, { plotIdMapped: false });
  assert.equal(result.mode, 'none');
  assert.equal(result.message, NO_PLOT_ID_MESSAGE);
});

test('a position field map with a grid that has no rows and columns: mode none', () => {
  const result = compareFieldMap([{ plotId: '001', row: '', col: '', genotype: 'A' }], map);
  assert.equal(result.mode, 'none');
  assert.equal(result.message, NO_ROWS_MESSAGE);
  assert.equal(result.matched, 0);
});

test('sortEntries puts rows and columns first, then plot IDs in natural order', () => {
  const sorted = sortEntries([{ plotId: '10' }, { row: 2, col: 1 }, { plotId: '9' }, { row: 1, col: 2 }]);
  assert.deepEqual(sorted, [{ row: 1, col: 2 }, { row: 2, col: 1 }, { plotId: '9' }, { plotId: '10' }]);
});
