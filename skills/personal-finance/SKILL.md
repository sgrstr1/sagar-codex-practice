---
name: personal-finance
description: Runs the owner's personal finance system on INDmoney, Google Sheets, Gmail, Google Calendar, Google Drive and Todoist. Use for "set up my finance sheet", "monthly finance review", "net worth snapshot", "weekly finance check", "credit card dues", "did I pay my card bill", or any question about the owner's net worth, liabilities or card payments in the "Personal Finance (Master)" sheet.
---

# Personal Finance

The Google Sheet **Personal Finance (Master)** is the single source of truth. INDmoney supplies
investments, loans and card dues. Gmail confirms which card bills were paid. Calendar and Todoist
make sure nothing is missed. Helper scripts do every exact transformation; you call connectors
and pass JSON through them.

## Rules (always)

1. Only the owner's own data: never pass `family_member` to any INDmoney tool.
2. Never call INDmoney `save_analysis`.
3. Never mark a card statement paid or partial unless the owner confirms it in this conversation.
4. Show every figure with its source: "INDmoney networth_snapshot" or "Sheet <Tab> row <n>".
5. Ask before creating more than 10 Calendar events or Todoist tasks in one run.
6. Write rows only through `plan-writes` (below), never by guessing row numbers. This keeps runs
   idempotent: re-running never duplicates rows, events or tasks.
7. Dates are `YYYY-MM-DD`, timezone Asia/Kolkata. `now` is an ISO timestamp with `+05:30`.
8. This system cannot move money. When something must be paid, say where (the bank's app or
   INDmoney) and create the reminder; do not offer to pay.

## The helper CLI

Run from this skill's folder. JSON on stdin, JSON on stdout; on bad input it prints
`{"error": ...}` and exits 2 (stop and report the error).

| Command | Input (stdin) | Output |
|---|---|---|
| `python scripts/finance_cli.py setup-requests` | none | `{"batch_update": [...], "headers": [{"range","values"}]}` |
| `python scripts/finance_cli.py snapshot --date D --now ISO` | INDmoney `networth_snapshot` result JSON | rows for `NetWorth_Snapshots`, `Liability_Snapshots`, `Card_Statements`, `Accounts` |
| `python scripts/finance_cli.py plan-writes --tab T --key K [--preserve a,b]` | `{"existing": <get_values rows>, "rows": [row dicts]}` | `{"updates": [{"range","values"}], "append": {"range","values"}, "stats"}` |
| `python scripts/finance_cli.py match-payments --today D` | `{"statements": [...], "accounts": [...], "payments": [...]}` | `{"proposals": [...]}` |

**Writing a tab** (used by every workflow):
1. Google Sheets `get_values` with `range: "<Tab>!A:ZZ"`.
2. `plan-writes` with `existing` = the returned values and `rows` = your row dicts.
3. For each item in `updates`: `update_values` with its `range` and `values`, passing `null`
   cells through unchanged (Sheets skips them, so the owner's values and formulas stay).
4. If `append.values` is non-empty: `append_values` with `range` and `values`.
5. Remember `stats` for the Sync_Log row.

Keys per tab. Leave `--preserve` out to use the tab's default (built into the helper), except
where a step below says otherwise:

| Tab | `--key` | Default preserve (owner-owned columns a re-run never overwrites) |
|---|---|---|
| Accounts | `account_id` | `credit_limit,statement_day,due_day,annual_fee,fee_waiver_spend,reward_type,active` |
| NetWorth_Snapshots | `snapshot_id` | none |
| Liability_Snapshots | `snapshot_id` | none |
| Card_Statements | `statement_id` | `statement_amount,min_due,due_date,status,paid_amount,paid_date,payment_refs,calendar_event_id,todoist_task_id` |
| Sync_Log | `run_id` | none |

Sheet rows read back with `get_values` come as a header row plus value rows. Turn them into row
dicts by zipping each row with the header (pad short rows with `""`).

## 1. Find the Sheet

Google Drive `search_files` with `query: "title = 'Personal Finance (Master)' and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false"`.
- 0 results: offer **Setup**.
- 1 result: use its id.
- More than 1: list them with links and ask which to use.

## 2. Setup (once)

1. Google Drive `create_file` with `title: "Personal Finance (Master)"`,
   `contentMimeType: "application/vnd.google-apps.spreadsheet"`. Keep the returned id.
2. Run `setup-requests`. Send `batch_update` to Google Sheets `update_spreadsheet` as `requests`.
3. For each item in `headers`: `update_values` with its `range` and `values`.
4. Ask the owner: old or new tax regime? Write `Config` rows with `update_values` at `Config!A2`:
   `["timezone", "Asia/Kolkata", now]`, `["tax_regime", <answer>, now]`.
5. Run **Monthly** once to seed Accounts and the first snapshot.
6. Give the owner the Sheet link and suggest filling `credit_limit`, `statement_day` and `due_day`
   in Accounts (needed later for utilization).

## 3. Monthly (first days of each month, or on request)

1. INDmoney `networth_snapshot` (no arguments). Keep the raw JSON.
2. `snapshot --date <today> --now <now>` with that JSON.
3. Write tabs in this order using **Writing a tab**: Accounts, NetWorth_Snapshots,
   Liability_Snapshots, Card_Statements.
4. Run **Dues check** (section 4).
5. Summary for the owner, as a table:
   - Net worth = INDmoney `total_networth`; investments (`total_current_value`) vs invested
     (`total_invested`); liabilities (`liabilities.total`), split loans / cards.
   - Change vs the previous `snapshot_date` in NetWorth_Snapshots (sum `current_value`).
   - Check: sum of today's NetWorth_Snapshots `current_value` must equal `total_current_value`
     (allow ₹1 rounding). Show both numbers; if they differ, say so and do not hide it.
   - Asset classes present in the previous snapshot but missing today: list them. INDmoney
     sometimes omits a class (e.g. US stocks) in one response; a drop caused by that is not real.
     Offer to re-run later the same day (rows update in place).
   - Notes from INDmoney `data_notes` that change how to read a number (e.g. Indian stock invested
     value only covers INDmoney holdings).
6. Write one Sync_Log row (`run_id` = `run_<now>`, `actor` "skill", `workflow` "monthly",
   `rows_written` = total updated + appended, `status` "ok" or "error", `message`).

## 4. Dues check (weekly, and at the end of Monthly)

1. Read Card_Statements and Accounts as row dicts.
2. **Payment check** (section 5) first, so paid cards get no reminders.
3. For each Card_Statements row with `status` "due" or "partial":
   - Overdue (`due_date` < today): list first, in bold, with amount left
     (`statement_amount - paid_amount`).
   - Due within 14 days and `calendar_event_id` empty: Google Calendar `create_event` with
     `summary: "Pay <card name> ₹<amount left>"`, `allDay: true`, `startTime: "<due_date>T00:00:00"`,
     `endTime: "<due_date + 1 day>T00:00:00"`,
     `overrideReminders: [{"method":"popup","minutes":4320},{"method":"popup","minutes":1440}]`.
   - Due within 14 days and `todoist_task_id` empty: Todoist `add-tasks` with one task
     `{"content": "Pay <card name> ₹<amount left>", "dueString": "<due_date>", "priority": "p1"}`.
   - Write the returned event id / task id back: set them on the row dict and write
     Card_Statements with
     `--preserve statement_amount,min_due,due_date,status,paid_amount,paid_date,payment_refs`
     (the two id columns are left out so they are saved).
4. Summary: table of open dues (card, amount left, due date, days left, reminder status).
5. Sync_Log row with `workflow` "dues".

## 5. Payment check (Gmail)

1. Gmail `search_threads`, `pageSize: 50`:
   - `("payment received" OR "payment of" OR "thank you for your payment" OR "payment credited" OR "received your payment") (credit card OR card) newer_than:45d`
   - plus, for each distinct issuer keyword in active card Accounts (first word of `issuer`, e.g.
     HDFC, ICICI): `<keyword> card payment newer_than:45d`.
2. For each candidate thread: `get_thread` with `messageFormat: "PLAIN_TEXT"`.
3. Keep only emails that **confirm money was paid to a credit card**. Ignore statements,
   payment-due reminders, autopay set-up, offers, UPI payments to merchants, and refunds.
4. For each kept email build a payment dict:
   `{"source_ref": <message id>, "last4": <last 4 digits of the card if shown, else "">,
   "issuer": <bank name keyword>, "amount": <number>, "paid_date": "YYYY-MM-DD"}`.
   One payment often produces two emails (the paying bank's bill-pay alert and the card bank's
   "payment received"), sometimes a day or two apart. Include both; `match-payments` counts
   them once (same card, same amount, dates within 2 days) and never reuses a payment already
   recorded on another statement of the card.
5. `match-payments --today <today>` with `statements` = open Card_Statements rows,
   `accounts` = Accounts rows, `payments` = your list.
6. Also compare with a fresh INDmoney `networth_snapshot`: a card whose `total_due` is now 0 while
   its statement is still due is a **hint** (say "INDmoney shows ₹0 due"), not proof.
7. Show proposals as a table: card, statement amount, paid so far, proposed status, paid date,
   and a link to each evidence email (`viewUrl` from Gmail). Ask the owner which to apply.
8. For confirmed proposals only: set `status` = `new_status`, `paid_amount`, `paid_date`,
   `payment_refs`, `updated_at` on the row dict and write Card_Statements with
   `--preserve statement_amount,min_due,due_date,calendar_event_id,todoist_task_id`.
9. If a card is confirmed paid and has a Todoist task, offer to complete it.

## What this skill does not do yet

Spending from bank alerts (Transactions), budgets and tax planning are later phases. If asked,
say so and answer from INDmoney and the Sheet as far as they go.

## The website

The owner also has a private claude.ai page ("Personal Finance") that reads and edits the same
Sheet: it records card payments (same `payment_refs` fingerprint as `match-payments`, so a payment
recorded there is not counted again), edits card limits and due days, manages Bills and creates
their Calendar and Todoist reminders, and adds manual assets (`NetWorth_Snapshots` rows with
`source` "manual", carried forward until changed). Rows it writes carry `updated_at`; a Sync_Log
row with `actor` "site" marks each edit. When the skill writes, it never overwrites those owner
columns (default preserve lists above).
