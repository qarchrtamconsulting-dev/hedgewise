# Live link from the Google Sheet

`sheetsync.js` + `Code.gs` are pasted, in that order, into one Apps Script file inside the Arbitrage sheet
(Extensions → Apps Script), with the Supabase anon key and the sync secret filled in at the top of `Code.gs`.
`install()` switches it on. Every minute it reads the AS6 tab and, when something changed, calls
`sheet_sync()` (see `supabase/sheet_sync.sql`). It only reads the sheet.

Hedgewise applies changes only when `sheet_sync_config.apply_enabled` is true; before that every push is a
dry run logged in `sheet_sync_runs`. The secret is never stored here: only its hash is in the database.
