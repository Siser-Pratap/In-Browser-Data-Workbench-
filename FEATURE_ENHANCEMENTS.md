# Feature enhancements

Ideas from an audit of commit `0904eca`, 18 December 2026. They come from three places: API features with no screen yet, open items in [plan/](plan/overview.md), and gaps found while testing.

Fix the high-severity items in [BUGS.md](BUGS.md) first. Several ideas here build on them.

**Size:** S = one or two files. M = several files in one app. L = web and API together, or a new subsystem.

## Recommended order

| Order | Enhancement | Size | Why now |
|---|---|---|---|
| 1 | [Run the statement under the cursor](#1-run-the-statement-under-the-cursor) | S | Expected in any SQL editor, and the helper code exists |
| 2 | [Warn before replacing work](#2-warn-before-replacing-work) | M | Prevents the most painful kind of mistake |
| 3 | [Keep derived tables after a reload](#5-keep-derived-tables-after-a-reload) | M | Today a refresh loses cleaned data |
| 4 | [Working email and password reset](#8-working-email-and-password-reset) | M | Accounts aren't usable for real people without it |
| 5 | [Insights panel](#9-insights-panel) | M | The API is ready, and the plan calls it the one remaining gap |
| 6 | [Manage workspaces and share links](#12-manage-workspaces-and-share-links) | M | Mostly screens over existing endpoints |

---

## Quick wins

### 1. Run the statement under the cursor
**Size: S.** Pressing Run on a script with several statements gives an error today. `statementAt` in [statements.ts](apps/web/src/lib/sql/statements.ts) already finds the statement at the cursor, but nothing uses it. Use it when nothing is selected, and add "Run all". Fix bug 56 first.

### 2. Warn before replacing work
**Size: M.** Show an "unsaved changes" marker next to the workspace name. Ask before opening a workspace over unsaved work or replacing a table that already exists. A short Undo would cover dropped tables and closed tabs.

### 3. Smaller editor and grid improvements
**Size: S each.**
- Copy a cell, row or column from the grid.
- Export results to Excel; the spreadsheet library is already included.
- Show how long a query has been running.
- Reopen a closed tab, and duplicate or reorder tabs.
- Filter a column from its header.

### 4. Better charts
**Size: S to M.**
- Group dates by day, week, month or year. Today each timestamp is its own point.
- Offer quick date ranges such as "last 30 days" on dashboards.
- Choose the sort order, and show "top N of M" when data is cut off.
- Click a chart segment to filter the whole dashboard.

---

## Working with data

### 5. Keep derived tables after a reload
**Size: M.** Only imported files are restored. Tables from `CREATE TABLE AS`, "Save as table" and column edits disappear. Either save them as Parquet in browser storage, or record the SQL steps and replay them. Replaying also gives users a visible history of how a table was made.

### 6. More ways to bring data in
**Size: M.**
- Load from a URL. Make it clear that this contacts another server.
- Paste a table from a spreadsheet.
- Import several sheets, or many files with the same columns into one table.
- Change column types in the import dialog.
- Show a progress bar for large files.

### 7. Server compute for large files
**Size: L.** The API can store uploads and run queries on them, but the web app has no upload button and no "Browser / Server" choice. [plan/backend/phase3.md](plan/backend/phase3.md) lists this picker as frontend work. Bugs 12, 33, 34 and 35 must be fixed first. Uploading must stay clearly opt-in, because the product promises that data stays local.

---

## Accounts

### 8. Working email and password reset
**Size: M.** Connect an email provider and add the `/verify-email` and `/reset-password` pages that the links already point to. Then add the Google and GitHub buttons (after bug 13), plus an account page for changing a password, seeing storage used and deleting the account. The API already supports usage and deletion.

---

## AI

### 9. Insights panel
**Size: M.** The API can already produce ranked insights, cleaning suggestions and chart recommendations from a table's profile. [plan/frontend/phase4.md](plan/frontend/phase4.md) lists the panel as "the one remaining gap". Show each insight with a button that runs its check query, and give cleaning suggestions Preview and Apply buttons. The web type for insights says `title` while the API sends `headline`, so align them first.

### 10. A more useful analyst
**Size: M.**
- Draw proposed charts in the chat, with "Add to dashboard". Today it shows only "Chart proposed: bar".
- Show starter questions before the first message (bug 45).
- Tell the analyst about tables imported after the chat began.
- Save conversations with the workspace. This is an open item in [plan/ai/phase3.md](plan/ai/phase3.md).
- Summarise older messages so long chats stay within the token budget.

### 11. More evaluation cases
**Size: M.** The plan aims for about 60 question-to-SQL cases; it records 6 so far. Add cases for joins, dates and ambiguous questions, and record scores over time so prompt changes can be compared.

---

## Sharing

### 12. Manage workspaces and share links
**Size: M.** The API can rename and delete workspaces, but the app offers neither. Add both, plus a restore endpoint: deleted workspaces are kept for 30 days with no way to bring them back. For share links, show the current link, allow revoking it, and add an optional expiry date.

### 13. Shared dashboards that show data
**Size: L.** Someone opening a share link sees saved queries and settings but no charts, because the data stays with the owner. Let the owner include small chart results as an explicit choice, or let the visitor load a matching file and see the dashboard fill in.

### 14. Team access
**Size: L.** The database has viewer and editor roles, but no way to invite anyone. Add invitations, a member list and a screen for the activity log, which is already recorded. Make conflict detection work first (bug 5).

---

## Running it in production

### 15. Shared state in Redis
**Size: M.** Rate limits, AI budgets and chat sessions live in each process's memory. They reset on restart and don't work across several servers. Redis is already in the stack.

### 16. Monitoring and deployment
**Size: L.** Still open in [plan/backend/phase3.md](plan/backend/phase3.md): tracing, error tracking, alert rules, a hosting target, automated deployment, a staging environment and a runbook. Start with error tracking and alerts on stuck jobs.

### 17. Offline use
**Size: M.** The engine already runs locally, so an installable version that opens without a connection would suit the privacy message well. It needs a service worker that stores the DuckDB files, which are large.

---

## Engineering quality

### 18. Tests that check real results
**Size: M.** Most serious bugs passed the test suite because tests compare SQL text or check that a chart exists. Run generated SQL against the bundled DuckDB in the unit tests, and compare displayed numbers in the end-to-end tests.

### 19. Upgrade DuckDB-WASM
**Size: M.** The bundled engine is DuckDB 1.1.1, while the API locks 1.5.4. The same SQL can therefore behave differently in the browser and on the server. Upgrade once the tests in item 18 exist.

### 20. One source for shared types
**Size: S.** API types are generated, but the AI event types are written by hand and have already drifted (`title` and `headline`). Generate them too, and fail the build when they differ.
