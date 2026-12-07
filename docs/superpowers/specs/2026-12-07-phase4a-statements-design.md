# Phase 4a: Statements from Drive — Design

Date: 2026-12-07
Status: Draft for owner approval
Parent designs: `2026-12-07-personal-finance-system-design.md`, `2026-12-07-phase3-spending-design.md`
Part of Phase 4 (owner's order: ① statements → ② debt → ③ subscriptions → ④ insurance + upcoming bills).
This document covers ① only.

## 1. Intent

The owner keeps monthly card and bank statement PDFs in Google Drive. Today the system only sees
about one week of spending (Gmail alerts), INDmoney's card figures can be stale (it reported an
American Express card at ₹0 while a ₹18,796 bill was due), and one card with statements in Drive is
not tracked at all.

The owner chose **option B**: every statement adds its **summary** (total, minimum, due date) to
`Card_Statements` **and every line** to `Transactions`, without counting a charge twice when a
Gmail alert already recorded it. Why it matters:
- real monthly spending history (3 months back, then ongoing);
- a check that no alert was missed (fees, interest and EMI lines never get alerts);
- the history that ② debt (EMI tables) and ③ subscriptions (recurring lines) build on.

The owner chose **approach 1**: Claude reads each PDF and writes its summary and lines as JSON; a
new tested command (`import-statement`) does the deciding (matching, de-duplication, categorising,
checks) so the same statement always gives the same rows.

## 2. What the owner's statements look like (checked live 2026-12-07; specifics kept out of the repo)

| Source | What can be read | Notes |
|---|---|---|
| Card statement PDFs, several banks, in per-card Drive folders | statement date, period, total due, minimum due, due date, previous balance, payments, purchases, closing balance, dated lines (description, amount, debit/credit) | Text comes through `read_file_content` cleanly. File names differ per bank; some do not say which card. |
| Card EMI tables inside card statements | booking date, original amount, instalments left, outstanding, monthly instalment | Used by ② debt, not by this phase; extraction may capture them now (see §6). |
| Bank account statement PDFs | period, opening/closing balance, dated debits/credits with UPI/NEFT narrations | UPI narrations can show the **full** payee UPI ID. |
| American Express | **no PDF in Drive.** A "statement ready" email gives total due and due date only. | Lines come from Amex alert emails (already synced) until the owner adds PDFs. |
| Password-protected PDFs | unreadable | Logged and reported, never guessed. |

Statement line kinds seen: purchases, refunds/reversals, card bill payments ("AUTOPAY THANK YOU",
"BBPS Payment received"), merchant-EMI bookings, EMI principal and EMI interest instalments, GST,
interest, fees, cashback.

## 3. Goals, non-goals, anti-goals

**Goals**
- On request (and in the weekly run), find statement files in Drive not yet imported, read them,
  and import them. First run: statements dated 1 Sep 2026 onwards.
- Card statements → a `Card_Statements` row (fixes missing Amex/Axis-type gaps) + lines.
- Bank statements → lines only.
- Amex (no PDF) → `Card_Statements` row from the "statement ready" email.
- A line already recorded from a Gmail alert is **matched**, not added again.
- A log of every file seen (imported, skipped, locked, failed check) in the Sheet.

**Non-goals (this phase)**
- Debt tracking, EMI schedules, payoff analysis (② — though EMI lines are categorised here).
- Subscriptions detection (③), insurance (④).
- NPS, broker, demat, credit-report PDFs (not spending).
- Downloading statements from bank websites or email attachments into Drive.
- Website redesign. Website changes are limited to §8.

**Anti-goals (failure even if it works)**
- The same money counted twice: alert + statement line, two overlapping statements, a purchase and
  the EMI instalments that later repay it, a card swipe and the card-bill payment.
- A misread statement silently entering wrong numbers (amounts, signs, dates).
- A past bill shown as due, or any bill marked **paid** without the owner's OK.
- Owner's sorting, notes or Card_Statements edits overwritten by a re-import.
- Real statement content, account numbers, file IDs or names committed to the repo.

## 4. Constraints (carried from earlier phases)

- Owner's data only; never pass `family_member` to INDmoney; never call `save_analysis`.
- Never mark a bill paid or a transaction `confirmed` without the owner; never move money.
- Writes go through `plan-writes` by header name; idempotent; `stable_id` for ids.
- Fixtures are synthetic. No Sheet IDs, Drive IDs, card numbers, names or statement text in the repo.
- Python helpers in `skills/personal-finance/scripts/finance_core/`, CLI in `finance_cli.py`,
  pytest tests; web in `web/` with node tests.

## 5. Approaches (decided)

| # | Approach | Trade-off | Decision |
|---|---|---|---|
| 1 | Claude extracts JSON per statement; tested `import-statement` decides | Works for any bank layout; deciding logic is fixed and tested | **Chosen** |
| 2 | One regex parser per bank in code | Brittle to layout changes; tests would need real statement text | Rejected |
| 3 | Lines in a separate tab, never merged | No duplicate risk, but Spending and ③ can't use the history | Rejected (defeats option B) |

## 6. Design

### 6.1 Sheet changes (via `migrate-requests`, data untouched)

- New tab **`Statement_Files`**: `file_id, account_id, kind, period_start, period_end,
  statement_date, statement_id, lines, matched, added, status, message, updated_at`.
  `file_id` is the Drive file ID (lives only in the Sheet). `kind` = `card` | `bank` | `email`.
  `status` = `imported` | `locked` | `check_failed` | `skipped` | `unknown_account`.
- `Card_Statements` gains `statement_date, period_start, period_end, source, source_ref`
  (`source` = `indmoney` | `statement` | `email`).
- `Transactions` gains `statement_ref`: the statement line (`stmt:…` reference) that confirmed this row.
  (Changed in the final review from statement_id, so overlapping statements never re-add a matched line.)
- New category seeds (only added where missing): **`Loan EMI`** (not_spending: money repaying a loan or an EMI purchase),
  **`Fees & interest`** (needs). Migration must add missing seed categories to a non-empty
  Categories tab (today it only seeds empty tabs).
- New Config key `statement_folders`: Drive folder IDs to look in (owner can edit). Set on the first
  run from what Claude finds; never committed.

### 6.2 The extraction contract (what Claude writes per file)

```json
{
  "file_id": "...", "kind": "card",
  "issuer": "HDFC", "last4": "1234",
  "statement_date": "2026-11-18", "period_start": "2026-10-19", "period_end": "2026-11-18",
  "total_due": 1000.00, "min_due": 200.00, "due_date": "2026-12-08",
  "opening_balance": 500.00, "closing_balance": 1000.00,
  "lines": [
    {"date": "2026-10-22", "description": "SOME MERCHANT CITY", "amount": 219.00,
     "direction": "debit", "kind": "purchase", "ref": ""}
  ],
  "emis": []
}
```
- `kind` per line ∈ `purchase, refund, payment, emi_principal, emi_interest, fee, interest, tax,
  cashback, transfer, income, other`. Claude assigns it from the description; the code trusts it
  only for categorising (§6.4), never for amounts.
- Bank statements: `total_due/min_due/due_date` empty; balances are the account's opening/closing.
- Line amounts are positive; `direction` carries the sign. Balances are signed: for a card,
  positive = owed, negative = credit balance ("CR"); a CR total means `total_due` 0.
- `emis` (card EMI table rows) is recorded but unused until ②.

### 6.3 `import-statement` — what the command decides

Input: one extraction JSON + current `Accounts`, `Transactions`, `Card_Statements`, `Payee_Rules`,
`Statement_Files`, and `now`. Output: rows for `plan-writes` (`Transactions`, `Card_Statements`,
`Accounts`, `Statement_Files`) plus a report. Nothing writes by itself.

In order:
1. **Already imported?** `file_id` with `status=imported` in `Statement_Files` → no rows, report
   "already imported".
2. **Balance check** (the guard against misreading):
   - card: `opening + debits − credits` must equal `closing` within ₹1;
   - bank: `opening − debits + credits` must equal `closing` within ₹1.
   Fails → only a `Statement_Files` row with `status=check_failed` and the gap in `message`;
   no transactions, no statement row. If the statement shows no balances, the check is skipped
   and the report says so.
3. **Account**: match on last4 (+ issuer word, as `build_transactions` does). Unknown → a new
   `Accounts` row (`type` card or bank, from `kind`), listed in the report.
4. **Statement row** (card only): `statement_id = stable_id("cs", card_id, due_month)` — the same id
   INDmoney sync uses, so both sources land on one row.
   - `status`: `due` if `due_date` ≥ today and `total_due` > 0; `history` if `due_date` < today;
     `nothing_due` if `total_due` is 0. `history` makes no paid/unpaid claim and is not shown as due.
   - An existing row keeps its owner/preserved columns (current `DEFAULT_PRESERVE`). If its stored
     `statement_amount` differs from the statement by more than ₹1, the report flags it; the stored
     value is not overwritten.
5. **Line ids**: `source_ref = "stmt:" + stable_id("stl", account_id, date, amount, direction,
   normalised description, n)` where `n` counts identical lines within the file, so two identical
   ₹5 charges stay two rows. `txn_id = stable_id("txn", source_ref)`. The same line in an
   overlapping statement (bank periods can overlap) gets the same id and is not added twice.
6. **Match to alert rows** (one-to-one): an existing `Transactions` row from Gmail (`source=gmail`,
   not `ignored`, no `statement_ref` yet) with the same `account_id`, `direction`, amount within
   ₹0.01, and `txn_date` within **3 days** of the line. Closest date wins; ties → earliest
   `txn_id`. A match does not add a row; the alert row gets `statement_ref` set (all other columns
   untouched). Payments and declines: declines never appear on statements, so nothing to do.
7. **Unmatched lines** become new rows: `source=statement`, `source_ref` from step 5,
   `statement_ref`, `merchant` = description, `payee_key` = `payee_key("", description)` except
   bank UPI lines, where a full UPI ID is reduced to the same **last-4 + handle** form alerts use
   (`john.doe1234@ybl` → `1234@ybl`) so existing payee rules match.
8. **Categorising** unmatched lines, in this order:
   - line `kind` → fixed category: `payment` → Card bill payment; `emi_principal` → Loan EMI;
     `emi_interest`, `fee`, `interest`, `tax` → Fees & interest; `transfer` → Transfer to self;
     `income` → Income — status `auto`;
   - else payee rules exactly as `build_transactions` (`_match_rule`) → `auto`;
   - else `review` (with `suggested:` note if Claude gave one).
9. **Log**: one `Statement_Files` row: counts of lines, matched, added; `status=imported`.

**EMI rule (no double count):** a purchase counts as spending once, in the month it was made, at its
full amount. Later instalments split into `Loan EMI` (not spending — repays that purchase) and
`Fees & interest` (spending — the cost of borrowing). This also covers the HDFC "EMI <merchant>"
purchase lines (full amount = spending).

**Card-bill rule:** the card-side "payment received" line and the bank-side debit are both
`Card bill payment` (not spending), so neither adds to spending.

### 6.4 Amex (and any card without a PDF)

Claude reads the latest "statement ready" email for the card and passes a summary-only extraction
(`kind: "email"`, no lines, no balances → balance check skipped). It produces the
`Card_Statements` row (`source=email`) and a `Statement_Files` row keyed by the email message id.

### 6.5 The run (SKILL.md workflow "Statements", also step of the weekly run)

1. Read `Config.statement_folders` (first run: search Drive for statement PDFs, propose the folder
   list to the owner, save it).
2. List PDFs in those folders modified since the oldest needed date (first run: 2026-09-01), minus
   files already in `Statement_Files`.
3. For each: `read_file_content`; unreadable/garbled → `Statement_Files` `locked`. Not a card/bank
   statement (NPS etc.) → `skipped`.
4. Extract (§6.2), run `import-statement`, then `plan-writes` for each tab and write.
5. Amex/email-only cards (§6.4).
6. Report to the owner: per file one line (imported / matched / added / to sort / problems), any
   amount mismatch with INDmoney, new accounts, check failures, locked files, and statements that
   are `due` within 14 days. Past statements are shown as history; asking "was this paid?" is
   left to the existing `match-payments` flow and the owner.
7. One `Sync_Log` row.

Statement content goes only into the Sheet and the chat; never into the repo or other services.

## 7. Testing

- Synthetic fixtures only (`tests/fixtures/statement_*.json`): a card statement, a bank statement
  with UPI narrations, an overlapping bank statement, a CR-balance card, an email-only summary, and
  a deliberately unbalanced statement.
- Pytest for every rule in §6.3: already-imported, balance check pass/fail/skip, new account,
  statement row status (due/history/nothing_due), mismatch flag, line ids (identical lines,
  overlapping files), alert matching (window edges, one-to-one, closest date, ignored rows,
  direction), UPI payee-key reduction, kind categories, payee rules, review, EMI rule,
  re-run idempotence (second import = no changes).
- CLI test for `import-statement`; migration test for new tab/columns/seed categories on a non-empty
  Categories tab.
- Web: node tests for §8.

## 8. Website changes (small)

- `history` and `nothing_due` statements are not "open" (already true: only due/partial/overdue are
  open). Credit cards view shows the latest statement's amount and date even when it is history.
- Spending: rows with `source=statement` show a small "statement" tag; months before alerts began
  now have data (no logic change needed).
- Sheet tab list (`TABS`) adds `Statement_Files` only if a view needs it; none planned.

## 9. Left to the builder

- Exact normalisation of descriptions for line ids (lowercase, collapse spaces, strip trailing
  city/ref noise) as long as it is deterministic and tested.
- Report wording; CLI argument names (follow `build-transactions`).
- How "garbled text" is detected for `locked` (e.g. no amount-like tokens) — Claude's call per run,
  recorded in SKILL.md.

## 10. Calls I made (owner to check)

1. Matching window 3 days, exact amount; one-to-one, closest date.
2. Past statements get status `history` (no paid claim) instead of asking about each one now.
3. EMI rule: full purchase = spending once; EMI principal not spending; interest/fees spending.
4. New categories `Loan EMI` and `Fees & interest`. The earlier ₹19,540 bank loan EMI goes in
   `Loan EMI` until ② splits each loan EMI into principal and interest.
5. A statement that fails the balance check imports nothing (logged for a re-read).
6. History start: 1 Sep 2026. NPS/broker/credit-report PDFs skipped.
7. Amex from email (summary only) until its PDFs are in Drive.
