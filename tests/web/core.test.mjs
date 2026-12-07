import { test } from "node:test";
import assert from "node:assert/strict";
import {
  num, formatINR, rowsToObjects, todayLocal, daysBetween, nextMonthlyDate,
  latestSnapshot, netWorthSeries, cardView, upcomingDues,
} from "../../web/core.js";
import { NW, LI, ACCOUNTS, STATEMENTS, BILLS } from "./fixtures.mjs";

const rows = (v) => rowsToObjects(v).rows;

test("num", () => {
  assert.equal(num("₹5,000.00"), 5000);
  assert.equal(num("36205"), 36205);
  assert.equal(num(""), 0);
  assert.equal(num(null), 0);
  assert.equal(num(1200), 1200);
  assert.ok(Number.isNaN(num("see app")));
});

test("formatINR", () => {
  assert.equal(formatINR(123456), "₹1,23,456");
  assert.equal(formatINR(3671.63), "₹3,671.63");
  assert.equal(formatINR(NaN), "?");
  assert.equal(formatINR(-500), "-₹500");
});

test("rowsToObjects pads short rows and sets _row", () => {
  const { header, rows: r } = rowsToObjects(NW);
  assert.equal(header[0], "snapshot_id");
  assert.equal(r[0]._row, 2);
  assert.equal(r[4]._row, 6);
  assert.equal(r[4].updated_at, "");
  assert.deepEqual(rowsToObjects([]), { header: [], rows: [] });
});

test("todayLocal and daysBetween", () => {
  assert.equal(todayLocal(new Date(2026, 11, 7, 23, 30)), "2026-12-07");
  assert.equal(daysBetween("2026-12-07", "2026-12-08"), 1);
  assert.equal(daysBetween("2026-12-07", "2026-12-05"), -2);
  assert.equal(daysBetween("2026-03-01", "2026-04-01"), 31);
});

test("nextMonthlyDate clamps", () => {
  assert.equal(nextMonthlyDate(31, "2027-02-10"), "2027-02-28");
  assert.equal(nextMonthlyDate(31, "2026-11-01"), "2026-11-30");
  assert.equal(nextMonthlyDate(5, "2026-12-07"), "2027-01-05");
  assert.equal(nextMonthlyDate(7, "2026-12-07"), "2026-12-07");
});

test("latestSnapshot picks max date and totals", () => {
  const s = latestSnapshot(rows(NW));
  assert.equal(s.date, "2026-12-07");
  assert.equal(s.total, 378000);
  assert.equal(s.invested, 170000);
  assert.equal(s.unreadable, 0);
  assert.deepEqual(s.byClass.map((c) => c.asset_class), ["EPF", "MF", "IND_STOCK"]);
  assert.equal(latestSnapshot([]), null);
});

test("latestSnapshot unreadable", () => {
  const bad = NW.map((r) => [...r]);
  bad[3][4] = "n/a";
  const s = latestSnapshot(rows(bad));
  assert.equal(s.unreadable, 1);
  assert.equal(s.total, 248000);
});

test("netWorthSeries", () => {
  const s = netWorthSeries(rows(NW), rows(LI));
  assert.deepEqual(s, [
    { date: "2026-11-07", assets: 155000, liabilities: 130000, net: 25000 },
    { date: "2026-12-07", assets: 378000, liabilities: 136597, net: 241403 },
  ]);
});

test("cardView", () => {
  const v = cardView(rows(ACCOUNTS), rows(STATEMENTS), rows(LI), "2026-12-07");
  assert.deepEqual(v.map((c) => c.account_id), ["card_a", "card_b", "card_c"]);
  const [a, b, c] = v;
  assert.equal(a.outstanding, 36205);
  assert.equal(a.limit, 100000);
  assert.equal(a.utilization, 0.36205);
  assert.equal(a.statement.statement_id, "cs_a");
  assert.equal(a.statement._row, 2);
  assert.equal(a.statement.amount_left, 36205);
  assert.equal(a.statement.days_left, -2);
  assert.equal(a.statement.overdue, true);
  assert.equal(b.limit, null);
  assert.equal(b.utilization, null);
  assert.equal(b.outstanding, 5392);
  assert.equal(c.outstanding, 0);
  assert.equal(c.statement, null); // paid statement ignored
});

test("upcomingDues", () => {
  const d = upcomingDues(rows(STATEMENTS), rows(BILLS), rows(ACCOUNTS), "2027-02-15");
  assert.equal(d.length, 2);
  assert.equal(d[0].kind, "card");
  assert.equal(d[0].id, "cs_a");
  assert.equal(d[0].name, "HDFC •• 3160");
  assert.equal(d[0].amount, 36205);
  assert.equal(d[0].overdue, true);
  assert.equal(d[1].kind, "bill");
  assert.equal(d[1].id, "bill_rent");
  assert.equal(d[1].due_date, "2027-02-28");
  assert.equal(d[1].days_left, 13);
  assert.equal(d[1].amount, 20000);
  assert.equal(d[1].overdue, false);
});

test("upcomingDues horizon excludes far bills", () => {
  const d = upcomingDues(rows(STATEMENTS), rows(BILLS), rows(ACCOUNTS), "2027-02-01");
  assert.deepEqual(d.map((x) => x.id), ["cs_a"]);
});
