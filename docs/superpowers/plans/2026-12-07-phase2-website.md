# Phase 2 — Website v1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (owner chose inline execution in Phase 1). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A private claude.ai web page over the "Personal Finance (Master)" Sheet with five tabs
(Overview, Net worth, Credit cards, Bills, Settings) that reads live INDmoney data and reads and
writes the Sheet, so an edit on the site changes the Sheet and an edit in the Sheet shows on the site.

**Architecture:** One artifact published from files: `index.html` (markup, CSS), `core.js` (pure
logic, ES module, no DOM, no network) and `app.js` (DOM + connector calls through the artifact
`mcp` capability). The Sheet stays the source of truth; the page keeps only the Sheet id in the
artifact's private `db` store. Writes use the same rules as the Phase 1 skill: rows by header name,
untouched cells sent as `null`, `updated_at` stamped, payment fingerprints `YYYY-MM-DD:amount`.

**Tech Stack:** Vanilla JS (ES modules), HTML/CSS, Node 22 `node --test` for `core.js`, Playwright
(pre-installed) for one smoke test with a stubbed `window.claude`.

**Spec:** `docs/superpowers/specs/2026-12-07-personal-finance-system-design.md` §8 (Website), §9 phase 2.

**Scope:** Overview, Net worth, Credit cards, Bills, Settings. Spending (Phase 3) and Tax (Phase 4)
tabs are not shown yet. Bills support `frequency = monthly` only in this phase; other values are
stored and listed but get no computed next date or reminders.

## Global Constraints

- Owner's data only; never pass `family_member`; never call INDmoney `save_analysis`.
- Connectors declared (display name → tools), nothing else:
  `INDmoney` → `networth_snapshot`; `Google Sheets` → `get_values`, `update_values`, `append_values`;
  `Google Drive` → `search_files`; `Google Calendar` → `create_event`; `Todoist` → `add-tasks`.
  Plus `db: {}` and `user: {}` capabilities.
- Values from connectors are text: render with `textContent` or escape `& < > " '`.
- Every write re-reads the target row first; if its `updated_at` differs from what the page loaded,
  show both versions and let the owner choose. Never write without that check.
- Untouched cells in an update are `null` (Sheets skips them), so owner formulas survive.
- Writes only behind a click; never on load or a timer. No retries of writes.
- Sheet refresh every 5 minutes while open (`refetchInterval: 300000`) and after each write
  (`invalidate`). INDmoney refresh every 15 minutes. Show "updated <time>" from `cache.storedAt`.
- Each connector's failure degrades only its own section, branched on the error `code`.
- Amounts display in INR with Indian grouping (₹1,23,456). Dates are local `YYYY-MM-DD`; never `toISOString` for "today".
- No real data in repo files or tests.

## Review Focus

1. Sheet row edited after the page loaded it → conflict dialog, nothing overwritten (Task 3 `smoke: conflict shows dialog`).
2. One connector not connected or needing re-auth → only its section shows the fix text; the rest renders (Task 3 `smoke: INDmoney not connected`).
3. Card with no `credit_limit` → utilization shows "add limit", never NaN or Infinity (Task 1 `cardView without limit`).
4. Bill `due_day` 31 in a 30-day month or February → due on the month's last day (Task 1 `nextMonthlyDate clamps`).
5. Sheet cells come back as strings, including "₹5,000.00" → parsed; an unreadable amount shows "?" and is excluded from totals with a visible note, never counted as 0 (Task 1 `num`, `latestSnapshot unreadable`).

---

## File Structure

```
web/
  index.html   # page shell, CSS, tab markup; loads app.js as a module
  core.js      # pure functions (Tasks 1–2)
  app.js       # connectors, state, rendering, dialogs (Task 3)
tests/web/
  core.test.mjs    # node --test
  fixtures.mjs     # synthetic Sheet values + INDmoney payload
  smoke.test.mjs   # Playwright against web/index.html with a stubbed window.claude
```

---

### Task 1: core.js — parsing and views

**Files:** Create `web/core.js`, `tests/web/fixtures.mjs`, `tests/web/core.test.mjs`

**Interfaces (Produces, all exported):**
- `num(v) -> number` — `''`/null → 0; strips `₹`, commas, spaces; no digit left → `NaN`.
- `formatINR(n) -> string` — `₹` + `en-IN` grouping, up to 2 decimals dropped when `.00`; `NaN` → `"?"`.
- `rowsToObjects(values) -> {header: string[], rows: object[]}` — each row object gets every header key (short rows padded with `""`) plus `_row` (Sheet row number, header = 1).
- `todayLocal(d = new Date()) -> "YYYY-MM-DD"` from local date parts.
- `daysBetween(a, b) -> int` — whole days from date string a to b (UTC-safe).
- `nextMonthlyDate(dueDay, today) -> "YYYY-MM-DD"` — this month's date if ≥ today, else next month's; day clamped to month length.
- `latestSnapshot(nwRows) -> {date, total, invested, unreadable: number, byClass: [{asset_class, invested, current_value}]}` — rows of the max `snapshot_date`; NaN values excluded from sums and counted in `unreadable`; `byClass` sorted by `current_value` desc. Empty input → `null`.
- `netWorthSeries(nwRows, liRows) -> [{date, assets, liabilities, net}]` ascending by date; dates present in either tab.
- `cardView(accounts, statements, liRows, today) -> [{account_id, name, last4, outstanding, limit, utilization, statement}]` for `type === "card"` and `active` "yes": `outstanding` from the latest Liability_Snapshots row of that `account_id`; `limit = num(credit_limit)` or `null` when blank; `utilization = outstanding/limit` or `null`; `statement` = newest Card_Statements row of the card with `status` in due/partial → `{statement_id, _row, amount_left, due_date, days_left, status, overdue}` else `null`.
- `upcomingDues(statements, bills, accounts, today, horizon = 14) -> [{kind, id, name, amount, due_date, days_left, overdue}]` — open card statements (any due date ≤ today+horizon, overdue included) and active monthly bills (next date ≤ horizon); sorted by `due_date`.

- [ ] **Step 1: Write failing tests** (`core.test.mjs`, synthetic fixtures with 2 snapshot dates, 3 cards — one without limit, 2 statements, 2 bills (due_day 5 and 31)):
  - `num`: `"₹5,000.00"→5000`, `"36205"→36205`, `""→0`, `"see app"→NaN`.
  - `formatINR`: `123456→"₹1,23,456"`, `3671.63→"₹3,671.63"`, `NaN→"?"`.
  - `rowsToObjects` pads short rows and sets `_row` 2,3,…
  - `nextMonthlyDate clamps`: `(31,"2027-02-10")→"2027-02-28"`, `(31,"2026-11-01")→"2026-11-30"`, `(5,"2026-12-07")→"2027-01-05"`, `(7,"2026-12-07")→"2026-12-07"`.
  - `latestSnapshot`: picks max date; totals; `latestSnapshot unreadable`: one `"n/a"` current_value → excluded, `unreadable === 1`.
  - `netWorthSeries`: 2 points, `net = assets − liabilities`.
  - `cardView without limit`: `limit === null`, `utilization === null`; with limit 100000 and outstanding 36205 → `0.36205`; paid statement ignored → `statement === null`.
  - `upcomingDues`: overdue statement first with `overdue: true`; bill due_day 31 in Feb appears with `due_date` "…-02-28"; inactive bill excluded.
- [ ] **Step 2:** `node --test 'tests/web/*.test.mjs'` → FAIL (module missing).
- [ ] **Step 3:** Implement `core.js`.
- [ ] **Step 4:** `node --test 'tests/web/*.test.mjs'` → all pass.
- [ ] **Step 5:** Commit `feat(web): core parsing and views`.

---

### Task 2: core.js — write planning

**Files:** Modify `web/core.js`, `tests/web/core.test.mjs`

**Interfaces (Produces):**
- `planRowUpdate(header, stored, changes, loadedUpdatedAt, nowIso) -> {conflict: boolean, values: any[]}` — `conflict` when `stored.updated_at !== loadedUpdatedAt`; `values` = header order: `changes[col]` if present, `nowIso` for `updated_at`, else `null`.
- `newRow(header, obj, nowIso) -> any[]` — header order, missing → `""`, `updated_at` = nowIso.
- `markPaidChanges(statement, amount, paidDate) -> object` — `paid_amount` = existing + amount; `status` "paid" when ≥ `statement_amount − 1` else "partial"; `paid_date` = later of existing and new; `payment_refs` = existing + `${paidDate}:${amount.toFixed(2)}` comma-joined (same fingerprint as the skill, so the Gmail check will not count it again).
- `ACCOUNT_EDITABLE = ["credit_limit","statement_day","due_day","annual_fee","fee_waiver_spend","reward_type","active"]`.
- `billEventInput(bill, today) -> object` for Google Calendar `create_event`: `summary "Pay <name> ₹<amount>"`, `allDay: true`, `startTime "<next>T00:00:00"`, `endTime` next day, `recurrenceData ["RRULE:FREQ=MONTHLY;BYMONTHDAY=<d>"]` with `-1` when `due_day ≥ 29`, `overrideReminders` popup 4320 and 1440.
- `billTaskInput(bill) -> object` for Todoist `add-tasks` task: `content` same text, `dueString "every <ordinal> "` (`"every last day"` when `due_day ≥ 29`), `priority "p2"`.
- `makeId(prefix, bytes: Uint8Array) -> string` — `prefix_` + 12 hex chars from bytes.

- [ ] **Step 1: Failing tests:** conflict true/false; untouched → `null`; `newRow` pads; `markPaidChanges` partial then paid across two calls with refs `"2026-12-07:2000.00,2026-12-08:3000.00"`; `₹`-formatted stored amounts parse; `billEventInput` for day 31 uses `BYMONTHDAY=-1` and start on month end; `billTaskInput` day 5 → `"every 5th"`, day 22 → `"every 22nd"`; `makeId("bill", bytes 0..5) === "bill_000102030405"`.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** run → pass.
- [ ] **Step 5:** Commit `feat(web): write planning for sheet edits and bill reminders`.

---

### Task 3: index.html + app.js and smoke test

**Files:** Create `web/index.html`, `web/app.js`, `tests/web/smoke.test.mjs`

**Interfaces:**
- Consumes: everything exported by `core.js`.
- `app.js` boot: `const mcp = await claude.use("mcp")`, `db = await claude.use("db")`, `user = await claude.use("user")`.
- Sheet id: private doc `data/users/<await user.id()>/settings/sheet` `{sheetId}`; missing → Drive `search_files` with the skill's query; 1 hit → save and use; 0 → "Run 'set up my finance sheet' with Claude" message; >1 → list to choose (saved on click).
- Reads: `watchTool("Google Sheets","get_values",{spreadsheetId, range:"<Tab>!A:ZZ"}, …, {refetchInterval:300000})` for Config, Accounts, NetWorth_Snapshots, Liability_Snapshots, Card_Statements, Bills; `watchTool("INDmoney","networth_snapshot",{}, …, {refetchInterval:900000})`.
- Writes (each from a button, through one `saveRow(tab, row, changes)` helper): re-read `"<Tab>!A<row>:ZZ<row>"` with `callTool(..., {cache:false})`, `planRowUpdate`; conflict → dialog showing Sheet value vs yours for each changed column, buttons "Keep Sheet" / "Use mine"; else `update_values`; then `invalidate("Google Sheets")`. New rows: `append_values` with `newRow`.
- Edits offered: Credit cards → "Mark paid" (amount default = amount left, date default today) and "Edit card" (ACCOUNT_EDITABLE fields); Bills → "Add bill" / "Edit bill" (name, amount, due_day, frequency, active) and "Create reminders" (Calendar `create_event` + Todoist `add-tasks` once, ids written back to the bill row; button hidden when ids exist); Net worth → "Add manual asset" (appends NetWorth_Snapshots row `source "manual"`, `snapshot_id = makeId("nw", …)`, today's date); Settings → target allocation % per asset class saved to Config keys `target_<asset_class>`, change Sheet.
- Net worth source: live INDmoney `total_networth` when the watch has data, else latest Sheet snapshot (assets − liabilities); the figure is labelled with its source and time.
- Overview first screen: title states the finding (e.g. "Net worth ₹83,297 · 2 bills due in 2 days"), figures row (net worth, investments, liabilities, change vs previous snapshot), net-worth trend chart (SVG, ResizeObserver), "Due in 14 days" list with overdue in the trouble colour.
- Error copy per code: `server_not_connected` "Add <server> in claude.ai Settings → Connectors"; `needs_reauth` "Reconnect <server> in claude.ai Settings → Connectors"; `approval_required` button "Allow <server>"; `selection_required` "Choose which <server> to use in the prompt above"; transient → keep data, "couldn't refresh, showing <time>"; others → message in the section.
- Design per the artifact design guide: work voice, first card ("Pharmacy label": Schibsted Grotesk, white, emerald #00a86b and pale pink #ffd6e0 blocks, black; night #04140d), works at 400px and 720px, light/dark via `light-dark()`.

- [ ] **Step 1: Write the smoke test** (`smoke.test.mjs`): serve `web/` from a local `http.createServer`; `page.addInitScript` defines `window.claude = {use}` returning a fake `mcp` (watchTool/callTool/invalidate/listTools backed by fixtures, recording calls), fake `db` and `user`. Tests:
  - `smoke: overview renders` — title contains the fixture net worth formatted; 2 dues listed, overdue first.
  - `smoke: mark paid writes nulls` — click Mark paid on a card, submit 2000 → recorded `update_values` has `null` in untouched columns, `status "partial"`, `payment_refs` fingerprint; `invalidate` called.
  - `smoke: conflict shows dialog` — fake re-read returns a different `updated_at` → dialog visible, no `update_values` recorded until "Use mine".
  - `smoke: INDmoney not connected` — INDmoney watch emits `server_not_connected` → its section shows "Add INDmoney in claude.ai Settings → Connectors"; cards tab still renders.
  - `smoke: no horizontal scroll at 400px` — `document.documentElement.scrollWidth <= 400`.
- [ ] **Step 2:** `node --test 'tests/web/*.test.mjs'smoke.test.mjs` → FAIL (no page).
- [ ] **Step 3:** Write `index.html` and `app.js`.
- [ ] **Step 4:** `node --test 'tests/web/*.test.mjs'` → all pass; `python3 -m pytest -q` still passes.
- [ ] **Step 5:** Commit `feat(web): finance website with two-way sheet sync`.

---

### Task 4: Publish, declare, live check

**Files:** Modify `README.md` (website section), `skills/personal-finance/SKILL.md` (one line: the website exists and uses the same Sheet rules).

- [ ] **Step 1:** `publish_files` with `web/index.html`, `web/core.js`, `web/app.js` (as `index.html`, `core.js`, `app.js`), title "Personal Finance", icon "wallet".
- [ ] **Step 2:** `declare_capabilities` with the Global Constraints manifest plus `db: {}`, `user: {}`.
- [ ] **Step 3:** Give the owner the link. The owner opens it, allows the connectors and checks: the Sheet is found, and the figures match the Sheet and INDmoney. Trying an edit is the owner's choice.
- [ ] **Step 4:** Commit and push. Record the artifact slug in README (slug is not secret; no Sheet id).
