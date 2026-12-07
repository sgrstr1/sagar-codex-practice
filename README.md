# Personal finance system

A Claude skill and a private claude.ai website that keep a personal finance Google Sheet in
sync with INDmoney, Gmail, Google Calendar and Todoist.

| Path | What it is |
|---|---|
| `skills/personal-finance/SKILL.md` | The skill: setup and upgrade, monthly snapshot, dues check, Gmail payment check, weekly spending |
| `skills/personal-finance/schema/sheet_schema.json` | The Sheet's tabs and columns (single source of truth) |
| `skills/personal-finance/scripts/` | Python helpers the skill runs (standard library only) |
| `web/` | The website: `index.html`, `app.js` (connectors, UI), `core.js` and `spending.js` (pure logic) |
| `tests/` | pytest suite and `tests/web/` (Node unit + Playwright smoke tests), synthetic data only |
| `docs/superpowers/` | Design and implementation plans |

## Run the tests

```bash
python3 -m pytest -q
node --test 'tests/web/*.test.mjs'
```

## Install the skill in claude.ai

Zip the `skills/personal-finance` folder and upload it in claude.ai's skills settings
(check claude.ai help for the current menu path). The skill needs the INDmoney, Google Sheets,
Google Drive, Gmail, Google Calendar and Todoist connectors.

## The website

`web/` is published as a private claude.ai artifact (files `index.html`, `app.js`, `core.js`,
`spending.js`). It
declares only these connector tools: INDmoney `networth_snapshot`; Google Sheets `get_values`,
`update_values`, `append_values`; Google Drive `search_files`; Google Calendar `create_event`;
Todoist `add-tasks`. It remembers your Sheet's ID in the artifact's private per-user store, never
in code.

- **Reads:** every Sheet tab it shows, re-read every 5 minutes while open (or on Refresh); INDmoney
  every 15 minutes.
- **Writes:** re-reads the row first. If the Sheet changed since the page loaded, it shows both
  values and you choose. It writes only the changed cells (other cells and formulas stay) and logs
  each edit to `Sync_Log`.
- **Never:** moves money or calls INDmoney `save_analysis`.

- **Look:** "Night", a dark dashboard of rounded tiles (dark in both light and dark themes): net-worth
  area chart, allocation donut, card faces with utilization rings, a dues timeline, and spending
  rings with category bars.
- **Tabs:** Overview, Spending, Net worth, Credit cards, Bills, Sheet and targets.

To republish after a change, publish the four files again to the same artifact.

## Spending

Bank and card alert emails become rows in the `Transactions` tab:

1. The skill's **Weekly** workflow reads alerts from the senders listed in Config `alert_senders`
   (last 8 days), drops declined charges, marks repeats within 10 minutes as `ignored`, and
   categorises known payees with `Payee_Rules` (`auto`). Unknown payees wait as `review`.
2. You sort `review` rows in chat ("1234 is Household help") or on the website's **Spending** tab.
   Ticking "Remember this payee" adds a payee rule and sorts that payee's other waiting rows, so
   next week they are sorted automatically.
3. The Spending tab shows the month's spend against your budgets (spent = payments minus refunds;
   card bill payments, transfers to yourself, investments and income are not spending), a queue of
   rows to sort, and every transaction with edit / ignore / restore. Budgets can be set per
   category, with a suggestion from the last three full months.

An existing Sheet is upgraded with `finance_cli.py migrate-requests` (adds `Payee_Rules`, the
`payee_key` and `rule_id` columns, and starter categories and rules). Re-running adds nothing.

## Statements

Ask the skill to "import statements". It reads the card and bank statement PDFs in your Drive
folders (and American Express's "statement ready" email), adds each statement's total and due date
to Card_Statements, and every line to Transactions. A charge already caught by an alert email is
linked rather than added twice, and a statement whose numbers don't add up is not imported.
Fees, interest and GST count as spending (Fees & interest); EMI principal does not (Loan EMI),
because the purchase was already counted in full. The Statement_Files tab lists every file read.

## Privacy rule

No real financial data, account numbers or Sheet IDs are ever committed. Test fixtures are made up.
Your data lives only in your Google Sheet.
