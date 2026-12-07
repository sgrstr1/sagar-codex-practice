# Personal Finance System — Design

Date: 2026-12-07
Status: Draft, awaiting owner approval

## 1. Intent

The owner (salaried, India) wants one system that solves four problems:

1. **No single net-worth view**: investments live in INDmoney, liabilities and cards are scattered.
2. **Missed due dates**: credit card bills, EMIs, SIPs, premiums, tax deadlines.
3. **Not knowing where money goes**: no spending breakdown.
4. **Tax planning**: no running view of deductions, proofs and deadlines.

It must run on a **weekly and a monthly** rhythm, have a **website** that refreshes on its own,
and stay in **two-way sync with a spreadsheet**: an edit on the site changes the sheet, and
an edit in the sheet shows on the site. Credit cards are a first-class part of it.

## 2. Goals, non-goals, anti-goals

**Goals**
- One Google Sheet as the single source of truth for all finance data.
- A private website (claude.ai artifact) that reads and writes that Sheet and live INDmoney data.
- A Claude skill that runs the weekly and monthly routines and the one-time setup.
- Due dates land in Google Calendar; to-dos land in Todoist.
- Every number on the site can be traced to a Sheet row or an INDmoney call.

**Non-goals (v1)**
- Moving money: paying bills, placing orders, transfers. No connector can, and we won't try.
- Investment advice. The system flags drift and concentration; it does not say what to buy or sell.
- Family portfolios (see open question Q1).
- Excel file sync. The Sheet can be downloaded as .xlsx at any time.

**Anti-goals (failure even if it "works")**
- Real financial data, account numbers or the Sheet ID committed to GitHub.
- Guessed transactions silently treated as confirmed.
- Hardcoded tax limits or section numbers that go stale.
- Duplicate Calendar events or Todoist tasks on every run.

## 3. Constraints

| Constraint | Consequence |
|---|---|
| INDmoney connector is read-only, has no spending transactions | Net worth, holdings, SIPs, liabilities come from INDmoney; spending comes from Gmail alerts + manual entry |
| INDmoney is reachable only through Claude connectors (no known public API) | The website must be a claude.ai artifact using the `mcp` capability |
| Artifact page runs only while open in claude.ai | Background updates (when the page is closed) need a scheduled task: Phase 3 |
| Gmail alert formats differ per bank | Parsing is done by Claude in the skill (reviewable), not by brittle regex in the page |
| India's tax law changed: the Income-tax Act, 2025 applies from 1 April 2026 and renumbers sections | Tax rules live in the Sheet's `Tax_Rules` tab with source links, verified each FY, never hardcoded |
| Repo is on GitHub | Repo holds only skill text, page source, Sheet template (headers only) and docs |

## 4. Approaches considered

| | A. Claude artifact + Google Sheet | B. Sheet + Apps Script web app | C. Self-hosted app |
|---|---|---|---|
| INDmoney access | Yes | No | No |
| Two-way Sheet sync | Built in via connector | Built in | Needs Google OAuth |
| Hosting and security burden | None | Low | High |
| **Chosen** | **Yes, by owner** | Loses main data source | Heavy; possible later as a dummy-data portfolio piece |

## 5. Architecture

```
            ┌────────────── INDmoney (read-only) ──────────────┐
            │                                                   │
   Claude skill (weekly / monthly / setup)          Website (artifact, mcp capability)
     │  reads INDmoney, Gmail                          │  reads INDmoney live
     │  writes Sheet, Calendar, Todoist                │  reads + writes Sheet
     ▼                                                 ▼  creates Calendar events / Todoist tasks on user action
            ┌──────────── Google Sheet (source of truth) ───────────┐
            └───────── Drive: statements, tax proofs (links in Sheet)┘
```

- **Sheet** = storage and audit trail. Everything persistent lives here.
- **Skill** = batch jobs that need judgment (reading bank emails, monthly review).
- **Website** = daily view and quick edits.
- The only thing the website stores itself is the Sheet ID and UI preferences, in the
  artifact's per-user `db` store (never in code).

## 6. Sheet model

One spreadsheet, `Personal Finance (Master)`, created by the setup workflow. Every table has a
stable `id` column and an `updated_at` column. Dates are ISO `YYYY-MM-DD`, amounts are INR numbers.

| Tab | Grain (one row per) | Key columns |
|---|---|---|
| `Config` | setting | key, value (tax_regime, target allocation %, timezone, Drive folder id) |
| `Accounts` | bank account / credit card / loan | account_id, type (bank/card/loan), name, issuer, last4, credit_limit, statement_day, due_day, annual_fee, fee_waiver_spend, reward_type, active |
| `NetWorth_Snapshots` | snapshot date × asset class | snapshot_date, asset_class, invested, current_value, source (indmoney/manual) |
| `Liability_Snapshots` | snapshot date × liability | snapshot_date, account_id, outstanding, emi, source |
| `Transactions` | transaction | txn_id, txn_date, amount, direction (debit/credit), account_id, merchant, category, source (gmail/manual), source_ref (Gmail message id), status (auto/confirmed/ignored), notes |
| `Categories` | category | category, group (needs/wants/savings), monthly_budget |
| `Card_Statements` | card × statement month | card_id, statement_month, statement_amount, min_due, due_date, paid_amount, paid_date, status (due/paid/partial/overdue), calendar_event_id, todoist_task_id |
| `Bills` | recurring obligation | bill_id, name, amount, frequency, due_day, account_id, calendar_event_id, todoist_task_id, active |
| `Tax_Rules` | rule per FY | fy, regime, item, section_ref, annual_limit, source_url, verified_on |
| `Tax_Tracker` | planned/actual item per FY | fy, item, planned, actual, proof_drive_link, status |
| `Sync_Log` | run | run_at, actor (skill/site/schedule), workflow, rows_written, status, message |

**Dedup rules** (make every run safe to repeat):
- `Transactions.txn_id` = hash of `source_ref` (Gmail message id) or generated for manual rows.
- `NetWorth_Snapshots`: one set per `snapshot_date`; re-running the same day replaces it.
- Calendar/Todoist ids are stored on the row; an item is created only when its id cell is empty.

## 7. Skill: `personal-finance`

Lives at `skills/personal-finance/SKILL.md` (+ reference files), uploadable to claude.ai.

| Workflow | Trigger phrase | Steps |
|---|---|---|
| **Setup** (once) | "set up my finance system" | Create Sheet with tabs + headers; create Drive folder; ask for cards/loans/bills and fill `Accounts`, `Bills`; ask tax regime; seed `Tax_Rules` from official sources with links; create recurring Calendar events for bills and card due dates |
| **Weekly** | "weekly finance review" | Search Gmail for last 7 days of bank/card alerts → propose transactions (status `auto`) → owner confirms in chat or on the site; list dues in next 14 days → ensure Calendar + Todoist items; short summary |
| **Monthly** | "monthly finance review" | INDmoney `networth_snapshot` + liabilities → write snapshots; card statements from Gmail → `Card_Statements`; spend vs budget by category; card utilization; tax progress vs plan; SIP status; reconciliation table (INDmoney total vs Sheet total); summary |
| **Ad hoc** | tax or card questions | Answer from Sheet + INDmoney, citing rows |

Rules the skill follows:
- Never write a transaction as `confirmed` without the owner seeing it.
- Show numbers with their source (INDmoney call or Sheet tab/row).
- Tax limits come from `Tax_Rules`; if `verified_on` is older than the current FY, re-verify from official sources first.
- INDmoney `save_analysis` is used only if the owner opts in (see Q2).

## 8. Website

Private claude.ai artifact, single page, tabs:

```
┌ Finance ─────────────────────────────────────────── last synced 10:42 ⟳ ┐
│ Overview │ Net worth │ Spending │ Credit cards │ Bills │ Tax │ Settings  │
├──────────────────────────────────────────────────────────────────────────┤
│ Net worth ₹xx.xx L  ▲ x.x% vs last month    Due in 14 days: 3 items      │
│ [net worth trend line]                      HDFC card ₹xx,xxx  12 Dec     │
│ Spend this month vs budget [bars by group]  SIP ₹x,xxx         15 Dec     │
│ Items to review: 7 auto transactions →                                    │
└──────────────────────────────────────────────────────────────────────────┘
```

| Tab | Shows | Edits (write to Sheet) |
|---|---|---|
| Overview | Net worth, change, upcoming dues, budget status, review queue | — |
| Net worth | Live INDmoney allocation + monthly trend from snapshots | Manual assets (e.g. cash, gold at home) |
| Spending | Transactions, category breakdown, budget vs actual | Confirm/recategorize/ignore transactions, add manual ones, edit budgets |
| Credit cards | Per card: outstanding, limit, utilization, statement and due dates, fee-waiver progress | Mark paid/partial, add/edit card |
| Bills | Recurring bills + calendar status | Add/edit bill → creates Calendar event + Todoist task |
| Tax | Plan vs actual per item, proofs, deadlines | Update planned/actual, attach Drive link |
| Settings | Sheet link, connector status, target allocation | Pick/create Sheet, edit targets |

**Sync behavior**
- On open and every 5 minutes while open: re-read Sheet tabs; INDmoney watched with cache and freshness label.
- On edit: re-read the row, compare `updated_at`; if the Sheet changed since load, show both values and let the owner choose; otherwise write and stamp `updated_at`. Log to `Sync_Log`.
- Edits made directly in the Sheet appear on next refresh.

**Connectors declared** (minimal tool list, final names verified at build time):
INDmoney (snapshot, holdings, SIPs), Google Sheets (get/append/update values), Google Calendar
(create/list events), Todoist (add/find tasks), Gmail (search, read-only, for the review queue link only).

## 9. Phases

1. **Foundation**: Sheet template + setup workflow + monthly net-worth snapshot.
2. **Website v1**: Overview, Net worth, Credit cards, Bills, Settings with two-way sync.
3. **Spending**: weekly Gmail extraction + Spending tab + budgets.
4. **Tax**: Tax_Rules / Tax_Tracker + Tax tab.
5. **Automation**: scheduled monthly snapshot and weekly reminder via Claude scheduled tasks.

Each phase is usable on its own.

## 10. Left to the builder

- Chart library and visual styling (follow the artifact design guide).
- Exact Gmail search queries per bank (built from the owner's actual alert senders during setup).
- Hash function for `txn_id`.
- Exact connector tool arguments (read from tool schemas, not guessed).
- Card statements often arrive as password-protected PDFs: use the email body's amount/due date
  when present; otherwise fall back to INDmoney card dues or manual entry on the site.
- Creating the spreadsheet: via Google Drive `create_file` (Sheets MIME type) if the Sheets
  connector has no create tool.

## 11. Open questions for the owner

- **Q1. Family**: include family members' INDmoney portfolios in net worth, or only yours?
- **Q2. INDmoney write-back**: allow Claude to save its analyses into your INDmoney app (`save_analysis`)? Default in this design: off.

## 12. Calls made by Claude (please check)

- Gmail parsing happens in the skill, not on the website, so you review it before it counts.
- Website stores only the Sheet ID and preferences; all data stays in the Sheet.
- Conflict rule: row-level `updated_at` check; on conflict you choose.
- Refresh every 5 minutes while the page is open.
- Phase order: net worth → website → spending → tax → automation.
