"""Shared fixtures. All data here is synthetic; never put real account data in tests."""
import json
from pathlib import Path

import pytest

FIXTURES = Path(__file__).parent / "fixtures"
NOW = "2027-01-31T10:00:00+05:30"


@pytest.fixture
def snapshot_payload() -> dict:
    return json.loads((FIXTURES / "networth_snapshot_synthetic.json").read_text(encoding="utf-8"))
