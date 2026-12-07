"""Turn one statement extraction (written by Claude from a Drive PDF or a statement email) into Sheet rows.

The deciding happens here, so every import of the same statement gives the same rows:
- a statement whose balances don't add up imports nothing (it was probably misread);
- card statements share their id with INDmoney's rows (`cs`, card, due month), so both land on one row;
- past statements become `history`: no claim that they were paid;
- lines already recorded from a Gmail alert are linked to that row, not added again.
Nothing here writes to the Sheet; the output goes through `plan-writes`.
"""
from .ids import stable_id
from .payments import _num
from .transactions import _find_account

BALANCE_TOLERANCE = 1.0  # rupees
CARD_KINDS = ("card", "email")


def _opt(value) -> float | None:
    """Blank -> None, else a number (raises on unreadable text)."""
    if value is None or str(value).strip() == "":
        return None
    return _num(value)


def _sums(lines: list[dict]) -> tuple[float, float]:
    debits = sum(_num(l.get("amount")) for l in lines if str(l.get("direction", "debit")).lower() != "credit")
    credits = sum(_num(l.get("amount")) for l in lines if str(l.get("direction", "debit")).lower() == "credit")
    return debits, credits


def balance_gap(extraction: dict) -> float | None:
    """How far the statement's own numbers are from adding up; None when balances are missing.

    Card: opening + debits - credits = closing (positive balance = owed).
    Bank: opening - debits + credits = closing.
    """
    opening, closing = _opt(extraction.get("opening_balance")), _opt(extraction.get("closing_balance"))
    if opening is None or closing is None:
        return None
    debits, credits = _sums(extraction.get("lines") or [])
    if extraction.get("kind") == "bank":
        gap = opening - debits + credits - closing
    else:
        gap = opening + debits - credits - closing
    return round(gap, 2)


def statement_status(total_due: float, due_date: str, today: str) -> str:
    if total_due <= 0:
        return "nothing_due"
    if due_date and due_date < today:
        return "history"
    return "due"


def _report(status: str) -> dict:
    return {"status": status, "balance_gap": None, "balance_checked": False, "new_account": False,
            "amount_mismatch": None, "lines": 0, "zero_lines": 0, "matched": 0, "added": 0, "auto": 0, "review": 0}


def _file_row(ext: dict, account_id: str, statement_id: str, report: dict, message: str, now: str) -> dict:
    return {"file_id": ext["file_id"], "account_id": account_id, "kind": ext.get("kind", ""),
            "period_start": ext.get("period_start", ""), "period_end": ext.get("period_end", ""),
            "statement_date": ext.get("statement_date", ""), "statement_id": statement_id,
            "lines": report["lines"], "matched": report["matched"], "added": report["added"],
            "status": report["status"], "message": message, "updated_at": now}


def import_statement(extraction: dict, accounts: list[dict], existing: list[dict], statements: list[dict],
                     rules: list[dict], files: list[dict], now: str, today: str) -> dict:
    out = {"Transactions": [], "Card_Statements": [], "Accounts": [], "Statement_Files": []}
    ext = extraction
    kind = str(ext.get("kind", "card")).lower()

    if any(f.get("file_id") == ext["file_id"] and f.get("status") == "imported" for f in files):
        return {**out, "report": _report("already_imported")}

    report = _report("imported")
    total_due = _opt(ext.get("total_due"))  # parse early so an unreadable amount fails the whole import
    issuer, last4 = str(ext.get("issuer", "")).strip(), str(ext.get("last4", "")).strip()
    account_id = _find_account(accounts, issuer, last4)

    if kind != "email":
        gap = balance_gap(ext)
        report["balance_gap"] = gap
        report["balance_checked"] = gap is not None
        if gap is not None and abs(gap) > BALANCE_TOLERANCE:
            report["status"] = "check_failed"
            out["Statement_Files"].append(_file_row(ext, account_id or "", "", report,
                                                    f"balance off by ₹{gap:.2f}", now))
            return {**out, "report": report}

    if account_id is None:
        is_bank = kind == "bank"
        account_id = stable_id("acct" if is_bank else "card", issuer, last4)
        out["Accounts"].append({"account_id": account_id, "type": "bank" if is_bank else "card",
                                "name": f"{issuer} •• {last4}".strip(), "issuer": issuer, "last4": last4,
                                "active": "yes", "updated_at": now})
        report["new_account"] = True

    statement_id = ""
    if kind in CARD_KINDS:
        total = total_due or 0.0
        due_date = str(ext.get("due_date") or "")
        due_month = (due_date or str(ext.get("statement_date", "")))[:7]
        statement_id = stable_id("cs", account_id, due_month)
        out["Card_Statements"].append({
            "statement_id": statement_id, "card_id": account_id, "due_month": due_month,
            "statement_amount": total, "min_due": _opt(ext.get("min_due")) if _opt(ext.get("min_due")) is not None else "",
            "due_date": due_date, "status": statement_status(total, due_date, today),
            "statement_date": ext.get("statement_date", ""), "period_start": ext.get("period_start", ""),
            "period_end": ext.get("period_end", ""), "source": "email" if kind == "email" else "statement",
            "source_ref": ext["file_id"], "updated_at": now})
        stored = next((s for s in statements if s.get("statement_id") == statement_id), None)
        if stored is not None:
            stored_amount = _opt(stored.get("statement_amount"))
            if stored_amount is not None and abs(stored_amount - total) > BALANCE_TOLERANCE:
                report["amount_mismatch"] = {"stored": stored_amount, "statement": total}

    out["Statement_Files"].append(_file_row(ext, account_id, statement_id, report, "", now))
    return {**out, "report": report}
