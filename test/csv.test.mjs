import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCsv, toCsv } from '../dist/csv.js';

test('parses quoted commas and escaped quotes', () => {
  const rows = parseCsv('sku,name,description\nAC-GUIDE-100,"Guide, block","A ""note"""\n');
  assert.deepEqual(rows, [
    ['sku', 'name', 'description'],
    ['AC-GUIDE-100', 'Guide, block', 'A "note"'],
  ]);
});

test('round-trips a comma and a quote', () => {
  const csv = toCsv([
    ['sku', 'name'],
    ['AC-ROLLER-100', 'Roller, 1" nylon'],
  ]);
  const rows = parseCsv(csv);
  assert.equal(rows[1][1], 'Roller, 1" nylon');
});

test('stops spreadsheet formulas on export', () => {
  const csv = toCsv([
    ['name'],
    ['=1+1'],
    ['+cmd'],
    ['-1'],
    ['@sum'],
  ]);
  const rows = parseCsv(csv);
  assert.equal(rows[1][0], "'=1+1");
  assert.equal(rows[2][0], "'+cmd");
  assert.equal(rows[3][0], "'-1");
  assert.equal(rows[4][0], "'@sum");
});

test('skips blank lines and strips a BOM', () => {
  const rows = parseCsv('\uFEFFsku,name\n\nAC-1,Block\n');
  assert.equal(rows.length, 2);
  assert.equal(rows[1][0], 'AC-1');
});
