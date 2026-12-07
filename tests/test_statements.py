"""Tests for importing one statement extraction (synthetic data only)."""
from finance_core.ids import stable_id
from finance_core.schema import load_schema
from finance_core.statements import balance_gap, import_statement, import_statements, statement_status, upi_payee_key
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


# --- Task 3: lines, matching, categorising ----------------------------------------------------



def txn(txn_id, date, amount, acct="card_a", status="auto", direction="debit"):
    return {"txn_id": txn_id, "txn_date": date, "amount": amount, "direction": direction, "account_id": acct,
            "merchant": "X", "category": "Shopping", "source": "gmail", "source_ref": "m" + txn_id,
            "status": status, "notes": "", "payee_key": "x", "rule_id": "", "statement_ref": ""}


def _balanced(ext, lines, bank=False):
    debits = sum(float(str(l["amount"]).replace("₹", "").replace(",", "")) for l in lines if l["direction"] == "debit")
    credits = sum(float(str(l["amount"]).replace("₹", "").replace(",", "")) for l in lines if l["direction"] == "credit")
    closing = credits - debits if bank else debits - credits
    return ext(lines=lines, opening_balance=0, closing_balance=closing)


def run_lines(lines, existing=(), rules=(), files=(), file_id="f1"):
    ext = _balanced(card_ext, lines)
    ext["file_id"] = file_id
    return import_statement(ext, ACCOUNTS, list(existing), [], list(rules), list(files), NOW, TODAY)


def run_bank_lines(lines, existing=(), rules=()):
    return import_statement(_balanced(bank_ext, lines, bank=True), ACCOUNTS, list(existing), [], list(rules), [], NOW, TODAY)


def test_line_matches_alert_and_is_not_added():
    alert = txn("t1", "2026-11-02", "219.0")
    out = run_lines([line("₹219.00", date="2026-11-04")], existing=[alert])
    assert out["report"]["matched"] == 1 and out["report"]["added"] == 0
    ref = out["Transactions"][0]["statement_ref"]
    assert ref.startswith("stmt:") and out["Transactions"] == [{"txn_id": "t1", "statement_ref": ref, "updated_at": NOW}]


def test_match_window_edges():
    assert run_lines([line(219, date="2026-11-05")], existing=[txn("t1", "2026-11-02", 219)])["report"]["matched"] == 1
    assert run_lines([line(219, date="2026-11-06")], existing=[txn("t1", "2026-11-02", 219)])["report"]["matched"] == 0


def test_one_to_one_closest_date():
    alerts = [txn("t1", "2026-11-01", 100), txn("t2", "2026-11-03", 100)]
    out = run_lines([line(100, date="2026-11-03"), line(100, date="2026-11-03")], existing=alerts)
    matched = [r["txn_id"] for r in out["Transactions"] if set(r) == {"txn_id", "statement_ref", "updated_at"}]
    assert matched == ["t2", "t1"]


def test_ignored_wrong_direction_other_account_not_matched():
    alerts = [txn("a", "2026-11-02", 50, status="ignored"), txn("b", "2026-11-02", 50, direction="credit"),
              txn("c", "2026-11-02", 50, acct="bank_a")]
    assert run_lines([line(50, date="2026-11-02")], existing=alerts)["report"]["matched"] == 0


def test_alert_already_on_a_statement_not_matched_again():
    alert = dict(txn("t1", "2026-11-02", 50), statement_ref="cs_old")
    assert run_lines([line(50)], existing=[alert])["report"]["matched"] == 0


def test_identical_lines_get_distinct_ids_and_reimport_is_stable():
    ls = [line(5, desc="APPLE"), line(5, desc="APPLE")]
    first = run_lines(ls)
    assert len({r["txn_id"] for r in first["Transactions"]}) == 2
    again = run_lines(ls, existing=first["Transactions"], file_id="f2")
    assert again["report"]["added"] == 0 and again["Transactions"] == []


def test_zero_amount_line_dropped():
    out = run_lines([line(0, desc="REWARD POINTS")])
    assert out["Transactions"] == [] and out["report"]["zero_lines"] == 1


def test_new_line_row_shape():
    row = run_lines([line(80, desc="Some  Shop  City")])["Transactions"][0]
    assert row["source"] == "statement" and row["source_ref"].startswith("stmt:")
    assert row["txn_id"] == stable_id("txn", row["source_ref"]) and row["statement_ref"] == row["source_ref"]
    assert (row["account_id"], row["amount"], row["direction"], row["txn_date"]) == ("card_a", 80.0, "debit", "2026-11-02")
    assert row["payee_key"] == "some shop city" and row["merchant"] == "Some  Shop  City"


def test_kind_categories():
    kinds = {"payment": "Card bill payment", "emi_principal": "Loan EMI", "emi_interest": "Fees & interest",
             "fee": "Fees & interest", "interest": "Fees & interest", "tax": "Fees & interest",
             "transfer": "Transfer to self", "income": "Income"}
    for kind, cat in kinds.items():
        row = run_lines([line(10, kind=kind)])["Transactions"][0]
        assert (row["category"], row["status"]) == (cat, "auto"), kind


def test_rules_then_review_with_suggestion():
    rules = [{"rule_id": "r1", "match_type": "contains", "pattern": "netflix", "category": "Entertainment", "active": "yes"}]
    a = run_lines([line(199, desc="NETFLIX DI SI MUMBAI")], rules=rules)["Transactions"][0]
    assert (a["category"], a["rule_id"], a["status"]) == ("Entertainment", "r1", "auto")
    b = run_lines([line(80, desc="UNKNOWN SHOP", suggested_category="Shopping")])["Transactions"][0]
    assert (b["status"], b["notes"], b["category"]) == ("review", "suggested: Shopping", "")


def test_bank_upi_payee_key_matches_alert_rules():
    assert upi_payee_key("UPI/DR/123/john.doe1234@ybl/Payment") == "1234@ybl"
    assert upi_payee_key("NEFT SALARY") is None
    rules = [{"rule_id": "r2", "match_type": "payee", "pattern": "1234@ybl", "category": "Groceries", "active": "yes"}]
    row = run_bank_lines([line(60, desc="UPI/DR/123/john.doe1234@ybl/x")], rules=rules)["Transactions"][0]
    assert (row["payee_key"], row["category"], row["account_id"]) == ("1234@ybl", "Groceries", "bank_a")


def test_emi_purchase_counts_once():
    out = run_lines([line(5429, desc="EMI SOME MERCHANT"), line(3454, desc="EMI PRIN", kind="emi_principal"),
                     line(188, desc="EMI INT", kind="emi_interest")])
    assert [r["category"] for r in out["Transactions"]] == ["", "Loan EMI", "Fees & interest"]


def test_report_counts():
    out = run_lines([line(100), line(50, kind="fee"), line(0)], existing=[txn("t1", "2026-11-02", 100)])
    r = out["report"]
    assert (r["lines"], r["zero_lines"], r["matched"], r["added"], r["auto"], r["review"]) == (2, 1, 1, 1, 1, 0)
    log = out["Statement_Files"][0]
    assert (log["lines"], log["matched"], log["added"]) == (2, 1, 1)


def test_full_reimport_is_noop():
    ls = [line(100), line(50, kind="fee")]
    first = run_lines(ls)
    again = run_lines(ls, existing=first["Transactions"], files=first["Statement_Files"])
    assert again["report"]["status"] == "already_imported" and again["Transactions"] == []


def test_matched_line_not_added_again_by_overlapping_statement():
    ls = [line(60, desc="UPI/DR/1/john.doe1234@ybl/x", date="2026-11-10")]
    alert = txn("t1", "2026-11-10", 60, acct="bank_a")
    first = run_bank_lines(ls, existing=[alert])
    assert first["report"]["matched"] == 1
    linked = dict(alert, **first["Transactions"][0])        # the alert row after the write
    second = import_statement(dict(_balanced(bank_ext, ls, bank=True), file_id="b2"), ACCOUNTS, [linked], [], [], [], NOW, TODAY)
    assert second["report"]["added"] == 0 and second["Transactions"] == []


# --- Batch: many files in one run --------------------------------------------------------------

NEW_CARD = {"issuer": "Newbank", "last4": "9999"}


def test_batch_creates_a_new_account_once():
    a = card_ext(file_id="n1", **NEW_CARD)
    b = card_ext(file_id="n2", statement_date="2026-10-18", due_date="2026-11-08",
                 lines=[line(700, date="2026-10-02"), line(200, "credit", "payment", date="2026-10-05", desc="PAYMENT")],
                 **NEW_CARD)
    out = import_statements([a, b], ACCOUNTS, [], [], [], [], NOW, TODAY)
    assert len(out["Accounts"]) == 1
    assert [r["status"] for r in out["reports"]] == ["imported", "imported"]
    assert [r["file_id"] for r in out["reports"]] == ["n1", "n2"]
    assert len({s["statement_id"] for s in out["Card_Statements"]}) == 2
    assert {f["account_id"] for f in out["Statement_Files"]} == {out["Accounts"][0]["account_id"]}


def test_batch_overlapping_files_add_a_line_once():
    a = bank_ext(file_id="b1")
    b = bank_ext(file_id="b2")  # same lines, e.g. a combined file covering the same month
    out = import_statements([a, b], ACCOUNTS, [], [], [], [], NOW, TODAY)
    assert len(out["Transactions"]) == 2
    assert out["reports"][1]["added"] == 0


def test_batch_same_file_twice_is_imported_once():
    out = import_statements([card_ext(), card_ext()], ACCOUNTS, [], [], [], [], NOW, TODAY)
    assert [r["status"] for r in out["reports"]] == ["imported", "already_imported"]
    assert len(out["Statement_Files"]) == 1


def test_batch_alert_match_merges_into_one_update():
    alert = {"txn_id": "txn_alert", "txn_date": "2026-11-02", "amount": 700, "direction": "debit",
             "account_id": "card_a", "source": "gmail", "status": "auto", "statement_ref": ""}
    out = import_statements([card_ext()], ACCOUNTS, [alert], [], [], [], NOW, TODAY)
    linked = [t for t in out["Transactions"] if t["txn_id"] == "txn_alert"]
    assert len(linked) == 1 and linked[0]["statement_ref"].startswith("stmt:")


def test_batch_output_plans_cleanly():
    out = import_statements([card_ext(), bank_ext()], ACCOUNTS, [], [], [], [], NOW, TODAY)
    plan = plan_writes("Card_Statements", [CS_HEADER], out["Card_Statements"], "statement_id")
    assert plan["stats"]["appended"] == 1
