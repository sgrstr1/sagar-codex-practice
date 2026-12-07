"""Match card payments (read from Gmail by Claude) to open Card_Statements rows.

The output is a list of *proposals*. Nothing here writes to the Sheet: the owner confirms each
proposal before its status changes.
"""
from datetime import date, timedelta

from .ids import stable_id
from .indmoney import parse_card_name

WINDOW_DAYS = 45      # a payment counts if made up to 45 days before the due date
PAID_TOLERANCE = 1.0  # rupees; rounding in bank emails


def _num(value) -> float:
    try:
        return float(str(value).replace(",", "")) if str(value).strip() else 0.0
    except ValueError:
        return 0.0


def _refs(value) -> list[str]:
    return [r for r in str(value or "").split(",") if r]


def _active_cards(accounts: list[dict]) -> list[dict]:
    return [a for a in accounts if a.get("type") == "card" and str(a.get("active", "")).lower() == "yes"]


def _account_for_payment(payment: dict, cards: list[dict]) -> dict | None:
    """By last4 when present; otherwise by issuer keyword, only if exactly one card matches."""
    last4 = str(payment.get("last4") or "").strip()
    if last4:
        hits = [a for a in cards if str(a.get("last4")) == last4]
    else:
        word = str(payment.get("issuer") or "").strip().lower()
        hits = [a for a in cards if word and (word in str(a.get("issuer", "")).lower()
                                              or word in str(a.get("name", "")).lower())]
    return hits[0] if len(hits) == 1 else None


def match_payments(statements: list[dict], accounts: list[dict], payments: list[dict],
                   today: str) -> list[dict]:
    """Return one proposal per open statement ('due'/'partial') that gains a new payment."""
    cards = _active_cards(accounts)
    by_id = {a["account_id"]: a for a in cards}
    today_d = date.fromisoformat(today)
    proposals = []
    for stmt in statements:
        if stmt.get("status") not in ("due", "partial") or not stmt.get("due_date"):
            continue
        account = by_id.get(stmt.get("card_id"))
        if account is None:
            continue
        earliest = date.fromisoformat(stmt["due_date"]) - timedelta(days=WINDOW_DAYS)
        known = _refs(stmt.get("payment_refs"))
        new = [p for p in payments
               if p.get("source_ref") and p["source_ref"] not in known
               and _account_for_payment(p, cards) is account
               and earliest <= date.fromisoformat(p["paid_date"]) <= today_d]
        if not new:
            continue
        paid = _num(stmt.get("paid_amount")) + sum(_num(p["amount"]) for p in new)
        status = "paid" if paid >= _num(stmt.get("statement_amount")) - PAID_TOLERANCE else "partial"
        dates = [d for d in [stmt.get("paid_date")] + [p["paid_date"] for p in new] if d]
        proposals.append({
            "statement_id": stmt["statement_id"],
            "card_name": account.get("name", ""),
            "statement_amount": _num(stmt.get("statement_amount")),
            "paid_amount": paid,
            "new_status": status,
            "paid_date": max(dates),
            "payment_refs": ",".join(known + [p["source_ref"] for p in new]),
            "evidence": [p["source_ref"] for p in new],
        })
    return proposals


def indmoney_zero_due_hints(statements: list[dict], payload: dict) -> list[str]:
    """Statement ids still 'due' whose card now shows total_due 0 in INDmoney. Hints only."""
    zero = set()
    for card in (payload.get("liabilities") or {}).get("credit_cards") or []:
        if (card.get("total_due") or 0) == 0:
            zero.add(stable_id("card", *parse_card_name(card["name"])))
    return [s["statement_id"] for s in statements
            if s.get("status") in ("due", "partial") and s.get("card_id") in zero]
