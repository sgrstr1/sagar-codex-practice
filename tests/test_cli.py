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
    assert len(out["headers"]) == 13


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


def test_build_transactions_cli():
    stdin = (ROOT / "tests" / "fixtures" / "alerts_synthetic.json").read_text(encoding="utf-8")
    code, out = run("build-transactions", "--now", "2026-12-07T10:00:00+05:30", stdin=stdin)
    assert code == 0
    s = out["stats"]
    assert (s["alerts"], s["declined"], s["duplicates"], s["new"], s["auto"], s["review"]) == (5, 1, 1, 4, 2, 1)
    assert [r["merchant"] for r in out["review"]] == ["Blinkit"]
    assert len(out["new_accounts"]) == 1


def test_sort_payee_cli():
    rows = [{"txn_id": "a", "payee_key": "k", "status": "review"}, {"txn_id": "b", "payee_key": "k", "status": "auto"}]
    stdin = json.dumps({"existing": rows, "payee_key": "k", "category": "Groceries", "rule_id": "rule_x"})
    code, out = run("sort-payee", "--now", "2026-12-07T10:00:00+05:30", stdin=stdin)
    assert code == 0
    assert [(r["txn_id"], r["status"], r["category"]) for r in out["rows"]] == [("a", "confirmed", "Groceries")]


def test_build_transactions_bad_amount_cli():
    stdin = json.dumps({"alerts": [{"source_ref": "x", "sent_at": "2026-12-01T09:00:00+05:30", "amount": "see app"}]})
    code, out = run("build-transactions", "--now", "2026-12-07T10:00:00+05:30", stdin=stdin)
    assert code == 2 and "error" in out


def test_import_statement_cli():
    stdin = (ROOT / "tests" / "fixtures" / "statement_synthetic.json").read_text(encoding="utf-8")
    code, out = run("import-statement", "--now", "2026-12-07T10:00:00+05:30", "--today", "2026-12-07", stdin=stdin)
    assert code == 0
    r = out["report"]
    assert (r["status"], r["lines"], r["matched"], r["added"]) == ("imported", 4, 1, 3)
    assert out["Card_Statements"][0]["status"] == "due"


def test_import_statement_bad_amount_cli():
    stdin = json.dumps({"extraction": {"file_id": "x", "kind": "card", "issuer": "HDFC", "last4": "1234",
                                       "statement_date": "2026-11-18", "total_due": "see app", "lines": []}})
    code, out = run("import-statement", "--now", "2026-12-07T10:00:00+05:30", "--today", "2026-12-07", stdin=stdin)
    assert code == 2 and "error" in out


def test_import_statements_cli():
    single = json.loads((ROOT / "tests" / "fixtures" / "statement_synthetic.json").read_text(encoding="utf-8"))
    batch = {k: v for k, v in single.items() if k != "extraction"}
    batch["extractions"] = [single["extraction"]]
    code, out = run("import-statements", "--now", "2026-12-07T10:00:00+05:30", "--today", "2026-12-07",
                    stdin=json.dumps(batch))
    assert code == 0
    assert out["reports"][0]["status"] == "imported" and out["reports"][0]["added"] == 3
