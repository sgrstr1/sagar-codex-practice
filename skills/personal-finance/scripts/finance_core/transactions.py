"""Turn alert dicts (extracted by Claude from bank/card emails) into Transactions rows.

Exact, tested rules live here so the weekly run is repeatable:
- declined charges are dropped;
- a repeated alert (same account, amount, direction, payee within 10 minutes) is kept but marked
  `ignored` so it can be undone;
- a wallet/merchant receipt only names a masked UPI payee, it never adds spending;
- payee rules categorise known payees (`auto`); unknown payees wait for the owner (`review`);
- rows already in the Sheet come back unchanged, so re-runs never undo the owner's sorting.
"""
import re
from datetime import date, datetime, timedelta, timezone

from .ids import stable_id
from .payments import _num

IST = timezone(timedelta(hours=5, minutes=30))
DUPLICATE_WINDOW = timedelta(minutes=10)
HINT_WINDOW_DAYS = 1
KIND_CATEGORY = {
    "card_bill": "Card bill payment",
    "transfer": "Transfer to self",
    "investment": "Investments",
    "income": "Income",
}
MASK = re.compile(r"^[*xX]+(?=\d)")


UPI_HANDLE = re.compile(r"@[a-z][a-z0-9.]*")
SHORT_PATTERN = 5  # characters


def payee_key(channel: str, payee_raw: str) -> str:
    """UPI '*******1234@YBL' / 'XXXX1234@ybl' -> '1234@ybl'; merchants lower-cased, spaces collapsed."""
    text = " ".join(str(payee_raw or "").split())
    if channel == "upi" or "@" in text:
        return MASK.sub("", text.replace(" ", "")).replace("*", "").lower()
    return text.lower()


def _sent(alert: dict) -> datetime:
    stamp = str(alert["sent_at"]).replace("Z", "+00:00")
    parsed = datetime.fromisoformat(stamp)
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=IST)


def _masked(payee_raw: str) -> bool:
    return bool(re.search(r"[*]|^[xX]{2,}\d", str(payee_raw or "")))


def _find_account(accounts: list[dict], issuer: str, last4: str) -> str | None:
    same = [a for a in accounts if str(a.get("last4", "")).strip() == str(last4).strip() and last4]
    if len(same) > 1 and issuer:
        word = issuer.split()[0].lower()
        same = [a for a in same if word in str(a.get("issuer", "")).lower()] or same
    return same[0]["account_id"] if same else None


def _match_rule(rules: list[dict], key: str, names: list[str]) -> dict | None:
    active = [r for r in rules if str(r.get("active", "yes")).strip().lower() not in ("no", "n", "false", "0")]
    for rule in active:
        if rule.get("match_type") == "payee" and str(rule.get("pattern", "")).strip().lower() == key:
            return rule
    contains = sorted((r for r in active if r.get("match_type") == "contains"),
                      key=lambda r: len(str(r.get("pattern", ""))), reverse=True)
    # A UPI handle names the payment gateway, not the payee ("…@rxairtel" is Razorpay), so it is not searched.
    haystack = UPI_HANDLE.sub(" ", " | ".join(n.lower() for n in names if n))
    for rule in contains:
        pattern = " ".join(str(rule.get("pattern", "")).split()).lower()
        if pattern and re.search(_contains_regex(pattern), haystack):
            return rule
    return None


def _contains_regex(pattern: str) -> str:
    """Short patterns ('CRED', 'GAS', 'OLA') must start a word, or they hit INDCREDIT, VEGAS, COLA.
    Longer ones match anywhere, because card descriptors glue words together ('AIRTELGurgaon')."""
    if len(pattern) >= SHORT_PATTERN:
        return re.escape(pattern)
    return r"(?<![a-z0-9])" + re.escape(pattern)


def build_transactions(alerts: list[dict], hints: list[dict], accounts: list[dict], rules: list[dict],
                       existing: list[dict], now: str) -> dict:
    existing_by_id = {r.get("txn_id"): r for r in existing if r.get("txn_id")}
    known_accounts = list(accounts)
    new_accounts: list[dict] = []
    unused_hints = list(hints)
    stats = {"alerts": len(alerts), "declined": 0, "duplicates": 0, "new": 0, "unchanged": 0, "auto": 0, "review": 0}
    rows, review, recent = [], [], []  # recent: (sent_at, signature, txn_id) of this run's rows

    for alert in sorted(alerts, key=_sent):
        if str(alert.get("outcome", "success")).lower() == "declined":
            stats["declined"] += 1
            continue
        txn_id = stable_id("txn", alert["source_ref"])
        if txn_id in existing_by_id:
            old = existing_by_id[txn_id]
            rows.append(old)
            stats["unchanged"] += 1
            if old.get("status") != "ignored":  # a stored row can still be the original of a new repeat
                try:
                    old_sig = (old.get("account_id"), _num(old.get("amount")), old.get("direction", "debit"),
                               old.get("payee_key", ""))
                    recent.append((_sent(alert), old_sig, txn_id))
                except ValueError:
                    pass
            continue

        amount = _num(alert.get("amount"))
        if amount <= 0:
            raise ValueError(f"amount must be positive in alert {alert['source_ref']!r}")
        sent = _sent(alert)
        txn_date = sent.astimezone(IST).date().isoformat()
        channel = str(alert.get("channel", "")).lower()
        raw = str(alert.get("payee_raw", "")).strip()
        key = payee_key(channel, raw)
        direction = "credit" if str(alert.get("direction", "debit")).lower() == "credit" else "debit"

        issuer, last4 = str(alert.get("issuer", "")).strip(), str(alert.get("last4", "")).strip()
        account_id = _find_account(known_accounts, issuer, last4)
        if account_id is None:
            account_id = stable_id("acct", issuer, last4)
            acct = {"account_id": account_id, "type": "bank", "name": f"{issuer} •• {last4}".strip(),
                    "issuer": issuer, "last4": last4, "active": "yes", "updated_at": now}
            known_accounts.append(acct)
            new_accounts.append(acct)

        merchant = raw
        if channel == "upi" and _masked(raw):
            for hint in unused_hints:
                gap = abs((date.fromisoformat(str(hint["date"])) - date.fromisoformat(txn_date)).days)
                if _num(hint.get("amount")) == amount and gap <= HINT_WINDOW_DAYS:
                    merchant = str(hint.get("merchant", raw))
                    unused_hints.remove(hint)
                    break

        row = {"txn_id": txn_id, "txn_date": txn_date, "amount": amount, "direction": direction,
               "account_id": account_id, "merchant": merchant, "category": "", "source": "gmail",
               "source_ref": alert["source_ref"], "status": "review", "notes": "", "payee_key": key,
               "rule_id": "", "updated_at": now}

        signature = (account_id, amount, direction, key)
        original = next((tid for (when, sig, tid) in recent
                         if sig == signature and sent - when <= DUPLICATE_WINDOW), None)
        recent.append((sent, signature, txn_id))
        if original:
            row.update(status="ignored", notes=f"duplicate of {original}")
            stats["duplicates"] += 1
            rows.append(row)
            stats["new"] += 1
            continue

        rule = _match_rule(rules, key, [merchant, raw])
        kind = str(alert.get("kind_hint", "")).lower()
        if rule:
            row.update(category=rule["category"], rule_id=rule.get("rule_id", ""), status="auto")
        elif kind in KIND_CATEGORY:
            row.update(category=KIND_CATEGORY[kind], status="auto")
        else:
            suggestion = str(alert.get("suggested_category", "")).strip()
            if suggestion:
                row["notes"] = f"suggested: {suggestion}"
            review.append(row)
        stats["auto" if row["status"] == "auto" else "review"] += 1
        stats["new"] += 1
        rows.append(row)

    return {"rows": rows, "new_accounts": new_accounts, "review": review, "stats": stats}


def sort_payee(existing: list[dict], payee_key_value: str, category: str, rule_id: str, now: str) -> list[dict]:
    """Every `review` row for this payee, set to the owner's category (they answered in chat)."""
    return [dict(r, category=category, status="confirmed", rule_id=rule_id, updated_at=now)
            for r in existing if r.get("payee_key") == payee_key_value and r.get("status") == "review"]
