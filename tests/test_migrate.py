"""Tests for migrating an existing Sheet to the current schema (synthetic data only)."""
import json
from pathlib import Path

from finance_core.migrate import migrate_requests
from finance_core.schema import load_schema

NOW = "2026-12-07T10:00:00+05:30"
SEEDS = json.loads((Path(__file__).parents[1] / "skills/personal-finance/schema/seeds.json").read_text(encoding="utf-8"))
OLD_TXN = ["txn_id", "txn_date", "amount", "direction", "account_id", "merchant", "category",
           "source", "source_ref", "status", "notes", "updated_at"]


def full_current(schema, rows=5):
    return {tab: {"header": list(cols), "row_count": rows} for tab, cols in schema.items()}


def test_adds_missing_tab_with_header():
    schema = load_schema()
    current = full_current(schema)
    del current["Payee_Rules"]
    out = migrate_requests(schema, current, SEEDS, NOW)
    assert [r["addSheet"]["properties"]["title"] for r in out["batch_update"]] == ["Payee_Rules"]
    assert {"range": "Payee_Rules!A1", "values": [schema["Payee_Rules"]]} in out["header_writes"]


def test_appends_missing_columns_after_existing():
    schema = load_schema()
    current = full_current(schema)
    current["Transactions"] = {"header": OLD_TXN, "row_count": 40}
    out = migrate_requests(schema, current, SEEDS, NOW)
    assert out["header_writes"] == [{"range": "Transactions!M1", "values": [["payee_key", "rule_id", "statement_ref"]]}]
    assert out["batch_update"] == [] and out["seed_appends"] == []


def test_seeds_only_empty_tabs():
    schema = load_schema()
    current = full_current(schema)
    current["Categories"]["row_count"] = 0
    current["Payee_Rules"]["row_count"] = 3
    out = migrate_requests(schema, current, SEEDS, NOW)
    assert len(out["seed_appends"]) == 1
    app = out["seed_appends"][0]
    assert app["range"] == "Categories!A1"
    assert len(app["values"]) == 21
    assert app["values"][0][2:] == ["", NOW]


def test_seeds_new_payee_rules_tab():
    schema = load_schema()
    current = full_current(schema)
    del current["Payee_Rules"]
    out = migrate_requests(schema, current, SEEDS, NOW)
    app = [a for a in out["seed_appends"] if a["range"] == "Payee_Rules!A1"][0]
    assert len(app["values"]) == 32
    first = app["values"][0]
    assert first[0].startswith("rule_") and first[4:] == ["seed", "yes", NOW]


def test_idempotent():
    schema = load_schema()
    assert migrate_requests(schema, full_current(schema), SEEDS, NOW) == {
        "batch_update": [], "header_writes": [], "seed_appends": []}


def test_seed_rules_longest_first_patterns_present():
    rules = {(r[1], r[2]) for r in SEEDS["Payee_Rules"]}
    assert ("SWIGGY INSTAMART", "Groceries") in rules
    assert ("SWIGGY", "Food delivery & dining") in rules
    assert {c[1] for c in SEEDS["Categories"]} == {"needs", "wants", "not_spending"}


def test_tops_up_missing_seed_categories():
    schema = load_schema()
    current = full_current(schema)
    names = [c for c, _ in SEEDS["Categories"] if c not in ("Loan EMI", "Fees & interest")]
    current["Categories"] = {"header": schema["Categories"], "row_count": len(names), "names": names}
    out = migrate_requests(schema, current, SEEDS, NOW)
    app = [a for a in out["seed_appends"] if a["range"] == "Categories!A1"][0]
    assert [r[:2] for r in app["values"]] == [["Loan EMI", "not_spending"], ["Fees & interest", "needs"]]


def test_no_top_up_without_names():
    schema = load_schema()
    out = migrate_requests(schema, full_current(schema), SEEDS, NOW)
    assert out["seed_appends"] == []


def test_new_statement_columns_appended():
    schema = load_schema()
    current = full_current(schema)
    del current["Statement_Files"]
    current["Transactions"]["header"] = [c for c in schema["Transactions"] if c != "statement_ref"]
    out = migrate_requests(schema, current, SEEDS, NOW)
    assert {"range": "Transactions!O1", "values": [["statement_ref"]]} in out["header_writes"]
    assert any(r["addSheet"]["properties"]["title"] == "Statement_Files" for r in out["batch_update"])
