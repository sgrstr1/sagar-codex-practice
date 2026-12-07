# Phase 3: Spending — Design

Date: 2026-12-07
Status: Approved by owner 2026-12-07 (with the "Night" visual redesign, section 7a)
Parent design: `2026-12-07-personal-finance-system-design.md` (sections 6–9)

## 1. Intent

The owner doesn't know where their money goes. Phase 3 turns the bank and card alert emails
already in Gmail into a categorised spending record in the Sheet, with monthly budgets, so that
each month shows: spend by category, spend against budget, and what is still unsorted.

The owner chose **"learn as you go"**:
- Claude categorises what it can, using payee rules.
- It remembers each answer the owner gives ("1234@ybl is the milkman") as a rule.
- Only payees it doesn't know wait for the owner, so the weekly sorting effort shrinks over time.

## 2. What the owner's alert emails look like (checked live on 2026-12-07; specifics kept out of the repo)

The owner's real senders, card numbers and payees are not recorded here. The kinds of alert found:

| Kind | What can be read |
|---|---|
| Card spend alert | amount, card last 4, merchant name, date and time |
| UPI spend alert (incl. UPI on a RuPay credit card) | amount, card or account last 4, **payee masked** (e.g. `*******1234@ybl`), date, UPI ref |
| Bank account credit / debit alert | amount, account last 4 |
| Card alert for a **declined** charge ("could not be completed"), sometimes sent twice | amount, card last 4, date |
| Bill-payment confirmation (often a credit card bill) | amount, biller |
| Wallet / merchant receipt that repeats a payment already alerted elsewhere | amount, merchant name |

Facts that shape the design:
- At least one of the owner's banks keeps emailing every UPI alert after SMS alerts for small UPI
  payments stop (1 Jan 2027), so email is the dependable source.
- UPI alerts hide the payee: only the last 4 characters of the payee's UPI ID and its handle.
- One of the owner's banks does not email transaction alerts to this address. That bank's spending
  is missing until the owner updates their email with it. This is a known gap: the weekly summary
  names it; it is not worked around.

## 3. Goals, non-goals, anti-goals

**Goals**
- A weekly run (also on request) that adds the last 7 days of spending to `Transactions`.
- Payee rules in the Sheet that categorise known payees with no owner effort.
- A Spending tab on the website:
  - spend by category against budget for a chosen month;
  - a "To sort" queue;
  - re-categorise, ignore, or add a manual transaction;
  - edit budgets.
- Totals that reflect real spending: no double counts.

**Non-goals (Phase 3)**
- Bank statements, PDFs or SMS. Email alerts only, plus manual entries.
- Splitting one payment across categories.
- Income tracking beyond recording credits (salary appears as "Income", unbudgeted).
- Tax (Phase 4) and scheduled runs (Phase 5; the weekly run is started by the owner for now).

**Anti-goals (failure even if it works)**
- The same money counted twice: a duplicate alert, a wallet receipt plus a card alert, or a card
  swipe plus the later card-bill payment.
- A declined charge counted as spending.
- Claude guessing a category for an unknown payee and counting it as sorted. A guess may be
  *suggested*; it stays in "To sort" until the owner answers.
- An owner's edit (category, status, notes) overwritten by a later weekly run.
- Real alert text, UPI IDs or amounts committed to the repo.

## 4. Approaches considered

| | How | Verdict |
|---|---|---|
| **1. Payee rules in the Sheet** + a tested helper that de-duplicates and applies rules | Rules visible and editable in the Sheet; learning is shared by Claude and the website | **Chosen by owner** |
| 2. Claude categorises fresh each week | The same payee drifts between categories; nothing is learned | Rejected: defeats "learn as you go" |
| 3. Website parses Gmail itself | Brittle regex in the browser; spends counted before review | Rejected: parent design keeps parsing in the skill |

## 5. Sheet changes

**New tab `Payee_Rules`** (one row per payee rule):
`rule_id, match_type, pattern, category, created_by, active, updated_at`
- `match_type`:
  - `payee`: equals the normalised payee key;
  - `contains`: substring of the normalised merchant.
- `created_by`: `seed`, `skill`, `site` or `owner`.
- Matching order:
  1. `payee` rules first;
  2. then `contains` rules, longest pattern first;
  3. only `active` rules.

**`Transactions`**: add a column `rule_id` (the rule that categorised the row; blank otherwise).
Written by header name, so adding a column at the end is safe.

**Transaction status:**

| status | Meaning | Counts in totals |
|---|---|---|
| `auto` | categorised by a rule | yes |
| `review` | payee unknown; waiting in "To sort"; `notes` may hold `suggested: <category>` | yes, under "Not sorted yet" |
| `confirmed` | the owner set or accepted the category | yes |
| `ignored` | not real spending (duplicate, not mine, …) | no |

**`Categories`**: `category, group, monthly_budget`. `group` is one of `needs`, `wants` or
`not_spending`.

Starter set, written once if the tab is empty; budgets blank:

| Group | Categories |
|---|---|
| needs | Groceries, Rent, Utilities, Fuel & transport, Health, Insurance, Household help, Education |
| wants | Food delivery & dining, Shopping, Entertainment, Travel, Personal care, Gifts |
| not_spending | Card bill payment, Transfer to self, Investments, Income |

Plus `Other` (wants).

**Seed `Payee_Rules`**, written once if the tab is empty, `created_by` "seed", all `contains`:

| Category | Patterns |
|---|---|
| Groceries | DMART, BLINKIT, ZEPTO, BIGBASKET, SWIGGY INSTAMART |
| Food delivery & dining | SWIGGY, ZOMATO |
| Fuel & transport | UBER, OLA, RAPIDO, IRCTC, petrol pump names left to owner |
| Utilities | AIRTEL, JIO, BESCOM, electricity, gas |
| Shopping | AMAZON, FLIPKART, MYNTRA |
| Entertainment | NETFLIX, SPOTIFY, HOTSTAR |
| Insurance | LIFE INSURANCE, insurer names left to owner |
| Card bill payment | CRED, CREDIT CARD, BILLDESK CC |
| Investments | ZERODHA, GROWW, INDMONEY, KFINTECH, NPS |

`SWIGGY INSTAMART` is longer than `SWIGGY`, so it wins the match.

**Config**: `alert_senders`, a comma-separated list of the owner's alert sender addresses.
Setup finds them from Gmail (senders of alerts that mention debited/credited amounts) and the owner
confirms them. They live only in the Sheet, never in the repo.

## 6. Skill: Weekly workflow

1. **Search.** Gmail `search_threads`, `newer_than:8d`:
   - query: `from:(<alert_senders joined by OR>)`;
   - the extra day overlaps the previous run; ids make that harmless.
2. **Read and extract.** `get_thread` (PLAIN_TEXT) for each thread. For **each message** Claude
   writes one alert dict (Claude reads; no regex):
   ```
   {source_ref: <message id>, sent_at: <ISO>, issuer, last4, channel: card|upi|bank|netbanking|atm,
    amount, direction: debit|credit, payee_raw, outcome: success|declined,
    kind_hint: spend|refund|card_bill|transfer|investment|income|unknown, suggested_category}
   ```
   - Skip messages that are not about money moving: offers, OTPs, statements, limit changes,
     "due" reminders.
   - Wallet and merchant receipts become **hints** `{amount, date, merchant}`,
     never alerts.
3. **Build rows.** New helper command
   `finance_cli.py build-transactions --today D --now ISO` with stdin
   `{alerts, hints, accounts, rules, existing}`. It returns
   `{rows, new_accounts, review, stats}`. Rules, in order:
   - **Drop:** `outcome == declined`.
   - **Payee key:** for UPI, strip mask characters and lowercase, so `*******1234@ybl` becomes
     `1234@ybl`; for merchants, lowercase with spaces collapsed.
   - **Duplicates:**
     - `txn_id = stable_id("txn", source_ref)`.
     - A second alert with the same account, amount, direction and payee key within 10 minutes
       of another becomes `status ignored`, `notes "duplicate of <txn_id>"`. It stays visible
       and can be undone.
     - Rows whose `txn_id` already exists are returned unchanged (idempotent).
   - **Hints:** a UPI row with a masked payee and a hint of the same amount within 1 day gets
     `merchant = hint merchant`. The payee key stays the UPI key, so rules still learn the UPI ID.
   - **Account:** match `last4` (+ issuer) to Accounts. If unknown, create
     `stable_id("acct", issuer, last4)` with `type bank` and return it in `new_accounts`.
   - **Category:**
     - a matching rule → `category`, `rule_id`, `status auto`;
     - else `kind_hint` card_bill / transfer / investment / income → that not_spending category,
       `status auto`, no rule;
     - else `status review`, `notes "suggested: <suggested_category>"` when Claude gave one.
   - **Refund:** `direction credit`, `kind_hint refund`. Categorised by the same rules (so it
     nets against that category); unknown → review.
4. **Write.**
   - `new_accounts` → Accounts.
   - Rows → `Transactions` via `plan-writes --key txn_id`. New default preserve for Transactions:
     `category,status,notes,rule_id,merchant`, so owner edits survive re-runs.
5. **Summary.**
   - This week's spend by category.
   - Unsorted entries as a table (date, amount, payee, card, suggestion).
   - Banks known not to email alerts (Config `no_email_alert_banks`), while the gap lasts.
6. **Sorting in chat.**
   - The owner answers, e.g. "1234 is Household help".
   - Claude appends a `Payee_Rules` row (`created_by "skill"`).
   - It sets every `review` row with that payee key to that category, `status confirmed`, with
     the `rule_id`.
   - It writes with `--preserve ''` for those rows only.
7. **Log.** Sync_Log row with `workflow "weekly"`.

**Setup / migration** (existing Sheet): new command `migrate-requests`.
- Input: the current tab titles and header rows.
- Output:
  - `addSheet` requests for missing tabs;
  - header writes for missing columns, appended at the end;
  - starter rows for an empty Categories or Payee_Rules tab.
- Idempotent.

## 7. Website: Spending tab (and Overview line)

- **Month picker:** this month by default, with previous and next.
- **Title:** "Spent ₹X of ₹Y budget in December · N to sort", or no budget part when none are set.
- **By category:**
  - one HTML row per spending category: spent, budget, bar, with a marker at the budget;
  - over budget shown in the trouble colour;
  - group subtotals (needs / wants);
  - not_spending categories listed separately, not in totals.
  - **Spent = debits − credits (refunds)** in needs/wants categories for that month, status ≠
    ignored. `review` rows appear as "Not sorted yet".
- **To sort queue** (status review, all months, oldest first):
  - each row shows date, amount, payee, card and a category select, pre-set to the suggestion;
  - "Remember this payee" is ticked by default;
  - **Save:**
    1. writes the row (`category`, `status confirmed`);
    2. if "Remember" is ticked, appends a `Payee_Rules` row (`match_type payee`,
       `created_by site`);
    3. then updates the other `review` rows with the same payee key, one by one, through the
       same conflict-checked `saveRow`, showing progress.
  - **Ignore:** `status ignored`.
- **Transactions list** for the month: filter by category; edit category or notes, or ignore
  / restore any row. Editing an `auto` row asks "Also change the rule for this payee?"
- **Add transaction** (cash, or a missed bank): `source manual`, `status confirmed`.
- **Budgets dialog:** every needs/wants category with `monthly_budget`. When at least one full
  month of data exists, a "Suggested" value is shown: the average monthly spend of the last up to
  3 full months, rounded up to ₹500.
- **Overview:** adds a figure "Spent this month" (and "of ₹Y" when budgets exist) and a "N to
  sort" link to the Spending tab.
- **Reads:** watches on `Transactions`, `Categories` and `Payee_Rules` (same 5-minute refresh).
  No new connectors or tools are declared.
- **Writes:** existing `saveRow` / `appendRow`, with the same conflict check and Sync_Log.

## 7a. Visual redesign of the whole website: "Night" (chosen by owner)

The owner found the Phase 2 page too plain ("need modern view with graphics"). They compared
three directions on a mockup page with sample data and chose **Night**: a dark fintech-app look.
It applies to every tab, the new Spending tab included.

**Look**
- Ground `#0a0e14`; tiles `#121821` with a 22px radius; inner panels `#18202b`; lines `#222c39`.
- Text `#eef2f7`, muted `#8b97a8`.
- Series colours: `#2dd4a7` (mint, also "good / up"), `#4f8cff`, `#f5b84b`, `#ff7a8a`, `#a78bfa`, `#5eead4`.
- Trouble: `#ff6b7d` (overdue, over budget, high utilization).
- Type: Plus Jakarta Sans (Google Fonts), 400–800.
- One palette in both themes. The page is dark whatever the viewer's theme setting, because a
  dark look was chosen.
- Layout:
  - a 12-column "bento" grid of rounded tiles, one column under 900px;
  - pill-shaped tab navigation;
  - the finding stays the page title.

**Graphics**

| Where | Graphic |
|---|---|
| Overview: net worth | Large figure, change chip (▲/▼ ₹ and %), smooth area chart with gradient fill over all snapshots, three inner stat panels (investments, you owe, invested) |
| Overview / Net worth: allocation | Donut ring with total in the centre and a legend with %; target drift shown in the Net worth tab |
| Overview / Spending: budget | Ring showing % of the month's budget used; per category: icon tile, bar, budget marker, "over" chip |
| Overview: dues | Timeline rows with a day-count badge (red badge when late) and reminder status |
| Credit cards | Card faces (gradient per card, last 4, outstanding, bill status pill) with a utilization ring, amber above 30% |
| Spending: To sort | Highlighted strip with the count and a "Sort now" button that opens the queue |

**Card colours:** assigned from a fixed gradient list by card order, so no bank branding is used.

**Category icons:** a small built-in SVG set (cart, bowl, home, car, bag, bolt, heart, shield,
plane, gift, book, dots), mapped by category name, with a generic icon for others.

**Unchanged**
- Everything functional from Phase 2: data sources, two-way sync, conflict dialog, error
  messages, edit dialogs. The dialogs are restyled to match.
- Accessibility: 44px targets, visible focus, 16px inputs, text as text (no data in images).
- Reduced motion turns off the chart and bar animations.
- No horizontal scroll at 400px.

**Tests:** the existing smoke tests keep passing. Selectors stay stable (`data-act`, `.due`,
`#dlg`, `#conflict`, `[data-ready]`).

## 8. Constraints and risks

| Risk | Handling |
|---|---|
| Two different payees share a masked UPI key (same last 4 + handle) | Rare; a wrong auto category is fixable and the rule editable. Noted to the owner once. |
| Alert formats change | Claude reads the text; the helper only needs the dict, so format changes cost no code. |
| `Transactions!A:ZZ` grows (~1,500 rows/year) | Fine for years. If a read returns `response_too_large`, the page says so. A yearly archive tab is a later option. |
| Wallet paid from wallet balance (no card/UPI alert) | Not captured in v1; the owner can add it manually. Listed as a known gap. |
| Card swipe + card-bill payment | The swipe is spending; the bill payment is "Card bill payment" (not_spending). Counted once. |

## 9. Tests (synthetic data only)

- **pytest**, for `build-transactions`:
  - declined dropped;
  - duplicate within 10 min → ignored;
  - same txn twice across runs → unchanged;
  - payee key normalisation;
  - rule priority (payee > contains, longest contains);
  - hint naming;
  - refund nets;
  - unknown → review with suggestion;
  - new bank account created.
- **pytest**, for `migrate-requests`: idempotent, appends columns only at the end.
- **node**, for the core spending views: month totals with refunds and ignored, budget
  suggestion, review queue order, same-payee backfill list.
- **Playwright smoke:**
  - sort one entry with Remember → three writes in order (row, rule, sibling row);
  - Ignore excluded from totals;
  - no horizontal scroll at 400px.

## 10. Left to the builder

- Exact Gmail query wording beyond the sender list.
- Wording and layout of the Spending tab within the existing page style.
- Exact rule list beyond the seed above.

## 11. Calls made by Claude (please check)

- Rule-categorised entries count as sorted (`auto`) without confirmation. This is what "learn as
  you go" means; they're marked "auto" and editable.
- Unknown entries count in totals as "Not sorted yet", so the month total is complete before you
  sort.
- Wallet receipts only name payees; they never add spending.
- Duplicates are marked "ignored", not deleted, so you can undo.
- Budgets start blank; suggestions appear after one full month.
- The weekly run is on request until Phase 5 schedules it.
- Night is dark in both themes; card faces use neutral gradients, not bank brand colours.
