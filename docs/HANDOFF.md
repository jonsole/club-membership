# Handoff: Club Membership app

Status as of 4 December 2026. Read `README.md` for what the app does and how to
use it; this document is for whoever carries on developing it.

## Where things stand

A working first version is on `main`. It is a plain-JavaScript browser app
with no build step and no dependencies. It has been tested by importing the
club's real spreadsheets (membership list 2026, receipts '25-'26), and its
figures reconcile with them:

- 147 members imported: 118 current, 11 not renewed, 8 left, 10 historical.
- 98 payments imported for 2026. The Club sub to Other columns total £4,521.95,
  the same as the workbook's own "Total fees" cell; with Indoor ad hoc it is
  £4,586.95.
- 115 of 118 current members paid for 2026, with £127 outstanding.

All 18 unit tests pass (`npm test`). An end-to-end check (driving the page in
headless Chromium through sample data, import, auto-save to a folder and
reopening it) passed but is **not** in the repository. See "Next steps".

## Getting started in VS Code

```sh
git clone https://github.com/jonsole/club-membership
cd club-membership
npm test                  # Node 18+, no npm install needed
```

To run it, open `index.html` in Chrome or Edge. Opening it straight from disk
works, including saving to a folder. To serve it instead:
`python3 -m http.server` (or the VS Code Live Server extension).

Click **Try it** on the start screen for made-up sample data. Point the app at
a data folder **outside the repository** for real data.

## Ground rules

- **Never commit member data.** The JSON data files and spreadsheets hold
  personal details. `.gitignore` excludes `*.json` data files, `*.xlsx`,
  `*.csv`, `data/` and `backups/`, but check `git status` before committing.
  Tests and sample data use made-up names only.
- **Keep logic out of the UI.** Logic goes in the DOM-free modules (`core.js`,
  `importer.js`, `xlsx.js`), which are unit tested; `app.js` only renders and
  handles events.
- **Use classic scripts, not ES modules.** Each module is a UMD-style IIFE that
  sets a global in the browser (`ClubCore`, `ClubImporter`, `ClubXlsx`) and
  `module.exports` in Node. ES modules do not load from `file://`, and opening
  the file directly is the main way the club will run the app.
- **Money** is integer pence. **Dates** are ISO `YYYY-MM-DD` strings.

## Architecture

| File              | Role |
| ----------------- | ---- |
| `index.html`      | Page shell; loads the scripts in dependency order |
| `css/style.css`   | All styling |
| `js/core.js`      | Data model: money, dates, membership years, fees and dues, reports, member matching, CSV, reading/writing the JSON files and converting old versions |
| `js/importer.js`  | Reads the club's two workbooks (as rows from `xlsx.js` or CSV) into members and payments |
| `js/xlsx.js`      | Minimal `.xlsx` reader: a zip reader plus `DecompressionStream`, with regex XML parsing. Date-formatted cells become ISO strings; formulas give their cached values |
| `js/storage.js`   | `FolderStore` (File System Access API, Chrome/Edge, folder handle remembered in IndexedDB, backup to `backups/` before the first save of each session), `FileStore` (open files and download them; Firefox/Safari), `MemoryStore` (sample data) |
| `js/app.js`       | UI: start screen, Members, Payments, Reports, Import, Settings, dialogs. Builds the DOM with a small `h()` helper (text only, never `innerHTML`) |
| `js/sample.js`    | Made-up demo data |
| `test/*.test.js`  | `node:test` tests. `import.test.js` builds `.xlsx` files in memory to test the reader and importer end to end |

Saving: every change calls `changed()`. In folder mode this saves all three
files about 400 ms later. A version counter tracks unsaved changes, and the
page warns before you leave with any.

## Data model (file format version 2)

Three files, each with `"format": "club-membership", "version": 2`.

**members.json**: `{ members: [...] }`. Fields: `id`, `surname`, `initials`,
`firstName`, `status` (`current` | `not-renewed` | `left` | `historical`),
`type` (membership type code: `S`, `J` or `H`), `indoor` (`Y` | `N` | `Free`),
`email`, `phone`, `address`, `joined` (ISO date, or a bare year such as
`"2019"`), `dob`, `parentName`, `parentMobile`, `parentEmail`,
`parentAgreesNoSupervision`, `bmfaNumber`, `bmfaRenewal`, `ivcOnBmfa`,
`bmfaType`, `bmfaExpires`, `notes`. Empty fields are left out.

**payments.json**: `{ payments: [...] }`. Fields: `id`, `date`,
`membershipYear`, `payer` (the "From" text), `memberId` (optional; who the
payment is for), `method`, `lines` (pence by item key: `club`, `indoor`,
`bmfa`, `bmfaCard`, `mag`, `caa`, `other`, `indoorAdHoc`, plus any added in
Settings), `confirmed`, `recordsUpdated`, `bmfaItemsBought`, `notes`.

**settings.json**: `clubName`, `currency`, `locale`, `yearStartMonth` (12),
`dateOrder` (`DMY`), `membershipTypes`, `items` (`passThrough: true` means
collected for the BMFA, not club income), `feeSchedules`, `paymentMethods`.

## Club rules built in

All of these were confirmed with the user.

- **Membership year:** runs 1 December to 30 November and is named after the
  year it ends in, so 1 Dec 2026 to 30 Nov 2027 is **2027**. Members renew from
  1 December. A receipts workbook titled "'25-'26" imports as 2026.
- **What a member owes:** the club sub for their membership type, plus the
  indoor sub if `indoor` is `Y`. `Free` and `N` owe nothing for indoor.
  Juniors and honorary members pay no club sub.
- **Fees:**

  | Year | Seniors' club sub | Indoor sub |
  | ---- | ----------------- | ---------- |
  | 2026 | £28               | £30        |
  | 2027 | £28               | £22        |

- **New members** (a joining date within the year):
  - Club sub: a twelfth for each remaining month, counting the month they
    join, rounded to whole pounds (the club's constitution).
  - Indoor sub: comes from a monthly table. For 2027 it is £22 January,
    £19 February, £16 March, £13 April, £11 May to September, £9 October and
    £6 November. The user has confirmed these amounts.
  - December joiners pay the full year and the full indoor fee.
- **Which year a payment counts for:** only payments recorded against a year
  count towards that year's subs. A payment with no `membershipYear` counts by
  its date.
- **Fee schedules:** each applies from its year until a later one takes over,
  so earlier years keep the fees that applied then.

Importer behaviour worth knowing:

- **Membership workbook:** member status comes from the sheet name; "Report"
  and "Annual Stats" are skipped; "mailto:" is stripped from emails, and
  emails without "@" (such as "None") are dropped.
- **Payments workbook:** "Payments to BMFA" (money paid out) is skipped. "For
  X" in the notes links the payment to member X instead of the payer.
- **Matching payers to members:** done by initial + surname, full name,
  surname + initials, BMFA number or email. Ambiguous names are not matched;
  the payment is imported unlinked and listed under Reports, where it can be
  linked by hand.

## Open questions and known gaps

- **One unlinked payment** in the 2026 receipts: the payer name matches two
  members. The user needs to link it by hand in the app.
- **New-member counts differ from the club's Report sheet.** For 2026 the app
  counts 12 new seniors and 6 new juniors (joining date within Dec 2025 to
  Nov 2026); the spreadsheet's Report sheet says 10 and 4. This hasn't been
  resolved; ask the user how the club counts new members.
- **No outgoings.** "Payments to BMFA" (money paid out to the BMFA) is not
  imported or modelled. A reconciliation of BMFA money collected against money
  paid out would be a natural addition.
- **The cash sheet is untested on real data.** In the receipts workbook it is
  empty and its title is out of date ("'23-'24"). The importer handles it,
  defaulting the payment method to Cash, but only made-up test data has been
  through it.
- **No `.xls` support.** The reader handles `.xlsx` (and CSV) only. Older
  `.xls` files must be saved as `.xlsx` first.
- **Changing the member list replaces it.** Importing a membership workbook
  again replaces all members, re-linking existing payments by BMFA number or
  name. There is no merge or update mode.
- **Single user.** One person works on one data folder. If several committee
  members need it, the data folder could live in a shared drive, but two people
  saving at once would overwrite each other.
- **GitHub Pages:** discussed but not set up. Pages sites are public, but they
  would only serve the code; member data stays in the local folder. On a free
  personal account the repository would need GitHub Pro, or to be made public.

## Suggested next steps

1. **Add the end-to-end check to the repository.** For example,
   `tools/e2e.js` using Playwright:
   - load the page;
   - click **Try it**, open a member, record a payment with "Fill in subs
     owed", and check the badge turns to Paid;
   - visit each tab and check for page errors;
   - for folder mode, stub `window.showDirectoryPicker` with
     `navigator.storage.getDirectory()` (the origin-private file system has the
     same handle API), import made-up `.xlsx` files (the generator in
     `test/import.test.js` can be reused), and check the JSON files are written.
2. Ask the user how the club counts new members (see above).
3. Consider recording BMFA outgoings and a reconciliation report.
4. Consider an "update members" import that merges rather than replaces.
