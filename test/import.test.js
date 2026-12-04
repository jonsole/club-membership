'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../js/core.js');
const I = require('../js/importer.js');
const { readXlsx } = require('../js/xlsx.js');
const { HEADER, membershipBook, paymentsBook, workbook } = require('./fixtures.js');

test('readXlsx returns cell values, dates as ISO, formula results and rich text', async () => {
  const sheets = await readXlsx(membershipBook());
  assert.deepEqual(sheets.map((s) => s.name), ['Club membership', 'Club Not Renewed', 'Club Left', 'Club Historical', 'Report']);
  const rows = sheets[0].rows;
  assert.deepEqual(rows[0], HEADER);
  assert.equal(rows[1][0], 'Ashworth P');
  assert.equal(rows[1][15], '2023-01-01');
  assert.equal(rows[1][18], '2026-12-31');
  assert.equal(rows[2][5], 300137);
  assert.equal(rows[3][10], 12.5);
  assert.deepEqual(sheets[4].rows[0], [null, 'Total', 'Retained', 'New']);

  const rich = await readXlsx(workbook({ S: [['Hello |world', 'a&b']] }));
  assert.deepEqual(rich[0].rows[0], ['Hello world', 'a&b']);
});

test('importMembership reads each status sheet', async () => {
  const res = I.importMembership(await readXlsx(membershipBook()), C.emptyData().settings);
  assert.deepEqual(res.sheets.map((s) => [s.status, s.count]), [['current', 3], ['not-renewed', 1], ['left', 1], ['historical', 1]]);
  assert.deepEqual(res.skipped, ['Report']);
  const [p, r, m] = res.members;
  assert.equal(p.surname, 'Ashworth');
  assert.equal(p.initials, 'P');
  assert.equal(p.firstName, 'Peter');
  assert.equal(p.email, 'peter@example.com');
  assert.equal(p.indoor, 'Y');
  assert.equal(p.type, 'S');
  assert.equal(p.bmfaNumber, '012345');
  assert.equal(p.joined, '2023-01-01');
  assert.equal(p.bmfaExpires, '2026-12-31');
  assert.equal(p.notes, 'Club examiner');
  assert.equal(r.initials, 'R J');
  assert.equal(r.email, undefined); // "None" is not an email
  assert.equal(r.bmfaNumber, '300137');
  assert.equal(r.joined, '2026-06-02');
  assert.equal(m.type, 'J');
  assert.equal(m.indoor, 'Free');
  assert.equal(m.dob, '2014-05-02');
  assert.equal(m.parentEmail, 'pat@example.com');
  assert.equal(m.parentAgreesNoSupervision, 'yes');
  assert.equal(res.members[3].joined, undefined);
  assert.equal(res.members[4].status, 'left');
  assert.deepEqual(res.warnings, []);
});


test('importPayments splits each receipt into items and links members', async () => {
  const st = C.emptyData().settings;
  const members = I.importMembership(await readXlsx(membershipBook()), st).members;
  const sheets = await readXlsx(paymentsBook());
  assert.equal(I.detectPaymentsYear(sheets, st), 2026);
  const res = I.importPayments(sheets, members, st, { year: 2026 });
  assert.deepEqual(res.sheets, [{ name: 'BACS and cheques', count: 4 }, { name: 'Cash taken by John', count: 1 }]);
  assert.deepEqual(res.skippedSheets, ['Payments to BMFA']);
  assert.equal(res.skippedRows.length, 1);
  assert.equal(res.skippedRows[0].notes, '£18 overpaid');
  const byName = (s) => members.find((m) => m.surname === s).id;
  const [a, b, c, d, e] = res.payments;
  assert.deepEqual(a.lines, { club: 2800, indoor: 3000 });
  assert.equal(a.date, '2025-11-24');
  assert.equal(a.membershipYear, 2026);
  assert.equal(a.memberId, byName('Ashworth'));
  assert.equal(a.method, 'BACS');
  assert.equal(a.confirmed, true);
  assert.equal(a.recordsUpdated, true);
  assert.deepEqual(b.lines, { club: 2800, caa: 1179 });
  assert.equal(b.payer, 'P Ashworth');
  assert.equal(b.memberId, byName('Baines')); // "For R Baines"
  assert.equal(c.memberId, undefined);
  assert.deepEqual(c.lines, { indoorAdHoc: 500 });
  assert.equal(d.memberId, byName('Baines'));
  assert.equal(d.bmfaItemsBought, true);
  assert.equal(e.method, 'Cash');
  assert.equal(e.date, '2026-02-14');
  assert.deepEqual(e.lines, { other: 350 });
  assert.deepEqual(res.totals, { club: 5600, indoor: 3000, caa: 1179, indoorAdHoc: 500, bmfa: 2600, other: 350 });
  assert.equal(res.unlinked.length, 1);

  const data = { settings: st, members, payments: res.payments };
  const ash = members.find((m) => m.surname === 'Ashworth');
  assert.equal(C.duesFor(ash, data.payments, 2026, st).status, 'paid');
  const rachel = members.find((m) => m.surname === 'Baines');
  // joined 2 June 2026, 6 months of the club sub = £14, paid £28 for her
  assert.deepEqual(C.duesFor(rachel, data.payments, 2026, st).club, { due: 1400, paid: 2800 });
});

test('statusFromSheetName', () => {
  assert.equal(I.statusFromSheetName('IVCMAC membership'), 'current');
  assert.equal(I.statusFromSheetName('IVCMAC Not Renewed'), 'not-renewed');
  assert.equal(I.statusFromSheetName('IVCMAC Left'), 'left');
  assert.equal(I.statusFromSheetName('IVCMAC Historical'), 'historical');
});
