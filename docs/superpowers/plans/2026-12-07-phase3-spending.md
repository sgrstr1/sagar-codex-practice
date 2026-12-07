# Phase 3: Spending + Night redesign — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn alert emails into categorised Transactions with payee rules and budgets, add a Spending tab, and restyle the whole website in the "Night" look.

**Architecture:**
- **Python helpers** in `skills/personal-finance/scripts/finance_core/`:
  - migrate an existing Sheet (new tab, columns, seed rows);
  - build Transaction rows from Claude-extracted alert dicts (dedupe, rules, accounts).
- **Website:** pure spending logic in a new `web/spending.js`; UI in `web/app.js`; the Night
  look in `web/index.html`.
- **Skill text** describes the Weekly workflow. The Sheet stays the source of truth.

**Tech Stack:** Python 3 stdlib + pytest; browser ES modules; `node --test`; Playwright (preinstalled).

**Spec:** `docs/superpowers/specs/2026-12-07-phase3-spending-design.md`
(parent: `2026-12-07-personal-finance-system-design.md`)

## Global Constraints

- No real financial data, alert text, UPI IDs, card numbers, sender addresses or Sheet IDs in the
  repo. Fixtures are made up.
- Statuses exactly: `auto`, `review`, `confirmed`, `ignored`. Groups exactly: `needs`, `wants`,
  `not_spending`.
- Spent = debits − credits in needs/wants categories, status ≠ `ignored`. `review` rows count,
  shown as "Not sorted yet".
- Payee key:
  - UPI: strip mask characters (`*`, `X`, `x` before the digits) and lowercase. `*******1234@YBL`
    and `XXXX1234@ybl` both become `1234@ybl`.
  - Merchants: lowercase, spaces collapsed.
- Duplicate window: same account, amount, direction and payee key within **10 minutes** → later
  one `ignored`, `notes "duplicate of <txn_id>"`.
- Hint window: same amount within **1 day**.
- `txn_id = stable_id("txn", source_ref)`; new bank account id = `stable_id("acct", issuer, last4)`.
- Dates are IST (`Asia/Kolkata`): `txn_date` is the IST calendar date of `sent_at`.
- Night palette as given in spec section 7a: ground `#0a0e14`, tile `#121821` (22px radius), inner
  `#18202b`, line `#222c39`, ink `#eef2f7`, muted `#8b97a8`, series
  `#2dd4a7 #4f8cff #f5b84b #ff7a8a #a78bfa #5eead4`, trouble `#ff6b7d`, Plus Jakarta Sans. Dark
  in both themes.
- Website selectors stay stable: `data-act`, `.due`, `#dlg`, `#conflict`, `[data-ready]`, `main`, `h1`.
- Every Sheet write goes through the existing `saveRow` / `appendRow` (conflict check + Sync_Log).
- Never mark anything `confirmed` without an owner action (chat answer or a website click).

## Review Focus

1. **Owner-sorted row re-run.** An alert re-read after the owner sorted it must not reset
   `category`, `status` or `notes`. Test in Task 2: an existing row comes back unchanged, and
   Task 1's Transactions default preserve covers those columns.
2. **Late-night UTC timestamp.** `sent_at` `2026-12-04T19:30:00Z` is 5 Dec in IST. Test in
   Task 2.
3. **Masks vary by bank.** `XXXX1234@ybl` and `*******1234@YBL` must be one payee. Test in Task 2.
4. **Refund bigger than the month's spend in a category** gives negative net spend; it must show
   as a negative figure, not crash or vanish. Test in Task 3.
5. **Live Sheet already has rows and an `updated_at` column last.** The migration must append the
   new columns after the existing ones and never touch row 2+. Test in Task 1.

---

### Task 1: Schema, seeds and `migrate-requests`

**Files:**
- Modify: `skills/personal-finance/schema/sheet_schema.json`:
  - add tab `Payee_Rules`
    `["rule_id","match_type","pattern","category","created_by","active","updated_at"]` after
    `Categories`;
  - in `Transactions`, insert `payee_key` and `rule_id` before `updated_at`.
- Create: `skills/personal-finance/schema/seeds.json`
  `{"Categories": [[category, group], ...], "Payee_Rules": [[match_type, pattern, category], ...]}`,
  with exactly the starter categories and seed rules in spec section 5 (`Other` in wants). Seed
  rules are only the named patterns; skip "petrol pump names left to owner" and "insurer names
  left to owner".
- Create: `skills/personal-finance/scripts/finance_core/migrate.py`
- Modify: `scripts/finance_core/writes.py`: add
  `DEFAULT_PRESERVE["Transactions"] = ("category","status","notes","rule_id","merchant")`.
- Modify: `scripts/finance_cli.py`: add command `migrate-requests --now ISO`.
- Test: `tests/test_migrate.py`; extend `tests/test_writes.py`.

**Interfaces:**
- Produces:
  - `migrate_requests(schema: dict[str, list[str]], current: dict[str, dict], seeds: dict, now: str) -> dict`
    - `current` = `{tab: {"header": [str], "row_count": int}}`, for tabs that exist
      (`row_count` excludes the header).
    - Returns `{"batch_update": [addSheet requests], "header_writes": [{"range","values"}], "seed_appends": [{"range","values"}]}`.
  - Seed row ids: `stable_id("rule", match_type, pattern)`; Categories rows keyed by `category`.
    `created_by "seed"`, `active "yes"`, `updated_at` = now, `monthly_budget ""`.
  - CLI stdin `{"current": {...}}` → that dict.

- [ ] **Step 1: Write failing tests** in `tests/test_migrate.py`:
  - `test_adds_missing_tab_with_header`: `current` lacks `Payee_Rules`. One `addSheet` with title
    `Payee_Rules`, and a header write `Payee_Rules!A1` equal to the schema columns.
  - `test_appends_missing_columns_after_existing`: Transactions current header = old 12 columns
    ending `updated_at`. One header write with range `Transactions!M1` and values
    `[["payee_key","rule_id"]]`.
  - `test_seeds_only_empty_tabs`: Categories `row_count` 0 → seed_appends has `Categories!A1` with
    19 rows `[category, group, "", now]`. Payee_Rules `row_count` 3 → no Payee_Rules seed.
  - `test_idempotent`: when `current` equals the full schema with rows, all three lists are empty.
  - `test_seed_rules_longest_first_patterns_present`: seeds contain `SWIGGY INSTAMART` →
    Groceries and `SWIGGY` → Food delivery & dining.
  - In `tests/test_writes.py`, `test_transactions_default_preserve`: an existing row with
    category "Groceries", status "confirmed"; a new row with category "" and status "review" →
    the planned update has `None` in those cells.
  - `test_schema_valid` (existing) still passes.
- [ ] **Step 2:** `python3 -m pytest -q tests/test_migrate.py tests/test_writes.py` → FAIL
  (module missing).
- [ ] **Step 3:** Implement `migrate.py`, the seeds file, the schema edits, the preserve default
  and the CLI command.
  - Column letters for appended headers: convert `len(current header) + 1` to an A1 column.
  - Never emit a write for row ≥ 2 except into an empty tab.
- [ ] **Step 4:** `python3 -m pytest -q` → all pass.
- [ ] **Step 5:** Commit `feat(skill): payee rules tab, seeds and sheet migration`.

### Task 2: `build-transactions`, `sort-payee` and the Weekly skill text

**Files:**
- Create: `skills/personal-finance/scripts/finance_core/transactions.py`
- Create: `tests/fixtures/alerts_synthetic.json` (made-up alerts covering every case below)
- Modify: `scripts/finance_cli.py`: commands `build-transactions --now ISO` and
  `sort-payee --now ISO`.
- Modify: `skills/personal-finance/SKILL.md`:
  - new section "Weekly (spending)", following spec section 6 steps 1–7, using these commands;
  - "Setup" gains a migration step with `migrate-requests` and the `alert_senders` discovery
    (owner confirms; Config only);
  - the CLI table gains the three commands;
  - the "does not do yet" list drops spending.
- Test: `tests/test_transactions.py`, plus one case per command in `tests/test_cli.py`.

**Interfaces:**
- Consumes: `stable_id` (ids.py); `_num` (payments.py) for amounts.
- Produces:
  - `payee_key(channel: str, payee_raw: str) -> str`
  - `build_transactions(alerts: list[dict], hints: list[dict], accounts: list[dict], rules: list[dict], existing: list[dict], now: str) -> dict`
    - Returns `{"rows": [dict], "new_accounts": [dict], "review": [dict], "stats": {"alerts", "declined", "duplicates", "new", "unchanged", "auto", "review"}}`.
    - Row dicts use the Transactions columns. New rows have `source "gmail"` and
      `source_ref` = the message id.
  - `sort_payee(existing: list[dict], payee_key: str, category: str, rule_id: str, now: str) -> list[dict]`:
    every `review` row with that key, with `category`, `status "confirmed"`, `rule_id` and
    `updated_at` set.
  - Alert dict fields exactly as spec section 6 step 2. A hint is `{amount, date, merchant}`.
    Rule dicts are Payee_Rules rows.
- `kind_hint` → category without a rule: `card_bill` → "Card bill payment", `transfer` →
  "Transfer to self", `investment` → "Investments", `income` → "Income".

- [ ] **Step 1: Write failing tests** in `tests/test_transactions.py` (synthetic):
  - `test_declined_dropped`: `stats.declined == 1`; no row.
  - `test_duplicate_within_10_min_ignored`: two alerts, same account/amount/key, 4 min apart →
    second has `status "ignored"`, `notes "duplicate of <first txn_id>"`. At 11 min apart, both
    are kept.
  - `test_existing_txn_unchanged`: an alert whose txn_id is in `existing` (with category
    "Rent", status "confirmed") → the row equals the existing row; `stats.unchanged == 1`.
  - `test_payee_key_masks`: `payee_key("upi","*******1234@YBL") == payee_key("upi","XXXX1234@ybl") == "1234@ybl"`;
    `payee_key("card","DMART  Avenue Supermart") == "dmart avenue supermart"`.
  - `test_rule_priority`: rules `payee 1234@ybl → Household help`,
    `contains swiggy → Food delivery & dining`, `contains swiggy instamart → Groceries`.
    Merchant "SWIGGY INSTAMART BLR" → Groceries; UPI key 1234@ybl → Household help, with
    `rule_id` set and `status "auto"`.
  - `test_hint_names_masked_upi`: UPI ₹847 on 2026-12-03 plus hint ₹847 / 2026-12-04 /
    "Blinkit" → merchant "Blinkit", payee_key stays the UPI key.
  - `test_kind_hint_card_bill`: no rule, `kind_hint card_bill` → "Card bill payment", auto, no
    rule_id.
  - `test_refund_credit_uses_rule`: credit with `kind_hint refund` from a merchant with a rule →
    same category, `direction "credit"`.
  - `test_unknown_goes_to_review_with_suggestion`: → `status "review"`,
    `notes "suggested: Groceries"`, listed in `review`.
  - `test_unknown_account_created`: last4 "9999", issuer "Testbank", not in Accounts → one
    `new_accounts` entry (`type "bank"`, id `stable_id("acct","Testbank","9999")`) and the row
    uses that id.
  - `test_txn_date_is_ist`: `sent_at "2026-12-04T19:30:00Z"` → `txn_date "2026-12-05"`.
  - `test_bad_amount_raises`: amount "see app" → `ValueError` (CLI turns it into an error JSON,
    exit 2).
  - `test_sort_payee`: three rows (two review rows with key k, one confirmed with key k) → two
    returned, both confirmed with the given category and rule_id.
- [ ] **Step 2:** `python3 -m pytest -q tests/test_transactions.py` → FAIL.
- [ ] **Step 3:** Implement `transactions.py` and the CLI commands.
  - Process alerts in `sent_at` order.
  - Compare duplicates only among this run's new rows and existing rows from the last day.
- [ ] **Step 4:** `python3 -m pytest -q` → all pass.
- [ ] **Step 5:** Update SKILL.md as listed in Files.
  - Gmail query: `from:(<alert_senders joined with " OR ">) newer_than:8d`.
  - Rule: Claude never sets `confirmed` without the owner's answer.
- [ ] **Step 6:** Commit `feat(skill): weekly spending extraction with payee rules`.

### Task 3: `web/spending.js`: pure spending logic

**Files:**
- Create: `web/spending.js`
- Create: `tests/web/spending.test.mjs`; extend `tests/web/fixtures.mjs` with `TXNS`, `CATS`,
  `RULES` (header + rows, made up; Transactions header = schema order incl.
  `payee_key, rule_id`).

**Interfaces:**
- Consumes: `num`, `daysBetween`, `makeId`, `newRow` from `core.js`.
- Produces:
  - `monthOf(date: string) -> "YYYY-MM"`
  - `monthSpending(txns: object[], cats: object[], month: string) -> {month, total, budget, unsorted, groups: {needs, wants}, byCategory: [{category, group, spent, budget, over}], notSpending: [{category, net}]}`
    - `byCategory` covers needs/wants categories with spent ≠ 0 or a budget, sorted by spent
      desc.
    - `budget` is the sum of numeric budgets (or `null` when none).
    - `over` = budget set and spent > budget.
    - `unsorted` = spent in `review` rows.
  - `toSortQueue(txns) -> object[]`: status `review`, oldest `txn_date` first.
  - `samePayeeReview(txns, payeeKey, exceptTxnId) -> object[]`
  - `suggestBudget(txns, category, today) -> number|null`:
    - average of that category's spent over the last up-to-3 **full** months before `today`'s
      month, rounded up to ₹500;
    - `null` if there is no full month with data.
  - `categoryIcon(category) -> string`: one of
    `cart bowl home car bag bolt heart shield plane gift book dots`, by keyword map (Groceries →
    cart, Food → bowl, Rent → home, Fuel/transport → car, Shopping → bag, Utilities → bolt,
    Health/Personal care → heart, Insurance → shield, Travel → plane, Gifts → gift, Education →
    book, else dots).

- [ ] **Step 1: Write failing tests** in `spending.test.mjs`:
  - `monthSpending` for "2026-12":
    - `total` = debits − credits of needs/wants, excluding ignored;
    - a not_spending debit ("Card bill payment") is absent from `total` and present in
      `notSpending`;
    - one review row adds to `unsorted` and `total`;
    - Food over its ₹5,000 budget → `over === true`;
    - `budget` = sum of set budgets.
  - `refund bigger than spend`: Shopping debit 500, credit 800 → `spent === -300`; the total
    reflects it.
  - `toSortQueue` order oldest first; `samePayeeReview` excludes the given id and
    non-review rows.
  - `suggestBudget`: Groceries full months Sep 9000, Oct 10200, Nov 9600 with today
    "2026-12-07" → `10000`. Only the current month present → `null`.
  - `categoryIcon("Food delivery & dining") === "bowl"`, `("Something") === "dots"`.
- [ ] **Step 2:** `node --test 'tests/web/*.test.mjs'` → FAIL (module missing).
- [ ] **Step 3:** Implement `spending.js`.
- [ ] **Step 4:** `node --test 'tests/web/*.test.mjs'` → all pass.
- [ ] **Step 5:** Commit `feat(web): spending month views, sort queue and budget suggestion`.

### Task 4: Night redesign of the existing website

**Files:**
- Modify: `web/index.html` (style block rewritten to Night; same body skeleton ids)
- Modify: `web/app.js` (view functions for overview, net-worth, cards, bills, options, and the
  dialogs)
- Modify: `tests/web/smoke.test.mjs`

**Interfaces:**
- Consumes: the `core.js` exports as in Phase 2.
- Produces (in `app.js`, used by Task 5):
  - `tile(title, sub, body, span)`, `ring(r, frac, colour, width) -> svg string`,
  - `areaChart(svgEl, points: [{label, value}])` (ResizeObserver inside),
  - `donut(svgEl, items: [{label, value}])`, `SERIES` (the six series colours),
  - `iconSvg(name)` for the 12 icon names in Task 3.

- [ ] **Step 1: Add failing smoke tests:**
  - `smoke: night look`: the computed `body` background is `rgb(10, 14, 20)`, both with and
    without `data-theme="light"` on the root.
  - `smoke: overview graphics`: `#area path` exists; `#donut circle` count ≥ 2; `.cc` (card
    face) count === 3 on `#cards`; each card has an `svg` ring with text ending in `%`.
- [ ] **Step 2:** `node --test 'tests/web/*.test.mjs'` → the new tests FAIL; the old ones pass.
- [ ] **Step 3:** Restyle following the mockup and spec 7a.
  - Overview: hero tile with net worth, change chip, area chart over `netWorthSeries` (net) and
    3 stat panels; allocation donut; dues timeline (`.due` rows with day badge); spending tile
    placeholder ("Spending appears after the first weekly run") until Task 5.
  - Net worth: donut + table with drift.
  - Cards: `.cc` card faces with gradients from a fixed list by index (no bank colours),
    utilization ring (amber `#f5b84b` above 30%), bill pill, buttons below each card.
  - Bills: tile list with icon, amount, day, reminder status.
  - Dialogs: dark tiles.
  - The page stays dark in both themes.
- [ ] **Step 4:** `node --test 'tests/web/*.test.mjs'` → all pass, including the 400px
  no-scroll test.
- [ ] **Step 5:** Screenshot Overview and Cards at 1200px and 400px for a look (not committed).
  Fix any overlap.
- [ ] **Step 6:** Commit `feat(web): Night redesign with charts, rings and card faces`.

### Task 5: Spending tab, sort flow and budgets

**Files:**
- Modify: `web/app.js`, `web/index.html` (nav link `#spending`; `VIEWS` gains `spending`)
- Modify: `tests/web/smoke.test.mjs` (fixtures gain the Transactions, Categories and
  Payee_Rules tabs)

**Interfaces:**
- Consumes: Task 3 exports; Task 4 helpers; `saveRow(tab, row, changes)`,
  `appendRow(tab, header, obj)`, `run(btn, label, fn)` from Phase 2.
- `TABS` gains `Transactions`, `Categories`, `Payee_Rules`.

- [ ] **Step 1: Add failing smoke tests:**
  - `smoke: spending renders`: `#spending` shows the title "Spent ₹… of ₹… budget in December",
    one `.cat` row per byCategory entry, and the over-budget row has class `over`.
  - `smoke: sort with remember`: click `[data-act="sort"]` on the oldest review row, choose
    "Household help", keep Remember ticked, Save. The recorded writes, in order:
    1. `update_values` on that row (`status "confirmed"`, category, `rule_id` = the new id);
    2. `append_values` on `Payee_Rules!A1` (`match_type "payee"`, pattern = payee_key,
       `created_by "site"`);
    3. `update_values` on the sibling review row with the same payee_key.
    Untouched cells are `null`.
  - `smoke: ignore excluded`: `[data-act="ignore"]` writes `status "ignored"`. After the fake
    re-read returns that change, the total drops by that amount.
  - `smoke: overview spending figure`: the overview shows "Spent this month" and "N to sort".
  - The existing 400px test loops over `#spending` too.
- [ ] **Step 2:** `node --test 'tests/web/*.test.mjs'` → the new tests FAIL.
- [ ] **Step 3:** Implement per spec section 7:
  - month picker (prev/next buttons, `data-act="month"`);
  - budget ring + category rows (icon tile, bar, budget marker, "over" chip);
  - groups subtotal; not-spending list;
  - To sort strip + queue (`data-act="sort"` and `"ignore"` with `data-id` = txn_id);
  - sort dialog (category select pre-set from `notes` "suggested: X", Remember checkbox
    `name="remember"` checked);
  - transactions list for the month (filter select, `data-act="edit-txn"`, restore ignored);
  - Editing an `auto` row asks "Also change the rule for this payee?" (a checkbox in the
    dialog). If ticked, the rule row's category is updated via `saveRow("Payee_Rules", …)`.
  - "Add transaction" (`source "manual"`, `status "confirmed"`, `txn_id` via
    `makeId("txn", …)`);
  - budgets dialog with "Suggested ₹X" hints;
  - Overview spending tile (ring + top 4 categories + sort strip);
  - the sibling backfill shows progress "Sorting 2 of 5…".
- [ ] **Step 4:** `node --test 'tests/web/*.test.mjs'` → all pass; `python3 -m pytest -q` →
  all pass.
- [ ] **Step 5:** Commit `feat(web): spending tab with sorting, payee memory and budgets`.

### Task 6: Migrate the live Sheet, publish, document

**Files:**
- Modify: `README.md` (Spending + Night sections; test commands)
- No repo files hold live data.

- [ ] **Step 1:** Live migration (owner's Sheet; nothing committed):
  1. Google Sheets `get_values` header rows for each tab, plus counts.
  2. `migrate-requests`.
  3. `update_spreadsheet` with `batch_update`, then `update_values` for each header write, then
     `append_values` for each seed append.
  4. Re-read and confirm: `Payee_Rules` has 31 rows (matching seeds.json); Transactions header
     ends `updated_at, payee_key, rule_id`.
- [ ] **Step 2:** Discover alert senders:
  1. Gmail `search_threads` for the last 60 days of debit/credit alerts.
  2. Show the distinct senders to the owner and write the confirmed list to Config
     `alert_senders`.
  3. Write any bank the owner names as not emailing alerts to `no_email_alert_banks`.
- [ ] **Step 3:** Republish `web/index.html`, `web/app.js`, `web/core.js` and `web/spending.js`
  to the existing artifact with `publish_files` (slug from the Phase 2 publish, `base_version`
  from `get_artifact`). The declaration is unchanged (same Sheets tools).
- [ ] **Step 4:** Update README; `python3 -m pytest -q` and `node --test 'tests/web/*.test.mjs'`
  → all pass.
- [ ] **Step 5:** Commit `docs: spending and Night website`; push.
- [ ] **Step 6:** Offer the owner the first weekly run. Running it is the Weekly workflow itself,
  done with the owner in chat.
