# Phase 4a: Statements from Drive — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Import card and bank statements from Drive (and Amex summaries from email) into `Card_Statements` and `Transactions` without double counting, via a tested `import-statement` command.

**Architecture:** Claude reads each PDF and writes an extraction JSON (spec §6.2). A pure-Python module `finance_core/statements.py` turns one extraction plus current Sheet rows into rows for `plan-writes` (balance check, account, statement row, line ids, alert matching, categorising, file log). The Sheet gains one tab and a few columns through the existing migration; the website gets two small display changes.

**Tech Stack:** Python 3 stdlib + pytest; vanilla JS ES modules + `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-07-phase4a-statements-design.md`

## Global Constraints

- Synthetic fixtures only. No Sheet IDs, Drive IDs, card numbers, names or statement text in the repo.
- Never set a transaction `confirmed` or a statement `paid` in code; statement rows use `due` | `history` | `nothing_due`.
- Writes go through `plan-writes` by header name; ids via `stable_id(prefix, *parts)` (`finance_core/ids.py`).
- Matching window **3 days**, amount within **₹0.01**, balance tolerance **₹1**.
- New categories: `Loan EMI` (not_spending), `Fees & interest` (needs).
- Line `kind` → category: `payment`→Card bill payment; `emi_principal`→Loan EMI; `emi_interest`,`fee`,`interest`,`tax`→Fees & interest; `transfer`→Transfer to self; `income`→Income.
- Commit trailer on every commit:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` and `Claude-Session: https://claude.ai/code/session_0123dv1SWDbY8Lwbc2PGy3zx`
- Push only to `claude/indmoney-personal-finance-skill-wkncpq`; no PR.

## Review Focus

1. Lines with amount 0 (reward/points rows) — dropped, never a ₹0 transaction; counted in report as `zero_lines`. (Task 3 test)
2. Amounts as strings with ₹, commas or spaces (`"₹1,234.50"`) in both extraction and stored alert rows (`"219.0"`) — parsed with `_num`, still match. (Task 3 test)
3. Card statement with a credit balance and no due date — `nothing_due`, `due_month` taken from `statement_date`, no crash. (Task 2 test)
4. A file logged `check_failed` that is re-read correctly — imports normally and its log row is replaced (same `file_id` key). (Task 2 test)
5. An existing Card_Statements row already marked `paid` by the owner — import never emits a status/amount that overwrites it (preserve), and reports amount mismatch only. (Task 2 test)

---

### Task 1: Sheet schema, seed categories, migration top-up

**Files:**
- Modify: `skills/personal-finance/schema/sheet_schema.json`
- Modify: `skills/personal-finance/schema/seeds.json`
- Modify: `skills/personal-finance/scripts/finance_core/migrate.py`
- Modify: `skills/personal-finance/scripts/finance_cli.py` (`cmd_migrate_requests` passes through `current`, unchanged signature)
- Test: `tests/test_migrate.py`, `tests/test_schema.py`

**Interfaces:**
- Produces: tab `Statement_Files` = `["file_id","account_id","kind","period_start","period_end","statement_date","statement_id","lines","matched","added","status","message","updated_at"]` (insert after `Payee_Rules`); `Card_Statements` gains `statement_date, period_start, period_end, source, source_ref` inserted before `updated_at`; `Transactions` gains `statement_ref` before `updated_at`.
- Produces: `migrate_requests(schema, current, seeds, now)` — `current["Categories"]` may carry `"names": [...]` (existing category names); when present and `row_count > 0`, seed categories not in `names` are appended as `seed_appends` for `Categories!A1`.

- [ ] **Step 1: Write failing tests** in `tests/test_migrate.py`:

```python
def test_tops_up_missing_seed_categories():
    schema = load_schema(); current = full_current(schema)
    names = [c for c, _ in SEEDS["Categories"] if c not in ("Loan EMI", "Fees & interest")]
    current["Categories"] = {"header": schema["Categories"], "row_count": len(names), "names": names}
    out = migrate_requests(schema, current, SEEDS, NOW)
    app = [a for a in out["seed_appends"] if a["range"] == "Categories!A1"][0]
    assert [r[:2] for r in app["values"]] == [["Loan EMI", "not_spending"], ["Fees & interest", "needs"]]

def test_no_top_up_without_names():
    schema = load_schema(); out = migrate_requests(schema, full_current(schema), SEEDS, NOW)
    assert out["seed_appends"] == []

def test_new_statement_columns_appended():
    schema = load_schema(); current = full_current(schema)
    del current["Statement_Files"]
    current["Transactions"]["header"] = [c for c in schema["Transactions"] if c != "statement_ref"]
    out = migrate_requests(schema, current, SEEDS, NOW)
    assert {"range": "Transactions!O1", "values": [["statement_ref"]]} in out["header_writes"]
    assert any(r["addSheet"]["properties"]["title"] == "Statement_Files" for r in out["batch_update"])
```
Update `test_seeds_only_empty_tabs` expected count 19 → 21. `tests/test_schema.py` existing `validate_schema` test must still pass (first column id, last `updated_at`).

- [ ] **Step 2: Run** `python3 -m pytest -q tests/test_migrate.py tests/test_schema.py` — Expected: the 3 new tests FAIL (KeyError `Statement_Files` / missing appends).
- [ ] **Step 3: Implement.** Schema and seeds edits as in Interfaces; seeds append `["Loan EMI","not_spending"]`, `["Fees & interest","needs"]` at the end of `Categories`. In `migrate.py`, add the top-up branch (reuse `_seed_rows`, filter by `names`).
- [ ] **Step 4: Run** `python3 -m pytest -q` — Expected: all pass.
- [ ] **Step 5: Commit** `feat(sheet): Statement_Files tab, statement columns, Loan EMI and Fees categories`.

---

### Task 2: `import_statement` — file, balance, account and statement row

**Files:**
- Create: `skills/personal-finance/scripts/finance_core/statements.py`
- Test: `tests/test_statements.py`

**Interfaces:**
- Consumes: `_find_account`, `_match_rule`, `payee_key` from `finance_core/transactions.py`; `_num` from `finance_core/payments.py`; `stable_id`.
- Produces:
  `import_statement(extraction: dict, accounts: list[dict], existing: list[dict], statements: list[dict], rules: list[dict], files: list[dict], now: str, today: str) -> dict` returning
  `{"Transactions": [...], "Card_Statements": [...], "Accounts": [...], "Statement_Files": [...], "report": {...}}`.
  `report` keys: `status` (`imported`|`already_imported`|`check_failed`), `balance_gap` (float|None), `balance_checked` (bool), `new_account` (bool), `amount_mismatch` (None or `{"stored": float, "statement": float}`), `lines`, `zero_lines`, `matched`, `added`, `auto`, `review`.
  `balance_gap(extraction) -> float | None` — `None` when opening or closing balance is missing/blank.
  `statement_status(total_due: float, due_date: str, today: str) -> str`.

Rules (spec §6.3 steps 1–4, 9):
- already imported = a `files` row with this `file_id` and `status == "imported"` → every list empty, `report.status = "already_imported"`.
- card gap = `opening + debits − credits − closing`; bank gap = `opening − debits + credits − closing`; `abs(gap) > 1` → only a `Statement_Files` row `status=check_failed`, `message="balance off by ₹{gap:.2f}"`.
- `kind == "email"` → no balance check (`balance_checked False`), no lines.
- Account: `_find_account(accounts, issuer, last4)`; unknown → new row `account_id = stable_id("acct" if bank else "card", issuer, last4)`, `type` `bank`/`card`, `name = f"{issuer} •• {last4}"`, `active yes`.
- Statement row (card/email only): `due_month = (due_date or statement_date)[:7]`; `statement_id = stable_id("cs", account_id, due_month)`; columns `card_id, due_month, statement_amount=total_due, min_due, due_date, status, statement_date, period_start, period_end, source ("statement"|"email"), source_ref=file_id, updated_at`. Status: `nothing_due` if total_due ≤ 0; else `history` if due_date < today; else `due`.
- Mismatch: stored row with same `statement_id` and `abs(stored − total_due) > 1` → `report.amount_mismatch`.
- `Statement_Files` row keyed `file_id` with counts and `status=imported`.

- [ ] **Step 1: Write failing tests** (`tests/test_statements.py`, synthetic dicts built by a helper `card_ext(**overrides)`; `TODAY="2026-12-07"`):

```python
def test_already_imported_returns_nothing():
    out = import_statement(card_ext(), ACCOUNTS, [], [], [], [{"file_id": "f1", "status": "imported"}], NOW, TODAY)
    assert out["report"]["status"] == "already_imported" and out["Transactions"] == [] and out["Statement_Files"] == []

def test_balance_check_fail_writes_only_log():
    out = import_statement(card_ext(closing_balance=999.0), ACCOUNTS, [], [], [], [], NOW, TODAY)
    assert out["report"]["status"] == "check_failed"
    assert out["Transactions"] == [] and out["Card_Statements"] == []
    assert out["Statement_Files"][0]["status"] == "check_failed" and "₹" in out["Statement_Files"][0]["message"]

def test_balance_check_skipped_without_balances():
    out = import_statement(card_ext(opening_balance="", closing_balance=""), ACCOUNTS, [], [], [], [], NOW, TODAY)
    assert out["report"]["balance_checked"] is False and out["report"]["status"] == "imported"

def test_bank_balance_sign():
    assert balance_gap(bank_ext()) == 0.0   # opening − debits + credits == closing in fixture

def test_statement_status():
    assert statement_status(100, "2026-12-08", TODAY) == "due"
    assert statement_status(100, "2026-11-08", TODAY) == "history"
    assert statement_status(0, "", TODAY) == "nothing_due"

def test_credit_balance_no_due_date():          # Review Focus 3
    out = import_statement(card_ext(total_due=0, due_date="", statement_date="2026-11-25",
                                    opening_balance=100, closing_balance=-50, lines=[line(150, "credit", "payment")]),
                           ACCOUNTS, [], [], [], [], NOW, TODAY)
    row = out["Card_Statements"][0]
    assert row["status"] == "nothing_due" and row["due_month"] == "2026-11"

def test_unknown_card_creates_account():
    out = import_statement(card_ext(issuer="Axis", last4="7777"), ACCOUNTS, [], [], [], [], NOW, TODAY)
    assert out["report"]["new_account"] and out["Accounts"][0]["type"] == "card"
    assert out["Card_Statements"][0]["card_id"] == out["Accounts"][0]["account_id"]

def test_same_statement_id_as_indmoney():
    out = import_statement(card_ext(), ACCOUNTS, [], [], [], [], NOW, TODAY)
    assert out["Card_Statements"][0]["statement_id"] == stable_id("cs", "card_a", "2026-12")

def test_paid_row_mismatch_reported_not_overwritten():   # Review Focus 5
    stored = [{"statement_id": stable_id("cs", "card_a", "2026-12"), "statement_amount": "900", "status": "paid"}]
    out = import_statement(card_ext(), ACCOUNTS, [], stored, [], [], NOW, TODAY)
    assert out["report"]["amount_mismatch"] == {"stored": 900.0, "statement": 1000.0}
    planned = plan_writes("Card_Statements", [CS_HEADER, [stored[0].get(c, "") for c in CS_HEADER]],
                          out["Card_Statements"], "statement_id")
    vals = planned["updates"][0]["values"][0]
    assert vals[CS_HEADER.index("status")] is None and vals[CS_HEADER.index("statement_amount")] is None

def test_check_failed_file_reimports():          # Review Focus 4
    out = import_statement(card_ext(), ACCOUNTS, [], [], [], [{"file_id": "f1", "status": "check_failed"}], NOW, TODAY)
    assert out["report"]["status"] == "imported" and out["Statement_Files"][0]["file_id"] == "f1"

def test_email_summary_only():
    out = import_statement({"file_id": "m1", "kind": "email", "issuer": "American Express", "last4": "1002",
                            "statement_date": "2026-11-21", "total_due": "18,796.40", "due_date": "2026-12-08", "lines": []},
                           ACCOUNTS, [], [], [], [], NOW, TODAY)
    row = out["Card_Statements"][0]
    assert row["source"] == "email" and row["statement_amount"] == 18796.40 and row["status"] == "due"
    assert out["Transactions"] == []
```
(`ACCOUNTS` has `card_a` issuer HDFC last4 1234 and `bank_a` HDFC Bank 5678; `card_ext()` balances: opening 500, one debit 700, one credit 200, closing 1000, total_due 1000, due 2026-12-08; `CS_HEADER` = schema `Card_Statements`.)

- [ ] **Step 2: Run** `python3 -m pytest -q tests/test_statements.py` — Expected: FAIL (ModuleNotFoundError `finance_core.statements`).
- [ ] **Step 3: Implement** the functions above in `statements.py` (lines handled minimally: Task 3 fills them in; for now lines produce no Transactions rows).
- [ ] **Step 4: Run** `python3 -m pytest -q` — Expected: all pass.
- [ ] **Step 5: Commit** `feat(statements): import statement summary with balance check and file log`.

---

### Task 3: `import_statement` — lines, alert matching, categorising

**Files:**
- Modify: `skills/personal-finance/scripts/finance_core/statements.py`
- Test: `tests/test_statements.py`

**Interfaces:**
- Produces: `line_source_ref(account_id: str, line: dict, n: int) -> str` = `"stmt:" + stable_id("stl", account_id, date, f"{amount:.2f}", direction, norm_desc, n)` where `norm_desc` = description lower-cased, whitespace collapsed; `n` = 0-based count of earlier identical (date, amount, direction, norm_desc) lines in the same file.
- Produces: `upi_payee_key(description: str) -> str | None` — first `<handle-local>@<provider>` token; returns last 4 chars of the local part + `@` + provider, lower-cased (`"UPI/john.doe1234@ybl/..."` → `"1234@ybl"`); `None` if no `@` token.
- Transactions rows for a matched alert are **partial**: `{"txn_id", "statement_ref", "updated_at"}` only (plan-writes leaves other columns untouched).
- New-line rows: all `TXN` columns: `source="statement"`, `status` `auto`|`review`, `payee_key` = `upi_payee_key(desc)` for bank lines when not None, else `payee_key("", desc)`, `notes` `suggested: X` if `line.suggested_category`.

Matching (spec §6.3 step 6): candidates = existing rows with `source == "gmail"`, `status != "ignored"`, empty `statement_ref`, same `account_id`, same `direction`, `abs(_num(amount) − line amount) <= 0.01`, `abs(days) <= 3`; each alert matched at most once; for each line pick smallest `abs(days)`, tie → smallest `txn_id`. Lines processed in file order.

- [ ] **Step 1: Write failing tests:**

```python
def test_line_matches_alert_and_is_not_added():
    alert = txn("t1", "2026-11-02", "219.0", acct="card_a")          # Review Focus 2 (string amount)
    out = run_lines([line("₹219.00", date="2026-11-04")], existing=[alert])
    assert out["report"]["matched"] == 1 and out["report"]["added"] == 0
    assert out["Transactions"] == [{"txn_id": "t1", "statement_ref": SID, "updated_at": NOW}]

def test_match_window_edges():
    assert run_lines([line(219, date="2026-11-05")], existing=[txn("t1", "2026-11-02", 219)])["report"]["matched"] == 1
    assert run_lines([line(219, date="2026-11-06")], existing=[txn("t1", "2026-11-02", 219)])["report"]["matched"] == 0

def test_one_to_one_closest_date():
    alerts = [txn("t1", "2026-11-01", 100), txn("t2", "2026-11-03", 100)]
    out = run_lines([line(100, date="2026-11-03"), line(100, date="2026-11-03")], existing=alerts)
    matched = [r["txn_id"] for r in out["Transactions"] if set(r) == {"txn_id", "statement_ref", "updated_at"}]
    assert matched == ["t2", "t1"]

def test_ignored_wrong_direction_other_account_not_matched():
    alerts = [txn("a", "2026-11-02", 50, status="ignored"), txn("b", "2026-11-02", 50, direction="credit"),
              txn("c", "2026-11-02", 50, acct="bank_a")]
    assert run_lines([line(50, date="2026-11-02")], existing=alerts)["report"]["matched"] == 0

def test_identical_lines_get_distinct_ids_and_reimport_is_stable():
    ls = [line(5, desc="APPLE"), line(5, desc="APPLE")]
    first = run_lines(ls); ids = [r["txn_id"] for r in first["Transactions"]]
    assert len(set(ids)) == 2
    again = run_lines(ls, existing=first["Transactions"], file_id="f2")   # overlapping file
    assert again["report"]["added"] == 0

def test_zero_amount_line_dropped():             # Review Focus 1
    out = run_lines([line(0, desc="REWARD POINTS")])
    assert out["Transactions"] == [] and out["report"]["zero_lines"] == 1

def test_kind_categories():
    kinds = {"payment": "Card bill payment", "emi_principal": "Loan EMI", "emi_interest": "Fees & interest",
             "fee": "Fees & interest", "interest": "Fees & interest", "tax": "Fees & interest",
             "transfer": "Transfer to self", "income": "Income"}
    for kind, cat in kinds.items():
        row = run_lines([line(10, kind=kind)])["Transactions"][0]
        assert (row["category"], row["status"]) == (cat, "auto")

def test_rules_then_review_with_suggestion():
    rules = [{"rule_id": "r1", "match_type": "contains", "pattern": "netflix", "category": "Entertainment", "active": "yes"}]
    a = run_lines([line(199, desc="NETFLIX DI SI MUMBAI")], rules=rules)["Transactions"][0]
    assert (a["category"], a["rule_id"], a["status"]) == ("Entertainment", "r1", "auto")
    b = run_lines([line(80, desc="UNKNOWN SHOP", suggested_category="Shopping")])["Transactions"][0]
    assert (b["status"], b["notes"]) == ("review", "suggested: Shopping")

def test_bank_upi_payee_key_matches_alert_rules():
    assert upi_payee_key("UPI/DR/123/john.doe1234@ybl/Payment") == "1234@ybl"
    rules = [{"rule_id": "r2", "match_type": "payee", "pattern": "1234@ybl", "category": "Groceries", "active": "yes"}]
    row = run_bank_lines([line(60, desc="UPI/DR/123/john.doe1234@ybl/x")], rules=rules)["Transactions"][0]
    assert (row["payee_key"], row["category"]) == ("1234@ybl", "Groceries")

def test_emi_purchase_counts_once():
    out = run_lines([line(5429, desc="EMI SOME MERCHANT", kind="purchase"),
                     line(3454, desc="EMI PRIN", kind="emi_principal"), line(188, desc="EMI INT", kind="emi_interest")])
    cats = [r["category"] for r in out["Transactions"]]
    assert cats == ["", "Loan EMI", "Fees & interest"]   # purchase waits for review/rules; principal not spending

def test_full_reimport_is_noop():
    ls = [line(100), line(50, kind="fee")]
    first = run_lines(ls)
    again = run_lines(ls, existing=first["Transactions"], files=first["Statement_Files"])
    assert again["report"]["status"] == "already_imported" and again["Transactions"] == []
```
(`run_lines(lines, existing=[], rules=[], files=[], file_id="f1")` wraps `import_statement` with a balanced `card_ext` whose balances are computed from `lines`; `run_bank_lines` same for `bank_ext`; `SID` = that statement's id; `txn(id, date, amount, acct="card_a", status="auto", direction="debit")` builds a gmail row.)

- [ ] **Step 2: Run** `python3 -m pytest -q tests/test_statements.py` — Expected: new tests FAIL.
- [ ] **Step 3: Implement** `line_source_ref`, `upi_payee_key`, matching and categorising inside `import_statement` as specified.
- [ ] **Step 4: Run** `python3 -m pytest -q` — Expected: all pass.
- [ ] **Step 5: Commit** `feat(statements): import lines with alert matching, EMI and kind categories`.

---

### Task 4: CLI `import-statement` and synthetic fixture

**Files:**
- Modify: `skills/personal-finance/scripts/finance_cli.py`
- Create: `tests/fixtures/statement_synthetic.json`
- Test: `tests/test_cli.py`

**Interfaces:**
- Consumes: `import_statement` (Task 2/3).
- Produces: `finance_cli.py import-statement --now ISO --today YYYY-MM-DD`; stdin `{"extraction", "accounts", "existing", "statements", "rules", "files"}` (all but `extraction` optional, default `[]`); stdout = `import_statement` result; bad amount → exit 2 with `{"error": ...}` (existing `main` handling).

- [ ] **Step 1: Write failing tests:**

```python
def test_import_statement_cli():
    stdin = (ROOT / "tests" / "fixtures" / "statement_synthetic.json").read_text(encoding="utf-8")
    code, out = run("import-statement", "--now", "2026-12-07T10:00:00+05:30", "--today", "2026-12-07", stdin=stdin)
    assert code == 0
    r = out["report"]
    assert (r["status"], r["lines"], r["matched"], r["added"]) == ("imported", 4, 1, 3)
    assert out["Card_Statements"][0]["status"] == "due"

def test_import_statement_bad_amount_cli():
    stdin = json.dumps({"extraction": {"file_id": "x", "kind": "card", "issuer": "HDFC", "last4": "1234",
                        "statement_date": "2026-11-18", "total_due": "see app", "lines": []}})
    code, out = run("import-statement", "--now", "2026-12-07T10:00:00+05:30", "--today", "2026-12-07", stdin=stdin)
    assert code == 2 and "error" in out
```
Fixture: made-up HDFC-style card `••1234`, balanced, 4 lines (one matching an included gmail alert row, one fee, one payment, one purchase), due 2026-12-08.

- [ ] **Step 2: Run** `python3 -m pytest -q tests/test_cli.py` — Expected: FAIL (invalid choice `import-statement`).
- [ ] **Step 3: Implement** `cmd_import_statement` and its subparser.
- [ ] **Step 4: Run** `python3 -m pytest -q` — Expected: all pass.
- [ ] **Step 5: Commit** `feat(cli): import-statement command`.

---

### Task 5: Website — last statement on cards, statement tag on transactions

**Files:**
- Modify: `web/core.js` (`cardView`), `web/app.js` (`cardFace`, `txnItem`)
- Test: `tests/web/core.test.mjs`, `tests/web/smoke.test.mjs`, `tests/web/fixtures.mjs`

**Interfaces:**
- Produces: each `cardView` entry gains `last: {statement_id, amount, due_date, status} | null` — the card's statement with the latest `due_date` of any status (`amount = num(statement_amount)`).
- `cardFace`: when `c.statement` is null and `c.last` exists, show `Last bill ${formatINR(last.amount)} · due ${last.due_date}` in the muted line (no Mark paid button).
- `txnItem`: rows with `source === "statement"` get `<span class="chip dim">statement</span>` after the category.

- [ ] **Step 1: Write failing tests:**

```js
test("cardView exposes last statement of any status", () => {
  const v = cardView([{ account_id: "c1", type: "card", active: "yes" }],
    [{ card_id: "c1", statement_id: "s1", statement_amount: "500", due_date: "2026-10-08", status: "history" },
     { card_id: "c1", statement_id: "s2", statement_amount: "700", due_date: "2026-11-08", status: "history" }], [], "2026-12-07");
  assert.equal(v[0].statement, null);
  assert.deepEqual(v[0].last, { statement_id: "s2", amount: 700, due_date: "2026-11-08", status: "history" });
});
```
Smoke: a fixture card with only a `history` statement renders text `Last bill` in `#cards`; a fixture transaction with `source: "statement"` renders a `statement` chip in the Spending list.

- [ ] **Step 2: Run** `node --test 'tests/web/*.test.mjs'` — Expected: new tests FAIL.
- [ ] **Step 3: Implement** as in Interfaces.
- [ ] **Step 4: Run** `node --test 'tests/web/*.test.mjs'` — Expected: all pass.
- [ ] **Step 5: Commit** `feat(web): last statement on card faces and statement tag on transactions`.

---

### Task 6: Skill workflow and docs

**Files:**
- Modify: `skills/personal-finance/SKILL.md`, `README.md`

Content (spec §6.4–6.5): new section **"## 7. Statements (on request, and in the weekly run)"** with steps: read `Config.statement_folders` (first run: search Drive, propose folders, save key); list PDFs since the oldest needed date (first run `2026-09-01`) minus `Statement_Files`; `read_file_content`; unreadable → `locked`, non-spending PDFs (NPS, broker, credit report) → `skipped`; extract per spec §6.2 (field list and `kind` values verbatim); run `import-statement`; `plan-writes` per tab (`Transactions` key `txn_id`, `Card_Statements` key `statement_id`, `Accounts` key `account_id`, `Statement_Files` key `file_id`); cards without PDFs from the "statement ready" email (`kind: "email"`, `file_id` = message id); report per file + mismatches + new accounts + check failures + locked files + due within 14 days; one `Sync_Log` row. Add rule: statement content goes only to the Sheet and chat. Add `import-statement` to the CLI table. Weekly run (section 6) gains a step "run section 7 for new files". README: one short "Statements" paragraph.

- [ ] **Step 1: Write** the sections.
- [ ] **Step 2: Run** `python3 -m pytest -q && node --test 'tests/web/*.test.mjs'` — Expected: all pass (docs only; confirms nothing broke).
- [ ] **Step 3: Commit** `docs: statements workflow in skill and README`, then push the branch.

---

### Task 7: Live rollout (owner's Sheet)

Not code; done after the final review, in this session, reporting each step.

- [ ] **Step 1:** Migrate the live Sheet: `get_values` each tab's header and row counts (plus Categories names) → `migrate-requests` → apply `batch_update`, `header_writes`, `seed_appends`. Expected: `Statement_Files` tab exists; new columns appended; 2 categories added.
- [ ] **Step 2:** Find statement folders, propose them to the owner in one message, save `Config.statement_folders`.
- [ ] **Step 3:** Import statements dated 2026-09-01 onwards, one file at a time, plus the Amex email summary. Expected per file: `imported`, or a logged `locked`/`check_failed`/`skipped`.
- [ ] **Step 4:** Report to the owner (spec §6.5 step 6) and write one `Sync_Log` row.
