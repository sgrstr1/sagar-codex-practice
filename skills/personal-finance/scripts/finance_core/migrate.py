"""Bring an existing Sheet up to the current schema without touching its data.

Adds missing tabs (with headers), appends missing columns after the existing ones (writes go by
header name, so order does not matter), and seeds Categories / Payee_Rules when they are empty.
Running it again on a migrated Sheet returns nothing to do.
"""
from .ids import stable_id


def _col_letter(n: int) -> str:
    """1 -> A, 26 -> Z, 27 -> AA."""
    letters = ""
    while n:
        n, rem = divmod(n - 1, 26)
        letters = chr(65 + rem) + letters
    return letters


def _seed_rows(tab: str, header: list[str], seeds: dict, now: str) -> list[list]:
    rows = []
    if tab == "Categories":
        for category, group in seeds.get("Categories", []):
            rows.append({"category": category, "group": group, "monthly_budget": "", "updated_at": now})
    elif tab == "Payee_Rules":
        for match_type, pattern, category in seeds.get("Payee_Rules", []):
            rows.append({"rule_id": stable_id("rule", match_type, pattern), "match_type": match_type,
                         "pattern": pattern, "category": category, "created_by": "seed",
                         "active": "yes", "updated_at": now})
    return [[r.get(col, "") for col in header] for r in rows]


def migrate_requests(schema: dict[str, list[str]], current: dict[str, dict], seeds: dict, now: str) -> dict:
    """`current` = {tab: {"header": [...], "row_count": rows below the header}} for tabs that exist."""
    batch, header_writes, seed_appends = [], [], []
    for tab, cols in schema.items():
        state = current.get(tab)
        if state is None:
            batch.append({"addSheet": {"properties": {"title": tab, "gridProperties": {"frozenRowCount": 1}}}})
            header_writes.append({"range": f"{tab}!A1", "values": [list(cols)]})
            header, rows = list(cols), 0
        else:
            header, rows = list(state.get("header") or []), int(state.get("row_count") or 0)
            if not header:
                header_writes.append({"range": f"{tab}!A1", "values": [list(cols)]})
                header = list(cols)
            else:
                missing = [c for c in cols if c not in header]
                if missing:
                    header_writes.append({"range": f"{tab}!{_col_letter(len(header) + 1)}1", "values": [missing]})
                    header = header + missing
        if rows == 0:
            values = _seed_rows(tab, header, seeds, now)
            if values:
                seed_appends.append({"range": f"{tab}!A1", "values": values})
        elif tab == "Categories" and state is not None and "names" in state:
            # Top up seed categories added in later phases, leaving the owner's own rows alone.
            have = {str(n).strip() for n in state.get("names") or []}
            missing = {"Categories": [c for c in seeds.get("Categories", []) if c[0] not in have]}
            values = _seed_rows(tab, header, missing, now)
            if values:
                seed_appends.append({"range": f"{tab}!A1", "values": values})
    return {"batch_update": batch, "header_writes": header_writes, "seed_appends": seed_appends}
