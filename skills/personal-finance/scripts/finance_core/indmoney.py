"""Map an INDmoney `networth_snapshot` payload to Sheet rows.

Every row is a dict whose keys are exactly the schema columns of its tab, in schema order.
Columns the payload does not provide are left as "".
"""
import re

from .ids import stable_id
from .schema import load_schema

_CARD_NAME = re.compile(r"^(?P<issuer>.*?)\s*•+\s*(?P<last4>\d{4})\s*$")


def _row(tab: str, values: dict) -> dict:
    """Build a row for `tab` in schema order; unknown keys are a programming error."""
    cols = load_schema()[tab]
    extra = set(values) - set(cols)
    if extra:
        raise KeyError(f"{tab}: unknown columns {sorted(extra)}")
    return {c: values.get(c, "") for c in cols}


def parse_card_name(name: str) -> tuple[str, str]:
    """'HDFC •• 3160' -> ('HDFC', '3160'); a name without '•• dddd' -> (name, '')."""
    match = _CARD_NAME.match(name or "")
    if not match:
        return (name or "").strip(), ""
    return match.group("issuer").strip(), match.group("last4")


def _card_id(name: str) -> str:
    issuer, last4 = parse_card_name(name)
    return stable_id("card", issuer, last4)


def _cards(payload: dict) -> list[dict]:
    return (payload.get("liabilities") or {}).get("credit_cards") or []


def _loans(payload: dict) -> list[dict]:
    return (payload.get("liabilities") or {}).get("loans") or []


def networth_rows(payload: dict, snapshot_date: str, now_iso: str) -> list[dict]:
    """One row per investment asset_type; unknown asset types are kept as-is."""
    rows = []
    for item in payload.get("investments") or []:
        asset = item["asset_type"]
        rows.append(_row("NetWorth_Snapshots", {
            "snapshot_id": stable_id("nw", snapshot_date, asset),
            "snapshot_date": snapshot_date,
            "asset_class": asset,
            "invested": item.get("invested_value", ""),
            "current_value": item.get("current_value", ""),
            "source": "indmoney",
            "updated_at": now_iso,
        }))
    return rows


def liability_rows(payload: dict, snapshot_date: str, now_iso: str) -> list[dict]:
    """One row per loan and per credit card (including cards with nothing due)."""
    rows = []
    for loan in _loans(payload):
        account_id = stable_id("loan", loan.get("lender", ""), loan.get("loan_type", ""))
        rows.append(_row("Liability_Snapshots", {
            "snapshot_id": stable_id("li", snapshot_date, account_id),
            "snapshot_date": snapshot_date,
            "account_id": account_id,
            "kind": "loan",
            "name": f"{loan.get('lender', '')} {loan.get('loan_type', '')}".strip(),
            "outstanding": loan.get("current_balance", ""),
            "source": "indmoney",
            "updated_at": now_iso,
        }))
    for card in _cards(payload):
        account_id = _card_id(card["name"])
        rows.append(_row("Liability_Snapshots", {
            "snapshot_id": stable_id("li", snapshot_date, account_id),
            "snapshot_date": snapshot_date,
            "account_id": account_id,
            "kind": "card",
            "name": card["name"],
            "outstanding": card.get("total_due", ""),
            "source": "indmoney",
            "updated_at": now_iso,
        }))
    return rows


def card_statement_rows(payload: dict, now_iso: str) -> list[dict]:
    """Rows only for cards with a positive amount due and a due date."""
    rows = []
    for card in _cards(payload):
        due, due_date = card.get("total_due") or 0, card.get("due_date")
        if due <= 0 or not due_date:
            continue
        card_id = _card_id(card["name"])
        due_month = due_date[:7]
        rows.append(_row("Card_Statements", {
            "statement_id": stable_id("cs", card_id, due_month),
            "card_id": card_id,
            "due_month": due_month,
            "statement_amount": due,
            "due_date": due_date,
            "status": "due",
            "updated_at": now_iso,
        }))
    return rows


def account_rows_from_cards(payload: dict, now_iso: str) -> list[dict]:
    """Seed Accounts with every card INDmoney knows about."""
    rows = []
    for card in _cards(payload):
        _, last4 = parse_card_name(card["name"])
        rows.append(_row("Accounts", {
            "account_id": _card_id(card["name"]),
            "type": "card",
            "name": card["name"],
            "issuer": card.get("card_variant", ""),
            "last4": last4,
            "indmoney_name": card["name"],
            "active": "yes",
            "updated_at": now_iso,
        }))
    return rows
