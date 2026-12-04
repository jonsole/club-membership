/*
 * Club membership: data model and calculations.
 *
 * DOM-free so it runs both in the browser (as window.ClubCore) and in Node
 * for the unit tests (require('./js/core.js')).
 *
 * Conventions:
 *   - Money is an integer number of minor units (pence, cents).
 *   - Dates are ISO strings 'YYYY-MM-DD'.
 *   - A membership year is identified by the calendar year it starts in.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ClubCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const FORMAT = 'club-membership';
  // Version 2: membership years are named by the year they end in (2027), not
  // the year they start in (2026). normaliseData converts version 1 files.
  const VERSION = 2;

  /*
   * Defaults follow the club's spreadsheets: a December-November membership
   * year, a club sub by membership type, an optional indoor-flyer sub, and
   * BMFA/CAA items the club collects and passes on.
   */
  const DEFAULT_SETTINGS = {
    clubName: 'IVCMAC',
    currency: 'GBP',
    locale: 'en-GB',
    yearStartMonth: 12, // December
    dateOrder: 'DMY',
    membershipTypes: [
      { code: 'S', name: 'Senior' },
      { code: 'J', name: 'Junior' },
      { code: 'H', name: 'Honorary' },
    ],
    // Payment items, in spreadsheet column order. `club` and `indoor` are the
    // subscriptions the dues status is worked out from. `passThrough` items are
    // collected for the BMFA and paid on, so they are not club income.
    items: [
      { key: 'club', name: 'Club sub' },
      { key: 'indoor', name: 'Indoor sub' },
      { key: 'bmfa', name: 'BMFA sub', passThrough: true },
      { key: 'bmfaCard', name: 'BMFA card', passThrough: true },
      { key: 'mag', name: 'Paper mag', passThrough: true },
      { key: 'caa', name: 'CAA ID', passThrough: true },
      { key: 'other', name: 'Other' },
      { key: 'indoorAdHoc', name: 'Indoor ad hoc' },
    ],
    // The fee schedule used for a year is the latest one whose fromYear is not
    // after it. Amounts in pence.
    feeSchedules: [
      {
        fromYear: 2026,
        club: { S: 2800, J: 0, H: 0 },
        // New members pay a twelfth of the club sub for each remaining complete month.
        clubProRata: true,
        indoor: 3000,
        // Indoor sub for someone starting in each month, January first.
        // null means the full fee.
        indoorByMonth: [3000, 2600, 2100, 1700, 1500, 1500, 1500, 1500, 1500, 1200, 800, null],
      },
      {
        fromYear: 2027,
        club: { S: 2800, J: 0, H: 0 },
        clubProRata: true,
        indoor: 2200,
        // The same per-session reduction as the "Indoor flyer" sheet, from £22.
        indoorByMonth: [2200, 1900, 1600, 1300, 1100, 1100, 1100, 1100, 1100, 900, 600, null],
      },
    ],
    paymentMethods: ['BACS', 'Cheque', 'Cash'],
  };

  const MEMBER_STATUSES = [
    { key: 'current', name: 'Current' },
    { key: 'not-renewed', name: 'Not renewed' },
    { key: 'left', name: 'Left' },
    { key: 'historical', name: 'Historical' },
  ];

  const INDOOR_OPTIONS = ['N', 'Y', 'Free'];

  // ---------------------------------------------------------------- utilities

  function uid(prefix) {
    return prefix + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function norm(s) {
    return String(s == null ? '' : s).trim().toLowerCase().replace(/[\s_.\-]+/g, ' ').trim();
  }

  function clean(s) {
    return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  }

  function fullName(m) {
    return [m.firstName || m.initials, m.surname].filter(Boolean).join(' ');
  }

  /** "Ashworth P" style, as in the membership list's Name column. */
  function listName(m) {
    return [m.surname, m.initials].filter(Boolean).join(' ');
  }

  function sortName(m) {
    return (norm(m.surname) + ' ' + norm(m.firstName || m.initials)).trim();
  }

  function compareMembers(a, b) {
    return sortName(a).localeCompare(sortName(b));
  }

  /** Split the list's "Cooper G E" into surname "Cooper" and initials "G E". */
  function splitListName(s) {
    const parts = clean(s).split(' ').filter(Boolean);
    let i = parts.length;
    while (i > 1 && /^[A-Z]{1,2}\.?$/.test(parts[i - 1])) i--;
    return { surname: parts.slice(0, i).join(' '), initials: parts.slice(i).map((p) => p.replace('.', '')).join(' ') };
  }

  // ------------------------------------------------------------------- money

  /** Parse '£1,234.50', '12', '(5.00)', '-5' into minor units. Returns null if not a number. */
  function parseMoney(input) {
    if (typeof input === 'number') return Number.isFinite(input) ? Math.round(input * 100) : null;
    let s = String(input == null ? '' : input).trim();
    if (!s) return null;
    let negative = false;
    if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1); }
    s = s.replace(/[£$€\s,]|GBP|USD|EUR/gi, '');
    if (s.startsWith('-')) { negative = !negative; s = s.slice(1); }
    if (s.endsWith('-')) { negative = !negative; s = s.slice(0, -1); }
    if (!/^\d+(\.\d+)?$|^\.\d+$/.test(s)) return null;
    const v = Math.round(parseFloat(s) * 100);
    return negative ? -v : v;
  }

  function formatMoney(minor, settings) {
    const st = settings || DEFAULT_SETTINGS;
    const v = (minor || 0) / 100;
    try {
      return new Intl.NumberFormat(st.locale || 'en-GB', { style: 'currency', currency: st.currency || 'GBP' }).format(v);
    } catch (e) {
      return v.toFixed(2);
    }
  }

  /** Minor units to a plain '12.50' string for form inputs and CSV export. */
  function moneyToPlain(minor) {
    const neg = minor < 0;
    const a = Math.abs(minor || 0);
    return (neg ? '-' : '') + Math.floor(a / 100) + '.' + String(a % 100).padStart(2, '0');
  }

  // ------------------------------------------------------------------- dates

  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

  function pad(n) { return String(n).padStart(2, '0'); }

  function isoDate(y, m, d) {
    if (!(y >= 1000 && y <= 9999 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCMonth() !== m - 1) return null; // e.g. 31 Feb
    return y + '-' + pad(m) + '-' + pad(d);
  }

  function expandYear(y) {
    if (y >= 100) return y;
    return y < 70 ? 2000 + y : 1900 + y;
  }

  /**
   * Parse a date as typed or exported from a spreadsheet. Accepts ISO
   * (2025-03-14), day/month/year or month/day/year depending on `order`,
   * '14 Mar 2025', 'March 14, 2025' and Excel serial numbers.
   */
  function parseDate(input, order) {
    order = order || 'DMY';
    if (input == null) return null;
    if (input instanceof Date) return isNaN(input) ? null : isoDate(input.getFullYear(), input.getMonth() + 1, input.getDate());
    let s = String(input).trim();
    if (!s) return null;
    s = s.replace(/\s+\d{1,2}:\d{2}(:\d{2})?(\s*[ap]m)?$/i, ''); // drop a trailing time
    let m;
    if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(T.*)?$/))) return isoDate(+m[1], +m[2], +m[3]);
    if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/))) {
      const a = +m[1], b = +m[2], y = expandYear(+m[3]);
      if (order === 'MDY') return isoDate(y, a, b) || isoDate(y, b, a);
      return isoDate(y, b, a) || isoDate(y, a, b);
    }
    if ((m = s.match(/^(\d{1,2})(?:st|nd|rd|th)?[\s-]+([a-z]+)\.?,?[\s-]+(\d{2}|\d{4})$/i))) {
      const mo = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase());
      if (mo >= 0) return isoDate(expandYear(+m[3]), mo + 1, +m[1]);
    }
    if ((m = s.match(/^([a-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/i))) {
      const mo = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase());
      if (mo >= 0) return isoDate(+m[3], mo + 1, +m[2]);
    }
    if (/^\d{5}(\.\d+)?$/.test(s)) {
      // Excel serial date (days since 1899-12-30)
      const n = Math.floor(parseFloat(s));
      if (n > 20000 && n < 80000) {
        const dt = new Date(Date.UTC(1899, 11, 30) + n * 86400000);
        return isoDate(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
      }
    }
    return null;
  }

  function todayISO(now) {
    const d = now || new Date();
    return isoDate(d.getFullYear(), d.getMonth() + 1, d.getDate());
  }

  function formatDate(iso, settings) {
    if (!iso) return '';
    const [y, m, d] = iso.split('-').map(Number);
    const locale = (settings && settings.locale) || 'en-GB';
    try {
      return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
        .format(new Date(Date.UTC(y, m - 1, d)));
    } catch (e) {
      return iso;
    }
  }

  // -------------------------------------------------------- membership years

  function startMonth(settings) {
    const m = +((settings && settings.yearStartMonth) || 1);
    return m >= 1 && m <= 12 ? m : 1;
  }

  /*
   * A membership year is named after the calendar year it mostly falls in:
   * with a December start, 1 Dec 2026 - 30 Nov 2027 is "2027".
   */
  function membershipYearOf(iso, settings) {
    const [y, m] = iso.split('-').map(Number);
    const sm = startMonth(settings);
    return sm > 1 && m >= sm ? y + 1 : y;
  }

  /** { from, to } ISO dates; `to` is exclusive. */
  function yearRange(year, settings) {
    const sm = startMonth(settings);
    const first = sm > 1 ? year - 1 : year;
    return { from: first + '-' + pad(sm) + '-01', to: (first + 1) + '-' + pad(sm) + '-01' };
  }

  function yearLabel(year) {
    return String(year);
  }

  /** Parse '2027', or a span such as '2026/27', '26-27' or "'26-'27", into the year's name (2027). */
  function parseMembershipYear(input) {
    const s = String(input == null ? '' : input).trim().replace(/'/g, '');
    let m;
    if ((m = s.match(/^(\d{4})$/))) return +m[1];
    if ((m = s.match(/^(\d{2}|\d{4})\s*[-/–]\s*(\d{2}|\d{4})$/))) {
      const a = expandYear(+m[1]);
      const b = +m[2] < 100 ? Math.floor(a / 100) * 100 + +m[2] : +m[2];
      return b === a + 1 ? b : null;
    }
    return null;
  }

  function currentMembershipYear(settings, now) {
    return membershipYearOf(todayISO(now), settings);
  }

  // -------------------------------------------------------------------- dues

  function itemList(settings) {
    return settings.items || DEFAULT_SETTINGS.items;
  }

  function typeName(code, settings) {
    const t = (settings.membershipTypes || []).find((t) => t.code === code);
    return t ? t.name : code || '';
  }

  function statusName(key) {
    const s = MEMBER_STATUSES.find((s) => s.key === key);
    return s ? s.name : key || '';
  }

  /** The fee schedule in force for a membership year. */
  function feeSchedule(year, settings) {
    const list = (settings.feeSchedules || []).slice().sort((a, b) => a.fromYear - b.fromYear);
    let found = list[0] || DEFAULT_SETTINGS.feeSchedules[0];
    for (const s of list) if (s.fromYear <= year) found = s;
    return found;
  }

  function isFullDate(s) {
    return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
  }

  /** The year someone joined, from a full date or a bare year such as '2023'. */
  function joinedYearText(joined) {
    if (!joined) return '';
    return String(joined).slice(0, 4);
  }

  /** Months left in the membership year, counting the joining month. December joiner = 12. */
  function monthsRemaining(joinMonth, settings) {
    return ((startMonth(settings) - joinMonth + 12) % 12) || 12;
  }

  /** Is the member new this membership year (joined on a date within it)? */
  function joinedInYear(member, year, settings) {
    return isFullDate(member.joined) && membershipYearOf(member.joined, settings) === year;
  }

  const JUNIOR = 'J';
  const SENIOR = 'S';
  const SENIOR_AGE = 18;

  /**
   * The first membership year in which a junior counts as a senior: the one
   * whose 1 January is on or after their 18th birthday. (A year is named by the
   * year it ends in, and always contains 1 January of that year.) Null for
   * anyone who is not a junior or has no full date of birth.
   */
  function seniorFromYear(member, settings) {
    if (member.type !== JUNIOR || !isFullDate(member.dob)) return null;
    const born = +member.dob.slice(0, 4);
    return member.dob.slice(5) === '01-01' ? born + SENIOR_AGE : born + SENIOR_AGE + 1;
  }

  /**
   * The member as they stand for one membership year: a junior who is 18 by
   * that year's 1 January is a senior, and an indoor setting of Free (a junior
   * perk) becomes Y, so they pay the senior club sub and the indoor sub. The
   * stored record is not changed, so earlier years still show them as a junior.
   */
  function forYear(member, year, settings) {
    const from = seniorFromYear(member, settings);
    if (from == null || year < from) return member;
    return Object.assign({}, member, { type: SENIOR, indoor: member.indoor === 'Free' ? 'Y' : member.indoor });
  }

  /** What a member owes for a year before payments: { club, indoor } in pence. */
  function duesDue(stored, year, settings) {
    const member = forYear(stored, year, settings);
    const sched = feeSchedule(year, settings);
    const isNew = joinedInYear(member, year, settings);
    const joinMonth = isNew ? +member.joined.slice(5, 7) : 0;
    let club = (sched.club || {})[member.type];
    club = club == null ? 0 : club;
    if (isNew && sched.clubProRata && club > 0) {
      club = Math.round((club * monthsRemaining(joinMonth, settings)) / 12 / 100) * 100;
    }
    let indoor = 0;
    if (member.indoor === 'Y') {
      indoor = sched.indoor || 0;
      const byMonth = sched.indoorByMonth || [];
      // Joining in the renewal month means signing up for the whole coming season.
      if (isNew && joinMonth !== startMonth(settings) && byMonth[joinMonth - 1] != null) indoor = byMonth[joinMonth - 1];
    }
    return { club, indoor };
  }

  /** The membership year a payment counts towards. */
  function paymentYear(p, settings) {
    if (p.membershipYear != null && p.membershipYear !== '') return +p.membershipYear;
    return p.date ? membershipYearOf(p.date, settings) : null;
  }

  function paymentTotal(p) {
    let t = 0;
    for (const k in p.lines || {}) t += p.lines[k] || 0;
    return t;
  }

  function paymentsForYear(payments, year, settings) {
    return payments.filter((p) => paymentYear(p, settings) === year);
  }

  /**
   * Dues position of one member for one membership year.
   * status: 'paid' | 'part' | 'unpaid' | 'nofee' | 'inactive'
   */
  function duesFor(member, payments, year, settings) {
    const due = duesDue(member, year, settings);
    const paid = { club: 0, indoor: 0 };
    for (const p of payments) {
      if (p.memberId !== member.id || paymentYear(p, settings) !== year) continue;
      paid.club += (p.lines && p.lines.club) || 0;
      paid.indoor += (p.lines && p.lines.indoor) || 0;
    }
    const totalDue = due.club + due.indoor;
    const totalPaid = paid.club + paid.indoor;
    const outstanding = Math.max(0, due.club - paid.club) + Math.max(0, due.indoor - paid.indoor);
    let status;
    if ((member.status || 'current') !== 'current') status = 'inactive';
    else if (totalDue <= 0) status = 'nofee';
    else if (outstanding === 0) status = 'paid';
    else if (totalPaid > 0) status = 'part';
    else status = 'unpaid';
    return {
      club: { due: due.club, paid: paid.club },
      indoor: { due: due.indoor, paid: paid.indoor },
      due: totalDue,
      paid: totalPaid,
      outstanding: status === 'inactive' ? 0 : outstanding,
      status,
    };
  }

  /** Last day of a membership year, ISO. */
  function yearEnd(year, settings) {
    const to = yearRange(year, settings).to;
    const d = new Date(Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, 0));
    return isoDate(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  }

  /** Everything the Reports view shows for one membership year. */
  function yearReport(data, year) {
    const { members, payments, settings } = data;
    const items = itemList(settings);
    const current = members.filter((m) => (m.status || 'current') === 'current');
    const rows = current.map((m) => ({ member: m, dues: duesFor(m, payments, year, settings) }));
    const count = (s) => rows.filter((r) => r.dues.status === s).length;

    // Like the spreadsheet's Report sheet: retained and new members by type.
    const byType = (settings.membershipTypes || []).map((t) => {
      const ms = current.filter((m) => forYear(m, year, settings).type === t.code);
      const isNew = ms.filter((m) => joinedInYear(m, year, settings)).length;
      return { code: t.code, name: t.name, total: ms.length, retained: ms.length - isNew, new: isNew };
    });
    const untyped = current.filter((m) => !(settings.membershipTypes || []).some((t) => t.code === forYear(m, year, settings).type));
    if (untyped.length) byType.push({ code: '', name: '(no type)', total: untyped.length, retained: untyped.length, new: 0 });

    const inYear = paymentsForYear(payments, year, settings);
    const itemTotals = {};
    for (const it of items) itemTotals[it.key] = 0;
    const byMonth = {};
    const byMethod = {};
    let clubIncome = 0, passThrough = 0;
    const passKeys = new Set(items.filter((i) => i.passThrough).map((i) => i.key));
    for (const p of inYear) {
      let pClub = 0, pPass = 0;
      for (const k in p.lines || {}) {
        const v = p.lines[k] || 0;
        itemTotals[k] = (itemTotals[k] || 0) + v;
        if (passKeys.has(k)) pPass += v; else pClub += v;
      }
      clubIncome += pClub; passThrough += pPass;
      const mo = p.date ? p.date.slice(0, 7) : 'undated';
      byMonth[mo] = byMonth[mo] || { club: 0, passThrough: 0, count: 0 };
      byMonth[mo].club += pClub; byMonth[mo].passThrough += pPass; byMonth[mo].count++;
      const meth = p.method || '(none)';
      byMethod[meth] = (byMethod[meth] || 0) + pClub + pPass;
    }

    const end = yearEnd(year, settings);
    const bmfaIssues = current
      .filter((m) => !m.bmfaExpires || m.bmfaExpires < end)
      .sort((a, b) => (a.bmfaExpires || '').localeCompare(b.bmfaExpires || '') || compareMembers(a, b));

    return {
      year,
      currentCount: current.length,
      paidCount: count('paid') + count('nofee'),
      partCount: count('part'),
      unpaidCount: count('unpaid'),
      expected: rows.reduce((t, r) => t + r.dues.due, 0),
      duesReceived: rows.reduce((t, r) => t + r.dues.paid, 0),
      outstanding: rows.reduce((t, r) => t + r.dues.outstanding, 0),
      byType,
      itemTotals,
      clubIncome,
      passThrough,
      totalReceived: clubIncome + passThrough,
      paymentCount: inYear.length,
      byMonth,
      byMethod,
      owing: rows.filter((r) => r.dues.status === 'unpaid' || r.dues.status === 'part')
        .sort((a, b) => compareMembers(a.member, b.member)),
      unlinked: inYear.filter((p) => !p.memberId || !members.some((m) => m.id === p.memberId)),
      notRenewed: members.filter((m) => m.status === 'not-renewed').sort(compareMembers),
      bmfaIssues,
      yearEnd: end,
    };
  }

  /** Membership years that have any payments, plus the current one, newest first. */
  function knownYears(data, now) {
    const set = new Set([currentMembershipYear(data.settings, now)]);
    for (const p of data.payments) {
      const y = paymentYear(p, data.settings);
      if (y) set.add(y);
    }
    return [...set].sort((a, b) => b - a);
  }

  // --------------------------------------------------------------------- CSV

  function detectDelimiter(text) {
    const firstLine = text.split(/\r?\n/, 1)[0] || '';
    const counts = [',', ';', '\t'].map((d) => [d, firstLine.split(d).length]);
    counts.sort((a, b) => b[1] - a[1]);
    return counts[0][1] > 1 ? counts[0][0] : ',';
  }

  /** RFC 4180 CSV parser. Returns an array of rows (arrays of strings); blank rows dropped. */
  function parseCSV(text, delimiter) {
    text = String(text).replace(/^﻿/, '');
    const d = delimiter || detectDelimiter(text);
    const rows = [];
    let row = [], field = '', quoted = false, i = 0;
    while (i < text.length) {
      const c = text[i];
      if (quoted) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
          quoted = false; i++; continue;
        }
        field += c; i++; continue;
      }
      if (c === '"' && field === '') { quoted = true; i++; continue; }
      if (c === d) { row.push(field); field = ''; i++; continue; }
      if (c === '\r' || c === '\n') {
        row.push(field); rows.push(row); row = []; field = '';
        if (c === '\r' && text[i + 1] === '\n') i++;
        i++; continue;
      }
      field += c; i++;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows.filter((r) => r.some((f) => f.trim() !== ''));
  }

  function csvField(v) {
    let s = v == null ? '' : String(v);
    if (/^[=+@]/.test(s)) s = "'" + s; // stop Excel treating text as a formula
    return /[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  /** Rows to CSV text with a BOM so Excel opens UTF-8 (e.g. £) correctly. */
  function toCSV(rows) {
    return '﻿' + rows.map((r) => r.map(csvField).join(',')).join('\r\n') + '\r\n';
  }

  // --------------------------------------------------------- member matching

  /** Index members by the ways a payment's "From" cell names them. */
  function memberIndex(members) {
    const idx = new Map();
    const add = (k, m) => {
      k = norm(k);
      if (!k) return;
      if (idx.has(k) && idx.get(k) !== m) idx.set(k, null); // ambiguous
      else idx.set(k, m);
    };
    for (const m of members) {
      const first = m.firstName || '';
      const firstInitial = (first || m.initials || '').charAt(0);
      add(m.bmfaNumber, m);
      add(m.email, m);
      add(first + ' ' + m.surname, m);
      add(m.surname + ' ' + first, m);
      add(firstInitial + ' ' + m.surname, m);
      add(m.surname + ' ' + firstInitial, m);
      if (m.initials) {
        add(m.initials + ' ' + m.surname, m);
        add(m.surname + ' ' + m.initials, m);
      }
    }
    return idx;
  }

  function matchMember(value, index) {
    let k = norm(String(value || '').replace(/,/g, ' '));
    k = k.replace(/\b(mr|mrs|ms|miss|dr|capt)\b/g, '').replace(/\s+/g, ' ').trim();
    if (!k) return null;
    return index.get(k) || null;
  }

  /**
   * Sort rows by a column. valueOf(row) gives a number or string; numbers sort
   * numerically, strings alphabetically with digits in order ("2" before
   * "10"), and blank values always go last whichever way you sort. Ties keep
   * the order given by tie(a, b), if any. Returns a new array.
   */
  function sortRows(rows, valueOf, dir, tie) {
    const blank = (v) => v == null || v === '';
    return rows.slice().sort((a, b) => {
      const va = valueOf(a), vb = valueOf(b);
      if (blank(va) || blank(vb)) {
        if (blank(va) && blank(vb)) return tie ? tie(a, b) : 0;
        return blank(va) ? 1 : -1;
      }
      const c = typeof va === 'number' && typeof vb === 'number'
        ? va - vb
        : String(va).localeCompare(String(vb), undefined, { numeric: true, sensitivity: 'base' });
      return c ? c * (dir < 0 ? -1 : 1) : (tie ? tie(a, b) : 0);
    });
  }

  /**
   * Where a member stands with the BMFA, from their recorded expiry date:
   * 'none' (no expiry recorded), 'expired' (before today), 'lapsing' (expires
   * before the end of the membership year) or 'ok'.
   */
  function bmfaState(m, today, yearEndISO) {
    if (!m.bmfaExpires) return 'none';
    if (m.bmfaExpires < today) return 'expired';
    if (yearEndISO && m.bmfaExpires < yearEndISO) return 'lapsing';
    return 'ok';
  }

  /**
   * Merge an imported member list into the existing one without losing anything.
   * Incoming members are matched to existing ones by BMFA number, then by name;
   * a match keeps its id and takes every non-empty value from the import.
   * Members not in the import are left alone. Ambiguous names are added as new
   * members and reported, so nothing is silently overwritten.
   * Returns { members, added, updated, changes, notInImport, ambiguous }, where
   * changes lists { member, field, from, to } and nothing is mutated.
   */
  function mergeMembers(existing, incoming) {
    const merged = existing.map((m) => Object.assign({}, m));
    const byBmfa = new Map();
    for (const m of merged) if (m.bmfaNumber) byBmfa.set(norm(m.bmfaNumber), byBmfa.has(norm(m.bmfaNumber)) ? null : m);
    const index = memberIndex(merged);
    const claimed = new Set();
    const added = [], updated = [], changes = [], ambiguous = [];
    for (const inc of incoming) {
      let target = inc.bmfaNumber ? byBmfa.get(norm(inc.bmfaNumber)) : null;
      if (!target && inc.surname) {
        const name = `${inc.firstName || inc.initials || ''} ${inc.surname}`;
        target = matchMember(name, index);
        if (!target && index.has(norm(name.replace(/,/g, ' ')))) { // present but null: ambiguous
          ambiguous.push(listName(inc));
        }
      }
      if (target && claimed.has(target.id)) target = null;
      if (!target) {
        const m = Object.assign({}, inc);
        merged.push(m);
        added.push(m);
        continue;
      }
      claimed.add(target.id);
      let touched = false;
      for (const f of Object.keys(inc)) {
        if (f === 'id' || inc[f] == null || inc[f] === '') continue;
        if (target[f] !== inc[f]) {
          changes.push({ member: listName(target), field: f, from: target[f], to: inc[f] });
          target[f] = inc[f];
          touched = true;
        }
      }
      if (touched) updated.push(target);
    }
    const notInImport = merged.filter((m) => !claimed.has(m.id) && !added.includes(m));
    return { members: merged, added, updated, changes, notInImport, ambiguous };
  }

  // ------------------------------------------------------------ data files

  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  function emptyData() {
    return { settings: clone(DEFAULT_SETTINGS), members: [], payments: [] };
  }

  /** Validate and fill in defaults for data read from the three JSON files. */
  function fileVersion(v) {
    return v && !Array.isArray(v) && v.version ? +v.version : 1;
  }

  /** Validate and fill in defaults for data read from the three JSON files. */
  function normaliseData(raw) {
    const data = emptyData();
    // Version 1 files named a December-November year by its starting year.
    const shift = (v) => (raw[v] && fileVersion(raw[v]) < 2 && startMonth(raw.settings || DEFAULT_SETTINGS) > 1 ? 1 : 0);
    if (raw.settings) {
      data.settings = Object.assign(clone(DEFAULT_SETTINGS), raw.settings);
      delete data.settings.format; delete data.settings.version;
      const d = shift('settings');
      if (d) data.settings.feeSchedules = data.settings.feeSchedules.map((f) => Object.assign({}, f, { fromYear: f.fromYear + d }));
    }
    const list = (v, key) => {
      if (!v) return [];
      if (Array.isArray(v)) return v;
      if (Array.isArray(v[key])) return v[key];
      throw new Error(`${key}.json does not contain a "${key}" list`);
    };
    data.members = list(raw.members, 'members').map((m) => Object.assign({ status: 'current' }, m, { id: m.id || uid('m') }));
    const pd = shift('payments');
    data.payments = list(raw.payments, 'payments').map((p) => {
      const lines = {};
      for (const k in p.lines || {}) if (p.lines[k]) lines[k] = Math.round(+p.lines[k] || 0);
      const out = Object.assign({}, p, { id: p.id || uid('p'), lines });
      if (pd && out.membershipYear != null && out.membershipYear !== '') out.membershipYear = +out.membershipYear + pd;
      return out;
    });
    return data;
  }

  /** The text of each JSON file, pretty-printed so it reads and compares well. */
  function serialise(data) {
    const wrap = (key, value) => JSON.stringify({ format: FORMAT, version: VERSION, [key]: value }, null, 2) + '\n';
    return {
      'settings.json': JSON.stringify(Object.assign({ format: FORMAT, version: VERSION }, data.settings), null, 2) + '\n',
      'members.json': wrap('members', data.members),
      'payments.json': wrap('payments', data.payments),
    };
  }

  // ----------------------------------------------------------------- exports

  const MEMBER_COLUMNS = [
    ['Surname', (m) => m.surname],
    ['Initials', (m) => m.initials],
    ['First name', (m) => m.firstName],
    ['Status', (m) => statusName(m.status)],
    ['Membership type', (m) => m.type],
    ['Indoor flyer subs.', (m) => m.indoor],
    ['Email', (m) => m.email],
    ['Tel', (m) => m.phone],
    ['Address', (m) => m.address],
    ['Club joining date/year', (m) => m.joined],
    ['DOB of Juniors', (m) => m.dob],
    ['Parent or guardian', (m) => m.parentName],
    ['Parent mobile', (m) => m.parentMobile],
    ['Parent email', (m) => m.parentEmail],
    ['Parent agrees to no supervision', (m) => m.parentAgreesNoSupervision],
    ['BMFA number', (m) => m.bmfaNumber],
    ['BMFA renewal', (m) => m.bmfaRenewal],
    ['IVC on BMFA', (m) => m.ivcOnBmfa],
    ['BMFA type', (m) => m.bmfaType],
    ['BMFA expires', (m) => m.bmfaExpires],
    ['Notes', (m) => m.notes],
  ];

  function membersCSV(members, data, year) {
    const st = data.settings;
    const header = MEMBER_COLUMNS.map((c) => c[0]);
    if (year != null) header.push('Dues ' + yearLabel(year, st), 'Due', 'Paid', 'Outstanding');
    const rows = [header];
    for (const stored of members) {
      const m = year != null ? forYear(stored, year, st) : stored;
      const r = MEMBER_COLUMNS.map((c) => c[1](m) || '');
      if (year != null) {
        const d = duesFor(m, data.payments, year, st);
        r.push(d.status, moneyToPlain(d.due), moneyToPlain(d.paid), moneyToPlain(d.outstanding));
      }
      rows.push(r);
    }
    return toCSV(rows);
  }

  /** Payments in the spreadsheet's layout: one row per receipt, one column per item. */
  function paymentsCSV(payments, data) {
    const st = data.settings;
    const items = itemList(st);
    const byId = new Map(data.members.map((m) => [m.id, m]));
    const rows = [['Membership year', 'Date', 'From', 'Member', 'Total paid', ...items.map((i) => i.name),
      'Payment method', 'Payment confirmed', 'Membership records updated', 'BMFA items bought', 'Notes']];
    for (const p of payments) {
      const m = byId.get(p.memberId);
      rows.push([
        p.membershipYear != null ? yearLabel(p.membershipYear, st) : '',
        p.date || '', p.payer || '', m ? listName(m) : '', moneyToPlain(paymentTotal(p)),
        ...items.map((i) => (p.lines && p.lines[i.key] ? moneyToPlain(p.lines[i.key]) : '')),
        p.method || '', p.confirmed ? 'yes' : '', p.recordsUpdated ? 'yes' : '', p.bmfaItemsBought ? 'yes' : '', p.notes || '',
      ]);
    }
    return toCSV(rows);
  }

  return {
    FORMAT, VERSION, DEFAULT_SETTINGS, MEMBER_STATUSES, INDOOR_OPTIONS,
    uid, norm, clean, fullName, listName, compareMembers, splitListName,
    parseMoney, formatMoney, moneyToPlain,
    parseDate, todayISO, formatDate, isFullDate, joinedYearText,
    membershipYearOf, yearRange, yearLabel, yearEnd, parseMembershipYear, currentMembershipYear,
    itemList, typeName, statusName, feeSchedule, monthsRemaining, joinedInYear, seniorFromYear, forYear, duesDue,
    paymentYear, paymentTotal, paymentsForYear, duesFor, yearReport, knownYears,
    parseCSV, toCSV, memberIndex, matchMember, sortRows, bmfaState, mergeMembers,
    emptyData, normaliseData, serialise, membersCSV, paymentsCSV,
  };
});
