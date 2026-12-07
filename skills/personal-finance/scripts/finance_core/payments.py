"""Match card payments (read from Gmail by Claude) to open Card_Statements rows.

`payment_refs` on a statement stores payment fingerprints ('YYYY-MM-DD:amount'), not email ids,
because one payment usually produces two emails (paying bank + card bank).

The output is a list of *proposals*. Nothing here writes to the Sheet: the owner confirms each
proposal before its status changes.
"""
import re
from datetime import date, timedelta

from .ids import stable_id
from .indmoney import parse_card_name

WINDOW_DAYS = 45       # a payment counts if made up to 45 days before the due date ...
                       # ... but never on or before the card's previous statement due date
PAID_TOLERANCE = 1.0   # rupees; rounding in bank emails
SAME_PAYMENT_DAYS = 2  # bill-pay alert and bank receipt for one payment can be a day or two apart


def _num(value) -> float:
    """Parse '20,000.00', '₹5,000', 3671.63; '' -> 0. Anything else without digits raises."""
    text = str(value if value is not None else "").strip()
    if not text:
        return 0.0
    cleaned = re.sub(r"[^0-9.\-]", "", text)
    if not re.search(r"\d", cleaned):
        raise ValueError(f"unreadable amount {value!r}")
    return float(cleaned)


def payment_fingerprint(payment: dict) -> str:
    """'YYYY-MM-DD:amount' identifies one payment across emails (bill-pay alert + bank receipt)."""
    return f"{payment['paid_date']}:{_num(payment['amount']):.2f}"


def _same_payment(fp_a: str, fp_b: str) -> bool:
    """Same amount and dates within SAME_PAYMENT_DAYS of each other."""
    (da, aa), (db, ab) = (fp.split(":", 1) for fp in (fp_a, fp_b))
    days = abs((date.fromisoformat(da) - date.fromisoformat(db)).days)
    return abs(float(aa) - float(ab)) < 0.005 and days <= SAME_PAYMENT_DAYS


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


def _group_payments(payments: list[dict]) -> list[tuple[str, list[dict]]]:
    """Cluster emails that describe one payment; each cluster keyed by its earliest fingerprint."""
    groups: list[tuple[str, list[dict]]] = []
    for p in sorted(payments, key=lambda x: (x["paid_date"], x["source_ref"])):
        fp = payment_fingerprint(p)
        for key, members in groups:
            if _same_payment(key, fp):
                members.append(p)
                break
        else:
            groups.append((fp, [p]))
    return groups


def match_payments(statements: list[dict], accounts: list[dict], payments: list[dict],
                   today: str) -> list[dict]:
    """Return one proposal per open statement ('due'/'partial') that gains a new payment.

    Each payment goes to at most one statement: payments already recorded on any statement of the
    card are skipped, a statement's window starts after the card's previous due date, and open
    statements are filled oldest first.
    """
    cards = _active_cards(accounts)
    by_id = {a["account_id"]: a for a in cards}
    today_d = date.fromisoformat(today)
    by_card: dict[str, list[dict]] = {}
    for stmt in statements:
        if stmt.get("card_id") in by_id and stmt.get("due_date"):
            by_card.setdefault(stmt["card_id"], []).append(stmt)

    proposals = []
    for card_id, card_stmts in by_card.items():
        account = by_id[card_id]
        card_stmts.sort(key=lambda s: s["due_date"])
        claimed = [fp for s in card_stmts for fp in _refs(s.get("payment_refs"))]
        groups = [(fp, ps) for fp, ps in _group_payments(
                      [p for p in payments if p.get("source_ref")
                       and _account_for_payment(p, cards) is account])
                  if not any(_same_payment(fp, c) for c in claimed)]
        previous_due = None
        for stmt in card_stmts:
            due = date.fromisoformat(stmt["due_date"])
            earliest = due - timedelta(days=WINDOW_DAYS)
            if previous_due is not None:
                earliest = max(earliest, previous_due + timedelta(days=1))
            previous_due = due
            if stmt.get("status") not in ("due", "partial"):
                continue
            mine = [(fp, ps) for fp, ps in groups
                    if earliest <= date.fromisoformat(fp.split(":", 1)[0]) <= today_d]
            if not mine:
                continue
            groups = [g for g in groups if g not in mine]
            known = _refs(stmt.get("payment_refs"))
            paid = _num(stmt.get("paid_amount")) + sum(_num(ps[0]["amount"]) for _, ps in mine)
            amount = _num(stmt.get("statement_amount"))
            status = "paid" if paid >= amount - PAID_TOLERANCE else "partial"
            dates = [d for d in [stmt.get("paid_date")] + [fp.split(":", 1)[0] for fp, _ in mine] if d]
            proposals.append({
                "statement_id": stmt["statement_id"],
                "card_name": account.get("name", ""),
                "statement_amount": amount,
                "paid_amount": paid,
                "new_status": status,
                "paid_date": max(dates),
                "payment_refs": ",".join(known + [fp for fp, _ in mine]),
                "evidence": [p["source_ref"] for _, ps in mine for p in ps],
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
