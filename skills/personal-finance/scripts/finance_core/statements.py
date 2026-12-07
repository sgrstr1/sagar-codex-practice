"""Turn one statement extraction (written by Claude from a Drive PDF or a statement email) into Sheet rows.

The deciding happens here, so every import of the same statement gives the same rows:
- a statement whose balances don't add up imports nothing (it was probably misread);
- card statements share their id with INDmoney's rows (`cs`, card, due month), so both land on one row;
- past statements become `history`: no claim that they were paid;
- lines already recorded from a Gmail alert are linked to that row, not added again.
Nothing here writes to the Sheet; the output goes through `plan-writes`.
"""
import re
from datetime import date

from .ids import stable_id
from .payments import _num
from .transactions import _find_account, _match_rule, payee_key

BALANCE_TOLERANCE = 1.0  # rupees
MATCH_DAYS = 3           # posting lag between an alert and the statement line
AMOUNT_TOLERANCE = 0.01
CARD_KINDS = ("card", "email")
# Line kinds whose category is fixed (spec 6.3 step 8). EMI principal repays a purchase already counted
# in full when it was made, so it is not spending; interest, fees and tax are the cost of borrowing.
KIND_CATEGORY = {
    "payment": "Card bill payment",
    "emi_principal": "Loan EMI",
    "emi_interest": "Fees & interest",
    "fee": "Fees & interest",
    "interest": "Fees & interest",
    "tax": "Fees & interest",
    "transfer": "Transfer to self",
    "income": "Income",
}
UPI_ID = re.compile(r"([A-Za-z0-9._-]+)@([A-Za-z][A-Za-z0-9.]*)")


def _norm(description) -> str:
    return " ".join(str(description or "").split()).lower()


def line_source_ref(account_id: str, line: dict, n: int) -> str:
    """Stable per line; `n` counts identical earlier lines in the same file so twins stay two rows."""
    amount, direction = _num(line.get("amount")), _direction(line)
    return "stmt:" + stable_id("stl", account_id, line.get("date", ""), f"{amount:.2f}", direction,
                               _norm(line.get("description")), n)


def upi_payee_key(description: str) -> str | None:
    """A full UPI ID in a bank narration -> the masked form alerts give: 'john.doe1234@ybl' -> '1234@ybl'."""
    hit = UPI_ID.search(str(description or ""))
    if not hit:
        return None
    return f"{hit.group(1)[-4:]}@{hit.group(2)}".lower()


def _direction(line: dict) -> str:
    return "credit" if str(line.get("direction", "debit")).lower() == "credit" else "debit"


def _match_alert(line: dict, account_id: str, candidates: list[dict], used: set) -> dict | None:
    amount, when = _num(line.get("amount")), date.fromisoformat(str(line["date"]))
    best = None
    for row in candidates:
        if row["txn_id"] in used or row.get("account_id") != account_id:
            continue
        if str(row.get("direction", "debit")).lower() != _direction(line):
            continue
        try:
            if abs(_num(row.get("amount")) - amount) > AMOUNT_TOLERANCE:
                continue
            days = abs((date.fromisoformat(str(row.get("txn_date"))) - when).days)
        except ValueError:
            continue
        if days > MATCH_DAYS:
            continue
        key = (days, str(row["txn_id"]))
        if best is None or key < best[0]:
            best = (key, row)
    return best[1] if best else None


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

    _import_lines(ext, account_id, existing, rules, now, out, report)
    out["Statement_Files"].append(_file_row(ext, account_id, statement_id, report, "", now))
    return {**out, "report": report}


def _import_lines(ext: dict, account_id: str, existing: list[dict], rules: list[dict],
                  now: str, out: dict, report: dict) -> None:
    existing_ids = {r.get("txn_id") for r in existing}
    # Lines already seen: a matched alert carries the line's ref in statement_ref, so an overlapping
    # statement that shows the same line again neither re-adds it nor re-matches it.
    seen_refs = {str(r.get("statement_ref") or "").strip() for r in existing} - {""}
    candidates = [r for r in existing if r.get("source") == "gmail" and r.get("status") != "ignored"
                  and not str(r.get("statement_ref") or "").strip() and r.get("txn_id")]
    used: set = set()
    seen: dict = {}
    is_bank = str(ext.get("kind")).lower() == "bank"
    for line in ext.get("lines") or []:
        amount = _num(line.get("amount"))
        if amount == 0:
            report["zero_lines"] += 1
            continue
        report["lines"] += 1
        direction, desc = _direction(line), str(line.get("description", "")).strip()
        twin = (line.get("date"), f"{amount:.2f}", direction, _norm(desc))
        n = seen.get(twin, 0)
        seen[twin] = n + 1
        source_ref = line_source_ref(account_id, line, n)
        txn_id = stable_id("txn", source_ref)
        if txn_id in existing_ids or source_ref in seen_refs:  # overlapping statement or re-read file
            continue
        alert = _match_alert(line, account_id, candidates, used)
        if alert is not None:
            used.add(alert["txn_id"])
            out["Transactions"].append({"txn_id": alert["txn_id"], "statement_ref": source_ref, "updated_at": now})
            report["matched"] += 1
            continue
        key = (upi_payee_key(desc) if is_bank else None) or payee_key("", desc)
        row = {"txn_id": txn_id, "txn_date": line.get("date", ""), "amount": amount, "direction": direction,
               "account_id": account_id, "merchant": desc, "category": "", "source": "statement",
               "source_ref": source_ref, "status": "review", "notes": "", "payee_key": key, "rule_id": "",
               "statement_ref": source_ref, "updated_at": now}
        kind = str(line.get("kind", "")).lower()
        rule = None if kind in KIND_CATEGORY else _match_rule(rules, key, [desc])
        if kind in KIND_CATEGORY:
            row.update(category=KIND_CATEGORY[kind], status="auto")
        elif rule:
            row.update(category=rule["category"], rule_id=rule.get("rule_id", ""), status="auto")
        elif str(line.get("suggested_category", "")).strip():
            row["notes"] = f"suggested: {str(line['suggested_category']).strip()}"
        report["auto" if row["status"] == "auto" else "review"] += 1
        report["added"] += 1
        out["Transactions"].append(row)


TAB_KEYS = {"Accounts": "account_id", "Card_Statements": "statement_id",
            "Statement_Files": "file_id", "Transactions": "txn_id"}


def import_statements(extractions: list[dict], accounts: list[dict], existing: list[dict], statements: list[dict],
                      rules: list[dict], files: list[dict], now: str, today: str) -> dict:
    """Import many files in one run, oldest first is best. Each file sees what the earlier ones wrote
    (new accounts, added lines, matched alerts, imported files), so a batch gives the same rows as
    importing the files one at a time. Output: one merged row list per tab (one row per key, later
    fields merged over earlier) plus `reports`, one per file in input order."""
    state = {"Accounts": list(accounts), "Transactions": [dict(r) for r in existing],
             "Card_Statements": list(statements), "Statement_Files": list(files)}
    merged: dict = {tab: {} for tab in TAB_KEYS}
    reports = []
    for ext in extractions:
        out = import_statement(ext, state["Accounts"], state["Transactions"], state["Card_Statements"],
                               rules, state["Statement_Files"], now, today)
        reports.append({"file_id": ext.get("file_id", ""), **out["report"]})
        for tab, key in TAB_KEYS.items():
            for row in out[tab]:
                merged[tab].setdefault(row[key], {}).update(row)
                _upsert(state[tab], key, row)
    return {**{tab: list(rows.values()) for tab, rows in merged.items()}, "reports": reports}


def _upsert(rows: list[dict], key: str, row: dict) -> None:
    for i, old in enumerate(rows):
        if old.get(key) == row[key]:
            rows[i] = {**old, **row}
            return
    rows.append(dict(row))
