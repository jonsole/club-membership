# Club Membership

A browser app for managing a model flying club's members, subscriptions and
payments. It is built around the club's existing spreadsheets: the membership
list (Current, Not Renewed, Left and Historical sheets) and the yearly receipts
workbook (BACS and cheques, cash).

All data lives in three JSON files in a folder you choose:

| File            | Holds                                                           |
| --------------- | --------------------------------------------------------------- |
| `members.json`  | Everyone on the list, with their status, type, BMFA details     |
| `payments.json` | Every receipt, split into Club sub, Indoor sub, BMFA sub, …     |
| `settings.json` | Club name, membership year, fees, payment items and methods      |

There is no server and no account. Nothing leaves your computer.

## Using it

1. Open `index.html` in **Chrome** or **Edge** (double-click it).
2. Click **Choose folder…** and pick an empty folder for the club data, for
   example `Documents/Club data`. Next time, click **Reopen**.
3. On the **Import** tab, load the membership workbook (`.xlsx`), then the
   payments workbook for the year. Check the item totals against the
   spreadsheet's own column totals before confirming.
4. Check the fees on the **Settings** tab.

Changes save to the folder as you go. Before the first save of each session
the previous files are copied into a `backups` subfolder, so a mistake can
always be undone by copying a backup back.

In Firefox or Safari the page can't write to a folder, so you open the three
files and click **Download files** after making changes. Use Chrome or Edge if
you can.

### Using a private GitHub repository instead

The three files can live in a **private** GitHub repository, so the data can be
used from any device (including a phone) and every save is a commit you can
roll back. On the start screen choose **Connect** under *Open from a private
GitHub repository*, enter `owner/name` and paste an access token.

- Use a separate repository that holds only the data, never this code repository.
- Create a *fine-grained* token (GitHub → Settings → Developer settings),
  limited to that one repository, with **Contents: read and write**, and an
  expiry date.
- A token with **Contents: read-only** also works: the app opens in **Read only**
  mode, where you can browse, filter and export but not add, edit, import or
  change the passphrase. Good for a phone or a committee member who only looks
  things up. (The passphrase is still needed to open the data.)
- **Settings → Export data** downloads an unencrypted copy as three JSON files (members, payments, settings), for backups or to open from files. It works in read-only mode too. Keep those files safe: they are readable by anyone.
- The token is kept in this browser only. On a shared computer use
  **Forget token**.
- Changes save about 5 seconds after you stop editing (or click **Save now**).
  If someone else saved first, your save is refused and you can **Reload from
  GitHub**; unsaved changes are lost.

**Encryption is always on for GitHub.** Members and payments are encrypted with
a passphrase before they are saved to GitHub, so a leaked token or a repository
made public by mistake exposes nothing readable. The first time you connect a
new repository the app asks you to choose the passphrase; connecting one that
holds plain data converts it at once. You enter the passphrase each time you
open the data, and can change it in Settings → *Data encryption*. There is no
way to turn it off or to save plain data to GitHub. Folder and file storage are
not encrypted. **If you lose the passphrase the data cannot be recovered**, so
keep it in a password manager and keep an unencrypted export somewhere safe.

**Removing old readable copies.** Commits made before encryption still contain
readable data, and deleting a file does not remove it from history. To get rid
of it:

1. Open the repository in the app and set the passphrase (this converts the
   current files to encrypted).
2. Create a *new* private repository with a README.
3. On github.com download `members.json`, `payments.json` and `settings.json`
   from the old repository (they are now encrypted) and upload them to the new
   one.
4. Connect the app to the new repository and check it opens with your passphrase.
5. Delete the old repository (Settings → Danger zone).
6. Delete other readable copies: the old data folder and its `backups` folder,
   downloaded JSON files, exported CSVs, and any cloud-drive copies.

Click **Try it** on the start screen to look around with made-up data.

### Keeping the data safe

The JSON files contain members' personal details. Keep the data folder
somewhere private and backed up (for example a personal OneDrive, Google
Drive or Dropbox folder). **Don't put it in this repository.**

## What it does

- **Members**: search and filter by status, type, indoor flyer and dues. Each
  row shows club and indoor subs paid against what's due for the selected
  membership year. Click a member to edit them and see their payments.
- **Payments**: record receipts with the same columns as the spreadsheet.
  "Fill in subs owed" fills the club and indoor amounts the member still owes.
  Payments can be made by one person for another: set **From** to the payer
  and **Member** to who it's for.
- **Reports**: subs paid and owing, membership numbers (retained and new, by
  type), receipts by item, by month and by method, BMFA memberships ending
  before the year end, and payments not yet linked to a member. Copy email
  lists (all members, members owing, indoor flyers, juniors' parents).
- **Export**: members, payments and the owing list export to CSV, which opens
  in Excel.

### How dues are worked out

- The membership year runs from the month set in Settings (December by
  default) and is named after the year it ends in: 1 Dec 2026 to 30 Nov
  2027 is **2027**. A payments workbook titled “'25-'26” imports as 2026.
- Each member owes the club sub for their membership type, plus the indoor
  flyer sub if their Indoor setting is `Y` (`Free` and `N` owe nothing).
- New members, meaning a joining date within the year, pay a twelfth of the
  club sub for each month left, counting the month they join, rounded to whole
  pounds. Their indoor sub comes from the month table in Settings.
- Only payments recorded against that membership year count towards it.
- Fees can change: add a fee schedule for the new year, and earlier years keep
  the fees that applied then.

## Development

Plain JavaScript with no build step and no dependencies. The `.xlsx` reader
(`js/xlsx.js`) uses the browser's built-in decompression.

| File              | What                                                  |
| ----------------- | ----------------------------------------------------- |
| `js/core.js`      | Data model: dates, money, dues, reports, CSV, files   |
| `js/importer.js`  | Reads the club's membership and payments workbooks    |
| `js/xlsx.js`      | Minimal `.xlsx` reader                                |
| `js/storage.js`   | Folder / file / sample-data storage                   |
| `js/crypto.js`    | Optional passphrase encryption (AES-GCM, PBKDF2) for GitHub storage |
| `js/github.js`    | Private GitHub repository storage (one commit per save) |
| `js/app.js`       | The user interface                                    |
| `js/sample.js`    | Made-up demo data                                     |

`core.js`, `importer.js` and `xlsx.js` don't touch the DOM and are unit tested
with Node (18 or later):

```sh
npm test
```

To serve over HTTP instead of opening the file directly: `npx serve` or
`python3 -m http.server`.
