"""Tests for planning idempotent writes against what is already in a Sheet tab."""
from finance_core.writes import plan_writes

HEADER = ["k_id", "amount", "note", "updated_at"]
ROWS = [
    {"k_id": "a", "amount": 1, "note": "x", "updated_at": "t1"},
    {"k_id": "b", "amount": 2, "note": "y", "updated_at": "t1"},
]


def test_missing_header_errors():
    assert plan_writes("T", [], ROWS, "k_id") == {"error": "missing header"}


def test_header_only_appends_all():
    out = plan_writes("T", [HEADER], ROWS, "k_id")
    assert out["stats"] == {"updated": 0, "appended": 2}
    assert out["updates"] == []
    assert out["append"] == {"range": "T!A1", "values": [["a", 1, "x", "t1"], ["b", 2, "y", "t1"]]}


def test_rerun_same_day_updates_not_appends():
    existing = [HEADER, ["a", "1", "x", "t0"], ["b", "2", "y", "t0"]]
    out = plan_writes("T", existing, ROWS, "k_id")
    assert out["stats"] == {"updated": 2, "appended": 0}
    assert [u["range"] for u in out["updates"]] == ["T!A2", "T!A3"]
    assert out["append"]["values"] == []


def test_rows_follow_sheet_header_order():
    header = list(reversed(HEADER)) + ["my_note"]
    existing = [header, ["t0", "old", "5", "a", "keep"]]
    out = plan_writes("T", existing, [ROWS[0]], "k_id")
    assert out["updates"] == [{"range": "T!A2", "values": [["t1", "x", 1, "a", "keep"]]}]


def test_preserve_keeps_owner_values():
    header = ["statement_id", "status", "calendar_event_id", "updated_at"]
    existing = [header, ["s1", "paid", "evt1", "t0"]]
    new = [{"statement_id": "s1", "status": "due", "calendar_event_id": "", "updated_at": "t1"}]
    out = plan_writes("Card_Statements", existing, new, "statement_id",
                      preserve=("status", "calendar_event_id"))
    assert out["updates"][0]["values"] == [["s1", "paid", "evt1", "t1"]]


def test_short_existing_row_padded():
    # Sheets omits trailing empty cells, so stored rows can be shorter than the header.
    existing = [HEADER, ["a", "1"]]
    out = plan_writes("T", existing, [ROWS[0]], "k_id")
    assert out["updates"][0]["values"] == [["a", 1, "x", "t1"]]
