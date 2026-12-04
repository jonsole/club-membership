/*
 * Made-up sample data for trying the app ("Try with sample data").
 * Every name, address and number here is invented.
 */
(function (root) {
  'use strict';
  const C = root.ClubCore;

  function build(now) {
    const data = C.emptyData();
    data.settings.clubName = 'Sample Model Flying Club';
    const year = C.currentMembershipYear(data.settings, now);
    const y0 = year - 1; // membership year starts 1 Dec y0
    const people = [
      ['Ashworth', 'P', 'Peter', 'S', 'Y', 'current', '2015'],
      ['Baines', 'R J', 'Rachel', 'S', 'N', 'current', '2019'],
      ['Chandra', 'V', 'Vikram', 'S', 'Y', 'current', '2021'],
      ['Doyle', 'M', 'Megan', 'J', 'Free', 'current', `${y0 + 1}-03-10`],
      ['Ellison', 'T', 'Tom', 'S', 'Y', 'current', '2018'],
      ['Fairbrother', 'K', 'Kath', 'H', 'N', 'current', '1998'],
      ['Gill', 'S', 'Sunil', 'S', 'N', 'current', `${y0 + 1}-02-14`],
      ['Hartley', 'D W', 'David', 'S', 'Y', 'current', '2012'],
      ['Ibbotson', 'L', 'Lucy', 'J', 'Free', 'current', '2023'],
      ['Jarvis', 'N', 'Neil', 'S', 'N', 'current', '2020'],
      ['Kowalski', 'A', 'Adam', 'S', 'Y', 'current', '2022'],
      ['Lund', 'E', 'Erik', 'S', 'N', 'current', '2016'],
      ['Mercer', 'G', 'Gwen', 'S', 'Y', 'not-renewed', '2019'],
      ['Nash', 'B', 'Barry', 'S', 'N', 'left', '2010'],
    ];
    people.forEach(([surname, initials, firstName, type, indoor, status, joined], i) => {
      const m = {
        id: 'm_sample' + i, surname, initials, firstName, status, type, indoor, joined,
        email: firstName.toLowerCase() + '.' + surname.toLowerCase() + '@example.com',
        phone: '01632 960' + String(100 + i * 7).slice(-3),
        address: `${10 + i} Runway Lane, Exampleton, EX1 ${i}AB`,
        bmfaNumber: String(300100 + i * 37),
        bmfaRenewal: 'Y', ivcOnBmfa: 'Y',
        bmfaType: type === 'J' ? 'Junior' : 'Senior',
        bmfaExpires: i === 10 ? `${y0 + 1}-06-30` : `${y0 + 1}-12-31`,
      };
      if (type === 'J') {
        m.dob = i === 3 ? '2014-05-02' : '2011-09-21';
        m.parentName = 'Parent of ' + firstName;
        m.parentMobile = '07700 900' + String(200 + i);
        m.parentEmail = 'parent.' + surname.toLowerCase() + '@example.com';
        m.parentAgreesNoSupervision = 'yes';
      }
      data.members.push(m);
    });
    const pay = (i, date, lines, extra) => data.payments.push(Object.assign({
      id: 'p_sample' + data.payments.length, membershipYear: year, date,
      payer: people[i][2][0] + ' ' + people[i][0], memberId: 'm_sample' + i,
      lines, method: 'BACS', confirmed: true, recordsUpdated: true,
    }, extra || {}));
    pay(0, `${y0}-11-20`, { club: 2800, indoor: 2200 });
    pay(1, `${y0}-12-02`, { club: 2800 }, { method: 'Cheque' });
    pay(2, `${y0}-12-05`, { club: 2800, indoor: 2200, bmfa: 5100 });
    pay(4, `${y0}-12-08`, { club: 2800, indoor: 1100 }, { notes: 'Rest of indoor to follow' });
    pay(7, `${y0}-12-15`, { club: 2800, indoor: 2200, caa: 1179 });
    pay(9, `${y0}-12-15`, { club: 2800 }, { payer: 'P Ashworth', notes: 'For N Jarvis' });
    pay(11, `${y0}-12-30`, { club: 2800, mag: 1000 });
    pay(6, `${y0 + 1}-02-16`, { club: 2300 }, { notes: 'New member, joined February' });
    pay(7, `${y0 + 1}-03-01`, { indoorAdHoc: 500 }, { method: 'Cash', recordsUpdated: false });
    data.payments.push({
      id: 'p_sampleX', membershipYear: year, date: `${y0}-12-19`, payer: 'R Unknown',
      lines: { club: 2800 }, method: 'BACS', confirmed: true, notes: 'Who is this?',
    });
    return data;
  }

  root.ClubSample = { build };
})(self);
