"""Tests for turning Claude-extracted alert dicts into Transactions rows (synthetic data only)."""
import pytest

from finance_core.ids import stable_id
from finance_core.transactions import _match_rule, build_transactions, payee_key, sort_payee

NOW = "2026-12-07T10:00:00+05:30"
ACCOUNTS = [{"account_id": "card_t", "type": "card", "issuer": "Testbank", "last4": "1111"}]
RULES = [
    {"rule_id": "rule_p", "match_type": "payee", "pattern": "1234@ybl", "category": "Household help", "active": "yes"},
    {"rule_id": "rule_s", "match_type": "contains", "pattern": "SWIGGY", "category": "Food delivery & dining", "active": "yes"},
    {"rule_id": "rule_si", "match_type": "contains", "pattern": "SWIGGY INSTAMART", "category": "Groceries", "active": "yes"},
    {"rule_id": "rule_off", "match_type": "contains", "pattern": "SHOP", "category": "Shopping", "active": "no"},
]


def alert(ref, amount=100, sent="2026-12-03T10:00:00+05:30", channel="card", payee="SOME SHOP",
          direction="debit", outcome="success", kind="spend", last4="1111", issuer="Testbank", suggested=""):
    return {"source_ref": ref, "sent_at": sent, "issuer": issuer, "last4": last4, "channel": channel,
            "amount": amount, "direction": direction, "payee_raw": payee, "outcome": outcome,
            "kind_hint": kind, "suggested_category": suggested}


def build(alerts, hints=(), existing=(), rules=RULES, accounts=ACCOUNTS):
    return build_transactions(list(alerts), list(hints), list(accounts), list(rules), list(existing), NOW)


def test_declined_dropped():
    out = build([alert("m1", outcome="declined")])
    assert out["rows"] == [] and out["stats"]["declined"] == 1


def test_duplicate_within_10_min_ignored():
    out = build([alert("m1", sent="2026-12-03T10:00:00+05:30"), alert("m2", sent="2026-12-03T10:04:00+05:30")])
    first, second = out["rows"]
    assert first["status"] != "ignored"
    assert second["status"] == "ignored" and second["notes"] == f"duplicate of {first['txn_id']}"
    out = build([alert("m1", sent="2026-12-03T10:00:00+05:30"), alert("m2", sent="2026-12-03T10:11:00+05:30")])
    assert all(r["status"] != "ignored" for r in out["rows"])


def test_existing_txn_unchanged():
    tid = stable_id("txn", "m1")
    old = {"txn_id": tid, "txn_date": "2026-12-03", "amount": "100", "category": "Rent", "status": "confirmed",
           "notes": "mine", "payee_key": "some shop", "rule_id": "", "updated_at": "t0"}
    out = build([alert("m1")], existing=[old])
    assert out["rows"] == [old]
    assert out["stats"]["unchanged"] == 1 and out["stats"]["new"] == 0


def test_payee_key_masks():
    assert payee_key("upi", "*******1234@YBL") == payee_key("upi", "XXXX1234@ybl") == "1234@ybl"
    assert payee_key("card", "DMART  Avenue Supermart") == "dmart avenue supermart"


def test_rule_priority():
    out = build([alert("m1", payee="SWIGGY INSTAMART BLR"), alert("m2", channel="upi", payee="*****1234@ybl", amount=780)])
    a, b = out["rows"]
    assert (a["category"], a["rule_id"], a["status"]) == ("Groceries", "rule_si", "auto")
    assert (b["category"], b["rule_id"], b["status"]) == ("Household help", "rule_p", "auto")


def test_inactive_rule_ignored():
    out = build([alert("m1", payee="SOME SHOP")])
    assert out["rows"][0]["status"] == "review"


def test_hint_names_masked_upi():
    out = build([alert("m1", channel="upi", payee="*****9876@paytm", amount=847, sent="2026-12-03T20:00:00+05:30")],
                hints=[{"amount": 847, "date": "2026-12-04", "merchant": "Blinkit"}])
    row = out["rows"][0]
    assert row["merchant"] == "Blinkit" and row["payee_key"] == "9876@paytm"


def test_kind_hint_card_bill():
    row = build([alert("m1", payee="Bill payment", kind="card_bill", amount=5000)])["rows"][0]
    assert (row["category"], row["status"], row["rule_id"]) == ("Card bill payment", "auto", "")


def test_refund_credit_uses_rule():
    row = build([alert("m1", payee="SWIGGY ORDER", direction="credit", kind="refund")])["rows"][0]
    assert (row["category"], row["direction"]) == ("Food delivery & dining", "credit")


def test_unknown_goes_to_review_with_suggestion():
    out = build([alert("m1", payee="SHREE TRADERS", suggested="Groceries")])
    row = out["rows"][0]
    assert row["status"] == "review" and row["notes"] == "suggested: Groceries" and row["category"] == ""
    assert out["review"] == [row] and out["stats"]["review"] == 1


def test_unknown_account_created():
    out = build([alert("m1", last4="9999", issuer="Otherbank", channel="bank")])
    acct_id = stable_id("acct", "Otherbank", "9999")
    assert out["new_accounts"][0]["account_id"] == acct_id and out["new_accounts"][0]["type"] == "bank"
    assert out["rows"][0]["account_id"] == acct_id


def test_known_account_used():
    assert build([alert("m1")])["rows"][0]["account_id"] == "card_t"


def test_txn_date_is_ist():
    row = build([alert("m1", sent="2026-12-04T19:30:00Z")])["rows"][0]
    assert row["txn_date"] == "2026-12-05"


def test_amount_with_symbols_and_bad_amount():
    assert build([alert("m1", amount="INR 9,879.00")])["rows"][0]["amount"] == 9879.0
    with pytest.raises(ValueError):
        build([alert("m1", amount="see app")])


def test_new_row_shape():
    row = build([alert("m1")])["rows"][0]
    assert row["txn_id"] == stable_id("txn", "m1")
    assert (row["source"], row["source_ref"], row["direction"], row["updated_at"]) == ("gmail", "m1", "debit", NOW)


def test_sort_payee():
    rows = [{"txn_id": "a", "payee_key": "k", "status": "review", "category": ""},
            {"txn_id": "b", "payee_key": "k", "status": "review", "category": ""},
            {"txn_id": "c", "payee_key": "k", "status": "confirmed", "category": "Rent"},
            {"txn_id": "d", "payee_key": "z", "status": "review", "category": ""}]
    out = sort_payee(rows, "k", "Household help", "rule_x", NOW)
    assert [r["txn_id"] for r in out] == ["a", "b"]
    assert all((r["status"], r["category"], r["rule_id"], r["updated_at"]) ==
               ("confirmed", "Household help", "rule_x", NOW) for r in out)


def test_duplicate_of_existing_row_ignored():
    first = build([alert("m1")])["rows"][0]
    out = build([alert("m1"), alert("m2", sent="2026-12-03T10:03:00+05:30")], existing=[first])
    assert out["rows"][0] == first
    assert out["rows"][1]["status"] == "ignored" and out["rows"][1]["notes"] == f"duplicate of {first['txn_id']}"


def _rule(pattern, category="X"):
    return {"rule_id": f"rule_{pattern}", "match_type": "contains", "pattern": pattern, "category": category, "active": "yes"}


def test_contains_rule_ignores_upi_handles():
    rules = [_rule("AIRTEL", "Utilities")]
    assert _match_rule(rules, "", ["UPI-AUTOPAY-PAISABAZAARMARK306394.RZPREC@RXAIRTEL-MANDATE"]) is None
    assert _match_rule(rules, "", ["AIRTELGurgaon"])["category"] == "Utilities"
    assert _match_rule(rules, "", ["WWW AIRTEL IN SINEW DELHI"])["category"] == "Utilities"


def test_short_contains_rule_must_start_a_word():
    rules = [_rule("CRED", "Card bill payment"), _rule("GAS", "Utilities")]
    assert _match_rule(rules, "", ["ACH D- RAZORPAYSOFTWAREPRIV-INDCREDITXTJ"]) is None
    assert _match_rule(rules, "", ["VEGAS MALL"]) is None
    assert _match_rule(rules, "", ["UPI-ROHAN-PAID VIA CRED"])["category"] == "Card bill payment"
    assert _match_rule(rules, "", ["UPI-CRED CLUB-CRED.CLUB@AXISB"])["category"] == "Card bill payment"
    assert _match_rule(rules, "", ["BHARAT GAS AGENCY"])["category"] == "Utilities"


def test_gas_cylinder_seed_rule_covers_payzapp_bookings():
    import json
    from pathlib import Path
    seeds = json.loads((Path(__file__).parents[1] / "skills/personal-finance/schema/seeds.json").read_text(encoding="utf-8"))
    rules = [_rule(p, c) for t, p, c in seeds["Payee_Rules"] if t == "contains"]
    assert _match_rule(rules, "", ["PZGASCYLINDERMUMBAI"])["category"] == "Utilities"
