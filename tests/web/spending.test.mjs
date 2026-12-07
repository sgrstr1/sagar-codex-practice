import { test } from "node:test";
import assert from "node:assert/strict";
import { rowsToObjects } from "../../web/core.js";
import { monthOf, monthSpending, toSortQueue, samePayeeReview, suggestBudget, categoryIcon } from "../../web/spending.js";
import { TXNS, CATS } from "./fixtures.mjs";

const rows = (v) => rowsToObjects(v).rows;
const txns = rows(TXNS);
const cats = rows(CATS);

test("monthOf", () => {
  assert.equal(monthOf("2026-12-07"), "2026-12");
});

test("monthSpending totals, groups, budgets and not-spending", () => {
  const m = monthSpending(txns, cats, "2026-12");
  // Groceries 1200 + Food 5600 + Shopping (500-800) + review 700+400+250; ignored and card bill excluded
  assert.equal(m.month, "2026-12");
  assert.equal(m.total, 1200 + 5600 - 300 + 1350);
  assert.equal(m.unsorted, 1350);
  assert.deepEqual(m.groups, { needs: 1200, wants: 5300 });
  assert.equal(m.budget, 13000);
  const food = m.byCategory.find((c) => c.category === "Food delivery & dining");
  assert.equal(food.spent, 5600);
  assert.equal(food.over, true);
  assert.equal(m.byCategory[0].category, "Food delivery & dining"); // sorted by spent desc
  assert.equal(m.byCategory.find((c) => c.category === "Groceries").over, false);
  assert.equal(m.byCategory.find((c) => c.category === "Rent"), undefined); // no spend, no budget
  assert.deepEqual(m.notSpending, [{ category: "Card bill payment", net: 20000 }]);
});

test("refund bigger than spend", () => {
  const m = monthSpending(txns, cats, "2026-12");
  const shop = m.byCategory.find((c) => c.category === "Shopping");
  assert.equal(shop.spent, -300);
  assert.equal(shop.budget, null);
  assert.equal(shop.over, false);
});

test("budget is null when none set", () => {
  const m = monthSpending(txns, cats.map((c) => ({ ...c, monthly_budget: "" })), "2026-12");
  assert.equal(m.budget, null);
});

test("toSortQueue oldest first, review only", () => {
  assert.deepEqual(toSortQueue(txns).map((r) => r.txn_id), ["t7", "t11", "t5"]);
});

test("samePayeeReview excludes the id and non-review rows", () => {
  const extra = [...txns, { ...txns[0], txn_id: "tx", payee_key: "1234@ybl", status: "confirmed" }];
  assert.deepEqual(samePayeeReview(extra, "1234@ybl", "t5").map((r) => r.txn_id), ["t7"]);
});

test("suggestBudget averages up to 3 full months, rounded up to 500", () => {
  const mk = (date, amount, category = "Groceries", direction = "debit", status = "auto") =>
    ({ txn_date: date, amount: String(amount), category, direction, status });
  const list = [mk("2026-09-10", 9000), mk("2026-10-10", 10200), mk("2026-11-10", 9600),
    mk("2026-12-02", 50000), mk("2026-08-10", 99999), mk("2026-11-11", 700, "Groceries", "debit", "ignored")];
  assert.equal(suggestBudget(list, "Groceries", "2026-12-07"), 10000);
  assert.equal(suggestBudget([mk("2026-12-02", 500)], "Groceries", "2026-12-07"), null);
});

test("categoryIcon", () => {
  assert.equal(categoryIcon("Food delivery & dining"), "bowl");
  assert.equal(categoryIcon("Groceries"), "cart");
  assert.equal(categoryIcon("Fuel & transport"), "car");
  assert.equal(categoryIcon("Personal care"), "heart");
  assert.equal(categoryIcon("Something"), "dots");
});
