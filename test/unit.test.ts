import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeTotals, suggestPartPrice, toCents } from '../src/calc.ts';
import { parseCsv, mapHeaders, toRecords, customerKey } from '../src/csv.ts';

const S = { shop_supplies_pct: 5, shop_supplies_cap_cents: 3000, tax_rate_pct: 8.5, tax_parts: true, tax_labor: false, tax_fees: false };

test('totals: labor untaxed, parts taxed, supplies capped, declined lines ignored', () => {
  const t = computeTotals([
    { kind: 'labor', quantity: 2.5, price_cents: 15000, taxable: 1, approved: 1 },          // 375.00
    { kind: 'part', quantity: 2, price_cents: 4599, cost_cents: 2000, taxable: 1, approved: 1 }, // 91.98, cost 40
    { kind: 'part', quantity: 1, price_cents: 99999, taxable: 1, approved: 0 },              // declined
    { kind: 'fee', quantity: 1, price_cents: 500, taxable: 1, approved: 1 },                 // 5.00 untaxed
  ], S);
  assert.equal(t.labor_cents, 37500);
  assert.equal(t.parts_cents, 9198);
  assert.equal(t.fees_cents, 500);
  assert.equal(t.supplies_cents, 1875);            // 5% of 375 = 18.75, under 30 cap
  assert.equal(t.tax_cents, Math.round(9198 * 0.085)); // 782
  assert.equal(t.total_cents, 37500 + 9198 + 500 + 1875 + 782);
  assert.equal(t.cost_cents, 4000);
});

test('supplies cap applies', () => {
  const t = computeTotals([{ kind: 'labor', quantity: 10, price_cents: 15000, taxable: 1, approved: 1 }], S);
  assert.equal(t.supplies_cents, 3000);
});

test('matrix markup picks first bracket, falls back to flat', () => {
  const m = [{ max_cost_cents: 5000, markup_pct: 60 }, { max_cost_cents: 1000, markup_pct: 100 }];
  assert.equal(suggestPartPrice(800, m, 40), 1600);
  assert.equal(suggestPartPrice(3000, m, 40), 4800);
  assert.equal(suggestPartPrice(10000, m, 40), 14000);
});

test('toCents', () => {
  assert.equal(toCents('$1,234.56'), 123456);
  assert.equal(toCents(''), null);
  assert.equal(toCents('abc'), null);
});

test('csv: quotes, commas, CRLF, BOM, name splitting, header aliases', () => {
  const text = '﻿Customer Name,Home Phone,E-mail,Address,City,State,Zip,Year,Make,Model,VIN,License,Mileage,Mystery\r\n' +
    '"Smith, John",(636) 555-1212,j@x.com,"12 Main St, Apt 2",O\'Fallon,MO,63366,2015,Ford,F-150,1ftfw1ef5fka12345,abc123,"98,000",x\r\n' +
    'Jane Doe,636-555-0000,,,,,,2019,Honda,Civic,,,,\r\n';
  const rows = parseCsv(text);
  assert.equal(rows.length, 3);
  const m = mapHeaders(rows[0]);
  assert.deepEqual(m.unmapped, ['Mystery']);
  const [a, b] = toRecords(rows.slice(1), m);
  assert.equal(a.first_name, 'John'); assert.equal(a.last_name, 'Smith');
  assert.equal(a.address, "12 Main St, Apt 2, O'Fallon, MO 63366");
  assert.equal(a.vin, '1FTFW1EF5FKA12345'); assert.equal(a.plate, 'ABC123'); assert.equal(a.mileage, 98000); assert.equal(a.year, 2015);
  assert.equal(b.first_name, 'Jane'); assert.equal(b.last_name, 'Doe');
  assert.equal(customerKey(a), customerKey({ ...a, phone: '636.555.1212' }));
});
