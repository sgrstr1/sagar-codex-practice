"""End-to-end tests of finance_cli.py as Claude will run it (JSON in, JSON out)."""
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CLI = ROOT / "skills" / "personal-finance" / "scripts" / "finance_cli.py"
FIXTURE = ROOT / "tests" / "fixtures" / "networth_snapshot_synthetic.json"


def run(*args, stdin=""):
    proc = subprocess.run([sys.executable, str(CLI), *args], input=stdin,
                          capture_output=True, text=True, check=False)
    return proc.returncode, json.loads(proc.stdout)


def test_snapshot_cli_end_to_end():
    code, out = run("snapshot", "--date", "2027-01-31", "--now", "2027-01-31T10:00:00+05:30",
                    stdin=FIXTURE.read_text(encoding="utf-8"))
    assert code == 0
    assert len(out["NetWorth_Snapshots"]) == 3
    assert len(out["Liability_Snapshots"]) == 4
    assert len(out["Card_Statements"]) == 2
    assert len(out["Accounts"]) == 3


def test_setup_requests_cli():
    code, out = run("setup-requests")
    assert code == 0
    assert len(out["headers"]) == 11


def test_plan_writes_cli():
    stdin = json.dumps({"existing": [["k_id", "updated_at"]], "rows": [{"k_id": "a", "updated_at": "t"}]})
    code, out = run("plan-writes", "--tab", "T", "--key", "k_id", stdin=stdin)
    assert code == 0
    assert out["stats"] == {"updated": 0, "appended": 1}


def test_bad_json_reports_error():
    code, out = run("snapshot", "--date", "2027-01-31", "--now", "x", stdin="not json")
    assert code == 2
    assert "error" in out


def test_match_payments_cli():
    snap = json.loads(FIXTURE.read_text(encoding="utf-8"))
    _, rows = run("snapshot", "--date", "2027-01-31", "--now", "t", stdin=json.dumps(snap))
    stdin = json.dumps({
        "statements": rows["Card_Statements"],
        "accounts": rows["Accounts"],
        "payments": [{"source_ref": "m1", "last4": "1111", "issuer": "Alpha",
                      "amount": 5000, "paid_date": "2027-01-03"}],
    })
    code, out = run("match-payments", "--today", "2027-01-04", stdin=stdin)
    assert code == 0
    assert len(out["proposals"]) == 1
