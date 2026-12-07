// Pure spending logic for the Spending tab and the Overview line. No DOM, no connectors:
// rows are objects from rowsToObjects (every cell a string).
import { num } from "./core.js";

const SPENDING_GROUPS = ["needs", "wants"];

export function monthOf(date) {
  return String(date || "").slice(0, 7);
}

// Signed spend of one row: debits add, credits (refunds) subtract.
function signed(txn) {
  const amount = Number.isFinite(num(txn.amount)) ? num(txn.amount) : 0;
  return String(txn.direction).toLowerCase() === "credit" ? -amount : amount;
}

// Blank or unreadable budget cell → null (no budget); "0" is a real zero budget.
function budgetValue(cell) {
  if (cell === null || cell === undefined || String(cell).trim() === "") return null;
  const n = num(cell);
  return Number.isFinite(n) ? n : null;
}

function counted(txn) {
  return txn.status !== "ignored";
}

export function monthSpending(txns, cats, month) {
  const groupOf = new Map(cats.map((c) => [c.category, c.group]));
  const budgetOf = new Map(cats.map((c) => [c.category, budgetValue(c.monthly_budget)]));
  const spent = new Map();
  const notSpending = new Map();
  let unsorted = 0;

  for (const txn of txns) {
    if (!counted(txn) || monthOf(txn.txn_date) !== month) continue;
    if (txn.status === "review" || !txn.category) {
      unsorted += signed(txn);
      continue;
    }
    const group = groupOf.get(txn.category);
    if (group === "not_spending") {
      notSpending.set(txn.category, (notSpending.get(txn.category) || 0) + signed(txn));
    } else {
      spent.set(txn.category, (spent.get(txn.category) || 0) + signed(txn));
    }
  }

  const groups = { needs: 0, wants: 0 };
  const byCategory = [];
  const names = new Set([...spent.keys(), ...cats.filter((c) => SPENDING_GROUPS.includes(c.group)).map((c) => c.category)]);
  for (const category of names) {
    // A category missing from Categories counts as a want, so its money is never lost from the total.
    const group = SPENDING_GROUPS.includes(groupOf.get(category)) ? groupOf.get(category) : "wants";
    const value = spent.get(category) || 0;
    const budget = budgetOf.get(category) ?? null;
    groups[group] += value;
    if (value === 0 && budget === null) continue;
    byCategory.push({ category, group, spent: value, budget, over: budget !== null && value > budget });
  }
  byCategory.sort((a, b) => b.spent - a.spent || a.category.localeCompare(b.category));

  const budgets = cats.filter((c) => SPENDING_GROUPS.includes(c.group)).map((c) => budgetValue(c.monthly_budget)).filter((b) => b !== null);
  return {
    month,
    total: groups.needs + groups.wants + unsorted,
    budget: budgets.length ? budgets.reduce((a, b) => a + b, 0) : null,
    unsorted,
    groups,
    byCategory,
    notSpending: [...notSpending].map(([category, net]) => ({ category, net })),
  };
}

export function toSortQueue(txns) {
  return txns.filter((t) => t.status === "review")
    .sort((a, b) => String(a.txn_date).localeCompare(String(b.txn_date)) || String(a.txn_id).localeCompare(String(b.txn_id)));
}

export function samePayeeReview(txns, payeeKey, exceptTxnId) {
  return txns.filter((t) => t.status === "review" && t.payee_key === payeeKey && t.txn_id !== exceptTxnId);
}

function previousMonths(today, count) {
  let [y, m] = monthOf(today).split("-").map(Number);
  const out = [];
  for (let i = 0; i < count; i++) {
    m -= 1;
    if (m === 0) { m = 12; y -= 1; }
    out.push(`${y}-${String(m).padStart(2, "0")}`);
  }
  return out;
}

// Average monthly spend over the last up-to-3 full months that have data, rounded up to ₹500.
export function suggestBudget(txns, category, today) {
  const months = previousMonths(today, 3);
  const totals = new Map();
  for (const txn of txns) {
    const month = monthOf(txn.txn_date);
    if (txn.category !== category || !counted(txn) || !months.includes(month)) continue;
    totals.set(month, (totals.get(month) || 0) + signed(txn));
  }
  if (!totals.size) return null;
  const average = [...totals.values()].reduce((a, b) => a + b, 0) / totals.size;
  return average <= 0 ? null : Math.ceil(average / 500) * 500;
}

const ICONS = [
  [/grocer/i, "cart"], [/food|dining|restaurant/i, "bowl"], [/rent|home|household/i, "home"],
  [/fuel|transport|cab|travel to/i, "car"], [/shop/i, "bag"], [/utilit|electric|bill/i, "bolt"],
  [/health|medic|personal care/i, "heart"], [/insur/i, "shield"], [/travel|trip/i, "plane"],
  [/gift/i, "gift"], [/educat|book|course/i, "book"],
];

export function categoryIcon(category) {
  const hit = ICONS.find(([re]) => re.test(String(category || "")));
  return hit ? hit[1] : "dots";
}
