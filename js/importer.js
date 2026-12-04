/*
 * Import from the club's spreadsheets (as read by xlsx.js, or CSV rows).
 *
 * Membership workbook: one sheet per status ("IVCMAC membership", "... Not
 * Renewed", "... Left", "... Historical") with a header row containing
 * "Name" and "First name". Other sheets (Report, Annual Stats) are skipped.
 *
 * Payments workbook: sheets with a header row containing "From" and a date
 * column, one column per item (Club sub., Indoor sub., BMFA sub., ...).
 * "Payments to BMFA" (money paid out) is skipped.
 *
 * DOM-free; tested in Node.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./core.js'));
  else root.ClubImporter = factory(root.ClubCore);
})(typeof self !== 'undefined' ? self : this, function (C) {
  'use strict';

  /** Header text reduced to letters and digits: "Club joining date/year" -> "clubjoiningdateyear". */
  function key(h) {
    return String(h == null ? '' : h).split('\n')[0].toLowerCase().replace(/[^a-z0-9]/g, '');
  }

  function text(v) {
    if (v == null) return '';
    if (typeof v === 'number') return String(v);
    if (typeof v === 'boolean') return v ? 'Y' : 'N';
    return C.clean(v);
  }

  function findHeader(rows, test, maxRows) {
    for (let i = 0; i < Math.min(rows.length, maxRows || 10); i++) {
      const keys = (rows[i] || []).map(key);
      if (test(keys)) return { index: i, keys };
    }
    return null;
  }

  // ------------------------------------------------------------- membership

  const MEMBER_COLUMNS = {
    name: 'name',
    firstname: 'firstName',
    indoorflyersubs: 'indoor',
    indoorflyer: 'indoor',
    membershiptype: 'type',
    bmfarenewal: 'bmfaRenewal',
    bmfanumber: 'bmfaNumber',
    email: 'email',
    tel: 'phone',
    telephone: 'phone',
    phone: 'phone',
    ivconbmfa: 'ivcOnBmfa',
    dobofjuniors: 'dob',
    dob: 'dob',
    parentagreestonosupervision: 'parentAgreesNoSupervision',
    parentorguardian: 'parentName',
    parentmobile: 'parentMobile',
    parentemail: 'parentEmail',
    clubjoiningdateyear: 'joined',
    datejoined: 'joined',
    address: 'address',
    bmfatype: 'bmfaType',
    bmfaexpires: 'bmfaExpires',
    notes: 'notes',
  };

  function statusFromSheetName(name) {
    if (/not\s*renew/i.test(name)) return 'not-renewed';
    if (/\bleft\b|former|lapsed/i.test(name)) return 'left';
    if (/histor/i.test(name)) return 'historical';
    return 'current';
  }

  function parseIndoor(v) {
    const s = C.norm(v);
    if (s === 'y' || s === 'yes') return 'Y';
    if (s.startsWith('free')) return 'Free';
    return 'N';
  }

  function parseType(v, settings) {
    const s = C.clean(v);
    if (!s) return '';
    const t = (settings.membershipTypes || []).find((t) => C.norm(t.code) === C.norm(s) || C.norm(t.name) === C.norm(s));
    return t ? t.code : s.toUpperCase();
  }

  function parseJoined(v, settings) {
    const s = text(v);
    if (!s || /unknown/i.test(s)) return '';
    if (/^\d{4}$/.test(s)) return s;
    return C.parseDate(s, settings.dateOrder) || '';
  }

  function importMembership(sheets, settings) {
    const members = [];
    const warnings = [];
    const used = [];
    const skipped = [];
    for (const sheet of sheets) {
      const head = findHeader(sheet.rows, (k) => k.includes('name') && k.includes('firstname'));
      if (!head) { skipped.push(sheet.name); continue; }
      const status = statusFromSheetName(sheet.name);
      const cols = head.keys.map((k) => MEMBER_COLUMNS[k] || null);
      let count = 0;
      for (let r = head.index + 1; r < sheet.rows.length; r++) {
        const row = sheet.rows[r] || [];
        const raw = {};
        cols.forEach((field, i) => { if (field && raw[field] == null) raw[field] = row[i]; });
        if (!text(raw.name) && !text(raw.firstName) && !text(raw.email)) continue;
        const where = `${sheet.name} row ${r + 1}`;
        const m = Object.assign({ id: C.uid('m') }, C.splitListName(text(raw.name)));
        if (text(raw.firstName)) m.firstName = text(raw.firstName);
        m.status = status;
        m.type = parseType(raw.type, settings);
        m.indoor = parseIndoor(raw.indoor);
        const email = text(raw.email).replace(/^mailto:/i, '');
        if (email.includes('@')) m.email = email.toLowerCase();
        for (const f of ['phone', 'address', 'parentName', 'parentMobile', 'parentEmail', 'parentAgreesNoSupervision',
          'bmfaNumber', 'bmfaRenewal', 'ivcOnBmfa', 'bmfaType', 'notes']) {
          const v = text(raw[f]);
          if (v) m[f] = v;
        }
        if (m.parentEmail) m.parentEmail = m.parentEmail.replace(/^mailto:/i, '').toLowerCase();
        for (const f of ['dob', 'bmfaExpires']) {
          const v = text(raw[f]);
          if (!v) continue;
          const d = C.parseDate(v, settings.dateOrder);
          if (d) m[f] = d;
          else warnings.push(`${where}: could not read ${f === 'dob' ? 'date of birth' : 'BMFA expiry'} "${v}"`);
        }
        const joined = parseJoined(raw.joined, settings);
        if (joined) m.joined = joined;
        else if (text(raw.joined) && !/unknown/i.test(text(raw.joined))) warnings.push(`${where}: could not read joining date "${text(raw.joined)}"`);
        if (!m.surname) warnings.push(`${where}: no name, kept with email ${m.email || '(none)'}`);
        members.push(m);
        count++;
      }
      used.push({ name: sheet.name, status, count });
    }
    return { members, warnings, sheets: used, skipped };
  }

  // ---------------------------------------------------------------- payments

  const ITEM_ALIASES = {
    clubsub: 'club', clubsubs: 'club', clubsubscription: 'club', club: 'club',
    indoorsub: 'indoor', indoorsubs: 'indoor', indoorflyer: 'indoor', indoorflyersub: 'indoor', indoor: 'indoor',
    bmfasub: 'bmfa', bmfasubs: 'bmfa', bmfa: 'bmfa',
    bmfacard: 'bmfaCard',
    papermag: 'mag', magazine: 'mag',
    caaid: 'caa', caa: 'caa',
    other: 'other',
    indooradhoc: 'indoorAdHoc',
  };

  function itemForHeader(k, settings) {
    if (ITEM_ALIASES[k]) return ITEM_ALIASES[k];
    const it = C.itemList(settings).find((i) => key(i.name) === k);
    return it ? it.key : null;
  }

  /** "Receipts from members '25-'26" -> 2025. Falls back to the commonest year of the dates. */
  function detectPaymentsYear(sheets, settings) {
    for (const s of sheets) {
      for (const row of s.rows.slice(0, 3)) {
        for (const v of row || []) {
          const m = String(v == null ? '' : v).match(/(?:^|\D)'?(\d{2}|\d{4})\s*[-–\/]\s*'?(\d{2}|\d{4})(?:\D|$)/);
          if (m) {
            const a = +m[1] % 100, b = +m[2] % 100;
            if ((a + 1) % 100 === b) return 2000 + a;
          }
        }
        break; // only look at the title of each sheet's first row
      }
    }
    return null;
  }

  function yes(v) {
    return /^(y|yes|true|1|✓)$/i.test(text(v));
  }

  /**
   * opts.year: membership year the payments are for (required).
   * Returns payments plus what could not be imported, and per-item totals so
   * they can be checked against the spreadsheet's own totals.
   */
  function importPayments(sheets, members, settings, opts) {
    const year = opts.year;
    const index = C.memberIndex(members);
    const payments = [];
    const warnings = [];
    const skippedRows = [];
    const used = [];
    const skippedSheets = [];
    const totals = {};
    for (const sheet of sheets) {
      const head = findHeader(sheet.rows, (k) => k.includes('from') && k.some((x) => x.startsWith('date')));
      if (!head) { skippedSheets.push(sheet.name); continue; }
      const k = head.keys;
      const col = (test) => k.findIndex(test);
      const cFrom = col((x) => x === 'from');
      const cDate = col((x) => x.startsWith('date'));
      const cMethod = col((x) => x === 'paymentmethod' || x === 'method');
      const cConfirmed = col((x) => x === 'paymentconfirmed');
      const cRecords = col((x) => x === 'membershiprecordsupdated');
      const cBmfaItems = col((x) => x === 'bmfaitemsbought');
      const cNotes = col((x) => x.startsWith('notes'));
      const itemCols = [];
      k.forEach((x, i) => { const it = itemForHeader(x, settings); if (it) itemCols.push([i, it]); });
      const defaultMethod = /cash/i.test(sheet.name) ? 'Cash' : '';
      let count = 0;
      for (let r = head.index + 1; r < sheet.rows.length; r++) {
        const row = sheet.rows[r] || [];
        const from = text(row[cFrom]);
        if (/^(column\s+)?totals?$/i.test(from)) continue;
        const lines = {};
        for (const [i, it] of itemCols) {
          const v = row[i];
          const amount = typeof v === 'number' ? Math.round(v * 100) : C.parseMoney(v);
          if (amount) lines[it] = (lines[it] || 0) + amount;
        }
        const notes = cNotes >= 0 ? text(row[cNotes]) : '';
        const where = `${sheet.name} row ${r + 1}`;
        if (!Object.keys(lines).length) {
          if (from || notes) skippedRows.push({ where, from, notes, reason: 'no amounts' });
          continue;
        }
        const p = { id: C.uid('p'), membershipYear: year, payer: from, lines };
        const date = C.parseDate(text(row[cDate]), settings.dateOrder);
        if (date) p.date = date;
        else warnings.push(`${where}: no payment date for ${from || 'unknown payer'}`);
        // "For R Baines" in the notes means someone paid on another member's behalf.
        const forWhom = notes.match(/^for\s+(.+?)\s*$/i);
        const member = (forWhom && C.matchMember(forWhom[1], index)) || C.matchMember(from, index);
        if (member) p.memberId = member.id;
        const method = cMethod >= 0 ? text(row[cMethod]) : '';
        if (method || defaultMethod) p.method = method || defaultMethod;
        if (cConfirmed >= 0 && yes(row[cConfirmed])) p.confirmed = true;
        if (cRecords >= 0 && yes(row[cRecords])) p.recordsUpdated = true;
        if (cBmfaItems >= 0 && yes(row[cBmfaItems])) p.bmfaItemsBought = true;
        if (notes) p.notes = notes;
        for (const it in lines) totals[it] = (totals[it] || 0) + lines[it];
        payments.push(p);
        count++;
      }
      used.push({ name: sheet.name, count });
    }
    const unlinked = payments.filter((p) => !p.memberId);
    return { payments, warnings, skippedRows, sheets: used, skippedSheets, totals, unlinked };
  }

  /** Spreadsheet rows from a CSV file, in the same shape xlsx.js returns. */
  function sheetsFromCSV(name, textContent) {
    return [{ name, rows: C.parseCSV(textContent) }];
  }

  return { importMembership, importPayments, detectPaymentsYear, statusFromSheetName, sheetsFromCSV };
});
