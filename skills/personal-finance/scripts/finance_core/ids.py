"""Stable, deterministic ids so re-running a workflow produces the same keys."""
import hashlib


def stable_id(prefix: str, *parts: str) -> str:
    """Return '<prefix>_<12 hex chars>' from sha1 of the normalized parts.

    Parts are stripped and lower-cased so ' HDFC ' and 'hdfc' give the same id.
    """
    normalized = "|".join(str(p).strip().lower() for p in parts)
    digest = hashlib.sha1(normalized.encode("utf-8")).hexdigest()[:12]
    return f"{prefix}_{digest}"
