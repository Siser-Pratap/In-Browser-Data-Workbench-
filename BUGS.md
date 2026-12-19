# Bug report

Audit of commit `0904eca` (branch `portfolio-cleanup`), 18 December 2026. No code was changed.

**Re-checked** at commit `d2e9f04` (branch `bugs`), 18 December 2026: the code in `apps/web/src` and `apps/api/src` is identical to the audited version, so all 57 original bugs are still open. Bug 58 is new.

All existing checks pass: 231 web unit tests, 253 API tests, type check and both linters. None of the bugs below is caught by a test today.

## How to read this

Each bug says how it was confirmed:

| Label | Meaning |
|---|---|
| **Browser** | Seen happening in Chrome, running a copy of the app (with the real API where needed) |
| **Run** | Reproduced by a script or test that calls the project's own code or its bundled DuckDB build |
| **Read** | Found by reading the code, not reproduced |

**Not tested:** PostgreSQL, Redis, real S3 or MinIO, live Gemini calls, real Google or GitHub sign-in, production builds, Safari and Firefox.

## Fix these first

| # | Problem | Why it comes first |
|---|---|---|
| [1](#1-sums-and-decimals-show-4-bytes-and-charts-come-out-blank) | Sums and decimals show `[4 bytes]`, and many charts are blank | Breaks the core feature for almost every user |
| [2](#2-every-histogram-fails) | Every histogram fails | The chart type has never worked on this DuckDB version |
| [3](#3-importing-several-files-overwrites-the-first-one) | Importing several files overwrites the first | Data loss |
| [4](#4-copy-into-my-workbench-deletes-the-visitors-dashboards) | "Copy into my workbench" deletes the visitor's dashboards | Permanent data loss |
| [5](#5-cloud-saves-silently-overwrite-newer-work) | Cloud saves silently overwrite newer work | Data loss |
| [12](#12-the-server-sql-guard-can-be-bypassed) | The server SQL guard can be bypassed | Must be fixed before server compute is switched on |
| [13](#13-oauth-sign-in-links-to-unverified-accounts) | OAuth sign-in links to unverified accounts | Must be fixed before OAuth is switched on |

---

## High: core features and data loss

### 1. Sums and decimals show `[4 bytes]` and charts come out blank
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests.

**Browser** · [arrow.ts:171](apps/web/src/lib/engine/arrow.ts#L171), [engine.ts:113](apps/web/src/lib/engine/engine.ts#L113)

With the sample data, `SELECT sum(quantity) FROM orders` shows `[4 bytes]` instead of `29128`. DuckDB returns integer sums and all DECIMAL values as big-number arrays, and `normalizeValue` treats any array as raw bytes.

It spreads widely:
- Any DECIMAL column, or a sum of integers or decimals, is unreadable in the grid.
- Charts receive `null` and draw nothing. The chart builder sums by default, so even `SELECT region, count(*) … GROUP BY region` opens as an empty bar chart.
- The AI analyst reads its results through the same code, so it would receive `[4 bytes]` too (read).

The end-to-end test for "Big number" runs this exact kind of query but never checks the number.

**Fix:** call `db.open({ query: { castDecimalToDouble: true } })` after `instantiate`. I tried this on a copy and the grid showed `29128` and `2250`. Values above about 9 quadrillion lose exact digits; to keep them, convert the arrays to text using the column's scale instead. Add a test that checks the displayed number.

### 2. Every histogram fails
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests.

**Browser** · [compile.ts:114](apps/web/src/lib/charts/compile.ts#L114)

The query uses `width_bucket`, which doesn't exist in the bundled DuckDB 1.1.1. The user sees "Scalar Function with name width_bucket does not exist". The unit tests only compare the SQL text, so they pass.

Once that is fixed, a second bug appears: dashboard filters apply to the bucket range but not to the rows counted (read).

**Fix:** work out the bucket with arithmetic. This version ran correctly on DuckDB-WASM and puts the maximum value in the last bucket:

```sql
bounds.lo + least(floor((v - bounds.lo) / nullif(bounds.hi - bounds.lo, 0) * bins), bins - 1)
          * (bounds.hi - bounds.lo) / bins
```

If all values are equal the result is `NULL`, so handle that case. Apply the filter to the counted rows too.

### 3. Importing several files overwrites the first one
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests.

**Browser** · [page.tsx:212](apps/web/src/app/page.tsx#L212), [ImportDialog.tsx:42](apps/web/src/components/ingest/ImportDialog.tsx#L42)

Select `first.csv` and `second.csv` together. The second dialog is titled "Import second.csv" but still has the table name `first`. Accepting it replaces the first table, leaving one table instead of two.

**Fix:** give the dialog a key that changes for each queued file, so its state resets.

### 4. "Copy into my workbench" deletes the visitor's dashboards
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests.

**Browser** · [w/[token]/page.tsx:214](apps/web/src/app/w/%5Btoken%5D/page.tsx#L214), [dashboards.ts:186](apps/web/src/stores/dashboards.ts#L186)

The shared page never loads the visitor's dashboards, so it merges the shared ones into an empty list and saves that over the browser's storage. In the test, the visitor's own dashboard was gone afterwards. The comment above the function promises the opposite.

**Fix:** `await useDashboardStore.getState().load()` first. Better still, have `replaceAll` refuse to run before loading, and add a separate `append`.

### 5. Cloud saves silently overwrite newer work
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests.

**Browser** · [main.py:110](apps/api/src/app/main.py#L110), [workspaces.ts:51](apps/web/src/lib/api/workspaces.ts#L51)

Two sessions open the same workspace. B saves, then A saves an older version: A gets a success message and B's work is gone. The API sends an `ETag` for conflict detection, but CORS doesn't expose it to the browser. The app always reads `null` and never sends `If-Match`.

**Fix:** add `expose_headers=["ETag"]` to the CORS settings. Then fix these, which the missing header currently hides:
- Creating or revoking a share link changes the ETag, so the user's next save fails with a false conflict (run).
- Closing the conflict dialog with Escape or the X counts as "Discard mine" and throws away the user's work (read, [WorkspaceSwitcher.tsx:179](apps/web/src/components/cloud/WorkspaceSwitcher.tsx#L179)).
- The version check and the write aren't atomic, so two saves at the same moment can both pass (read, [workspace_service.py:204](apps/api/src/app/services/workspace_service.py#L204)).

### 6. Cloud saves and file exports leave out dashboards
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests.

**Browser** · [cloud.ts:63](apps/web/src/stores/cloud.ts#L63), [WorkbenchFileMenu.tsx:43](apps/web/src/components/workbench/WorkbenchFileMenu.tsx#L43)

Dashboards load only when the Dashboards view (or "Add to") is opened. After a reload, creating a cloud workspace or exporting a `.dwb.json` before that produces a file with zero dashboards and a success message. Opening that workspace later would then clear the local copies too (read).

**Fix:** load dashboards at startup next to `loadHistory()` in [page.tsx:77](apps/web/src/app/page.tsx#L77).

### 7. Opening a cloud workspace replaces local work without asking
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests.

**Browser** · [cloud.ts:87](apps/web/src/stores/cloud.ts#L87)

All open tabs and dashboards are replaced with no warning. The app also forgets which workspace was open after a reload. Edits made after a reload therefore can't be saved back: the only way to reselect the workspace is to open it, which overwrites those edits.

**Fix:** remember the open workspace and its version, and ask before replacing unsaved work.

### 8. Starting a second query makes the first one fail
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests.

**Browser** · [engine.ts:154](apps/web/src/lib/engine/engine.ts#L154)

Run a long query, then run another in a new tab. The first ends with "Query failed" and no explanation. Run alone, the same query succeeds. All queries share one database connection.

**Fix:** use one connection per running query, or queue them visibly.

### 9. The Stop button doesn't stop the query
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests.

**Browser** · [engine.ts:158](apps/web/src/lib/engine/engine.ts#L158)

Stop on a 14-second query had no effect: it ran to the end, and the complete answer was labelled "stopped — partial results". I tested one heavy cross join; queries that stream rows as they go may stop sooner.

**Cause:** there are two. The engine records the running query only after `send()` returns, so `cancel()` finds nothing to cancel. Swapping those two lines isn't enough: in a test, the query was then marked cancelled, but still only after about 14 seconds.

**Fix:** record the query before `send()`, and offer a forced stop that restarts the worker and reloads tables from browser storage. Set the "partial" label only when the engine confirms a cancel.

### 10. Columns with the same name show the same value
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests.

**Run** · [arrow.ts:93](apps/web/src/lib/engine/arrow.ts#L93)

Rows are read by column name, so duplicates collapse. The app's own join builder generates `SELECT l.*, r.*`, which triggers this: a join of `left` and `right` values shows `left` twice. The user gets wrong data with no warning.

**Fix:** read values by column position. Have the join builder rename clashing columns.

### 11. Text filters fail on `_`, `%` and `\`
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests.

**Run** · [transform.ts:128](apps/web/src/lib/sql/transform.ts#L128)

"Contains `user_id`" returned 0 of 72 matching rows; "contains `user`" returned all 72. The filter escapes the underscore with a backslash but never tells DuckDB that backslash is the escape character.

**Fix:** add `ESCAPE '\'` to the three `ILIKE` clauses. Checked against the bundled DuckDB.

---

## High: security

Bug 12 matters once server compute (S3) is enabled, and bug 13 once OAuth is configured.

### 12. The server SQL guard can be bypassed
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests.

**Run** · [sql_guard.py:88](apps/api/src/app/compute/sql_guard.py#L88), [engine.py:98](apps/api/src/app/compute/engine.py#L98)

The guard collects CTE names from the whole statement and ignores scope. If a nested subquery defines a CTE with the same name as an outer table reference, the outer one is trusted too. DuckDB treats a quoted file path as a table, so a query accepted by the guard read a local file outside its datasets. The same gap should reach S3 objects through the worker's credentials (not tested).

Three related gaps:
- **The guard ignores scalar functions.** `SELECT current_setting('s3_secret_access_key')` passes, and DuckDB returned the (fake) secret I had set.
- **Dataset names aren't escaped.** [engine.py:138](apps/api/src/app/compute/engine.py#L138) puts the name into `CREATE VIEW "…"` but only blocks single quotes. The guard stopped this on its own; combined with the CTE gap, it read the outside file.
- **The documented second layer is missing.** The guard's docstring says external access is restricted in `engine.py`. That file says it isn't.

**Fix:** resolve CTEs by scope, allow only known functions, use generated view names, and limit file access with DuckDB's allowed-paths settings. Give the worker credentials for only the objects a job needs.

**Not done in code:** limiting the worker's S3 credentials to the objects a job needs is an infrastructure (IAM) change. The new `allowed_paths` lockdown was tested with local files only, not against S3/MinIO.

### 13. OAuth sign-in links to unverified accounts
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests.

**Run** (linking function only) · [oauth_service.py:44](apps/api/src/app/services/oauth_service.py#L44)

Someone can register with another person's email and their own password. When the real owner later signs in with Google or GitHub, the accounts are linked and the first password still works. Google's `email_verified` value isn't checked, and neither is whether the account is active (read).

**Fix:** link only when both emails are verified. Otherwise remove the old password and sessions first.

### 14. Generated SQL can read outside URLs
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests.

**Run** (validator only) · [validator.py:73](apps/api/src/app/ai/validator.py#L73)

The AI validator skips table functions, so `SELECT * FROM read_csv('https://…')` passes as using "known tables". A prompt injection hidden in a data cell could try to send data out through a URL. Whether the request leaves the browser depends on DuckDB-WASM and the browser's cross-origin rules, which I didn't test.

**Fix:** reject table functions except `range`, `generate_series` and `unnest`, as the server guard does.

### 15. The spreadsheet library has known vulnerabilities
**Fixed** on branch `claude/clever-turing-4m7s1x`: upgraded to `xlsx` 0.20.3 from SheetJS's site, with tests.

**Read** · [package.json:42](apps/web/package.json#L42)

`xlsx` 0.18.5 is affected by CVE-2023-30533 (prototype pollution, fixed in 0.19.3) and [CVE-2024-22363](https://cdn.sheetjs.com/advisories/CVE-2024-22363.html) (slow regular expressions, fixed in 0.20.2). It parses files that users open. [The npm package is no longer maintained](https://advisories.gitlab.com/pkg/npm/xlsx/CVE-2024-22363/), so the fix has to come from SheetJS's own download site.

---

## Medium: web app

### 16. Dashboard filters break charts without that column
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests.
**Browser** · [DashboardView.tsx:234](apps/web/src/components/dashboards/DashboardView.tsx#L234)

Filtering by `region` makes a chart without `region` show an error. It should be left unfiltered, as the code comments say. `filtersFor` exists but is only used for the "filtered" badge, and there it checks the wrong column names. Dashboard exports have the same problem (read). **Fix:** apply `filtersFor` to the source query's columns before compiling.

### 17. Date filters leave out most of the last day
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests.
**Run** · [compile.ts:139](apps/web/src/lib/charts/compile.ts#L139)

A range of 30–31 January returned 25 hourly rows instead of 48, because "To" means midnight at the start of that day. **Fix:** use `>= from AND < to + 1 day`.

### 18. Excel dates can shift by a day
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests.
**Run** · [xlsx.ts](apps/web/src/lib/files/xlsx.ts)

With the computer set to India time, a cell showing 1 January 2024 is imported as `2023-12-31T18:29:50Z`. New York gives 5 a.m. on the correct day; UTC is correct. **Fix:** build the date from its local parts instead of calling `toISOString()`.

### 19. Text-only CSVs lose their header row
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests.
**Browser** · [csv.ts](apps/web/src/lib/files/csv.ts)

`name,city / Asha,Pune` imports with columns `column0, column1` and the header as a data row. The header check requires a number in row two, and the wrong guess overrides DuckDB's own detection. **Fix:** let DuckDB decide unless the user changes the checkbox.

### 20. The chart keeps showing the old query
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests.
**Browser** · [ResultsPanel.tsx:184](apps/web/src/components/results/ResultsPanel.tsx#L184)

After a tab's query is edited and re-run, its chart still uses the first query. The grid and chart disagree, and the column pickers go blank. **Fix:** update the chart's query on each successful run, and reset columns that no longer exist.

### 21. Renaming a table breaks its preview and is undone by a reload
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests.
**Browser** · [SchemaExplorer.tsx:290](apps/web/src/components/schema/SchemaExplorer.tsx#L290)

The preview stays on "Loading preview…" forever, and after a reload the old name is back. Only the engine is told about the rename. Column edits are lost on reload in the same way (read). **Fix:** update the dataset list, active table and stored manifest together.

### 22. New tables don't appear, and vanish on reload
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests.
**Browser** · [tabs.ts:144](apps/web/src/stores/tabs.ts#L144), [tools.ts:122](apps/web/src/lib/ai/tools.ts#L122)

After `CREATE TABLE … AS`, the table is missing from the sidebar, because running a query never refreshes the table list. The analyst has the same problem: it expects no result columns, but DuckDB returns a `Count` column. Derived tables are also gone after a reload, with no warning. **Fix:** refresh the list after any statement that isn't a plain `SELECT`. See enhancement 5 for saving them.

### 23. Scripts with more than one statement fail
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests. Statements before the last run to completion (only the last can be stopped mid-scan).
**Browser** · [tabs.ts:158](apps/web/src/stores/tabs.ts#L158)

`SELECT 1; SELECT 2` gives "PendingQuery can only take a single statement". The Run button also ignores selected text, although its tooltip says it runs the selection; only the keyboard shortcut does (read, [SqlWorkbench.tsx:55](apps/web/src/components/workbench/SqlWorkbench.tsx#L55)).

### 24. A comment at the end of a query breaks export and charts
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests.
**Browser** (export), **Run** (charts) · [engine.ts:447](apps/web/src/lib/engine/engine.ts#L447), [engine.ts:475](apps/web/src/lib/engine/engine.ts#L475)

Exporting `SELECT * FROM t -- note` fails because the comment hides the closing bracket. Charts fail when a comment follows the semicolon. **Fix:** put the closing bracket on a new line, and strip trailing comments along with the semicolon.

### 25. Two open tabs can sign the user out
**Fixed** on branch `claude/clever-turing-4m7s1x` with the Web Locks API, with tests.
**Browser** · [auth_service.py:132](apps/api/src/app/services/auth_service.py#L132)

Reloading two tabs together makes both use the same refresh token. The second use looks like theft, so the whole session is revoked: one tab signs out at once and the other at its next refresh. **Fix:** share the refresh across tabs with the Web Locks API, or accept a just-used token for a few seconds.

### 26. The analyst gets stuck after Stop
**Fixed** on branch `claude/clever-turing-4m7s1x`: a new message answers the stopped turn's tool calls as cancelled. With tests.
**Run** (server side) · [analyst.ts:109](apps/web/src/stores/analyst.ts#L109)

If Stop is pressed while the analyst is running queries, every later question gets "This turn is waiting for tool results" until the user starts a new chat. **Fix:** send "cancelled" results on Stop, or let a new message cancel the pending turn.

### 27. "Fix with AI" can erase the rest of the editor
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests.
**Read** · [SqlWorkbench.tsx:84](apps/web/src/components/workbench/SqlWorkbench.tsx#L84)

If only a selection was run, accepting the AI fix or "Put this SQL back in the editor" replaces the whole tab with that fragment. Undo works. Error underlines also use the selection's line numbers, so they land on the wrong line.

### 28. Managing share links needs a new link
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests.
**Browser** (missing option), **Read** (effect) · [ShareDialog.tsx](apps/web/src/components/cloud/ShareDialog.tsx)

Reopening the dialog offers only "Create link". Creating one replaces the old link, so people holding it lose access. There is no way to see or revoke the current link otherwise.

### 29. A failed re-import deletes the stored copy
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests.
**Read** · [datasets.ts](apps/web/src/stores/datasets.ts)

New bytes are written over the old file before the import runs, and the file is deleted if the import fails. The old table works until the next reload, then it is gone. **Fix:** write to a temporary name and swap after success.

### 30. Creating a workspace hides save failures
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests.
**Read** · [WorkspaceSwitcher.tsx:105](apps/web/src/components/cloud/WorkspaceSwitcher.tsx#L105)

If the first save fails, the user still sees "Created". If creation itself fails, no message appears.

---

## Medium: API

### 31. Emails are never sent
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests: emails go out over SMTP once `SMTP_HOST` (and its companions in `.env.example`) is set, and the web app has `/verify-email` and `/reset-password` pages. Without SMTP nothing is delivered; development logs the links, and the in-memory outbox is capped at 20.
**Run** · [email_service.py:19](apps/api/src/app/services/email_service.py#L19)

Verification and password-reset emails are only logged, without the link, so a user who forgets their password can't recover the account. The links also point to `/verify-email` and `/reset-password`, and the web app has no such pages. Every message, including its reset token, stays in memory until the process restarts.

### 32. Rate limits and the AI budget are easy to avoid
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests. The container now trusts `X-Forwarded-For` only from `FORWARDED_ALLOW_IPS` (default `127.0.0.1`): set it to the load balancer's address when deploying. Signed-out AI callers are bucketed by address.
**Run** · [Dockerfile:74](apps/api/Dockerfile#L74), [deps.py:63](apps/api/src/app/core/deps.py#L63), [auth.py](apps/api/src/app/routers/auth.py)

- The container trusts any `X-Forwarded-For`, so a caller can pretend to be a new address each time, unless a proxy in front removes the header.
- Signed-out users are counted by the `X-User-Id` header they send. Changing it gives a fresh AI budget, and using someone else's ID spends theirs.
- `/refresh`, `/verify-email` and `/password/reset` have no limit: 30 rapid calls to each, none refused.

### 33. Crashed jobs lock users out of server compute
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests.
**Run** · [job_service.py:97](apps/api/src/app/services/job_service.py#L97)

Jobs left as "running" or "queued" by a crash are never cleaned up. Two of them, dated 30 days ago, still blocked new jobs after the cleanup tasks ran. **Fix:** fail jobs that have run well past the timeout.

### 34. Cancelling a running job doesn't hold
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests.
**Run** · [job_service.py:166](apps/api/src/app/services/job_service.py#L166)

When the job finishes, its status changes from "cancelled" to "succeeded". **Fix:** check for cancellation before recording the result, and interrupt the query.

### 35. Storage limits and cleanup have gaps
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests. Adds migration 0006 (`datasets.pending_storage_key`): a re-upload is held there until it completes.
**Run** unless noted · [datasets.py](apps/api/src/app/routers/datasets.py), [workspace_service.py](apps/api/src/app/services/workspace_service.py), [workspace_children.py](apps/api/src/app/routers/workspace_children.py)

- **Size limit:** a 9,000-byte file was accepted with a 5,000-byte limit after declaring 10 bytes.
- **Quota:** a workspace save overwrites the measured file size with whatever the client sends. The web app sends none, which would count the file as zero (read).
- **Repeat calls:** retrying `upload-complete` counts the same file twice and can fail with "quota exceeded".
- **Leaks:** deleting a dataset leaves its file in storage. Deleting an account leaves its query results there too (read).
- **Re-uploads:** the old file is deleted before the new one arrives, so an abandoned upload leaves the dataset pointing at nothing.

### 36. AI streams can end without an error message
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests.
**Run** · [chat_service.py:151](apps/api/src/app/ai/chat_service.py#L151)

If the daily budget runs out partway through an answer, the stream breaks off without the `error` event the app expects. Only Gemini API errors are handled.

### 37. Health checks and metrics hide failures
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests. `/metrics` now needs `METRICS_TOKEN` (sent as a bearer token), and is off outside development when that is unset.
**Run** · [health.py:16](apps/api/src/app/routers/health.py#L16), [metrics.py](apps/api/src/app/core/metrics.py)

`/readyz` returns 200 when the database is down, so a load balancer keeps sending traffic. Requests that crash with a 500 don't appear in the metrics. `/metrics` has no access control (read).

### 38. Error responses repeat the password, and can crash
**Fixed** on branch `claude/clever-turing-4m7s1x`, with tests.
**Run** · [problem.py](apps/api/src/app/core/problem.py)

A rejected sign-up returns the submitted password in the response body, where logs or monitoring tools may keep it. A `NaN` in the request turns a validation error into a 500. **Fix:** drop the `input` field from error responses.

---

## Low

| # | Problem | Where | Confirmed |
|---|---|---|---|
| 39 | `DROP TABLE` fails with no message when the item is a view | [SchemaExplorer.tsx:67](apps/web/src/components/schema/SchemaExplorer.tsx#L67) | Run (engine call). **Fixed** |
| 40 | A result of exactly 50,000 rows is labelled as cut off | [arrow.ts:59](apps/web/src/lib/engine/arrow.ts#L59) | Run. **Fixed** |
| 41 | Times show as raw microseconds; intervals show `[2 bytes]` | [arrow.ts:126](apps/web/src/lib/engine/arrow.ts#L126) | Run. **Fixed** |
| 42 | Line charts over the limit keep the earliest points, hiding recent data | [compile.ts:89](apps/web/src/lib/charts/compile.ts#L89) | Run. **Fixed** |
| 43 | The "Other" group adds up averages, which gives a wrong number | [shape.ts](apps/web/src/lib/charts/shape.ts) | Read. **Fixed** |
| 44 | Closing a dialog opened by keyboard loses the focus position when the dialog auto-focuses a field | [Dialog.tsx](apps/web/src/components/ui/Dialog.tsx) | Browser. **Fixed** |
| 45 | Analyst starter questions never appear: they load only after the first question and show only before it | [AnalystPanel.tsx:113](apps/web/src/components/ai/AnalystPanel.tsx#L113) | Read. **Fixed** |
| 46 | "Try sample data" replaces existing tables called `orders` or `customers` without asking | [SampleDataButton.tsx:33](apps/web/src/components/onboarding/SampleDataButton.tsx#L33) | Read. **Fixed** |
| 47 | PDF export leaves out "Big number" and table tiles | [dashboard.ts](apps/web/src/lib/export/dashboard.ts) | Read. **Fixed** |
| 48 | The file picker accepts fewer types than the drop area (`.txt`, `.ndjson`, `.pq`) | [page.tsx:199](apps/web/src/app/page.tsx#L199) | Read. **Fixed** |
| 49 | The preview keeps spinning after an error | [DataGrid.tsx:70](apps/web/src/components/grid/DataGrid.tsx#L70) | Browser. **Fixed** |
| 50 | Only the first 50 cloud workspaces are listed | [workspaces.ts:22](apps/web/src/lib/api/workspaces.ts#L22) | Read. **Fixed** |
| 51 | The API's `share_url` uses `/shared/…`, but the page is `/w/…`; the app works around it | [workspace_service.py](apps/api/src/app/services/workspace_service.py) | Run. **Fixed** |
| 52 | Copying a workspace with a very long name exceeds the 200-character column and should fail on PostgreSQL | [workspace_service.py](apps/api/src/app/services/workspace_service.py) | Read. **Fixed** |
| 53 | Sign-out doesn't clear the cookie when a cookie domain is set | [auth.py:91](apps/api/src/app/routers/auth.py#L91) | Read. **Fixed** |
| 54 | Two simultaneous sign-ups with one email return a 500 | [auth_service.py:61](apps/api/src/app/services/auth_service.py#L61) | Read. **Fixed** |
| 55 | With `JWT_SECRET` unset, each worker process signs tokens with a different key (now one generated key per machine; still set `JWT_SECRET` for more than one machine) | [main.py:43](apps/api/src/app/main.py#L43) | Read. **Fixed** |
| 56 | The statement splitter treats `\` as an escape, so `'C:\'; …` splits wrongly. Nothing uses it yet | [statements.ts](apps/web/src/lib/sql/statements.ts) | Run. **Fixed** |
| 57 | The AI router is included twice, and `/healthz` and `cors_origins` are defined twice | [main.py:139](apps/api/src/app/main.py#L139) | Read. **Fixed** |

## New since the audit

### 58. Generated files are tracked in Git again
**Fixed** on branch `claude/clever-turing-4m7s1x`: files untracked, ignore rules restored, and the `*.md` rule removed from `apps/api/.gitignore`.

**Run** (checked with Git) · [.gitignore](.gitignore), [apps/api/.gitignore:123](apps/api/.gitignore#L123)

Merging the old `backend` branch into `main` brought back about 129 MB of generated files: `apps/web/.next`, the DuckDB files in `apps/web/public/duckdb`, `test-results` and `tsconfig.tsbuildinfo`. They are listed in `.gitignore`, but Git keeps following files that are already tracked. Builds will show up as changes and cause merge conflicts.

The merge also joined old and new ignore rules together. One of them, `*.md` in `apps/api/.gitignore`, means new documentation there is silently left out of commits.

**Fix:** untrack the files (this keeps them on disk), then restore the three `.gitignore` files from `0904eca`:

```bash
git rm -r --cached apps/web/.next apps/web/public/duckdb apps/web/test-results apps/web/tsconfig.tsbuildinfo apps/web/next-env.d.ts
git checkout 0904eca -- .gitignore apps/api/.gitignore apps/web/.gitignore
```

## Tests that would have caught these

1. Check displayed values in the end-to-end tests, not just that a chart is visible (bugs 1, 2, 20).
2. Run the SQL that the chart and filter builders generate against the bundled DuckDB (bugs 2, 11, 16, 17).
3. Add a two-session test against the real API (bugs 5, 25).
4. Add reload tests for tables, renames and dashboards (bugs 6, 21, 22).
5. Add guard tests with nested CTEs, quoted paths and scalar functions (bugs 12, 14).
