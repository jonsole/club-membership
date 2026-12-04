'use strict';
// Made-up .xlsx workbooks built in memory, shared by the unit and end-to-end tests.
const zlib = require('node:zlib');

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

module.exports = { zip, workbook, D, HEADER, PAY_HEADER, membershipBook, paymentsBook };
