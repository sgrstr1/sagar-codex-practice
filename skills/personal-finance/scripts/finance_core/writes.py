"""Decide which rows to update in place and which to append, so every run is idempotent.

Input is the raw `get_values` result for a tab (row 0 is the header). Output is ready to send to
Google Sheets `update_values` (one call per update) and `append_values` (one call).
Rows are laid out in the Sheet's own header order, so owner-reordered or extra columns are safe.
"""


def _cell(value) -> str:
    return "" if value is None else str(value)


def plan_writes(tab: str, existing_values: list[list], new_rows: list[dict], key: str,
                preserve: tuple[str, ...] = ()) -> dict:
    """Plan updates and appends for `new_rows`, matched on column `key`.

    - Existing row with the same key: updated in place. Sheet columns absent from the new row keep
      their stored value; columns in `preserve` keep the stored value when it is non-empty.
    - No match: appended. Sheet columns absent from the new row are written as "".
    - If two new rows share a key, the last one wins.
    """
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
                values.append(old[i] if keep_old else row[col])
            updates.append({"range": f"{tab}!A{row_number}", "values": [values]})
        else:
            appends.append([row.get(col, "") for col in header])

    updates.sort(key=lambda u: int(u["range"].rsplit("A", 1)[1]))
    return {
        "updates": updates,
        "append": {"range": f"{tab}!A1", "values": appends},
        "stats": {"updated": len(updates), "appended": len(appends)},
    }
