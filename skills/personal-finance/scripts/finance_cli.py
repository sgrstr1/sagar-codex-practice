#!/usr/bin/env python3
"""Command-line entry for the personal-finance skill. JSON in on stdin, JSON out on stdout.

Commands:
  setup-requests                         Sheets batchUpdate requests + header rows for a new Sheet
  snapshot --date D --now ISO            INDmoney networth_snapshot JSON -> rows per tab
  plan-writes --tab T --key K [--preserve a,b]
                                         {"existing": [[...]], "rows": [{...}]} -> updates/appends
  match-payments --today D              {"statements", "accounts", "payments"} -> {"proposals": [...]}
  migrate-requests --now ISO             {"current": {tab: {"header", "row_count"}}} -> tabs/columns/seeds to add
  build-transactions --now ISO           {"alerts", "hints", "accounts", "rules", "existing"} -> rows/new_accounts/review/stats
  sort-payee --now ISO                   {"existing", "payee_key", "category", "rule_id"} -> {"rows": [...]}
  import-statement --now ISO --today D   {"extraction", "accounts", "existing", "statements", "rules", "files"} -> rows per tab + report
  import-statements --now ISO --today D  same, with "extractions": [...] -> merged rows per tab + reports
On bad input: prints {"error": "..."} and exits with code 2.
"""
import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from finance_core.indmoney import (  # noqa: E402
    account_rows_from_cards, card_statement_rows, liability_rows, networth_rows)
from finance_core.migrate import migrate_requests  # noqa: E402
from finance_core.payments import match_payments  # noqa: E402
from finance_core.schema import load_schema, setup_requests  # noqa: E402
from finance_core.statements import import_statement, import_statements  # noqa: E402
from finance_core.transactions import build_transactions, sort_payee  # noqa: E402
from finance_core.writes import plan_writes  # noqa: E402


def _read_stdin() -> dict:
    return json.loads(sys.stdin.read())


def cmd_setup_requests(_args) -> dict:
    return setup_requests(load_schema())


def cmd_snapshot(args) -> dict:
    payload = _read_stdin()
    return {
        "NetWorth_Snapshots": networth_rows(payload, args.date, args.now),
        "Liability_Snapshots": liability_rows(payload, args.date, args.now),
        "Card_Statements": card_statement_rows(payload, args.now),
        "Accounts": account_rows_from_cards(payload, args.now),
    }


def cmd_plan_writes(args) -> dict:
    data = _read_stdin()
    preserve = None if args.preserve is None else tuple(p for p in args.preserve.split(",") if p)
    return plan_writes(args.tab, data["existing"], data["rows"], args.key, preserve)


def cmd_match_payments(args) -> dict:
    data = _read_stdin()
    return {"proposals": match_payments(data["statements"], data["accounts"], data["payments"], args.today)}


def cmd_migrate_requests(args) -> dict:
    data = _read_stdin()
    seeds = json.loads((Path(__file__).resolve().parents[1] / "schema" / "seeds.json").read_text(encoding="utf-8"))
    return migrate_requests(load_schema(), data["current"], seeds, args.now)


def cmd_build_transactions(args) -> dict:
    data = _read_stdin()
    return build_transactions(data["alerts"], data.get("hints", []), data.get("accounts", []),
                              data.get("rules", []), data.get("existing", []), args.now)


def cmd_sort_payee(args) -> dict:
    data = _read_stdin()
    return {"rows": sort_payee(data["existing"], data["payee_key"], data["category"], data.get("rule_id", ""), args.now)}


def cmd_import_statement(args) -> dict:
    data = _read_stdin()
    return import_statement(data["extraction"], data.get("accounts", []), data.get("existing", []),
                            data.get("statements", []), data.get("rules", []), data.get("files", []),
                            args.now, args.today)


def cmd_import_statements(args) -> dict:
    data = _read_stdin()
    return import_statements(data["extractions"], data.get("accounts", []), data.get("existing", []),
                             data.get("statements", []), data.get("rules", []), data.get("files", []),
                             args.now, args.today)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("setup-requests").set_defaults(func=cmd_setup_requests)
    snap = sub.add_parser("snapshot")
    snap.add_argument("--date", required=True)
    snap.add_argument("--now", required=True)
    snap.set_defaults(func=cmd_snapshot)
    plan = sub.add_parser("plan-writes")
    plan.add_argument("--tab", required=True)
    plan.add_argument("--key", required=True)
    plan.add_argument("--preserve", default=None,
                      help="comma list; omit for the tab's default; pass '' to preserve nothing")
    plan.set_defaults(func=cmd_plan_writes)
    match = sub.add_parser("match-payments")
    match.add_argument("--today", required=True)
    match.set_defaults(func=cmd_match_payments)
    mig = sub.add_parser("migrate-requests")
    mig.add_argument("--now", required=True)
    mig.set_defaults(func=cmd_migrate_requests)
    imp = sub.add_parser("import-statement")
    imp.add_argument("--now", required=True)
    imp.add_argument("--today", required=True)
    imp.set_defaults(func=cmd_import_statement)
    imps = sub.add_parser("import-statements")
    imps.add_argument("--now", required=True)
    imps.add_argument("--today", required=True)
    imps.set_defaults(func=cmd_import_statements)
    for name, func in (("build-transactions", cmd_build_transactions), ("sort-payee", cmd_sort_payee)):
        cmd = sub.add_parser(name)
        cmd.add_argument("--now", required=True)
        cmd.set_defaults(func=func)
    return parser


def main() -> int:
    args = build_parser().parse_args()
    try:
        result = args.func(args)
    except (ValueError, KeyError, TypeError) as exc:  # json.JSONDecodeError is a ValueError
        print(json.dumps({"error": f"{type(exc).__name__}: {exc}"}))
        return 2
    print(json.dumps(result, ensure_ascii=False))
    return 2 if isinstance(result, dict) and "error" in result else 0


if __name__ == "__main__":
    sys.exit(main())
