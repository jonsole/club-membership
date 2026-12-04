/*
 * Minimal .xlsx reader: just enough to pull cell values out of a workbook.
 *
 * An .xlsx file is a zip of XML files. This reads the zip directory, inflates
 * entries with the built-in DecompressionStream (browsers, Node 18+), and
 * picks cells out of the sheet XML. Cells formatted as dates come back as
 * 'YYYY-MM-DD' strings; formulas come back as their last calculated value.
 *
 * readXlsx(arrayBuffer) -> Promise<[{ name, rows: [[value, ...], ...] }]>
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ClubXlsx = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------------------------------------------------------------- zip

  function readZip(buf) {
    const bytes = new Uint8Array(buf);
    const view = new DataView(buf);
    let eocd = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
      if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('This is not an .xlsx file (no zip directory found).');
    const count = view.getUint16(eocd + 10, true);
    let p = view.getUint32(eocd + 16, true);
    const entries = new Map();
    for (let n = 0; n < count; n++) {
      if (view.getUint32(p, true) !== 0x02014b50) throw new Error('Damaged .xlsx file (bad zip directory).');
      const method = view.getUint16(p + 10, true);
      const size = view.getUint32(p + 20, true);
      const nameLen = view.getUint16(p + 28, true);
      const extraLen = view.getUint16(p + 30, true);
      const commentLen = view.getUint16(p + 32, true);
      const local = view.getUint32(p + 42, true);
      const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLen));
      const dataStart = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      entries.set(name, { method, data: bytes.subarray(dataStart, dataStart + size) });
      p += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  }

  async function inflate(entry) {
    if (entry.method === 0) return entry.data;
    if (entry.method !== 8) throw new Error('Unsupported zip compression in .xlsx file.');
    const stream = new Blob([entry.data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function readText(entries, name) {
    const e = entries.get(name);
    return e ? new TextDecoder().decode(await inflate(e)) : null;
  }

  // ---------------------------------------------------------------- xml

  function decode(s) {
    return s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (m, e) => {
      switch (e.toLowerCase()) {
        case 'lt': return '<';
        case 'gt': return '>';
        case 'amp': return '&';
        case 'quot': return '"';
        case 'apos': return "'";
      }
      return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    });
  }

  function attrs(s) {
    const out = {};
    s.replace(/([\w:]+)\s*=\s*"([^"]*)"/g, (m, k, v) => { out[k] = decode(v); });
    return out;
  }

  /** Concatenated text of all <t> elements, ignoring phonetic hints. */
  function textOf(xml) {
    let t = '';
    xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').replace(/<t\b[^>]*>([\s\S]*?)<\/t>/g, (m, v) => { t += decode(v); });
    return t;
  }

  // ---------------------------------------------------------------- dates

  const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 22, 27, 30, 36, 45, 46, 47, 50, 57]);

  function isDateFormat(code) {
    const c = code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '').toLowerCase();
    return /[dy]/.test(c) || /(^|[^h:])m{1,4}([^:s]|$)/.test(c) && /[dy]/.test(c);
  }

  function serialToISO(n) {
    const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(n + 1e-9) * 86400000);
    return d.toISOString().slice(0, 10);
  }

  function colIndex(ref) {
    let n = 0;
    for (const ch of ref) {
      const c = ch.charCodeAt(0);
      if (c < 65 || c > 90) break;
      n = n * 26 + (c - 64);
    }
    return n - 1;
  }

  // ---------------------------------------------------------------- workbook

  async function readXlsx(buf) {
    const entries = readZip(buf instanceof ArrayBuffer ? buf : buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    const workbook = await readText(entries, 'xl/workbook.xml');
    if (!workbook) throw new Error('This is not an .xlsx workbook.');

    const shared = [];
    const sst = await readText(entries, 'xl/sharedStrings.xml');
    if (sst) sst.replace(/<si\b[^>]*>([\s\S]*?)<\/si>|<si\b[^>]*\/>/g, (m, inner) => { shared.push(inner ? textOf(inner) : ''); });

    const dateStyles = new Set();
    const styles = await readText(entries, 'xl/styles.xml');
    if (styles) {
      const custom = {};
      styles.replace(/<numFmt\b([^>]*)\/?>/g, (m, a) => { const x = attrs(a); custom[x.numFmtId] = x.formatCode || ''; });
      const xfs = (styles.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/) || [])[1] || '';
      let i = 0;
      xfs.replace(/<xf\b([^>]*?)(\/>|>)/g, (m, a) => {
        const id = +attrs(a).numFmtId || 0;
        if (BUILTIN_DATE_FORMATS.has(id) || (custom[id] != null && isDateFormat(custom[id]))) dateStyles.add(i);
        i++;
      });
    }

    const rels = {};
    const relXml = (await readText(entries, 'xl/_rels/workbook.xml.rels')) || '';
    relXml.replace(/<Relationship\b([^>]*)\/?>/g, (m, a) => { const x = attrs(a); rels[x.Id] = x.Target; });

    const sheets = [];
    const sheetTags = workbook.match(/<sheet\b[^>]*\/?>/g) || [];
    for (const tag of sheetTags) {
      const a = attrs(tag);
      let target = rels[a['r:id']] || '';
      target = target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, '');
      const xml = await readText(entries, target);
      if (!xml) continue;
      sheets.push({ name: a.name, rows: parseSheet(xml, shared, dateStyles) });
    }
    return sheets;
  }

  function parseSheet(xml, shared, dateStyles) {
    const rows = [];
    const data = (xml.match(/<sheetData\b[^>]*>([\s\S]*?)<\/sheetData>/) || [])[1] || '';
    let rowNo = 0;
    data.replace(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g, (m, ra, inner) => {
      const r = attrs(ra).r;
      rowNo = r ? +r : rowNo + 1;
      if (!inner) return;
      const row = [];
      let col = -1;
      inner.replace(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g, (cm, ca, body) => {
        const a = attrs(ca);
        col = a.r ? colIndex(a.r) : col + 1;
        if (!body) return;
        const v = (body.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
        let value = null;
        switch (a.t) {
          case 's': value = v != null ? shared[+v] : null; break;
          case 'str': value = v != null ? decode(v) : null; break;
          case 'inlineStr': value = textOf(body); break;
          case 'b': value = v === '1'; break;
          case 'e': value = null; break;
          default:
            if (v != null && v !== '') {
              const n = Number(v);
              value = dateStyles.has(+a.s || 0) && n > 0 && n < 2958466 ? serialToISO(n) : n;
            }
        }
        if (value !== null && value !== '') row[col] = value;
      });
      if (row.length) {
        for (let i = 0; i < row.length; i++) if (row[i] === undefined) row[i] = null;
        rows[rowNo - 1] = row;
      }
    });
    for (let i = 0; i < rows.length; i++) if (!rows[i]) rows[i] = [];
    return rows;
  }

  return { readXlsx };
});
