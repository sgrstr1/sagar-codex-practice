# Personal finance system

A Claude skill and a private claude.ai website that keep a personal finance Google Sheet in
sync with INDmoney, Gmail, Google Calendar and Todoist.

| Path | What it is |
|---|---|
| `skills/personal-finance/SKILL.md` | The skill: setup, monthly snapshot, dues check, Gmail payment check |
| `skills/personal-finance/schema/sheet_schema.json` | The Sheet's tabs and columns (single source of truth) |
| `skills/personal-finance/scripts/` | Python helpers the skill runs (standard library only) |
| `web/` | The website: `index.html`, `app.js` (connectors, UI), `core.js` (pure logic) |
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

`web/` is published as a private claude.ai artifact (files `index.html`, `app.js`, `core.js`). It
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

To republish after a change, publish the three files again to the same artifact.

## Privacy rule

No real financial data, account numbers or Sheet IDs are ever committed. Test fixtures are made up.
Your data lives only in your Google Sheet.
