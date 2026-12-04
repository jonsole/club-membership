'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../js/core.js');

const settings = C.emptyData().settings; // December-November year, club sub S £28, J £0, H £0, indoor £30

test('parseMoney reads spreadsheet amounts into pence', () => {
  assert.equal(C.parseMoney('£1,234.50'), 123450);
  assert.equal(C.parseMoney('12'), 1200);
  assert.equal(C.parseMoney('0.5'), 50);
  assert.equal(C.parseMoney('(5.00)'), -500);
  assert.equal(C.parseMoney('-£5'), -500);
  assert.equal(C.parseMoney(11.79), 1179);
  assert.equal(C.parseMoney(''), null);
  assert.equal(C.parseMoney('abc'), null);
  assert.equal(C.moneyToPlain(123405), '1234.05');
  assert.equal(C.moneyToPlain(-50), '-0.50');
});

test('parseDate handles the usual spreadsheet date forms', () => {
  assert.equal(C.parseDate('2025-03-14'), '2025-03-14');
  assert.equal(C.parseDate('14/03/2025'), '2025-03-14');
  assert.equal(C.parseDate('2/6/2025'), '2025-06-02');
  assert.equal(C.parseDate('03/04/2025', 'MDY'), '2025-03-04');
  assert.equal(C.parseDate('3/14/25', 'DMY'), '2025-03-14'); // impossible as DMY, so falls back
  assert.equal(C.parseDate('14 Mar 2025'), '2025-03-14');
  assert.equal(C.parseDate('March 14, 2025'), '2025-03-14');
  assert.equal(C.parseDate('14/03/2025 10:30'), '2025-03-14');
  assert.equal(C.parseDate('45730'), '2025-03-14'); // Excel serial
  assert.equal(C.parseDate('31/02/2025'), null);
  assert.equal(C.parseDate('Unknown'), null);
});

test('membership year runs December to November', () => {
  // named after the year it ends in: 1 Dec 2025 - 30 Nov 2026 is 2026
  assert.equal(C.membershipYearOf('2025-11-30', settings), 2025);
  assert.equal(C.membershipYearOf('2025-12-01', settings), 2026);
  assert.equal(C.membershipYearOf('2026-11-30', settings), 2026);
  assert.deepEqual(C.yearRange(2026, settings), { from: '2025-12-01', to: '2026-12-01' });
  assert.equal(C.yearEnd(2026, settings), '2026-11-30');
  assert.equal(C.yearLabel(2026, settings), '2026');
  const jan = Object.assign({}, settings, { yearStartMonth: 1 });
  assert.deepEqual(C.yearRange(2026, jan), { from: '2026-01-01', to: '2027-01-01' });
  assert.equal(C.membershipYearOf('2026-12-31', jan), 2026);
  assert.equal(C.parseMembershipYear("'25-'26"), 2026);
  assert.equal(C.parseMembershipYear('2025/26'), 2026);
  assert.equal(C.parseMembershipYear('2026'), 2026);
  assert.equal(C.parseMembershipYear('25/27'), null);
  assert.equal(C.currentMembershipYear(settings, new Date(2026, 11, 4)), 2027);
  assert.equal(C.currentMembershipYear(settings, new Date(2026, 10, 4)), 2026);
});

test('splitListName separates surname and initials', () => {
  assert.deepEqual(C.splitListName('Ashworth P'), { surname: 'Ashworth', initials: 'P' });
  assert.deepEqual(C.splitListName('Cooper G E'), { surname: 'Cooper', initials: 'G E' });
  assert.deepEqual(C.splitListName('Van Der Berg JP'), { surname: 'Van Der Berg', initials: 'JP' });
  assert.deepEqual(C.splitListName('Smith'), { surname: 'Smith', initials: '' });
});

test('club sub is pro rata for new members; indoor follows the month table', () => {
  assert.equal(C.monthsRemaining(12, settings), 12);
  assert.equal(C.monthsRemaining(1, settings), 11);
  assert.equal(C.monthsRemaining(11, settings), 1);
  const base = { id: 'a', type: 'S', status: 'current', indoor: 'Y' };
  assert.deepEqual(C.duesDue(base, 2026, settings), { club: 2800, indoor: 3000 });
  assert.deepEqual(C.duesDue(Object.assign({}, base, { joined: '2019' }), 2026, settings), { club: 2800, indoor: 3000 });
  // joins 2 June 2027: 6 months left of 2026/26 -> £14; indoor June -> £15
  assert.deepEqual(C.duesDue(Object.assign({}, base, { joined: '2026-06-02' }), 2026, settings), { club: 1400, indoor: 1500 });
  // joins in May: 7 months -> 16.33 -> £16 (as in the spreadsheet)
  assert.equal(C.duesDue(Object.assign({}, base, { joined: '2026-05-10' }), 2026, settings).club, 1600);
  // the next year they pay in full
  assert.deepEqual(C.duesDue(Object.assign({}, base, { joined: '2026-06-02' }), 2027, settings), { club: 2800, indoor: 2200 });
  assert.deepEqual(C.duesDue({ type: 'J', indoor: 'Free' }, 2026, settings), { club: 0, indoor: 0 });
  assert.deepEqual(C.duesDue({ type: 'H', indoor: 'N' }, 2026, settings), { club: 0, indoor: 0 });
});

test('default fees: indoor sub £30 in 2026, £22 from 2027; juniors pay no club sub', () => {
  const m = { type: 'S', indoor: 'Y' };
  assert.deepEqual(C.duesDue(m, 2026, settings), { club: 2800, indoor: 3000 });
  assert.deepEqual(C.duesDue(m, 2027, settings), { club: 2800, indoor: 2200 });
  assert.deepEqual(C.duesDue(Object.assign({}, m, { joined: '2027-02-10' }), 2027, settings), { club: 2300, indoor: 1900 });
  assert.deepEqual(C.duesDue({ type: 'J', indoor: 'Y' }, 2027, settings), { club: 0, indoor: 2200 });
  // joining in December, the renewal month, is the full year and the full indoor season
  assert.deepEqual(C.duesDue(Object.assign({}, m, { joined: '2026-12-10' }), 2027, settings), { club: 2800, indoor: 2200 });
});

test('fee schedules apply from their year onwards', () => {
  const s = JSON.parse(JSON.stringify(settings));
  s.feeSchedules.push(Object.assign({}, s.feeSchedules[0], { fromYear: 2028, club: { S: 3000 } }));
  const m = { type: 'S', indoor: 'N' };
  assert.equal(C.duesDue(m, 2025, s).club, 2800); // before the first schedule, the first applies
  assert.equal(C.duesDue(m, 2027, s).club, 2800);
  assert.equal(C.duesDue(m, 2028, s).club, 3000);
  assert.equal(C.duesDue(m, 2031, s).club, 3000);
});

test('duesFor adds up club and indoor payments for the year', () => {
  const m = { id: 'a', type: 'S', status: 'current', indoor: 'Y' };
  const pay = (lines, year, extra) => Object.assign({ memberId: 'a', membershipYear: year, date: '2025-12-05', lines }, extra);
  const payments = [
    pay({ club: 2800, bmfa: 5100 }, 2026),
    pay({ indoor: 1500 }, 2026),
    pay({ club: 2800, indoor: 3000 }, 2025),
  ];
  const d = C.duesFor(m, payments, 2026, settings);
  assert.deepEqual(d, { club: { due: 2800, paid: 2800 }, indoor: { due: 3000, paid: 1500 }, due: 5800, paid: 4300, outstanding: 1500, status: 'part' });
  assert.equal(C.duesFor(m, payments, 2025, settings).status, 'paid');
  assert.equal(C.duesFor(m, [], 2026, settings).status, 'unpaid');
  assert.equal(C.duesFor({ id: 'j', type: 'J', status: 'current', indoor: 'Free' }, [], 2026, settings).status, 'nofee');
  assert.equal(C.duesFor(Object.assign({}, m, { status: 'left' }), [], 2026, settings).status, 'inactive');
  // overpaying the club sub does not cover the indoor sub
  assert.equal(C.duesFor(m, [pay({ club: 5800 }, 2026)], 2026, settings).outstanding, 3000);
  // a payment without a membership year counts by its date
  assert.equal(C.duesFor(m, [{ memberId: 'a', date: '2025-12-05', lines: { club: 2800, indoor: 3000 } }], 2026, settings).status, 'paid');
});

test('yearReport totals the year', () => {
  const data = {
    settings,
    members: [
      { id: 'a', surname: 'Zed', firstName: 'Amy', type: 'S', status: 'current', indoor: 'Y', joined: '2019', bmfaExpires: '2026-12-31' },
      { id: 'b', surname: 'Young', firstName: 'Bob', type: 'S', status: 'current', indoor: 'N', joined: '2026-02-01' },
      { id: 'c', surname: 'Xu', firstName: 'Cat', type: 'S', status: 'current', indoor: 'N', bmfaExpires: '2026-10-01' },
      { id: 'd', surname: 'Wu', firstName: 'Dan', type: 'J', status: 'current', indoor: 'Free', bmfaExpires: '2026-12-31' },
      { id: 'e', surname: 'Vale', firstName: 'Eve', type: 'S', status: 'not-renewed', indoor: 'N' },
    ],
    payments: [
      { memberId: 'a', membershipYear: 2026, date: '2025-11-20', lines: { club: 2800, indoor: 3000, bmfa: 5100 }, method: 'BACS' },
      { memberId: 'b', membershipYear: 2026, date: '2026-02-03', lines: { club: 1000 }, method: 'Cheque' },
      { payer: 'J Nobody', membershipYear: 2026, date: '2026-03-01', lines: { indoorAdHoc: 500 }, method: 'BACS' },
      { memberId: 'a', membershipYear: 2025, date: '2024-12-01', lines: { club: 2800 } },
    ],
  };
  const r = C.yearReport(data, 2026);
  assert.equal(r.currentCount, 4);
  assert.equal(r.paidCount, 2); // a paid, d no fee
  assert.equal(r.partCount, 1); // b owes £16 - £10
  assert.equal(r.unpaidCount, 1);
  assert.equal(r.expected, 2800 + 3000 + 2300 + 2800); // b joined Feb: 10 months = 23.33 -> £23
  assert.equal(r.duesReceived, 6800);
  assert.equal(r.outstanding, 1300 + 2800);
  assert.equal(r.clubIncome, 2800 + 3000 + 1000 + 500);
  assert.equal(r.passThrough, 5100);
  assert.deepEqual(r.byMethod, { BACS: 10900 + 500, Cheque: 1000 });
  assert.deepEqual(r.byType.find((t) => t.code === 'S'), { code: 'S', name: 'Senior', total: 3, retained: 2, new: 1 });
  assert.deepEqual(r.owing.map((o) => o.member.id), ['c', 'b']);
  assert.equal(r.unlinked.length, 1);
  assert.deepEqual(r.notRenewed.map((m) => m.id), ['e']);
  assert.deepEqual(r.bmfaIssues.map((m) => m.id), ['b', 'c']); // b none recorded, c expires before 30 Nov 2026
  assert.deepEqual(C.knownYears(data, new Date(2026, 0, 1)), [2026, 2025]);
});

test('member matching copes with the ways payers are written', () => {
  const members = [
    { id: 'a', surname: 'Ashworth', initials: 'P', firstName: 'Peter', bmfaNumber: '012345' },
    { id: 'b', surname: 'Cooper', initials: 'G E', firstName: 'Gerald' },
    { id: 'c', surname: 'Lee', initials: 'S', firstName: 'Sam' },
    { id: 'd', surname: 'Lee', initials: 'S', firstName: 'Sue' },
  ];
  const idx = C.memberIndex(members);
  const id = (s) => (C.matchMember(s, idx) || {}).id;
  assert.equal(id('P Ashworth'), 'a');
  assert.equal(id('Peter Ashworth'), 'a');
  assert.equal(id('Ashworth, P'), 'a');
  assert.equal(id('Mr P. Ashworth'), 'a');
  assert.equal(id('012345'), 'a');
  assert.equal(id('G E Cooper'), 'b');
  assert.equal(id('G Cooper'), 'b');
  assert.equal(id('Sam Lee'), 'c');
  assert.equal(id('S Lee'), undefined); // two of them
  assert.equal(id('Nobody'), undefined);
});

test('parseCSV copes with quotes, newlines in fields, BOM and semicolons', () => {
  const text = '﻿Name,Notes,Amount\r\n"Smith, John","said ""hi""\nthen left",£5\r\n\r\nJane Doe,,10\n';
  assert.deepEqual(C.parseCSV(text), [
    ['Name', 'Notes', 'Amount'],
    ['Smith, John', 'said "hi"\nthen left', '£5'],
    ['Jane Doe', '', '10'],
  ]);
  assert.deepEqual(C.parseCSV('a;b\n1;2'), [['a', 'b'], ['1', '2']]);
  assert.deepEqual(C.parseCSV(C.toCSV([['x', 'y,z'], ['"q"', '']])), [['x', 'y,z'], ['"q"', '']]);
  assert.match(C.toCSV([['=1+1']]), /'=1\+1/);
});

test('CSV exports have the spreadsheet columns', () => {
  const data = C.emptyData();
  data.members.push({ id: 'a', surname: 'Ashworth', initials: 'P', firstName: 'Peter', status: 'current', type: 'S', indoor: 'N' });
  data.payments.push({ id: 'p', memberId: 'a', payer: 'P Ashworth', membershipYear: 2026, date: '2025-11-24', lines: { club: 2800 }, method: 'Cheque', confirmed: true });
  const m = C.parseCSV(C.membersCSV(data.members, data, 2026));
  assert.equal(m[0][0], 'Surname');
  assert.deepEqual(m[1].slice(-4), ['paid', '28.00', '28.00', '0.00']);
  const p = C.parseCSV(C.paymentsCSV(data.payments, data));
  assert.deepEqual(p[0].slice(0, 6), ['Membership year', 'Date', 'From', 'Member', 'Total paid', 'Club sub']);
  assert.deepEqual(p[1].slice(0, 6), ['2026', '2025-11-24', 'P Ashworth', 'Ashworth P', '28.00', '28.00']);
});

test('version 1 files are converted to years named by the year they end in', () => {
  const v1 = { format: 'club-membership', version: 1 };
  const data = C.normaliseData({
    settings: Object.assign({}, v1, { yearStartMonth: 12, feeSchedules: [{ fromYear: 2025, club: { S: 2800 }, indoor: 3000 }] }),
    members: Object.assign({}, v1, { members: [] }),
    payments: Object.assign({}, v1, { payments: [{ id: 'p', date: '2025-12-05', membershipYear: 2025, lines: { club: 2800 } }] }),
  });
  assert.equal(data.settings.feeSchedules[0].fromYear, 2026);
  assert.equal(data.payments[0].membershipYear, 2026);
  // current files are left alone
  const again = C.normaliseData({
    settings: JSON.parse(C.serialise(data)['settings.json']),
    payments: JSON.parse(C.serialise(data)['payments.json']),
  });
  assert.equal(again.payments[0].membershipYear, 2026);
  assert.equal(again.settings.feeSchedules[0].fromYear, 2026);
});

test('serialise and normaliseData round-trip', () => {
  const data = C.emptyData();
  data.members.push({ id: 'm1', surname: 'B', firstName: 'A', status: 'current' });
  data.payments.push({ id: 'p1', memberId: 'm1', date: '2025-01-01', membershipYear: 2025, lines: { club: 100 } });
  const files = C.serialise(data);
  const back = C.normaliseData({
    settings: JSON.parse(files['settings.json']),
    members: JSON.parse(files['members.json']),
    payments: JSON.parse(files['payments.json']),
  });
  assert.deepEqual(back, data);
  assert.throws(() => C.normaliseData({ members: { people: [] } }), /members/);
});

test('mergeMembers updates matches, adds new members and leaves the rest alone', () => {
  const existing = [
    { id: 'm1', surname: 'Ashworth', initials: 'P', firstName: 'Paul', status: 'current', type: 'S', bmfaNumber: '111', phone: '0111' },
    { id: 'm2', surname: 'Baines', initials: 'R', firstName: 'Rita', status: 'current', type: 'S' },
    { id: 'm3', surname: 'Carter', initials: 'T', firstName: 'Tom', status: 'current', type: 'S' },
  ];
  const incoming = [
    { id: 'x1', surname: 'Ashworth', initials: 'P', firstName: 'Paul', status: 'current', type: 'S', bmfaNumber: '111', email: 'p@example.com' },
    { id: 'x2', surname: 'Baines', initials: 'R', firstName: 'Rita', status: 'left', type: 'S' },
    { id: 'x3', surname: 'Dodd', initials: 'A', firstName: 'Anna', status: 'current', type: 'J' },
  ];
  const res = C.mergeMembers(existing, incoming);
  assert.equal(res.members.length, 4);
  assert.equal(res.members[0].id, 'm1');
  assert.equal(res.members[0].email, 'p@example.com');
  assert.equal(res.members[0].phone, '0111'); // not in the import, kept
  assert.equal(res.members[1].status, 'left');
  assert.deepEqual(res.added.map((m) => m.surname), ['Dodd']);
  assert.deepEqual(res.updated.map((m) => m.id), ['m1', 'm2']);
  assert.deepEqual(res.notInImport.map((m) => m.id), ['m3']);
  assert.deepEqual(res.changes.find((c) => c.field === 'status'), { member: 'Baines R', field: 'status', from: 'current', to: 'left' });
  assert.equal(existing[1].status, 'current'); // input untouched
});

test('mergeMembers does not overwrite on an ambiguous name', () => {
  const existing = [
    { id: 'm1', surname: 'Smith', initials: 'J', firstName: 'John', status: 'current' },
    { id: 'm2', surname: 'Smith', initials: 'J', firstName: 'Jane', status: 'current' },
  ];
  const res = C.mergeMembers(existing, [{ id: 'x', surname: 'Smith', initials: 'J', status: 'left' }]);
  assert.equal(res.members.length, 3);
  assert.equal(res.members[0].status, 'current');
  assert.equal(res.ambiguous.length, 1);
});

test('bmfaState classifies a member by their BMFA expiry', () => {
  const s = (bmfaExpires) => C.bmfaState({ bmfaExpires }, '2026-12-04', '2027-11-30');
  assert.equal(s(undefined), 'none');
  assert.equal(s('2026-12-03'), 'expired');
  assert.equal(s('2026-12-04'), 'lapsing'); // expires today: still valid today
  assert.equal(s('2027-03-31'), 'lapsing');
  assert.equal(s('2027-11-30'), 'ok');
});

test('sortRows sorts numbers and text, keeps blanks last and breaks ties', () => {
  const rows = [{ n: 'b', v: 10 }, { n: 'a', v: 2 }, { n: 'c', v: null }, { n: 'd', v: 2 }];
  const names = (dir) => C.sortRows(rows, (r) => r.v, dir, (x, y) => x.n.localeCompare(y.n)).map((r) => r.n).join('');
  assert.equal(names(1), 'adbc');
  assert.equal(names(-1), 'badc'); // blank still last
  const ids = [{ s: 'A10' }, { s: 'A9' }, { s: '' }, { s: 'a1' }];
  assert.deepEqual(C.sortRows(ids, (r) => r.s, 1).map((r) => r.s), ['a1', 'A9', 'A10', '']);
  assert.equal(rows[0].n, 'b'); // input untouched
});

test('a junior who is 18 by 1 January pays as a senior, indoor included, for that year only', () => {
  const s = C.emptyData().settings;
  s.feeSchedules = [{ fromYear: 2026, club: { S: 2800, J: 0, H: 0 }, indoor: 2200 }];
  const junior = { id: 'j', surname: 'Young', type: 'J', indoor: 'Free', dob: '2009-01-01', status: 'current', joined: '2018' };
  assert.equal(C.seniorFromYear(junior, s), 2027); // 18 on 1 Jan 2027, inside membership year 2027
  assert.equal(C.duesDue(junior, 2026, s).club, 0); // still a junior for 2026
  assert.deepEqual(C.duesDue(junior, 2026, s), { club: 0, indoor: 0 });
  assert.deepEqual(C.duesDue(junior, 2027, s), { club: 2800, indoor: 2200 });
  assert.equal(C.forYear(junior, 2027, s).type, 'S');
  assert.equal(junior.type, 'J'); // stored record untouched
  assert.equal(C.forYear(junior, 2026, s), junior);
});

test('the 18th birthday cut-off is 1 January: a day later waits a year', () => {
  const s = C.emptyData().settings;
  const born = (dob) => ({ type: 'J', dob });
  assert.equal(C.seniorFromYear(born('2008-12-31'), s), 2027);
  assert.equal(C.seniorFromYear(born('2009-01-01'), s), 2027);
  assert.equal(C.seniorFromYear(born('2009-01-02'), s), 2028);
  assert.equal(C.seniorFromYear(born('2012-02-29'), s), 2031);
});

test('only juniors with a full date of birth age out; an indoor N stays N', () => {
  const s = C.emptyData().settings;
  assert.equal(C.seniorFromYear({ type: 'J' }, s), null); // no date of birth: stays junior
  assert.equal(C.seniorFromYear({ type: 'J', dob: '2009' }, s), null);
  assert.equal(C.seniorFromYear({ type: 'S', dob: '2000-05-05' }, s), null);
  assert.equal(C.seniorFromYear({ type: 'H', dob: '1950-05-05' }, s), null);
  assert.equal(C.forYear({ type: 'J', dob: '2000-05-05', indoor: 'N' }, 2027, s).indoor, 'N');
});

test('year report and members CSV count an aged-out junior as a senior', () => {
  const data = C.emptyData();
  data.members = [{ id: 'j', surname: 'Young', initials: 'A', type: 'J', indoor: 'Free', dob: '2009-01-01', status: 'current' }];
  const count = (year, code) => C.yearReport(data, year).byType.find((t) => t.code === code).total;
  assert.equal(count(2026, 'J'), 1);
  assert.equal(count(2027, 'J'), 0);
  assert.equal(count(2027, 'S'), 1);
  const csv = C.membersCSV(data.members, data, 2027);
  assert.match(csv, /Young,A,,Current,S,Y,/);
});
