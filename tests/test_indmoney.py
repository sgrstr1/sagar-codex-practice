"""Tests for mapping an INDmoney networth_snapshot payload to Sheet rows."""
from conftest import NOW
from finance_core.ids import stable_id
from finance_core.indmoney import (
    account_rows_from_cards,
    card_statement_rows,
    liability_rows,
    networth_rows,
    parse_card_name,
)
from finance_core.schema import load_schema

DATE = "2027-01-31"


def test_parse_card_name():
    assert parse_card_name("HDFC •• 3160") == ("HDFC", "3160")
    assert parse_card_name("ICICI Amazon Pay •• 8003") == ("ICICI Amazon Pay", "8003")


def test_card_name_without_last4(snapshot_payload):
    assert parse_card_name("Gamma Card") == ("Gamma Card", "")
    rows = card_statement_rows(snapshot_payload, NOW)
    gamma = [r for r in rows if r["card_id"] == stable_id("card", "Gamma Card", "")]
    assert len(gamma) == 1


def test_networth_rows(snapshot_payload):
    rows = networth_rows(snapshot_payload, DATE, NOW)
    assert len(rows) == 3
    mf = next(r for r in rows if r["asset_class"] == "MF")
    assert mf["invested"] == 100000
    assert mf["current_value"] == 110000
    assert mf["source"] == "indmoney"
    assert mf["snapshot_id"] == stable_id("nw", DATE, "MF")


def test_unknown_asset_type_kept(snapshot_payload):
    rows = networth_rows(snapshot_payload, DATE, NOW)
    assert any(r["asset_class"] == "GOLD" for r in rows)


def test_liability_rows(snapshot_payload):
    rows = liability_rows(snapshot_payload, DATE, NOW)
    assert len(rows) == 4
    loan = next(r for r in rows if r["kind"] == "loan")
    assert loan["outstanding"] == 200000
    assert loan["name"] == "TEST BANK Personal Loan"
    assert loan["account_id"] == stable_id("loan", "TEST BANK", "Personal Loan")
    alpha = next(r for r in rows if r["name"] == "Alpha •• 1111")
    assert alpha["kind"] == "card"
    assert alpha["account_id"] == stable_id("card", "Alpha", "1111")


def test_zero_due_card_skipped(snapshot_payload):
    rows = card_statement_rows(snapshot_payload, NOW)
    assert len(rows) == 2
    assert all(r["card_id"] != stable_id("card", "Beta", "2222") for r in rows)
    alpha = next(r for r in rows if r["card_id"] == stable_id("card", "Alpha", "1111"))
    assert alpha["due_month"] == "2027-01"
    assert alpha["statement_amount"] == 5000
    assert alpha["status"] == "due"
    assert alpha["statement_id"] == stable_id("cs", alpha["card_id"], "2027-01")


def test_rows_have_all_schema_columns(snapshot_payload):
    schema = load_schema()
    checks = {
        "NetWorth_Snapshots": networth_rows(snapshot_payload, DATE, NOW),
        "Liability_Snapshots": liability_rows(snapshot_payload, DATE, NOW),
        "Card_Statements": card_statement_rows(snapshot_payload, NOW),
        "Accounts": account_rows_from_cards(snapshot_payload, NOW),
    }
    for tab, rows in checks.items():
        assert rows, tab
        for row in rows:
            assert list(row) == schema[tab], tab
            assert row["updated_at"] == NOW
    accounts = checks["Accounts"]
    assert len(accounts) == 3
    alpha = next(r for r in accounts if r["last4"] == "1111")
    assert (alpha["type"], alpha["issuer"], alpha["indmoney_name"], alpha["active"]) == (
        "card", "Alpha", "Alpha •• 1111", "yes")
