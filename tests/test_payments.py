"""Tests for matching card payments found in Gmail to Card_Statements rows."""
from conftest import NOW
from finance_core.indmoney import account_rows_from_cards, card_statement_rows
from finance_core.payments import indmoney_zero_due_hints, match_payments

TODAY = "2027-01-04"


def _alpha(snapshot_payload):
    stmts = card_statement_rows(snapshot_payload, NOW)
    return [s for s in stmts if s["due_date"] == "2027-01-05"]


def _pay(ref, amount, last4="1111", issuer="Alpha", paid_date="2027-01-03"):
    return {"source_ref": ref, "last4": last4, "issuer": issuer, "amount": amount, "paid_date": paid_date}


def test_full_payment_marks_paid(snapshot_payload):
    accounts = account_rows_from_cards(snapshot_payload, NOW)
    out = match_payments(_alpha(snapshot_payload), accounts, [_pay("m1", 5000)], TODAY)
    assert len(out) == 1
    assert out[0]["new_status"] == "paid"
    assert out[0]["paid_amount"] == 5000
    assert out[0]["paid_date"] == "2027-01-03"
    assert out[0]["evidence"] == ["m1"]
    assert out[0]["card_name"] == "Alpha •• 1111"


def test_partial_payment(snapshot_payload):
    accounts = account_rows_from_cards(snapshot_payload, NOW)
    out = match_payments(_alpha(snapshot_payload), accounts, [_pay("m1", 2000)], TODAY)
    assert (out[0]["new_status"], out[0]["paid_amount"]) == ("partial", 2000)


def test_two_payments_sum_to_paid(snapshot_payload):
    accounts = account_rows_from_cards(snapshot_payload, NOW)
    pays = [_pay("m1", 3000, paid_date="2026-12-20"), _pay("m2", 2000)]
    out = match_payments(_alpha(snapshot_payload), accounts, pays, TODAY)
    assert out[0]["new_status"] == "paid"
    assert out[0]["payment_refs"] == "2026-12-20:3000.00,2027-01-03:2000.00"
    assert out[0]["paid_date"] == "2027-01-03"


def test_same_email_not_counted_twice(snapshot_payload):
    accounts = account_rows_from_cards(snapshot_payload, NOW)
    stmts = _alpha(snapshot_payload)
    stmts[0].update({"status": "partial", "paid_amount": "2000", "payment_refs": "2027-01-03:2000.00"})
    assert match_payments(stmts, accounts, [_pay("m1", 2000)], TODAY) == []


def test_same_payment_two_emails_counted_once(snapshot_payload):
    # The paying bank's bill-pay alert and the card bank's "payment received" mail describe
    # one payment: same card, same amount, same date. It must count once.
    accounts = account_rows_from_cards(snapshot_payload, NOW)
    pays = [_pay("billpay", 2000), _pay("cardbank", "2,000.00")]
    out = match_payments(_alpha(snapshot_payload), accounts, pays, TODAY)
    assert out[0]["paid_amount"] == 2000
    assert out[0]["new_status"] == "partial"
    assert out[0]["evidence"] == ["billpay", "cardbank"]
    assert out[0]["payment_refs"] == "2027-01-03:2000.00"


def test_later_email_for_recorded_payment_ignored(snapshot_payload):
    accounts = account_rows_from_cards(snapshot_payload, NOW)
    stmts = _alpha(snapshot_payload)
    stmts[0].update({"status": "partial", "paid_amount": "2000", "payment_refs": "2027-01-03:2000.00"})
    assert match_payments(stmts, accounts, [_pay("cardbank_late", 2000)], TODAY) == []


def test_issuer_fallback_only_when_unique(snapshot_payload):
    accounts = account_rows_from_cards(snapshot_payload, NOW)
    stmts = _alpha(snapshot_payload)
    pay = _pay("m1", 5000, last4="", issuer="alpha")
    assert len(match_payments(stmts, accounts, [pay], TODAY)) == 1
    twin = dict(accounts[0], account_id="card_twin", last4="9999")
    assert match_payments(stmts, accounts + [twin], [pay], TODAY) == []


def test_payment_outside_window_ignored(snapshot_payload):
    accounts = account_rows_from_cards(snapshot_payload, NOW)
    stmts = _alpha(snapshot_payload)
    too_old = _pay("m1", 5000, paid_date="2026-11-06")   # 60 days before due date
    future = _pay("m2", 5000, paid_date="2027-01-05")    # after today
    assert match_payments(stmts, accounts, [too_old, future], TODAY) == []


def test_paid_statement_ignored(snapshot_payload):
    accounts = account_rows_from_cards(snapshot_payload, NOW)
    stmts = _alpha(snapshot_payload)
    stmts[0]["status"] = "paid"
    assert match_payments(stmts, accounts, [_pay("m9", 100)], TODAY) == []


def test_indmoney_zero_due_hint(snapshot_payload):
    stmts = _alpha(snapshot_payload)
    fresh = {"liabilities": {"credit_cards": [
        {"name": "Alpha •• 1111", "card_variant": "Alpha", "total_due": 0}]}}
    assert indmoney_zero_due_hints(stmts, fresh) == [stmts[0]["statement_id"]]
    assert indmoney_zero_due_hints(stmts, snapshot_payload) == []


def _two_month(snapshot_payload):
    accounts = account_rows_from_cards(snapshot_payload, NOW)
    nov, = _alpha(snapshot_payload)
    nov = dict(nov, statement_id="cs_nov", due_month="2026-11", due_date="2026-11-20",
               statement_amount="30000", status="paid", paid_amount="30000",
               paid_date="2026-11-15", payment_refs="2026-11-15:30000.00")
    dec = dict(nov, statement_id="cs_dec", due_month="2026-12", due_date="2026-12-20",
               statement_amount="25000", status="due", paid_amount="", paid_date="", payment_refs="")
    return accounts, nov, dec


def test_previous_month_payment_not_reused(snapshot_payload):
    accounts, nov, dec = _two_month(snapshot_payload)
    pays = [_pay("m1", 30000, paid_date="2026-11-15")]
    assert match_payments([nov, dec], accounts, pays, "2026-12-07") == []


def test_payment_before_previous_due_date_not_claimed(snapshot_payload):
    # Nov statement not yet recorded as paid in the Sheet, but the Dec window starts after Nov's due date.
    accounts, nov, dec = _two_month(snapshot_payload)
    nov.update(status="due", paid_amount="", paid_date="", payment_refs="")
    pays = [_pay("m1", 30000, paid_date="2026-11-15")]
    out = match_payments([nov, dec], accounts, pays, "2026-12-07")
    assert [p["statement_id"] for p in out] == ["cs_nov"]


def test_two_emails_a_day_apart_counted_once(snapshot_payload):
    accounts = account_rows_from_cards(snapshot_payload, NOW)
    pays = [_pay("alert", 2000, paid_date="2027-01-02"), _pay("receipt", 2000, paid_date="2027-01-03")]
    out = match_payments(_alpha(snapshot_payload), accounts, pays, TODAY)
    assert out[0]["paid_amount"] == 2000
    assert out[0]["evidence"] == ["alert", "receipt"]


def test_recorded_payment_with_later_dated_receipt_ignored(snapshot_payload):
    accounts = account_rows_from_cards(snapshot_payload, NOW)
    stmts = _alpha(snapshot_payload)
    stmts[0].update({"status": "partial", "paid_amount": "2000", "payment_refs": "2027-01-02:2000.00"})
    assert match_payments(stmts, accounts, [_pay("receipt", 2000, paid_date="2027-01-03")], TODAY) == []


def test_currency_formatted_amounts_parsed(snapshot_payload):
    accounts = account_rows_from_cards(snapshot_payload, NOW)
    stmts = _alpha(snapshot_payload)
    stmts[0]["statement_amount"] = "₹5,000.00"
    out = match_payments(stmts, accounts, [_pay("m1", "₹2,000.00")], TODAY)
    assert (out[0]["statement_amount"], out[0]["paid_amount"], out[0]["new_status"]) == (5000, 2000, "partial")


def test_unreadable_amount_raises(snapshot_payload):
    import pytest
    accounts = account_rows_from_cards(snapshot_payload, NOW)
    stmts = _alpha(snapshot_payload)
    stmts[0]["statement_amount"] = "see bank app"
    with pytest.raises(ValueError):
        match_payments(stmts, accounts, [_pay("m1", 2000)], TODAY)
