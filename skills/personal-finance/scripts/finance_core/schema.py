"""Load the Sheet schema and build the Google Sheets requests that create it."""
import json
from pathlib import Path

DEFAULT_SCHEMA_PATH = Path(__file__).resolve().parents[2] / "schema" / "sheet_schema.json"
ID_EXCEPTIONS = ("key", "category")
TIMEZONE = "Asia/Kolkata"  # new spreadsheets default to GMT; dates in the Sheet are IST  # tabs whose natural key is not an *_id column


def load_schema(path: str | None = None) -> dict[str, list[str]]:
    """Return {tab name: ordered column list}; JSON key order is the tab order."""
    with open(path or DEFAULT_SCHEMA_PATH, encoding="utf-8") as fh:
        return json.load(fh)


def validate_schema(schema: dict[str, list[str]]) -> list[str]:
    """Return human-readable problems; an empty list means the schema is valid."""
    problems = []
    for tab, cols in schema.items():
        if not cols:
            problems.append(f"{tab}: no columns")
            continue
        dupes = sorted({c for c in cols if cols.count(c) > 1})
        if dupes:
            problems.append(f"{tab}: duplicate columns {', '.join(dupes)}")
        if cols[-1] != "updated_at":
            problems.append(f"{tab}: last column must be updated_at")
        if not (cols[0].endswith("_id") or cols[0] in ID_EXCEPTIONS):
            problems.append(f"{tab}: first column must be an id")
    return problems


def setup_requests(schema: dict[str, list[str]]) -> dict:
    """Build batchUpdate requests (rename default sheet, add the rest) and header writes.

    A new spreadsheet has one sheet with sheetId 0; it becomes the first tab.
    """
    tabs = list(schema)
    frozen = {"frozenRowCount": 1}
    batch = [{
        "updateSpreadsheetProperties": {"properties": {"timeZone": TIMEZONE}, "fields": "timeZone"},
    }, {
        "updateSheetProperties": {
            "properties": {"sheetId": 0, "title": tabs[0], "gridProperties": frozen},
            "fields": "title,gridProperties.frozenRowCount",
        }
    }]
    for index, tab in enumerate(tabs[1:], start=1):
        batch.append({"addSheet": {"properties": {"title": tab, "index": index, "gridProperties": dict(frozen)}}})
    headers = [{"range": f"{tab}!A1", "values": [list(cols)]} for tab, cols in schema.items()]
    return {"batch_update": batch, "headers": headers}
