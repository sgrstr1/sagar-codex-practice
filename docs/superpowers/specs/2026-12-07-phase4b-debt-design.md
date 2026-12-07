# Phase 4b: Debt tracker and prepayment planner — Design

Date: 2026-12-07
Status: Draft for owner approval
Parent designs: `2026-12-07-personal-finance-system-design.md`, `2026-12-07-phase4a-statements-design.md`
Part of Phase 4 (owner's order: ① statements → ② debt → ③ subscriptions → ④ insurance + upcoming bills).
This document covers ② only.

## 1. Intent

The owner pays several EMIs at once: a bank personal loan, EMIs on two or three credit cards, and an
interest-only loan against mutual funds. Together they take a large share of monthly income.
The owner wants one answer above all: **where to prepay first**. They asked for both:

- **a lump-sum answer**: "I have ₹X spare: which loan should it go to, and what does it save?" They
  have money for this now; it is spare, not their emergency fund;
- **a monthly plan**: with a fixed spare amount each month, which loan to attack in which month,
  and when they will be debt-free.

Why the naive answer ("highest rate first") is wrong for this owner:
- card EMIs carry 18% GST on interest, so their true cost is above the printed rate;
- prepaying a card EMI usually costs a foreclosure fee, which on a loan with 3 months left wipes
  out the saving;
- a bank personal loan may allow part-payment only after a number of EMIs, only once a year, and
  only up to a share of what is owed;
- an interest-only loan never ends by itself, so it has no "months left".

## 2. Goals, non-goals, anti-goals

**Goals**
1. A `Debts` tab with every active loan and card EMI, each figure tagged with where it came from.
2. A ranking of loans by **net yearly return of prepaying them**, after GST and after the prepayment fee.
3. A lump-sum comparison: for an amount, what each eligible loan would save, net of fees.
4. A monthly plan: month by month actions, the debt-free date, and interest saved against paying
   only EMIs.
5. The same lump-sum figures in chat and on the website (option C below).

**Non-goals (this phase)**
- EMI due-date reminders (④ upcoming bills covers them, reading the `Debts` tab).
- Prepay-versus-invest comparisons, refinancing or balance-transfer advice, tax effects.
- Revolving credit-card balances: the owner pays cards in full. If a statement shows interest on a
  carried balance, the skill reports it as the most urgent debt in chat; the planner does not model it.

**Anti-goals** (would make this a failure even if it works)
- An assumed fee presented as fact. Every fee shows `document`, `assumed` or `unknown`; a plan that
  uses a non-document fee says "confirm the fee with the lender before paying".
- A plan step the lender would refuse (part-payment too early, too often, or above the cap).
- Any money movement. The planner says what to pay, where; the owner pays.

## 3. Approaches considered

| | A. Maths in the skill only | B. Maths in the website only | **C. Skill engine + a small copy in the website (chosen)** |
|---|---|---|---|
| Lump-sum answer in chat | yes | no | yes |
| Live "what if ₹X" slider on the site | no | yes | yes |
| Risk | fewest lines | two logics drift; chat can't compute | duplicated amortisation maths, held equal by shared test cases |

The owner chose **C**. The full engine (ranking, lump-sum, monthly plan) is Python in the skill and
writes the plan to the Sheet. The website reimplements only the per-loan maths needed for the
lump-sum slider (`web/debt.js`, about 50 lines). Both test suites read one fixture,
`tests/fixtures/debt_cases.json`, and must agree within ₹0.01.

## 4. Data

### 4.1 `Debts` tab (new; key `debt_id`)

| Column | Meaning |
|---|---|
| `debt_id` | `stable_id("debt", lender, reference)`; reference is the loan number or card + booking date |
| `account_id` | the card or bank account it is paid from or billed on (Accounts) |
| `kind` | `personal_loan`, `card_emi`, `loan_against_securities`, `other` |
| `name` | short label, e.g. "HDFC personal loan", "Coral EMI (phone)" |
| `lender` | bank or NBFC |
| `principal` | amount borrowed |
| `annual_rate` | % per year, as printed or derived |
| `rate_source` | `document` (letter, statement, KFS), `derived` (solved from principal, EMI and tenure), `owner` |
| `gst_on_interest` | `yes` for card EMIs, else `no` |
| `emi` | monthly instalment; for interest-only loans, blank |
| `interest_only` | `yes` / `no` |
| `first_emi_date`, `tenure_months`, `emi_day` | schedule |
| `outstanding`, `outstanding_as_of`, `outstanding_source` | last known principal owed and where from (`statement`, `indmoney`, `schedule`, `owner`) |
| `foreclosure_fee_pct` | fee to close fully, % of outstanding, before GST |
| `part_prepay_fee_pct`, `part_prepay_min_emis`, `part_prepay_max_pct_per_year`, `part_prepay_per_year` | part-payment rules (blank = not allowed / unknown) |
| `fees_source` | `document`, `assumed`, `unknown` |
| `status` | `active`, `closed` |
| `notes`, `updated_at` | |

Default preserve (owner-owned; a re-run never overwrites): `annual_rate` when `rate_source` is
`owner`, all fee columns when `fees_source` is `document` or was set by the owner, `notes`, `status`.
The site edits these through the existing `saveRow`.

### 4.2 `Debt_Plan` tab (new; written whole by the skill)

`month, step, debt_id, action (emi | prepay | foreclose | close), amount, fee, balance_after, note,
generated_at`. The skill owns this tab: each run clears it and writes it again, so the site always
shows exactly the last plan. It is never edited by hand.

### 4.3 Config keys

- `debt_monthly_extra`: rupees per month for prepayment (owner sets it; site edits it).
- `debt_assumed_card_foreclosure_pct`: default `3` (used only when no document gives the fee,
  and every use is tagged `assumed`).

## 5. Where the figures come from (skill workflow "Debt review")

1. **Card EMIs**: the EMI table on the latest card statement for each card (the extraction's
   `emis` list from ①; files already imported are read again only for that table). Gives booking
   amount, instalment, instalments left, outstanding. Rate is `derived` unless printed.
2. **Bank loans**: the lender's disbursal or welcome email (amount, rate, tenure, EMI, first EMI
   date) → `document`. The loan agreement or KFS PDF, if readable, gives part-payment and
   foreclosure rules → `fees_source document`.
3. **Interest-only loans**: monthly bill email (interest due, billing period) plus INDmoney
   liabilities (principal). Rate = interest ÷ principal ÷ days × 365 → `derived`.
4. **Cross-check**: INDmoney `networth_snapshot` liabilities (already in `Liability_Snapshots`).
   Where the schedule's projected outstanding differs from INDmoney by more than ₹1,000 or 2%,
   report it; never silently pick one.
5. **Roll forward**: outstanding is projected from `outstanding_as_of` to today by the schedule.
   A loan whose projection reaches 0 becomes `closed` after the owner confirms.

## 6. The engine (`finance_core/debt.py`, CLI commands)

All money in rupees rounded to paisa only at output; months are calendar months.

**Per-loan maths** (also in `web/debt.js`):
- `schedule(debt, today)`: month rows `interest, gst, principal, balance` until 0 (or 12 months
  for interest-only), total interest + GST.
- `prepay_effect(debt, amount, today)`: amount applied (capped by outstanding and part-payment
  cap), fee + GST on fee, interest + GST saved keeping the EMI unchanged (tenure shortens), months
  cut, **net saving** = saved − fee, and `eligible` + `reason` when the lender's rules forbid it.

**Ranking** — net yearly return of prepaying each loan (what a rupee prepaid there earns, in %):
`true_rate = annual_rate × (1.18 if gst_on_interest else 1)`;
`fee_drag = fee_pct × 1.18 × 12 ÷ max(months_left, 1)` (the fee spread over the loan's remaining
life; 0 for loans with no fee); `net_return = true_rate − fee_drag`. Highest first. Example: a card
EMI at 18.9% true rate with 3 months left and a 3% fee nets 18.9 − 14.2 = 4.7%, below a 13.25%
personal loan. Interest-only loans use `months_left = 12` (builder's call: they can be closed any
month, so the fee is spread over a year).

**Lump sum** (`debt-lump-sum --amount X`): `prepay_effect` for every active loan, sorted by
the ranking above, showing each loan's net saving in rupees, with the recommended split: fill the top loan up to its cap, then the
next. Loans not eligible are listed with the reason.

**Monthly plan** (`debt-plan`):
- each month: pay every EMI; add `debt_monthly_extra` and any EMI freed by a finished loan to a
  **prepay pot**;
- card EMIs and interest-only loans: when the pot covers the whole outstanding of the top-ranked
  one, foreclose it (one fee);
- part-payment loans: pay from the pot only in months the lender allows (after
  `part_prepay_min_emis`, at most `part_prepay_per_year` times, up to the cap);
- a loan whose part-payment rules are `unknown` is not part-paid in the plan (builder's call: safer
  than assuming the lender allows it); the plan says "rules unknown: read the loan agreement";
- re-rank after every change; stop when all loans are 0 or after 120 months;
- output: rows for `Debt_Plan`, debt-free month, total interest + GST with the plan and with EMIs only.

## 7. Website

A **Debt** tab:
- loans as cards: name, outstanding, EMI, months left, true rate, fee source badge;
- "where should ₹X go?" slider and input: `web/debt.js` runs `prepay_effect` on every loan live;
- the monthly plan from `Debt_Plan`: debt-free date, interest saved, next three actions;
- the EMI total per month, and its share of the average `Income` category over the last three full
  months (hidden when there are no income rows);
- edit: fees, rate, notes (rate edit sets `rate_source owner`), `debt_monthly_extra` in Config.
The site never writes `Debt_Plan`; after an edit it says "ask Claude to refresh the plan".

## 8. Testing

- Python unit tests with synthetic loans for each kind: amortisation against a known EMI formula,
  GST on interest, fee caps, part-payment windows, interest-only loans, freed-EMI rollover, the
  120-month stop.
- `tests/fixtures/debt_cases.json`: inputs and expected `schedule` and `prepay_effect` outputs,
  read by both pytest and `node --test`. A change to either copy that breaks parity fails CI.
- Web smoke test: the Debt tab renders from fixture rows and the slider updates the figures.

## 9. Rules carried from earlier phases

Owner's data only (no `family_member`), never `save_analysis`, no money movement, real figures only
in the owner's Sheet and the chat (the repo and fixtures hold synthetic loans), writes through
`plan-writes` (except the whole-tab rewrite of `Debt_Plan`, which uses clear + write).

## 10. Left to the builder

Column order within the new tabs, exact chart or card styling on the Debt tab (match the Spending
tab), the slider's step size, and wording of plan notes.
