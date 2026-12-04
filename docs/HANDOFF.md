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

All unit tests pass (`npm test`). An end-to-end check in headless Chromium
(`npm install`, `npx playwright install chromium`, then `npm run e2e`; script in
`tools/e2e.js`) covers sample data, every tab, recording a payment, importing
made-up workbooks into a folder and reopening it. The workbook builders are
shared in `test/fixtures.js`.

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
| `js/crypto.js`    | Encryption of `members.json` and `payments.json`, which is mandatory for GitHub storage (and not available for folder or file storage). Opening a GitHub repository with plain data, or a new one, asks for a passphrase first and saves encrypted at once (`openLoaded`); `filesToSave` refuses to write plain data to GitHub; Settings only offers Change passphrase. AES-256-GCM, key from the passphrase with PBKDF2-SHA256 (600,000 rounds, one random salt per dataset, fresh IV per encryption, file name authenticated). Each encrypted file is an envelope `{ format, version, encrypted: { cipher, kdf, iterations, salt, iv, data } }`; `settings.json` stays plain. `Cryptor.seal` returns the same envelope for unchanged text, so unchanged files are not re-committed. `app.js` unlocks on open (`unlock`, `openLoaded`) and seals on save (`filesToSave`). No passphrase recovery; DOM-free and unit tested |
| `js/github.js`    | `GitHubStore` (`canWrite` is false for a read-only token, from the repo's `permissions.push`; `app.js` then sets `state.readOnly`, hides `.write` buttons, locks edit dialogs and Settings, and `changed()`/`saveNow()` do nothing): reads and writes the three files in a private GitHub repo with a fine-grained token. One commit per save through the Git Data API (trees, commits, then moving the branch ref with `force: false`); if the branch moved since the data was loaded the save fails with `error.conflict` instead of overwriting. DOM-free with an injectable `fetch`; unit tested against `test/fakegithub.js`, an in-memory fake of the API (also used by `tools/e2e.js`) |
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
- **Juniors turning 18:** a junior (`type` J, with a full `dob`) who is 18 on or
  before 1 January inside a membership year is a senior for that year: they
  pay the senior club sub and the indoor sub, and an indoor setting of `Free`
  counts as `Y` (`N` stays `N`). Worked out from the date of birth by
  `C.forYear` / `C.seniorFromYear`; the stored record stays J, so earlier years
  are unchanged. Born 1 Jan 2009 means senior from year 2027; born 2 Jan 2009
  means 2028. A junior with no date of birth stays a junior, so check the DOBs.
  Nobody needs to edit the record, but its type is not rewritten to S.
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
- **Re-importing the member list** offers *Update existing members* (the
  default once members exist) or *Replace the whole list*. Update uses
  `C.mergeMembers`: matches by BMFA number, then name; takes non-empty values
  from the file; keeps members and fields the file lacks; lists every change
  before you confirm. Ambiguous names are added as new and flagged. Replace
  re-links payments by BMFA number or name. The merge UI is not yet covered by
  `tools/e2e.js` (the logic is unit tested).
- **Several users.** Folder mode is single user: two people saving to a shared
  drive would overwrite each other. GitHub mode detects this and refuses the
  second save (Reload from GitHub), but there is no merge of the two edits.
- **GitHub mode and personal data.** Member data (including juniors' dates of
  birth and parents' contacts) is encrypted before it goes to GitHub, but any
  commits made before encryption was turned on still hold it readable in the
  history; the README explains how to clear that (new repo, delete the old).
  The passphrase can't be recovered. The token is
  stored in `localStorage` (plain text, per browser origin), so a leaked or
  shared browser profile exposes it; on GitHub Pages the origin is shared with
  the account's other Pages sites. Check this suits the club's privacy notice.
  It needs a connection (no offline use), and each save is a commit, hence the
  5 second autosave delay.
- **GitHub Pages:** live at https://jonsole.github.io/club-membership/ (served
  from `main`, root; every push to `main` redeploys). Only the code is public;
  member data stays in the separate private, encrypted data repository. There
  is a phone layout (`@media (max-width: 720px)` at the end of `css/style.css`).
  On a phone use GitHub storage; folder storage needs Chrome/Edge on a computer.

## Suggested next steps

1. Ask the user how the club counts new members (see above).
2. Consider recording BMFA outgoings and a reconciliation report.
3. Add a merge re-import step to `tools/e2e.js`.
