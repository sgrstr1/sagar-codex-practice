---
name: personal-finance
description: Runs the owner's personal finance system on INDmoney, Google Sheets, Gmail, Google Calendar, Google Drive and Todoist. Use for "set up my finance sheet", "monthly finance review", "net worth snapshot", "weekly finance check", "credit card dues", "did I pay my card bill", "import my statements", "fetch statements from Drive", "categorise my transactions", "where did my money go", EMIs, loans, card bills, or any question about the owner's net worth, liabilities, spending, statements or card payments in the "Personal Finance (Master)" sheet.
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
8. Never set a transaction's `status` to `confirmed` without the owner's answer in this
   conversation. Never put alert text, UPI IDs or card numbers anywhere but the owner's Sheet.
9. This system cannot move money. When something must be paid, say where (the bank's app or
   INDmoney) and create the reminder; do not offer to pay.
10. Statement content (lines, balances, file names, Drive IDs) goes only into the owner's Sheet
   and this chat, never into files, other services or the repo.

## The helper CLI

Run from this skill's folder. JSON on stdin, JSON on stdout; on bad input it prints
`{"error": ...}` and exits 2 (stop and report the error).

| Command | Input (stdin) | Output |
|---|---|---|
| `python scripts/finance_cli.py setup-requests` | none | `{"batch_update": [...], "headers": [{"range","values"}]}` |
| `python scripts/finance_cli.py snapshot --date D --now ISO` | INDmoney `networth_snapshot` result JSON | rows for `NetWorth_Snapshots`, `Liability_Snapshots`, `Card_Statements`, `Accounts` |
| `python scripts/finance_cli.py plan-writes --tab T --key K [--preserve a,b]` | `{"existing": <get_values rows>, "rows": [row dicts]}` | `{"updates": [{"range","values"}], "append": {"range","values"}, "stats"}` |
| `python scripts/finance_cli.py match-payments --today D` | `{"statements": [...], "accounts": [...], "payments": [...]}` | `{"proposals": [...]}` |
| `python scripts/finance_cli.py migrate-requests --now ISO` | `{"current": {tab: {"header": [...], "row_count": n}}}` | `{"batch_update", "header_writes", "seed_appends"}` |
| `python scripts/finance_cli.py build-transactions --now ISO` | `{"alerts", "hints", "accounts", "rules", "existing"}` | `{"rows", "new_accounts", "review", "stats"}` |
| `python scripts/finance_cli.py import-statement --now ISO --today D` | `{"extraction", "accounts", "existing", "statements", "rules", "files"}` | rows per tab (`Transactions`, `Card_Statements`, `Accounts`, `Statement_Files`) + `report` |
| `python scripts/finance_cli.py import-statements --now ISO --today D` | same, with `"extractions": [...]` instead of `"extraction"` | one merged row list per tab + `reports` (one per file); use this for more than one file |
| `python scripts/finance_cli.py sort-payee --now ISO` | `{"existing", "payee_key", "category", "rule_id"}` | `{"rows": [...]}` (the review rows for that payee, confirmed) |

**Writing a tab** (used by every workflow):
1. Google Sheets `get_values` with `range: "<Tab>!A:ZZ"`.
2. `plan-writes` with `existing` = the returned values and `rows` = your row dicts.
3. For each item in `updates`: `update_values` with its `range` and `values`, passing `null`
   cells through unchanged (Sheets skips them, so the owner's values and formulas stay).
4. If `append.values` is non-empty: `append_values` with `range` and `values`.
5. Remember `stats` for the Sync_Log row.

**Writing many rows** (a statement import can add hundreds):
- Right before writing, read the key column again (`<Tab>!A:A`). If its row count differs from
  the read you planned against, someone wrote meanwhile: re-read and re-plan.
- `append_values` at most 120 rows per call. After the last call, read the key column back and
  check every new key is there, in order.
- Write Statement_Files last. A file marked `imported` is never read again, so if a write fails
  halfway, the next run re-imports the file and the stable ids skip what already landed.

Keys per tab. Leave `--preserve` out to use the tab's default (built into the helper), except
where a step below says otherwise:

| Tab | `--key` | Default preserve (owner-owned columns a re-run never overwrites) |
|---|---|---|
| Accounts | `account_id` | `credit_limit,statement_day,due_day,annual_fee,fee_waiver_spend,reward_type,active` |
| NetWorth_Snapshots | `snapshot_id` | none |
| Liability_Snapshots | `snapshot_id` | none |
| Card_Statements | `statement_id` | `statement_amount,min_due,due_date,status,paid_amount,paid_date,payment_refs,calendar_event_id,todoist_task_id` |
| Transactions | `txn_id` | `category,status,notes,rule_id,merchant` |
| Statement_Files | `file_id` | none |
| Payee_Rules | `rule_id` | none |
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

**Existing Sheet (upgrade).** Before any run, check the tabs match the schema:
1. Google Sheets `get_spreadsheet` for the tab titles; `get_values` `<Tab>!1:1` for each header and
   the row count. Pass them to `migrate-requests` as `current`.
2. Send `batch_update` (if not empty) to `update_spreadsheet`; write each `header_writes` item with
   `update_values`; append each `seed_appends` item with `append_values`. Re-running adds nothing.
3. **Alert senders (once).** If Config has no `alert_senders`, Gmail `search_threads` for recent
   bank and card alerts (`subject:(debited OR spent OR transaction) newer_than:60d`), list the
   distinct sender addresses and ask the owner which are their banks' alert senders. Write the
   confirmed list as one Config row `["alert_senders", "<a> <b> ...", now]`. Also ask which of
   their banks send no email alerts and store `["no_email_alert_banks", "<names>", now]`.
   Senders live only in Config, never in this skill or the repo.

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

## 6. Weekly (spending, or on request)

1. **Search.** Gmail `search_threads` with
   `from:(<alert_senders joined with " OR ">) newer_than:8d` (the extra day overlaps the last
   run; ids make that harmless). If `alert_senders` is missing, do the Setup alert-senders step.
2. **Read and extract.** `get_thread` (PLAIN_TEXT) for each thread. For **each message** write one
   alert dict, reading the text yourself:
   `{source_ref: <message id>, sent_at: <ISO>, issuer, last4, channel: card|upi|bank|netbanking|atm,
   amount, direction: debit|credit, payee_raw, outcome: success|declined,
   kind_hint: spend|refund|card_bill|transfer|investment|income|unknown, suggested_category}`.
   - Skip messages that are not money moving: offers, OTPs, statements, limit changes, "due" notes.
   - Wallet or merchant receipts are **hints** `{amount, date, merchant}`, never alerts: they only
     name a masked UPI payee.
   - `suggested_category` is your guess from the Categories tab, or "".
3. **Build rows.** `get_values` for Accounts, Payee_Rules and Transactions; turn them into dicts.
   Run `build-transactions --now <now>` with `{alerts, hints, accounts, rules, existing}`.
   It drops declined charges, marks repeats within 10 minutes `ignored`, applies payee rules
   (`auto`), and leaves unknown payees as `review`. Existing rows come back unchanged.
4. **Write.** `new_accounts` → Accounts with `plan-writes --key account_id`. `rows` →
   Transactions with `plan-writes --key txn_id` (default preserve keeps the owner's category,
   status, notes, rule and merchant).
5. **Summary.** This week's spend by category (debits minus refunds, `needs` and `wants` groups
   only). Then the `review` rows as a table: date, amount, payee, card, suggestion. Then any bank
   in Config `no_email_alert_banks`: "no email alerts from <bank>; its spending is not counted".
6. **Sorting in chat.** When the owner says, e.g., "1234 is Household help":
   - append a Payee_Rules row `[stable rule_id, "payee", <payee_key>, <category>, "skill", "yes", now]`
     (use `"contains"` with an upper-case word when they name a merchant word instead; a
     `contains` pattern never matches inside a UPI handle, and one under 5 letters must start
     a word, so prefer 5+ letters: `GASCYLINDER`, not `GAS`);
   - run `sort-payee --now <now>` with `{existing, payee_key, category, rule_id}`;
   - write the returned rows with `plan-writes --tab Transactions --key txn_id --preserve ''`.
   Never confirm a row the owner did not answer for. The website's Spending tab does the same.
7. **Statements.** Run section 7 for any new statement files.
8. **Log.** Sync_Log row with `workflow "weekly"`.

## 7. Statements (on request, and in the weekly run)

Card and bank statement PDFs in Drive add each statement's summary to Card_Statements and every
line to Transactions. A line already recorded from a Gmail alert is linked, not added again.

1. **Folders.** Read Config `statement_folders` (Drive folder IDs, space separated). If missing:
   Drive `search_files` for statement PDFs (card and bank statements; not NPS, broker, demat or
   credit reports), propose the folders to the owner in one message, and save the key once they agree.
2. **New files.** List PDFs in those folders modified on or after the oldest date needed (first
   run: `2026-09-01`). Drop any `file_id` already in Statement_Files with status `imported`.
3. **Read.** `read_file_content` for each file. If the text has no amounts (password-protected or
   garbled), write a Statement_Files row `status locked` and move on. Not a card or bank
   statement → `status skipped`.
4. **Extract** one JSON per file. Read `references/statement-issuers.md` first: it lists each
   issuer's payment, EMI and fee lines, and which banks don't print an opening balance.
   `file_id, kind ("card" | "bank"), issuer, last4, statement_date, period_start, period_end,
   total_due, min_due, due_date, opening_balance, closing_balance, lines, emis`.
   - Each line: `date, description, amount (positive), direction (debit | credit), kind, ref`,
     optional `suggested_category`. Line `kind` is one of `purchase, refund, payment,
     emi_principal, emi_interest, fee, interest, tax, cashback, transfer, income, other`.
   - Card balances are signed: positive = owed, negative = credit balance ("CR"); a CR total
     means `total_due` 0. Bank statements leave `total_due`, `min_due`, `due_date` blank.
   - Copy figures exactly as printed. `emis` = rows of the card's EMI table (used in a later phase).
5. **Import.** `get_values` Accounts, Transactions, Card_Statements, Payee_Rules, Statement_Files
   as dicts; run `import-statements --now <now> --today <today>` with
   `{extractions (oldest first), accounts, existing, statements, rules, files}` (one file:
   `import-statement` with `extraction`). Then write each output list with `plan-writes`, keys
   as in the table above, following "Writing many rows": Accounts, Card_Statements,
   Transactions, then Statement_Files.
   - Before writing, scan the `auto` rows a `contains` rule filed: a seed pattern can still hit a
     word it wasn't meant for. Put a doubtful row in `review` with a `suggested:` note.
   - `report.status = "check_failed"`: the statement's numbers don't add up. Read the file again
     carefully once; if it still fails, leave the logged row and tell the owner.
6. **Cards without PDFs** (e.g. American Express): read the latest "statement ready" email and run
   the same command with `kind "email"`, `file_id` = the Gmail message id, the total and due date,
   and no lines or balances.
7. **Report** to the owner, one line per file (imported / matched / added / to sort / problems),
   then: amount mismatches with stored rows, new accounts, check failures, locked files, and card
   statements now `due` within 14 days. Past statements are `history`: never call them paid; the
   payment check (section 5) and the owner decide that.
8. **Log.** One Sync_Log row with `workflow "statements"`.

## What this skill does not do yet

Tax planning and scheduled runs are later phases. If asked, say so and answer from
INDmoney and the Sheet as far as they go.

## The website

The owner also has a private claude.ai page ("Personal Finance") that reads and edits the same
Sheet: it records card payments (same `payment_refs` fingerprint as `match-payments`, so a payment
recorded there is not counted again), edits card limits and due days, manages Bills and creates
their Calendar and Todoist reminders, and adds manual assets (`NetWorth_Snapshots` rows with
`source` "manual", carried forward until changed). Rows it writes carry `updated_at`; a Sync_Log
row with `actor` "site" marks each edit. When the skill writes, it never overwrites those owner
columns (default preserve lists above).
