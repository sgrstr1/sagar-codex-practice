"""Tests for importing one statement extraction (synthetic data only)."""
from finance_core.ids import stable_id
from finance_core.schema import load_schema
from finance_core.statements import balance_gap, import_statement, statement_status
from finance_core.writes import plan_writes

NOW = "2026-12-07T10:00:00+05:30"
TODAY = "2026-12-07"
CS_HEADER = load_schema()["Card_Statements"]
ACCOUNTS = [
    {"account_id": "card_a", "type": "card", "issuer": "HDFC", "last4": "1234"},
    {"account_id": "bank_a", "type": "bank", "issuer": "HDFC Bank", "last4": "5678"},
]


def line(amount, direction="debit", kind="purchase", date="2026-11-02", desc="SOME SHOP", **extra):
    return {"date": date, "description": desc, "amount": amount, "direction": direction, "kind": kind, "ref": "", **extra}


def card_ext(**overrides):
    ext = {"file_id": "f1", "kind": "card", "issuer": "HDFC", "last4": "1234",
           "statement_date": "2026-11-18", "period_start": "2026-10-19", "period_end": "2026-11-18",
           "total_due": 1000.0, "min_due": 200.0, "due_date": "2026-12-08",
           "opening_balance": 500.0, "closing_balance": 1000.0,
           "lines": [line(700), line(200, "credit", "payment", desc="PAYMENT THANK YOU")], "emis": []}
    ext.update(overrides)
    return ext


def bank_ext(**overrides):
    ext = {"file_id": "b1", "kind": "bank", "issuer": "HDFC Bank", "last4": "5678",
           "statement_date": "2026-11-30", "period_start": "2026-11-01", "period_end": "2026-11-30",
           "total_due": "", "min_due": "", "due_date": "",
           "opening_balance": 10000.0, "closing_balance": 10700.0,
           "lines": [line(300), line(1000, "credit", "income", desc="SALARY")], "emis": []}
    ext.update(overrides)
    return ext


# --- Task 2: file, balance, account, statement row -------------------------------------------

def test_already_imported_returns_nothing():
    out = import_statement(card_ext(), ACCOUNTS, [], [], [], [{"file_id": "f1", "status": "imported"}], NOW, TODAY)
    assert out["report"]["status"] == "already_imported"
    assert out["Transactions"] == [] and out["Statement_Files"] == [] and out["Card_Statements"] == []


def test_balance_check_fail_writes_only_log():
    out = import_statement(card_ext(closing_balance=990.0), ACCOUNTS, [], [], [], [], NOW, TODAY)
    assert out["report"]["status"] == "check_failed"
    assert out["Transactions"] == [] and out["Card_Statements"] == []
    log = out["Statement_Files"][0]
    assert log["status"] == "check_failed" and "₹" in log["message"]


def test_balance_check_skipped_without_balances():
    out = import_statement(card_ext(opening_balance="", closing_balance=""), ACCOUNTS, [], [], [], [], NOW, TODAY)
    assert out["report"]["balance_checked"] is False and out["report"]["status"] == "imported"


def test_bank_balance_sign():
    assert balance_gap(bank_ext()) == 0.0


def test_statement_status():
    assert statement_status(100, "2026-12-08", TODAY) == "due"
    assert statement_status(100, "2026-11-08", TODAY) == "history"
    assert statement_status(0, "", TODAY) == "nothing_due"


def test_credit_balance_no_due_date():
    ext = card_ext(total_due=0, due_date="", statement_date="2026-11-25", opening_balance=100, closing_balance=-50,
                   lines=[line(150, "credit", "payment")])
    row = import_statement(ext, ACCOUNTS, [], [], [], [], NOW, TODAY)["Card_Statements"][0]
    assert row["status"] == "nothing_due" and row["due_month"] == "2026-11"


def test_unknown_card_creates_account():
    out = import_statement(card_ext(issuer="Axis", last4="7777"), ACCOUNTS, [], [], [], [], NOW, TODAY)
    assert out["report"]["new_account"] and out["Accounts"][0]["type"] == "card"
    assert out["Card_Statements"][0]["card_id"] == out["Accounts"][0]["account_id"]


def test_same_statement_id_as_indmoney():
    out = import_statement(card_ext(), ACCOUNTS, [], [], [], [], NOW, TODAY)
    assert out["Card_Statements"][0]["statement_id"] == stable_id("cs", "card_a", "2026-12")


def test_paid_row_mismatch_reported_not_overwritten():
    stored = [{"statement_id": stable_id("cs", "card_a", "2026-12"), "statement_amount": "900", "status": "paid"}]
    out = import_statement(card_ext(), ACCOUNTS, [], stored, [], [], NOW, TODAY)
    assert out["report"]["amount_mismatch"] == {"stored": 900.0, "statement": 1000.0}
    planned = plan_writes("Card_Statements", [CS_HEADER, [stored[0].get(c, "") for c in CS_HEADER]],
                          out["Card_Statements"], "statement_id")
    vals = planned["updates"][0]["values"][0]
    assert vals[CS_HEADER.index("status")] is None and vals[CS_HEADER.index("statement_amount")] is None


def test_check_failed_file_reimports():
    out = import_statement(card_ext(), ACCOUNTS, [], [], [], [{"file_id": "f1", "status": "check_failed"}], NOW, TODAY)
    assert out["report"]["status"] == "imported" and out["Statement_Files"][0]["file_id"] == "f1"


def test_email_summary_only():
    ext = {"file_id": "m1", "kind": "email", "issuer": "American Express", "last4": "1002",
           "statement_date": "2026-11-21", "total_due": "18,796.40", "due_date": "2026-12-08", "lines": []}
    out = import_statement(ext, ACCOUNTS, [], [], [], [], NOW, TODAY)
    row = out["Card_Statements"][0]
    assert row["source"] == "email" and row["statement_amount"] == 18796.40 and row["status"] == "due"
    assert out["Transactions"] == [] and out["report"]["balance_checked"] is False
