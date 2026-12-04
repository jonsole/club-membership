'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const C = require('../js/core.js');
const I = require('../js/importer.js');
const { readXlsx } = require('../js/xlsx.js');

// ------------------------------------------------- build a tiny .xlsx file

function zip(files) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const nameBuf = Buffer.from(name);
    const raw = Buffer.from(text);
    const data = zlib.deflateRawSync(raw);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(nameBuf.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(nameBuf.length, 28); ch.writeUInt32LE(offset, 42);
    local.push(lh, nameBuf, data);
    central.push(ch, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  const buf = Buffer.concat([...local, cd, end]);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const col = (i) => String.fromCharCode(65 + i);

/** sheets: { name: rows }, cells: string | number | { date: serial } | { f, v } */
function workbook(sheets) {
  const files = {
    'xl/workbook.xml': '<workbook xmlns:r="r"><sheets>' + Object.keys(sheets).map((n, i) =>
      `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') + '</sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships>' + Object.keys(sheets).map((n, i) =>
      `<Relationship Id="rId${i + 1}" Target="worksheets/sheet${i + 1}.xml"/>`).join('') + '</Relationships>',
    'xl/styles.xml': '<styleSheet><numFmts count="1"><numFmt numFmtId="164" formatCode="dd/mm/yyyy;@"/></numFmts>' +
      '<cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="14"/></cellXfs></styleSheet>',
  };
  const shared = [];
  Object.values(sheets).forEach((rows, si) => {
    const xmlRows = rows.map((row, r) => `<row r="${r + 1}">` + row.map((v, c) => {
      const ref = col(c) + (r + 1);
      if (v == null) return '';
      if (typeof v === 'number') return `<c r="${ref}"><v>${v}</v></c>`;
      if (v.date) return `<c r="${ref}" s="1"><v>${v.date}</v></c>`;
      if (v.f) return `<c r="${ref}"><f>${esc(v.f)}</f><v>${v.v}</v></c>`;
      shared.push(v);
      return `<c r="${ref}" t="s"><v>${shared.length - 1}</v></c>`;
    }).join('') + '</row>').join('');
    files[`xl/worksheets/sheet${si + 1}.xml`] = `<worksheet><sheetData>${xmlRows}</sheetData></worksheet>`;
  });
  files['xl/sharedStrings.xml'] = '<sst>' + shared.map((s) =>
    s.includes('|') ? `<si>${s.split('|').map((p) => `<r><t xml:space="preserve">${esc(p)}</t></r>`).join('')}</si>` : `<si><t>${esc(s)}</t></si>`).join('') + '</sst>';
  return zip(files);
}

// Excel serial numbers
const D = (iso) => (Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) - Date.UTC(1899, 11, 30)) / 86400000;

const HEADER = ['Name', 'First name', 'Indoor flyer subs.', 'Membership type', 'BMFA renewal', 'BMFA number', 'Email', 'Tel',
  'IVC on BMFA', 'DOB of Juniors', 'Current age', 'Parent agrees to no supervision', 'Parent or guardian', 'Parent mobile',
  'Parent email', 'Club joining date/year', 'Address', 'BMFA type', 'BMFA expires', 'Notes'];

function memberRow(o) {
  return HEADER.map((h) => (h in o ? o[h] : null));
}

const membershipBook = () => workbook({
  'Club membership': [
    HEADER,
    memberRow({ Name: 'Ashworth P', 'First name': 'Peter', 'Indoor flyer subs.': 'Y', 'Membership type': 'S', 'BMFA number': '012345',
      Email: 'mailto:Peter@Example.com', 'Club joining date/year': { date: D('2023-01-01') }, 'BMFA expires': { date: D('2026-12-31') }, Notes: 'Club examiner' }),
    memberRow({ Name: 'Baines R J', 'First name': 'Rachel', 'Indoor flyer subs.': 'N', 'Membership type': 'S', 'BMFA number': 300137,
      Email: 'None', 'Club joining date/year': '2/6/2026' }),
    memberRow({ Name: 'Doyle M', 'First name': 'Megan', 'Indoor flyer subs.': 'Free', 'Membership type': 'J', 'DOB of Juniors': { date: D('2014-05-02') },
      'Current age': { f: '(TODAY()-J4)/365', v: 12.5 }, 'Parent or guardian': 'Pat Doyle', 'Parent email': 'Pat@Example.com', 'Parent agrees to no supervision': 'yes' }),
  ],
  'Club Not Renewed': [HEADER, memberRow({ Name: 'Mercer G', 'First name': 'Gwen', 'Membership type': 'S', 'Club joining date/year': 'Unknown' })],
  'Club Left': [HEADER, memberRow({ Name: 'Nash B', 'First name': 'Barry', 'Membership type': 'S', Notes: 'Moved away' })],
  'Club Historical': [HEADER, memberRow({ Name: 'Old A', 'First name': 'Al' })],
  Report: [[null, 'Total', 'Retained', 'New'], ['Seniors', { f: 'SUM(C2:D2)', v: 3 }, 2, 1]],
});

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

const PAY_HEADER = ['From', 'Date of payment in account', 'Order', 'Total paid', 'Club sub.', 'Indoor sub.', 'BMFA sub.', 'BMFA card',
  'Paper mag.', 'CAA ID', 'Other', 'Indoor ad hoc', 'Payment method', 'Payment confirmed', 'Membership records updated',
  'BMFA items bought', 'Notes|\nNote cash paid in by others on this sheet'];

const paymentsBook = () => workbook({
  'BACS and cheques': [
    ["Receipts from members  '25-'26", null, null, null, 'BACS AND CHEQUES'],
    [null, null, null, 'Total fees', null, { f: 'SUM(E4:K4)', v: 117.79 }],
    PAY_HEADER,
    ['Column Totals', null, null, { f: 'SUM(D5:D200)', v: 122.79 }, { f: 'SUM(E5:E200)', v: 56 }],
    ['P Ashworth', null, null, { f: 'SUM(E5:L5)', v: 0 }, null, null, null, null, null, null, null, null, null, null, null, null, '£18 overpaid'],
    ['P Ashworth', { date: D('2025-11-24') }, null, { f: 'SUM(E6:L6)', v: 58 }, 28, 30, null, null, null, null, null, null, 'BACS', 'yes', 'yes'],
    ['P Ashworth', { date: D('2025-12-08') }, null, { f: 'SUM(E7:L7)', v: 33.79 }, 28, null, null, null, null, 11.79, null, null, 'BACS', 'yes', null, null, 'For R Baines'],
    ['J Stranger', { date: D('2026-01-12') }, null, { f: 'SUM(E8:L8)', v: 5 }, null, null, null, null, null, null, null, 5, 'Cheque', 'yes'],
    ['Rachel Baines', { date: D('2026-06-03') }, null, { f: 'SUM(E9:L9)', v: 26 }, null, null, 26, null, null, null, null, null, 'BACS', null, null, 'y'],
  ],
  'Payments to BMFA': [['Payments to BMFA  2025 - 2026'], ['Members', '£', 'Date ordered'], ['C Someone', 51, { date: D('2025-12-08') }]],
  'Cash taken by John': [
    ["Membership receipts '23-'24", null, 'CASH ONLY'],
    ['From', 'Date given', 'Club sub.', 'Indoor flyer', 'BMFA sub.', 'BMFA card', 'CAA ID', 'Other', 'Total paid', 'Date deposited'],
    ['M Doyle', '14/2/2026', null, null, null, null, null, '3.50'],
  ],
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
