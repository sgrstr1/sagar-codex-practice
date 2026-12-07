# Phase 1 — Foundation (Sheet, Setup, Monthly Snapshot, Card Dues) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A `personal-finance` Claude skill that creates the master Google Sheet, records a monthly
net-worth and liability snapshot from INDmoney, and turns credit-card dues into Calendar events
and Todoist tasks, all safe to re-run.

**Architecture:** Claude calls the connectors (INDmoney, Google Sheets, Drive, Calendar, Todoist).
Pure Python helpers bundled with the skill do every transformation that must be exact: build the
Sheet setup requests from one schema file, map INDmoney JSON to Sheet rows, and decide which rows
to update vs append. Claude pipes connector JSON into the helper CLI and sends its output back to
the connectors. No financial data is stored in the repo.

**Tech Stack:** Python 3.13 standard library only (json, hashlib, argparse), pytest 9 for tests,
Markdown for the skill.

**Spec:** `docs/superpowers/specs/2026-12-07-personal-finance-system-design.md`

**Scope:** Phase 1 of spec §9. Deferred to later plans: Drive folder, Bills entry and bill
reminders (Phase 2, with the website's Bills tab), Gmail transactions (Phase 3), Tax_Rules seeding
(Phase 4), scheduled runs (Phase 5). Card dues move into Phase 1 because INDmoney already
provides them; Gmail payment detection added as Task 5 at the owner's request.

## Global Constraints

- Owner's portfolio only; never pass `family_member` to INDmoney tools.
- Never call INDmoney `save_analysis`.
- No real financial data, account numbers or Sheet IDs in the repo; test fixtures are synthetic.
- Spreadsheet title: `Personal Finance (Master)`. Dates `YYYY-MM-DD`. Amounts are INR numbers.
- Every tab has an id column first and `updated_at` last.
- Every write is idempotent: re-running a workflow on the same day creates no duplicate rows, events or tasks.
- Rows are written by header name, never by assumed column position.
- Helpers use the Python standard library only.

## Review Focus

1. Monthly run executed twice on the same day: second run updates rows in place, appends nothing (Task 3 `test_rerun_same_day_updates_not_appends`).
2. Card with `total_due` 0 or no `due_date`: no Card_Statements row, no event, no task (Task 2 `test_zero_due_card_skipped`).
3. INDmoney card name without the `••` pattern: still written, `last4` blank (Task 2 `test_card_name_without_last4`).
4. An asset_type never seen before (e.g. `GOLD`): written as-is, not dropped (Task 2 `test_unknown_asset_type_kept`).
5. Owner reorders or adds columns in the Sheet: writes still land in the right columns (Task 3 `test_rows_follow_sheet_header_order`).

---

## File Structure

```
skills/personal-finance/
  SKILL.md                         # Workflows: setup, monthly, dues check (Task 4)
  schema/sheet_schema.json         # Single source of truth for tabs + columns (Task 1)
  scripts/finance_cli.py           # CLI entry: setup-requests | snapshot | plan-writes (Task 3)
  scripts/finance_core/__init__.py
  scripts/finance_core/schema.py   # load + validate schema, setup requests (Task 1)
  scripts/finance_core/ids.py      # stable ids (Task 1)
  scripts/finance_core/indmoney.py # INDmoney payload -> rows (Task 2)
  scripts/finance_core/writes.py   # upsert planning against existing Sheet values (Task 3)
tests/
  fixtures/networth_snapshot_synthetic.json
  test_schema.py  test_indmoney.py  test_writes.py  test_cli.py
pyproject.toml                     # pytest pythonpath = skills/personal-finance/scripts
.gitignore                         # *.local.json, .env, __pycache__
```

---

### Task 1: Schema, stable ids, setup requests

**Files:**
- Create: `skills/personal-finance/schema/sheet_schema.json`, `scripts/finance_core/{__init__,schema,ids}.py`, `pyproject.toml`, `.gitignore`
- Test: `tests/test_schema.py`

**Interfaces:**
- Produces:
  - `load_schema(path: str | None = None) -> dict[str, list[str]]`: tab name → ordered columns; default path is `../../schema/sheet_schema.json` relative to the module.
  - `validate_schema(schema: dict[str, list[str]]) -> list[str]`: list of problems, empty when valid.
  - `setup_requests(schema) -> dict` with keys `batch_update` (list of Sheets batchUpdate request dicts) and `headers` (list of `{"range": "<Tab>!A1", "values": [[...columns]]}`).
  - `stable_id(prefix: str, *parts: str) -> str`: `prefix + "_" + sha1("|".join(normalized parts))[:12]`, parts normalized by `strip().lower()`.

Schema content (JSON object, key order = tab order), from spec §6 plus two Phase-1 additions marked ✚:

| Tab | Columns |
|---|---|
| Config | key, value, updated_at |
| Accounts | account_id, type, name, issuer, last4, indmoney_name ✚, credit_limit, statement_day, due_day, annual_fee, fee_waiver_spend, reward_type, active, updated_at |
| NetWorth_Snapshots | snapshot_id ✚, snapshot_date, asset_class, invested, current_value, source, updated_at |
| Liability_Snapshots | snapshot_id ✚, snapshot_date, account_id, kind, name, outstanding, emi, source, updated_at |
| Transactions | txn_id, txn_date, amount, direction, account_id, merchant, category, source, source_ref, status, notes, updated_at |
| Categories | category, group, monthly_budget, updated_at |
| Card_Statements | statement_id, card_id, due_month, statement_amount, min_due, due_date, paid_amount, paid_date, status, calendar_event_id, todoist_task_id, updated_at |
| Bills | bill_id, name, amount, frequency, due_day, account_id, calendar_event_id, todoist_task_id, active, updated_at |
| Tax_Rules | rule_id, fy, regime, item, section_ref, annual_limit, source_url, verified_on, updated_at |
| Tax_Tracker | item_id, fy, item, planned, actual, proof_drive_link, status, updated_at |
| Sync_Log | run_id, run_at, actor, workflow, rows_written, status, message, updated_at |

✚ `indmoney_name` matches INDmoney card names like `HDFC •• 3160`; `snapshot_id` gives snapshot rows a key.
Update spec §6 in the same commit to list these columns.

- [ ] **Step 1: Write failing tests** in `tests/test_schema.py`:
  - `test_schema_valid`: `validate_schema(load_schema()) == []`.
  - `test_every_tab_has_id_first_and_updated_at_last`: for each tab, `cols[-1] == "updated_at"` and `cols[0]` ends with `_id` or is `key`/`category`.
  - `test_validate_catches_duplicate_column`: `validate_schema({"T": ["a_id","a_id","updated_at"]})` contains a message mentioning `a_id`.
  - `test_setup_requests_shape`: first request is `updateSheetProperties` renaming sheetId 0 to `Config` with `gridProperties.frozenRowCount` 1; then one `addSheet` per remaining tab (10) each with `gridProperties.frozenRowCount == 1`; `len(headers) == 11`; `headers[1] == {"range": "Accounts!A1", "values": [load_schema()["Accounts"]]}`.
  - `test_stable_id_deterministic_and_normalized`: `stable_id("card","HDFC","3160") == stable_id("card"," hdfc ","3160")`; differs from `stable_id("card","HDFC","3161")`; matches regex `^card_[0-9a-f]{12}$`.
- [ ] **Step 2:** `pytest tests/test_schema.py -v` → FAIL (module not found).
- [ ] **Step 3:** Write the schema JSON, `pyproject.toml` (`[tool.pytest.ini_options] pythonpath = ["skills/personal-finance/scripts"]`, `testpaths = ["tests"]`), `.gitignore`, and implement the three modules.
- [ ] **Step 4:** `pytest tests/test_schema.py -v` → 5 passed.
- [ ] **Step 5:** Commit `feat(finance): sheet schema, stable ids, setup requests`.

---

### Task 2: INDmoney snapshot → rows

**Files:**
- Create: `scripts/finance_core/indmoney.py`, `tests/fixtures/networth_snapshot_synthetic.json`
- Test: `tests/test_indmoney.py`

**Interfaces:**
- Consumes: `stable_id` (Task 1).
- Produces (each row is a `dict[str, str | float]` keyed by schema column names, `updated_at` = `now_iso` argument):
  - `parse_card_name(name: str) -> tuple[str, str]`: `("HDFC", "3160")` from `"HDFC •• 3160"`; `(name.strip(), "")` when no `••` + digits.
  - `networth_rows(payload: dict, snapshot_date: str, now_iso: str) -> list[dict]`: one row per `payload["investments"]` item: `asset_class = asset_type`, `invested = invested_value`, `current_value`, `source = "indmoney"`, `snapshot_id = stable_id("nw", snapshot_date, asset_type)`.
  - `liability_rows(payload, snapshot_date, now_iso) -> list[dict]`: loans → `kind "loan"`, `name = f"{lender} {loan_type}"`, `account_id = stable_id("loan", lender, loan_type)`, `outstanding = current_balance`; cards → `kind "card"`, `name` = INDmoney name, `account_id = stable_id("card", issuer, last4)`, `outstanding = total_due`; `emi = ""`; `snapshot_id = stable_id("li", snapshot_date, account_id)`.
  - `card_statement_rows(payload, now_iso) -> list[dict]`: only cards with `total_due > 0` and a `due_date`; `card_id` as above, `due_month = due_date[:7]`, `statement_amount = total_due`, `due_date`, `status "due"`, `statement_id = stable_id("cs", card_id, due_month)`, other columns `""`.
  - `account_rows_from_cards(payload, now_iso) -> list[dict]`: seed Accounts rows: `account_id`, `type "card"`, `name`, `issuer = card_variant`, `last4`, `indmoney_name = name`, `active "yes"`, rest `""`.

Fixture: synthetic payload with the real response's shape (keys `total_invested`, `total_current_value`, `total_networth`, `investments[] {asset_type, invested_value, current_value, return, return_percentage}`, `liabilities {loans[] {lender, loan_type, current_balance}, credit_cards[] {name, card_variant, total_due, due_date?}}`). Use made-up values: 3 investments (`MF` 100000/110000, `EPF` 50000/50000, `GOLD` 1000/1200), 1 loan (`TEST BANK`, `Personal Loan`, 200000), 3 cards (`"Alpha •• 1111"` due 5000 on `2027-01-05`; `"Beta •• 2222"` due 0, no due_date; `"Gamma Card"` due 700 on `2027-01-09`).

- [ ] **Step 1: Write failing tests:**
  - `test_parse_card_name`: `"HDFC •• 3160" → ("HDFC","3160")`; `"ICICI Amazon Pay •• 8003" → ("ICICI Amazon Pay","8003")`.
  - `test_card_name_without_last4`: `"Gamma Card" → ("Gamma Card","")`, and `card_statement_rows` still returns a Gamma row with `card_id == stable_id("card","Gamma Card","")`.
  - `test_networth_rows`: 3 rows; MF row `invested == 100000`, `current_value == 110000`, `source == "indmoney"`.
  - `test_unknown_asset_type_kept`: a row with `asset_class == "GOLD"` exists.
  - `test_liability_rows`: 4 rows (1 loan + 3 cards); loan `outstanding == 200000`, `kind == "loan"`.
  - `test_zero_due_card_skipped`: `card_statement_rows` returns 2 rows, none for Beta; Alpha `due_month == "2027-01"`.
  - `test_rows_have_all_schema_columns`: each function's rows have exactly the schema's columns for its tab.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** implement `indmoney.py`; build each row from the schema column list so missing keys become `""`.
- [ ] **Step 4:** `pytest tests/test_indmoney.py -v` → 7 passed.
- [ ] **Step 5:** Commit `feat(finance): map INDmoney snapshot to sheet rows`.

---

### Task 3: Idempotent write planning + CLI

**Files:**
- Create: `scripts/finance_core/writes.py`, `scripts/finance_cli.py`
- Test: `tests/test_writes.py`, `tests/test_cli.py`

**Interfaces:**
- Consumes: Tasks 1–2.
- Produces:
  - `plan_writes(tab: str, existing_values: list[list], new_rows: list[dict], key: str, preserve: tuple[str, ...] = ()) -> dict`:
    `existing_values` is the raw `get_values` result for `<tab>!A:ZZ` (row 0 = header, may be `[]` for an empty tab).
    Returns `{"updates": [{"range": "<tab>!A<n>", "values": [[...]]}], "append": {"range": "<tab>!A1", "values": [[...]]}, "stats": {"updated": int, "appended": int}}`.
    Rows are laid out in the **Sheet's** header order; columns in the Sheet but not in the row keep their existing value (updates) or `""` (appends).
    Columns in `preserve` keep the existing non-empty value on update (used for `calendar_event_id`, `todoist_task_id`, `paid_amount`, `paid_date`, `status` on Card_Statements, so a re-run never wipes the owner's edits or created ids).
  - CLI `python finance_cli.py <cmd>` reading JSON on stdin, writing JSON on stdout:
    - `setup-requests` (no stdin) → `setup_requests(load_schema())`.
    - `snapshot --date YYYY-MM-DD --now ISO` stdin = INDmoney `networth_snapshot` JSON → `{"NetWorth_Snapshots": [...], "Liability_Snapshots": [...], "Card_Statements": [...], "Accounts": [...]}` row dicts.
    - `plan-writes --tab T --key K [--preserve a,b]` stdin = `{"existing": [[...]], "rows": [{...}]}` → `plan_writes` output.

- [ ] **Step 1: Write failing tests** (`tests/test_writes.py`):
  - `test_missing_header_errors`: existing `[]` → returns `{"error": "missing header"}`.
  - `test_header_only_appends_all`: existing `[header]`, 2 new rows → `stats == {"updated": 0, "appended": 2}`, `updates == []`.
  - `test_rerun_same_day_updates_not_appends`: existing = header + the 2 rows; same rows again → `stats == {"updated": 2, "appended": 0}`, updates target `A2` and `A3`.
  - `test_rows_follow_sheet_header_order`: Sheet header is schema order reversed plus extra column `my_note`; existing row has `my_note = "keep"`; update output puts values under the reversed header and keeps `"keep"`.
  - `test_preserve_keeps_owner_values`: existing Card_Statements row with `status "paid"`, `calendar_event_id "evt1"`; new row `status "due"`, id `""`; with `preserve=("status","calendar_event_id")` the update keeps `"paid"` and `"evt1"`.
  - `tests/test_cli.py::test_snapshot_cli_end_to_end`: run `finance_cli.py snapshot --date 2027-01-31 --now 2027-01-31T10:00:00+05:30` via `subprocess` with the fixture on stdin; exit 0; output has 3 NetWorth rows, 4 Liability rows, 2 Card_Statements rows, 3 Accounts rows.
  - `tests/test_cli.py::test_setup_requests_cli`: exit 0, `len(json["headers"]) == 11`.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** implement `writes.py` and `finance_cli.py` (argparse subcommands; errors → JSON `{"error": ...}` on stdout and exit code 2).
- [ ] **Step 4:** `pytest -v` → all tests in Tasks 1–3 pass.
- [ ] **Step 5:** Commit `feat(finance): idempotent write planning and CLI`.

---

### Task 4: The skill (`SKILL.md`) and a live dry run

**Files:**
- Create: `skills/personal-finance/SKILL.md`
- Modify: `README.md` (what this repo holds, how to run tests, privacy rule)

**Interfaces:**
- Consumes: CLI from Task 3. Connector tools (exact names): INDmoney `networth_snapshot`; Google Drive `search_files`, `create_file` (`contentMimeType: application/vnd.google-apps.spreadsheet`); Google Sheets `update_spreadsheet`, `get_values`, `update_values`, `append_values`; Google Calendar `create_event`; Todoist `add-tasks`.

SKILL.md frontmatter: `name: personal-finance`; description triggers on net worth, monthly finance review, credit card dues, finance sheet setup, plus the INDmoney/Sheets context. Body sections, each a numbered procedure:

1. **Rules**: Global Constraints above, plus: show every figure with its source; ask before creating more than 10 events/tasks in one run; never mark anything paid without the owner saying so.
2. **Find the Sheet**: Drive `search_files` for title `Personal Finance (Master)`; 0 results → offer Setup; >1 → ask which.
3. **Setup**: create spreadsheet → `finance_cli.py setup-requests` → `update_spreadsheet` with `batch_update` → `update_values` for each header → write `Config` rows `timezone=Asia/Kolkata`, `tax_regime=<ask owner>` → run Monthly once to seed Accounts → log to Sync_Log.
4. **Monthly snapshot**: `networth_snapshot` → `finance_cli.py snapshot` → for each tab: `get_values <Tab>!A:ZZ` → `plan-writes` (Accounts key `account_id` preserve `credit_limit,statement_day,due_day,annual_fee,fee_waiver_spend,reward_type,active`; snapshots keys `snapshot_id`; Card_Statements key `statement_id` preserve `status,paid_amount,paid_date,calendar_event_id,todoist_task_id`) → apply `updates` with `update_values`, `append` with `append_values` → summary table: net worth, invested vs current, liabilities, change vs last snapshot, check that sheet total equals INDmoney `total_current_value` (show both).
5. **Dues check** (weekly, also end of Monthly): read Card_Statements; for rows with `status "due"` and `due_date` within 14 days: if `calendar_event_id` empty → `create_event` all-day on `due_date` (`allDay: true`, end = next day), summary `Pay <card name> ₹<amount>`, `overrideReminders` popup 4320 and 1440 minutes; if `todoist_task_id` empty → `add-tasks` content same text, `dueString` = due_date, `priority "p1"`; write returned ids back via `plan-writes`. Overdue (`due_date` < today, status `due`) → list first in the summary.
6. **Sync_Log**: one row per run with counts.

- [ ] **Step 1:** Write SKILL.md and README.
- [ ] **Step 2:** Verify CLI paths in SKILL.md resolve: `python skills/personal-finance/scripts/finance_cli.py setup-requests | python -c "import json,sys; assert len(json.load(sys.stdin)['headers'])==11"` → exit 0.
- [ ] **Step 3: Live dry run with the owner** (connectors, real data, nothing committed): run Setup, then Monthly, then Dues check. Expected: Sheet with 11 tabs; Accounts seeded with the owner's cards; snapshot rows match INDmoney totals; events/tasks only for cards with dues in 14 days; a second Monthly run reports `appended 0`.
- [ ] **Step 4:** `pytest -v` → all pass. Commit `feat(finance): personal-finance skill with setup, monthly and dues workflows`. Push.
- [ ] **Step 5:** Tell the owner how to install the skill in claude.ai (zip `skills/personal-finance` and upload it in claude.ai's skills settings; check the current menu path in claude.ai help, it moves) and that Phase 2 (website) is next.

---

### Task 5: Paid-or-not from Gmail (added at owner's request, 2026-12-07)

The owner asked that bill payment status come from Gmail too, not only INDmoney dues.

**Files:**
- Create: `scripts/finance_core/payments.py`
- Modify: `skills/personal-finance/schema/sheet_schema.json` (Card_Statements gains `payment_refs` before `updated_at`), `scripts/finance_cli.py` (new `match-payments` command), `SKILL.md` (new "Payment check" section), spec §6
- Test: `tests/test_payments.py`, `tests/test_cli.py`

**Interfaces:**
- Consumes: Card_Statements row dicts (Task 2), Accounts row dicts (Task 2).
- Produces:
  - Payment dict (written by Claude from emails it read): `{"source_ref": "<gmail message id>", "last4": "3160", "issuer": "HDFC", "amount": 36205.0, "paid_date": "2026-12-06"}`; `last4` may be `""`.
  - `match_payments(statements: list[dict], accounts: list[dict], payments: list[dict], today: str) -> list[dict]`: one proposal per statement with `status in ("due","partial")` that gains at least one new payment:
    `{"statement_id", "card_name", "statement_amount", "paid_amount", "new_status", "paid_date", "payment_refs", "evidence": [source_ref, ...]}`.
    Matching: payment's card = account with same `last4` (non-empty), else same `issuer` (case-insensitive) when exactly one active card has that issuer; payment counts when `due_date - 45 days <= paid_date <= today`. Refs already in the statement's `payment_refs` (comma-separated) are ignored. `paid_amount` = existing paid_amount + new amounts; `new_status = "paid"` when `paid_amount >= statement_amount - 1`, else `"partial"`; `paid_date` = latest; `payment_refs` = existing + new, comma-joined.
  - `indmoney_zero_due_hints(statements, payload) -> list[str]`: statement_ids whose card shows `total_due == 0` in a fresh INDmoney snapshot while the row is still `due`. These are hints for the owner, never auto-applied.
  - CLI `match-payments --today YYYY-MM-DD`, stdin `{"statements": [...], "accounts": [...], "payments": [...]}` → `{"proposals": [...]}`.

- [ ] **Step 1: Write failing tests:**
  - `test_full_payment_marks_paid`: statement 5000 due, payment 5000 same last4 → `new_status "paid"`, `paid_amount 5000`.
  - `test_partial_payment`: payment 2000 → `"partial"`, `paid_amount 2000`.
  - `test_two_payments_sum_to_paid`: 3000 + 2000 → `"paid"`, `payment_refs "m1,m2"`.
  - `test_same_email_not_counted_twice`: statement already `payment_refs "m1"`, payment m1 again → no proposal.
  - `test_issuer_fallback_only_when_unique`: payment with `last4 ""`, issuer `ICICI`, two active ICICI cards → no proposal; one ICICI card → proposal.
  - `test_payment_outside_window_ignored`: paid_date 60 days before due_date → no proposal; paid_date after `today` → no proposal.
  - `test_indmoney_zero_due_hint`: Card_Statements row `due` for Alpha, INDmoney payload with Alpha `total_due 0` → `[alpha_statement_id]`.
  - `tests/test_cli.py::test_match_payments_cli`: exit 0, one proposal.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** implement; add `payment_refs` to schema and spec.
- [ ] **Step 4:** `pytest -v` → all pass.
- [ ] **Step 5: SKILL.md "Payment check"** (runs inside Dues check, before creating reminders): Gmail `search_threads` with `query: "(\"payment received\" OR \"payment of\" OR \"thank you for your payment\" OR \"payment credited\") (credit card OR card) newer_than:45d"` and `pageSize 50`, plus one query per issuer in Accounts (`from:<issuer keyword> payment newer_than:45d`); `get_thread` (PLAIN_TEXT) for each candidate; extract payment dicts only from emails that confirm a payment *to the card* (ignore statements, reminders, autopay set-up, offers); run `match-payments`; show proposals as a table with links to the emails; write only the rows the owner confirms, via `plan-writes` with the `preserve` list minus the confirmed columns. Cards already paid skip reminder creation.
- [ ] **Step 6:** Commit `feat(finance): detect card payments from Gmail`.
