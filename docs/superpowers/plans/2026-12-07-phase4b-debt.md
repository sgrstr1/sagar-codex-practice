# Phase 4b: Debt tracker and prepayment planner — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A `Debts` tab, a tested Python engine that ranks loans, answers "where should ₹X go" and writes a month-by-month prepayment plan, and a website Debt tab with a live what-if slider running the same per-loan maths in JS.

**Architecture:** `finance_core/debt.py` holds pure functions over Sheet rows (strings in, numbers out). Four CLI commands wrap them. `web/debt.js` ports only the per-loan maths (project, schedule, prepay effect); one JSON fixture of cases is run by both pytest and `node --test`, so the two copies cannot drift. The Sheet gains `Debts` and `Debt_Plan` through the existing migration.

**Tech Stack:** Python 3 stdlib + pytest; vanilla JS ES modules + `node --test` + Playwright smoke tests.

**Spec:** `docs/superpowers/specs/2026-12-07-phase4b-debt-design.md`

## Global Constraints

- Synthetic loans only in the repo and fixtures. No lender reference numbers, Sheet IDs or real balances.
- Never move money, never mark anything paid, never call INDmoney `save_analysis` or pass `family_member`.
- GST: **18%** on interest when `gst_on_interest` is `yes`; **18%** on every prepayment/foreclosure fee.
- Assumed fee: Config `debt_assumed_card_foreclosure_pct`, default **3**; any blank fee used in a calculation takes it and is flagged `fee_assumed: true`.
- Interest-only loans: ranking `months_left = 12`; lump-sum saving measured over **12 months**.
- Plan stops after **120** months. Part-payment rules blank (`part_prepay_per_year` blank or 0) → part-payment not allowed, reason `"part-payment rules unknown: read the loan agreement"`.
- Python and JS outputs agree within **₹0.01** (rates within 0.0001).
- Money rounded to 2 decimals only in outputs; no rounding inside the month loop.
- Commit trailer on every commit:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` and `Claude-Session: https://claude.ai/code/session_0123dv1SWDbY8Lwbc2PGy3zx`
- Push only to `claude/indmoney-personal-finance-skill-wkncpq`; no PR.

## Review Focus

1. EMI that does not cover a month's interest (wrong EMI or derived rate) — `ValueError` naming the loan, never an endless loop; the site shows "check the EMI" on that card. (Task 2 test, Task 6 test)
2. Sheet cells as strings with ₹, commas, `%` or blanks (`"₹1,23,456"`, `"13.25%"`, `""`) — parsed, blanks become `None`, not 0, for fee/rule columns. (Task 2 test)
3. A loan with less than one EMI left — schedule has 1 row, `months_left` 1, fee spread uses `max(months_left, 1)`. (Task 3 test)
4. Lump sum larger than all debt — every loan closed, `left_over` reported, nothing negative. (Task 3 test)
5. `status = closed` rows and an empty `Debt_Plan` — ignored by the engine; the site says "Ask Claude for a debt review" instead of blank tiles. (Task 3 test, Task 7 test)

---

### Task 1: Sheet tabs and preserve rules

**Files:**
- Modify: `skills/personal-finance/schema/sheet_schema.json` (append two tabs at the end)
- Modify: `skills/personal-finance/scripts/finance_core/writes.py` (`DEFAULT_PRESERVE`)
- Test: `tests/test_schema.py`, `tests/test_migrate.py`, `tests/test_writes.py`

**Interfaces:**
- Produces: tab `Debts` = `["debt_id","account_id","kind","name","lender","principal","annual_rate","rate_source","gst_on_interest","emi","interest_only","first_emi_date","tenure_months","emi_day","outstanding","outstanding_as_of","outstanding_source","foreclosure_fee_pct","part_prepay_fee_pct","part_prepay_min_emis","part_prepay_max_pct_per_year","part_prepay_per_year","fees_source","status","notes","updated_at"]`.
- Produces: tab `Debt_Plan` = `["month","step","debt_id","action","amount","fee","balance_after","note","generated_at"]`; `action` ∈ `summary | emi | prepay | foreclose | close`.
- Produces: `DEFAULT_PRESERVE["Debts"] = ("status", "notes")`. (Rate and fee keeping is conditional, so it lives in Task 5's `debt_rows`.)

- [ ] **Step 1: Write failing tests**: `test_schema_has_debt_tabs` (both headers exactly as above, `Debts` key column first); `test_migration_adds_debt_tabs` (a `current` built from the old schema without the two tabs yields two `addSheet` requests and their header writes); `test_debts_preserve_status_and_notes` (`plan_writes("Debts", existing, [row], "debt_id")` leaves `status`/`notes` as `None` in the update). Update any pinned tab count.
- [ ] **Step 2: Run** `pytest tests/test_schema.py tests/test_migrate.py tests/test_writes.py -q` — Expected: the three new tests FAIL.
- [ ] **Step 3: Add the tabs and the preserve entry.**
- [ ] **Step 4: Run** the same command — Expected: all PASS.
- [ ] **Step 5: Commit** `feat(debt): Debts and Debt_Plan tabs`.

### Task 2: Per-loan maths

**Files:**
- Create: `skills/personal-finance/scripts/finance_core/debt.py`
- Test: `tests/test_debt.py`

**Interfaces:**
- Produces:
  - `parse_debt(row: dict) -> dict`: numbers as float or `None` (blank), `interest_only`/`gst_on_interest` as bool, `tenure_months`/`emi_day`/`part_prepay_*` counts as int or `None`; keeps `debt_id, name, kind, status, first_emi_date, outstanding_as_of, fees_source`. Defaults by kind when blank: `card_emi` → gst yes; `loan_against_securities` → interest_only yes.
  - `solve_rate(principal: float, emi: float, tenure_months: int) -> float`: annual % by bisection on the EMI formula, 0–60%, to 1e-6.
  - `emi_dates(first_emi_date: str, emi_day: int, after: str, until: str) -> list[str]`: monthly dates on `emi_day` (clamped to month end) with `after < d <= until`, never before `first_emi_date`.
  - `project(debt: dict, today: str) -> dict`: copy with `outstanding` rolled forward one schedule month per EMI date in `(outstanding_as_of, today]`, `outstanding_as_of = today`, and `emis_paid` = EMI dates from `first_emi_date` to `today` inclusive (`None` when `first_emi_date` blank).
  - `schedule(debt: dict) -> dict`: `{"rows": [{"interest","gst","principal","balance"}], "months", "interest_total", "gst_total"}` from `outstanding`. Month interest = `balance × rate/1200`; principal = `min(emi − interest, balance)`; interest-only → 12 rows, principal 0. Raises `ValueError(f"{name}: EMI does not cover the month's interest")` when `emi ≤ interest` on a non-interest-only loan.
  - `prepay_effect(debt: dict, amount: float, assumed_fee_pct: float, prepays_last_12m: int = 0) -> dict`: `{"debt_id","eligible","reason","applied","fee","fee_assumed","saved","net_saving","months_cut","closes"}`.
    - `amount ≥ outstanding + fee` → foreclose: `applied = outstanding`, fee from `foreclosure_fee_pct`.
    - else `card_emi` → ineligible, reason `"card EMIs can only be closed in full: needs ₹<outstanding+fee>"`.
    - else part-payment: ineligible when rules unknown (Global Constraints), when `emis_paid < part_prepay_min_emis` (`"allowed after <n> EMIs"`), or when `prepays_last_12m ≥ part_prepay_per_year` (`"<n> part-payment(s) a year already used"`). `applied = min(amount, outstanding × max_pct/100)` when `max_pct` set; fee from `part_prepay_fee_pct`.
    - fee = `applied × pct/100 × 1.18`; `saved` = (interest+GST of `schedule` before) − (after, same EMI); interest-only → `applied × rate/100 × (1.18 if gst else 1)`; `months_cut` = months before − after (0 for interest-only).

- [ ] **Step 1: Write failing tests** in `tests/test_debt.py` (synthetic rows as Sheet strings):

```python
PL = {"debt_id": "d1", "name": "Bank loan", "kind": "personal_loan", "principal": "1,00,000",
      "annual_rate": "12%", "emi": "8884.88", "outstanding": "₹1,00,000", "outstanding_as_of": "2026-01-01",
      "first_emi_date": "2026-01-05", "emi_day": "5", "tenure_months": "12",
      "part_prepay_per_year": "1", "part_prepay_min_emis": "0", "part_prepay_fee_pct": "0", "status": "active"}

def test_parse_debt_strings_and_blanks():
    d = parse_debt({**PL, "foreclosure_fee_pct": ""})
    assert d["outstanding"] == 100000 and d["annual_rate"] == 12 and d["foreclosure_fee_pct"] is None
def test_solve_rate_recovers_12_pct():
    assert abs(solve_rate(100000, 8884.88, 12) - 12) < 0.01
def test_schedule_amortises_to_zero():
    s = schedule(parse_debt(PL)); assert s["months"] == 12 and abs(s["interest_total"] - 6618.5) < 0.2
    assert s["rows"][-1]["balance"] == 0
def test_schedule_card_adds_gst():
    s = schedule(parse_debt({**PL, "kind": "card_emi"})); assert abs(s["gst_total"] - 0.18 * s["interest_total"]) < 0.01
def test_interest_only_twelve_rows():
    d = parse_debt({**PL, "kind": "loan_against_securities", "annual_rate": "10.4", "emi": "", "outstanding": "50000"})
    s = schedule(d); assert s["months"] == 12 and abs(s["rows"][0]["interest"] - 433.33) < 0.01
    assert all(r["principal"] == 0 for r in s["rows"])
def test_emi_below_interest_raises():
    with pytest.raises(ValueError, match="Bank loan"):
        schedule(parse_debt({**PL, "emi": "900"}))
def test_project_rolls_forward_two_emis():
    p = project(parse_debt(PL), "2026-02-10")
    assert p["emis_paid"] == 2 and p["outstanding"] < 100000 - 2 * 7800
def test_part_prepay_cuts_months():
    e = prepay_effect(project(parse_debt(PL), "2026-01-01"), 50000, 3)
    assert e["eligible"] and e["applied"] == 50000 and e["fee"] == 0 and e["months_cut"] == 6 and e["net_saving"] > 0
def test_part_prepay_capped():
    e = prepay_effect(parse_debt({**PL, "part_prepay_max_pct_per_year": "25"}), 50000, 3)
    assert e["applied"] == 25000
def test_part_prepay_too_early():
    e = prepay_effect(project(parse_debt({**PL, "part_prepay_min_emis": "12"}), "2026-03-01"), 10000, 3)
    assert not e["eligible"] and "after 12 EMIs" in e["reason"]
def test_part_prepay_rules_unknown():
    e = prepay_effect(parse_debt({**PL, "part_prepay_per_year": ""}), 10000, 3)
    assert not e["eligible"] and "rules unknown" in e["reason"]
def test_card_needs_full_amount_and_fee_is_assumed():
    card = parse_debt({**PL, "kind": "card_emi", "outstanding": "10000", "emi": "3400", "foreclosure_fee_pct": ""})
    assert not prepay_effect(card, 5000, 3)["eligible"]
    e = prepay_effect(card, 20000, 3); assert e["closes"] and e["fee"] == 354.0 and e["fee_assumed"]
```

- [ ] **Step 2: Run** `pytest tests/test_debt.py -q` — Expected: FAIL (`ModuleNotFoundError: finance_core.debt`).
- [ ] **Step 3: Implement the six functions** with the signatures above. Reuse the money parser used by `statements.py` (`_num`) for ₹/commas; strip `%` too.
- [ ] **Step 4: Run** `pytest tests/test_debt.py -q` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(debt): per-loan schedule and prepayment maths`.

### Task 3: Ranking and lump sum

**Files:** Modify `finance_core/debt.py`; Test `tests/test_debt.py`

**Interfaces:**
- Consumes: Task 2 functions.
- Produces:
  - `rank(debts: list[dict], assumed_fee_pct: float) -> list[dict]` over parsed, projected, `status != "closed"` loans: `{"debt_id","name","true_rate","fee_drag","net_return","months_left","fee_assumed"}`, highest `net_return` first. `fee_pct` = `part_prepay_fee_pct` when part-payment rules are known, else `foreclosure_fee_pct`, blank → assumed. `months_left` from `schedule` (12 for interest-only).
  - `lump_sum(debts: list[dict], amount: float, assumed_fee_pct: float) -> dict`: `{"ranking", "options": [prepay_effect(d, amount)] per loan in rank order, "split": [{"debt_id","amount","fee","net_saving"}], "left_over"}`. Split: walk the ranking, skip `net_return ≤ 0`, give each eligible loan `prepay_effect(d, remaining)` (`amount` in split = applied + fee), subtract, continue while `remaining > 0`.

- [ ] **Step 1: Write failing tests**:
  - `test_rank_card_near_end_falls_below_personal_loan`: card 16%, gst, outstanding 10000, EMI 3400 (3 months), fee 3% → `net_return ≈ 18.88 − 14.16 = 4.72` (±0.01); PL 13.25%, fee "0", known rules → 13.25; order `[PL, card]`.
  - `test_rank_less_than_one_emi_left`: outstanding 500, EMI 3400 → `months_left == 1`, no division error.
  - `test_rank_skips_closed`: a `status: closed` row is absent.
  - `test_lump_sum_split_follows_ranking`: PL + card, amount 30000 → first split entry is the PL.
  - `test_lump_sum_more_than_all_debt`: amount 10,00,000 → every loan `closes`, `left_over = amount − Σ split amount`, `left_over > 0`.
- [ ] **Step 2: Run** `pytest tests/test_debt.py -q` — Expected: the five new tests FAIL.
- [ ] **Step 3: Implement `rank` and `lump_sum`.**
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(debt): ranking and lump-sum split`.

### Task 4: Monthly plan

**Files:** Modify `finance_core/debt.py`; Test `tests/test_debt.py`

**Interfaces:**
- Produces: `monthly_plan(debts: list[dict], monthly_extra: float, start_month: str, assumed_fee_pct: float, now: str, max_months: int = 120) -> dict` → `{"rows": [Debt_Plan row dicts], "debt_free_month": "YYYY-MM" | None, "cost_with_plan", "cost_emi_only", "saved", "notes": [...]}`. `rows[0]` is a summary row: `step 0`, `action "summary"`, `month` = start month, `amount` = saved, `note` = debt-free month or "not debt-free within 120 months" (the website reads it).

Month loop (an algorithm the signature does not fix):
```
for each month m from start_month:
    pay every open loan's month (interest, GST, principal) -> row action "emi"; a loan reaching 0 -> row "close", its EMI joins `freed`
    pot += monthly_extra + freed
    for loan in rank(open loans):            # re-ranked each month
        if loan.net_return <= 0: continue
        e = prepay_effect(loan, pot, assumed_fee_pct, prepays in the last 12 plan months for that loan)
        if e.eligible: apply it (row "prepay" or "foreclose", fee in `fee`), pot -= applied + fee; if foreclosed continue else break
        elif loan can only be closed in full (card_emi, or interest-only without part rules): break   # save up for it
        else: continue                        # part-payment not allowed this month: next loan
    stop when no open loans, or after max_months (debt_free_month None, note "not debt-free within 120 months")
```
`cost_emi_only` = interest + GST of every amortising loan to its end, plus interest-only loans for as many months as the plan kept them open (120 if never closed). Notes carry one line per loan with `fee_assumed` ("confirm the fee with the lender before paying") or unknown part-payment rules.

- [ ] **Step 1: Write failing tests**:
  - `test_plan_rolls_freed_emi_into_pot`: loan A ends in month 2 (outstanding < 2 EMIs), loan B with `part_prepay_per_year: "12"`, extra 1000 → B's `prepay` row in month 3 has amount `1000 + emi_A` (±0.01).
  - `test_plan_saves_versus_emi_only`: `saved > 0`, `debt_free_month` earlier than B's own last month, `rows[0]["action"] == "summary"` with `amount == round(saved, 2)`.
  - `test_plan_saves_up_for_card_closure`: only a card EMI (outstanding 10000) and extra 4000 → first `foreclose` row is in month 2 or 3, no `prepay` rows for the card.
  - `test_plan_stops_at_120`: extra 0, a loan needing 200 months → `debt_free_month is None`, last row month = start + 119, note present.
  - `test_plan_flags_assumed_fee`: card with blank fee → a note containing "confirm the fee".
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement `monthly_plan`.**
- [ ] **Step 4: Run** `pytest tests/test_debt.py -q` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(debt): monthly prepayment plan`.

### Task 5: Debts rows, cross-check, CLI

**Files:** Modify `finance_core/debt.py`, `scripts/finance_cli.py` (docstring + parser); Test `tests/test_debt.py`, `tests/test_cli.py`

**Interfaces:**
- Produces:
  - `debt_rows(found: list[dict], existing: list[dict], now: str) -> list[dict]`: one Sheet row per found loan. `debt_id = stable_id("debt", lender, reference)` (`reference` is in `found`, not a column). Blank `annual_rate` with principal, EMI, tenure → `solve_rate`, `rate_source: derived`. Kind defaults as in `parse_debt`. Keeping owner values: if the existing row has `rate_source == "owner"`, keep its `annual_rate`/`rate_source`; if existing `fees_source` is `document` or `owner` and the new one is not `document`, keep all fee columns and `fees_source`.
  - `cross_check(debts: list[dict], liabilities: list[dict], today: str) -> list[dict]`: for `personal_loan` and `loan_against_securities` rows, compare projected `outstanding` with the latest `Liability_Snapshots` row of the same `account_id`; report `{"debt_id","ours","indmoney","diff"}` where `|diff| > max(1000, 2% of ours)`. (Builder's call: match on `account_id`; card EMIs are inside the card's total in INDmoney, so they are not compared.)
  - CLI (stdin JSON, stdout JSON, errors as `{"error"}` exit 2):
    - `debt-rows --now ISO --today D`: `{"found","existing","liabilities"}` → `{"rows","mismatches"}`
    - `debt-rank --today D`: `{"debts","config"}` → `{"ranking"}`
    - `debt-lump-sum --amount X --today D`: `{"debts","config"}` → lump-sum dict
    - `debt-plan --today D --now ISO`: `{"debts","config"}` → plan dict; `start_month` = month after `--today`; `monthly_extra` from `config["debt_monthly_extra"]` (missing → error "set debt_monthly_extra in Config"); assumed pct from config, default 3. `debts` are Sheet rows; every command projects them to `--today`.

- [ ] **Step 1: Write failing tests**: `test_debt_rows_derives_rate` (rate ≈ 12, `rate_source: derived`); `test_debt_rows_keeps_owner_rate_and_document_fees`; `test_cross_check_reports_big_gap_only` (gap 500 → none; gap 5000 → one); in `test_cli.py`: `test_debt_lump_sum_cli` and `test_debt_plan_cli_requires_monthly_extra` (exit 2, error text).
- [ ] **Step 2: Run** `pytest tests/test_debt.py tests/test_cli.py -q` — Expected: new tests FAIL.
- [ ] **Step 3: Implement** the two functions and four commands.
- [ ] **Step 4: Run** `pytest -q` — Expected: whole suite PASS.
- [ ] **Step 5: Commit** `feat(debt): Debts rows, INDmoney cross-check, CLI commands`.

### Task 6: Shared cases and `web/debt.js`

**Files:**
- Create: `tests/fixtures/debt_cases.json`, `web/debt.js`, `tests/web/debt.test.mjs`
- Modify: `tests/test_debt.py` (parity test)

**Interfaces:**
- Produces: `debt_cases.json` = `[{ "name", "row": {Sheet strings}, "today", "amount", "assumed_fee_pct", "expect": {"outstanding", "emis_paid", "months", "interest_total", "gst_total", "prepay": {"eligible","applied","fee","saved","net_saving","months_cut"}} }]` — at least: personal loan part-pay, part-pay capped, too early, card closable, card not closable, interest-only, GST card, less-than-one-EMI. `expect` comes from the Python engine (`python -c` one-off, documented in the file's first case `"note"`) after Tasks 2–5 pass.
- Produces (`web/debt.js`, no DOM, imports `num` from `./core.js`): `parseDebt(row)`, `project(debt, today)`, `schedule(debt)`, `prepayEffect(debt, amount, assumedFeePct, prepaysLast12m = 0)`, `trueRate(debt)` — same fields and rules as Task 2, snake_case output keys.

- [ ] **Step 1: Write failing tests**: `test_shared_cases_match_engine` in pytest (every case within ₹0.01) and `debt.test.mjs` `"shared cases"` reading the same JSON; plus `"emi below interest throws"` in JS.
- [ ] **Step 2: Run** `pytest tests/test_debt.py -q && node --test tests/web/debt.test.mjs` — Expected: pytest PASS, node FAIL (`web/debt.js` missing).
- [ ] **Step 3: Implement `web/debt.js`.** Same operation order as Python so floats match.
- [ ] **Step 4: Run** both commands — Expected: PASS.
- [ ] **Step 5: Commit** `feat(debt): JS per-loan maths with shared test cases`.

### Task 7: Website Debt tab

**Files:** Modify `web/app.js`, `web/index.html` (only if a new style is needed); Modify `tests/web/fixtures.mjs`, `tests/web/smoke.test.mjs`

**Interfaces:**
- Consumes: `parseDebt, project, schedule, prepayEffect, trueRate` from `web/debt.js`; `saveRow`, `appendRow`, `openForm`, `rows()` in `app.js`.
- Produces: `DEBT_TABS = ["Debts", "Debt_Plan"]` added to `TABS`; `"debt"` in `VIEWS` and the nav; `viewDebt(f)`; fixtures `DEBTS`, `DEBT_PLAN`.

The view (styling matches the Spending tab):
- page title: "₹<total EMIs>/month in EMIs · debt-free <month>" (month from the plan's last row, else omitted);
- a card per active loan: name, outstanding, EMI, months left, true rate, fee badge (`document` / `assumed` / `unknown` / `owner`), "Edit" (rate, fees, notes; rate edit sets `rate_source: owner`, fee edit sets `fees_source: owner`); a loan whose `schedule` throws shows "check the EMI";
- "Where should ₹X go?": number input + range slider (0 to total outstanding, step 1,000, default Config `debt_monthly_extra` or 10,000), a table of `prepayEffect` per loan ordered by net saving, ineligible rows show the reason;
- plan tile from `Debt_Plan`: debt-free month and interest saved from the `summary` row (Task 4), next three `prepay`/`foreclose` rows; empty → "Ask Claude for a debt review";
- EMI share of income: average of `Income` credits over the last three full months; hidden when 0;
- "Monthly spare amount" edit writes Config `debt_monthly_extra` (same pattern as targets), then "Ask Claude to refresh the plan".

- [ ] **Step 1: Write failing smoke tests**: `smoke: debt renders` (two loan cards, title has "/month in EMIs", plan tile shows "debt-free"); `smoke: slider updates` (set input 50000 → first table row changes text); `smoke: debt empty plan` (no `Debt_Plan` rows → "Ask Claude for a debt review"); add `"#debt"` to the 400px no-horizontal-scroll list.
- [ ] **Step 2: Run** `node --test tests/web/` — Expected: new tests FAIL.
- [ ] **Step 3: Implement the view.**
- [ ] **Step 4: Run** `node --test tests/web/ && pytest -q` — Expected: all PASS.
- [ ] **Step 5: Commit** `feat(web): Debt tab with what-if slider`.

### Task 8: Skill workflow

**Files:** Modify `skills/personal-finance/SKILL.md`; rebuild `/tmp/claude-0/s/529857582401/scratchpad/personal-finance-skill.zip`

- [ ] **Step 1: Add** CLI table rows for the four commands; `Debts`/`Debt_Plan` keys (`debt_id`; `Debt_Plan` is clear + write with `batch_clear_values` then `update_values` at `Debt_Plan!A1`); description triggers ("where should I prepay", "debt plan", "loan payoff").
- [ ] **Step 2: Add section "Debt review"** following spec §5: sources in order (card statement EMI tables, lender emails and agreement PDFs, interest-only bill emails, INDmoney), `debt-rows` → `plan-writes` → report mismatches; ask the owner for `debt_monthly_extra` once; `debt-lump-sum` for "where should ₹X go"; `debt-plan` → rewrite `Debt_Plan`; always state which fees are assumed; never move money; close a loan only after the owner confirms.
- [ ] **Step 3: Run** `pytest -q && node --test tests/web/` — Expected: PASS. Rebuild the zip.
- [ ] **Step 4: Commit** `docs(skill): debt review workflow` and push.

### Task 9: First live debt review (owner's data; nothing committed)

- [ ] **Step 1:** Run `migrate-requests` against the live Sheet; apply; read back the two headers.
- [ ] **Step 2:** Gather figures (spec §5): EMI tables from the latest Amex, ICICI and HDFC card statements; HDFC personal loan disbursal email and agreement PDF (part-payment and foreclosure rules); INDcredit bill email; INDmoney liabilities. Every figure lands with its source.
- [ ] **Step 3:** `debt-rows` → `plan-writes` → write → read back. Report mismatches to the owner.
- [ ] **Step 4:** Ask the owner for `debt_monthly_extra`; then `debt-lump-sum --amount 60000` and `debt-plan`; rewrite `Debt_Plan`; present the answer in chat with assumed fees named.
- [ ] **Step 5:** Republish the website artifact with the Debt tab; check it renders on the live Sheet.
