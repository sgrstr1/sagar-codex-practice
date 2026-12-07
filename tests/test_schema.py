"""Tests for the Sheet schema, stable ids and the setup requests built from the schema."""
import re

from finance_core.ids import stable_id
from finance_core.schema import load_schema, setup_requests, validate_schema


def test_schema_valid():
    assert validate_schema(load_schema()) == []


def test_every_tab_has_id_first_and_updated_at_last():
    for tab, cols in load_schema().items():
        assert cols[-1] == "updated_at", tab
        assert cols[0].endswith("_id") or cols[0] in ("key", "category"), tab


def test_validate_catches_duplicate_column():
    problems = validate_schema({"T": ["a_id", "a_id", "updated_at"]})
    assert any("a_id" in p for p in problems)


def test_setup_requests_shape():
    schema = load_schema()
    out = setup_requests(schema)
    reqs = out["batch_update"]
    assert reqs[0] == {"updateSpreadsheetProperties": {
        "properties": {"timeZone": "Asia/Kolkata"}, "fields": "timeZone"}}
    reqs = reqs[1:]
    first = reqs[0]["updateSheetProperties"]
    assert first["properties"]["sheetId"] == 0
    assert first["properties"]["title"] == "Config"
    assert first["properties"]["gridProperties"]["frozenRowCount"] == 1
    adds = [r["addSheet"] for r in reqs[1:]]
    assert len(adds) == 11
    assert all(a["properties"]["gridProperties"]["frozenRowCount"] == 1 for a in adds)
    assert len(out["headers"]) == 12
    assert out["headers"][1] == {"range": "Accounts!A1", "values": [schema["Accounts"]]}


def test_stable_id_deterministic_and_normalized():
    a = stable_id("card", "HDFC", "3160")
    assert a == stable_id("card", " hdfc ", "3160")
    assert a != stable_id("card", "HDFC", "3161")
    assert re.fullmatch(r"card_[0-9a-f]{12}", a)
