"""Decide which rows to update in place and which to append, so every run is idempotent.

Input is the raw `get_values` result for a tab (row 0 is the header). Output is ready to send to
Google Sheets `update_values` (one call per update) and `append_values` (one call).
Rows are laid out in the Sheet's own header order, so owner-reordered or extra columns are safe.
In updates, every cell that must keep its stored content is emitted as None (JSON null):
Sheets `update_values` skips null cells, so owner formulas are never replaced by their values.
"""

# Columns the owner (or a later workflow step) owns; a routine re-run must not overwrite them.
DEFAULT_PRESERVE: dict[str, tuple[str, ...]] = {
    "Accounts": ("credit_limit", "statement_day", "due_day", "annual_fee", "fee_waiver_spend",
                 "reward_type", "active"),
    "Card_Statements": ("statement_amount", "min_due", "due_date", "status", "paid_amount",
                        "paid_date", "payment_refs", "calendar_event_id", "todoist_task_id"),
    # Owner edits (sorting, notes, renamed payee) survive weekly re-runs.
    "Transactions": ("category", "status", "notes", "rule_id", "merchant"),
}


def _cell(value) -> str:
    return "" if value is None else str(value)


def plan_writes(tab: str, existing_values: list[list], new_rows: list[dict], key: str,
                preserve: tuple[str, ...] | None = None) -> dict:
    """Plan updates and appends for `new_rows`, matched on column `key`.

    - Existing row with the same key: updated in place. Sheet columns absent from the new row, and
      columns in `preserve` whose stored value is non-empty, are left untouched (None).
    - `preserve=None` uses DEFAULT_PRESERVE for the tab; pass () to preserve nothing.
    - No match: appended. Sheet columns absent from the new row are written as "".
    - If two new rows share a key, the last one wins.
    """
    if preserve is None:
        preserve = DEFAULT_PRESERVE.get(tab, ())
    if not existing_values or not existing_values[0]:
        return {"error": "missing header"}
    header = [_cell(h) for h in existing_values[0]]
    if key not in header:
        return {"error": f"key column {key!r} not in {tab} header"}
    key_idx = header.index(key)

    # Sheet row number (1-based, header is row 1) for each stored key.
    stored: dict[str, tuple[int, list]] = {}
    for offset, raw in enumerate(existing_values[1:], start=2):
        padded = list(raw) + [""] * (len(header) - len(raw))
        k = _cell(padded[key_idx])
        if k:
            stored[k] = (offset, padded)

    deduped: dict[str, dict] = {}
    for row in new_rows:
        deduped[_cell(row.get(key))] = row

    updates, appends = [], []
    for k, row in deduped.items():
        if k in stored:
            row_number, old = stored[k]
            values = []
            for i, col in enumerate(header):
                keep_old = col not in row or (col in preserve and _cell(old[i]) != "")
                values.append(None if keep_old else row[col])
            updates.append({"range": f"{tab}!A{row_number}", "values": [values]})
        else:
            appends.append([row.get(col, "") for col in header])

    updates.sort(key=lambda u: int(u["range"].rsplit("A", 1)[1]))
    return {
        "updates": updates,
        "append": {"range": f"{tab}!A1", "values": appends},
        "stats": {"updated": len(updates), "appended": len(appends)},
    }
