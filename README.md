# Personal finance system

A Claude skill (and, in later phases, a website) that keeps a personal finance Google Sheet in
sync with INDmoney, Gmail, Google Calendar and Todoist.

| Path | What it is |
|---|---|
| `skills/personal-finance/SKILL.md` | The skill: setup, monthly snapshot, dues check, Gmail payment check |
| `skills/personal-finance/schema/sheet_schema.json` | The Sheet's tabs and columns (single source of truth) |
| `skills/personal-finance/scripts/` | Python helpers the skill runs (standard library only) |
| `tests/` | pytest suite with synthetic data |
| `docs/superpowers/` | Design and implementation plans |

## Run the tests

```bash
python3 -m pytest -q
```

## Install the skill in claude.ai

Zip the `skills/personal-finance` folder and upload it in claude.ai's skills settings
(check claude.ai help for the current menu path). The skill needs the INDmoney, Google Sheets,
Google Drive, Gmail, Google Calendar and Todoist connectors.

## Privacy rule

No real financial data, account numbers or Sheet IDs are ever committed. Test fixtures are made up.
Your data lives only in your Google Sheet.
