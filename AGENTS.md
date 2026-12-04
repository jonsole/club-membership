# Club Membership

Browser app for a model flying club's members and payments. Plain JavaScript, no build step, no dependencies. Read `README.md` first, then `docs/HANDOFF.md` for the current state, club rules and open questions.

- Run: open `index.html` in Chrome/Edge, or `python3 -m http.server`.
- Tests: `npm test` (`node --test`). `js/core.js`, `js/importer.js` and `js/xlsx.js` are DOM-free and unit tested; keep logic there and UI in `js/app.js`.
- Scripts are classic (UMD-style), not ES modules, so the page works from `file://`.
- Money is integer pence; dates are ISO `YYYY-MM-DD`; a membership year is named by the calendar year it starts in.
- Never commit real member data (JSON data files, spreadsheets). Tests use made-up data only.
