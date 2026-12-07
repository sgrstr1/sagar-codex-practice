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

// ---- Task 2: write planning ----
import {
  planRowUpdate, newRow, markPaidChanges, ACCOUNT_EDITABLE, billEventInput, billTaskInput, makeId,
} from "../../web/core.js";

const CS_HEADER = STATEMENTS[0];
const NOW = "2026-12-07T10:00:00+05:30";

test("planRowUpdate: no conflict, untouched cells are null", () => {
  const stored = rows(STATEMENTS)[0];
  const r = planRowUpdate(CS_HEADER, stored, { status: "paid", paid_amount: 36205 }, "t", NOW);
  assert.equal(r.conflict, false);
  assert.equal(r.values.length, CS_HEADER.length);
  assert.equal(r.values[CS_HEADER.indexOf("status")], "paid");
  assert.equal(r.values[CS_HEADER.indexOf("paid_amount")], 36205);
  assert.equal(r.values[CS_HEADER.indexOf("updated_at")], NOW);
  assert.equal(r.values[CS_HEADER.indexOf("statement_amount")], null);
  assert.equal(r.values[0], null);
});

test("planRowUpdate: conflict when Sheet row changed since load", () => {
  const stored = { ...rows(STATEMENTS)[0], updated_at: "edited-in-sheet" };
  assert.equal(planRowUpdate(CS_HEADER, stored, { status: "paid" }, "t", NOW).conflict, true);
});

test("newRow pads and stamps updated_at", () => {
  const v = newRow(BILLS[0], { bill_id: "bill_x", name: "Wifi", amount: 999 }, NOW);
  assert.deepEqual(v, ["bill_x", "Wifi", 999, "", "", "", "", "", "", NOW]);
});

test("markPaidChanges: partial then paid, refs use the skill's fingerprint", () => {
  const s = { statement_amount: "₹5,000", paid_amount: "", paid_date: "", payment_refs: "" };
  const c1 = markPaidChanges(s, 2000, "2026-12-07");
  assert.equal(c1.status, "partial");
  assert.equal(c1.paid_amount, 2000);
  assert.equal(c1.payment_refs, "2026-12-07:2000.00");
  const c2 = markPaidChanges({ ...s, ...c1 }, 3000, "2026-12-08");
  assert.equal(c2.status, "paid");
  assert.equal(c2.paid_amount, 5000);
  assert.equal(c2.paid_date, "2026-12-08");
  assert.equal(c2.payment_refs, "2026-12-07:2000.00,2026-12-08:3000.00");
});

test("markPaidChanges: within ₹1 counts as paid; earlier date keeps later paid_date", () => {
  const c = markPaidChanges({ statement_amount: "1000.40", paid_amount: "0", paid_date: "2026-12-09", payment_refs: "" }, 999.5, "2026-12-01");
  assert.equal(c.status, "paid");
  assert.equal(c.paid_date, "2026-12-09");
});

test("ACCOUNT_EDITABLE", () => {
  assert.deepEqual(ACCOUNT_EDITABLE, ["credit_limit", "statement_day", "due_day", "annual_fee", "fee_waiver_spend", "reward_type", "active"]);
});

test("billEventInput day 31 uses month end", () => {
  const e = billEventInput({ name: "Rent", amount: "20000", due_day: "31" }, "2027-02-10");
  assert.equal(e.summary, "Pay Rent ₹20,000");
  assert.equal(e.allDay, true);
  assert.equal(e.startTime, "2027-02-28T00:00:00");
  assert.equal(e.endTime, "2027-03-01T00:00:00");
  assert.deepEqual(e.recurrenceData, ["RRULE:FREQ=MONTHLY;BYMONTHDAY=-1"]);
  assert.deepEqual(e.overrideReminders, [{ method: "popup", minutes: 4320 }, { method: "popup", minutes: 1440 }]);
  const e5 = billEventInput({ name: "Gym", amount: "1500", due_day: "5" }, "2026-12-07");
  assert.equal(e5.startTime, "2027-01-05T00:00:00");
  assert.deepEqual(e5.recurrenceData, ["RRULE:FREQ=MONTHLY;BYMONTHDAY=5"]);
});

test("billTaskInput ordinals", () => {
  const t = billTaskInput({ name: "Gym", amount: "1500", due_day: "5" });
  assert.deepEqual(t, { content: "Pay Gym ₹1,500", dueString: "every 5th", priority: "p2" });
  assert.equal(billTaskInput({ name: "A", amount: 1, due_day: 22 }).dueString, "every 22nd");
  assert.equal(billTaskInput({ name: "A", amount: 1, due_day: 1 }).dueString, "every 1st");
  assert.equal(billTaskInput({ name: "A", amount: 1, due_day: 13 }).dueString, "every 13th");
  assert.equal(billTaskInput({ name: "A", amount: 1, due_day: 30 }).dueString, "every last day");
});

test("makeId", () => {
  assert.equal(makeId("bill", new Uint8Array([0, 1, 2, 3, 4, 5])), "bill_000102030405");
});

// ---- Task 3 addition: manual assets are carried forward, not a snapshot of their own ----
import { manualAssets } from "../../web/core.js";

test("manualAssets: latest value per asset, kept out of INDmoney snapshot views", () => {
  const nw = [...NW,
    ["m1", "2026-11-01", "Gold at home", "", "80000", "manual", "t"],
    ["m2", "2026-12-08", "Gold at home", "", "90000", "manual", "t"],
    ["m3", "2026-12-08", "Cash", "", "₹5,000", "manual", "t"]];
  const m = manualAssets(rows(nw));
  assert.equal(m.total, 95000);
  assert.deepEqual(m.items.map((i) => [i.asset_class, i.current_value, i.date]),
    [["Gold at home", 90000, "2026-12-08"], ["Cash", 5000, "2026-12-08"]]);
  const auto = rows(nw).filter((r) => r.source !== "manual");
  assert.equal(latestSnapshot(auto).date, "2026-12-07");
});

test("cardView exposes last statement of any status", () => {
  const v = cardView([{ account_id: "c1", type: "card", active: "yes" }],
    [{ card_id: "c1", statement_id: "s1", statement_amount: "500", due_date: "2026-10-08", status: "history" },
     { card_id: "c1", statement_id: "s2", statement_amount: "700", due_date: "2026-11-08", status: "history" }], [], "2026-12-07");
  assert.equal(v[0].statement, null);
  assert.deepEqual(v[0].last, { statement_id: "s2", amount: 700, due_date: "2026-11-08", status: "history" });
  assert.equal(cardView([{ account_id: "c2", type: "card", active: "yes" }], [], [], "2026-12-07")[0].last, null);
});
