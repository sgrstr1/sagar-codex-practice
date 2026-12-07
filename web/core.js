// Pure functions for the Personal Finance page: parsing Sheet values and building views.
// No DOM, no network: everything here is tested with `node --test tests/web/`.

/** Parse a Sheet cell as a number. "" / null → 0; "₹5,000.00" → 5000; no digits → NaN. */
export function num(v) {
  if (v === null || v === undefined) return 0;
  if (typeof v === "number") return v;
  const s = String(v).replace(/[₹,\s]/g, "");
  if (s === "") return 0;
  if (!/\d/.test(s)) return NaN;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}

const INR = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2, minimumFractionDigits: 0 });

/** "₹1,23,456" (Indian grouping); NaN → "?". */
export function formatINR(n) {
  if (typeof n !== "number" || Number.isNaN(n)) return "?";
  return (n < 0 ? "-₹" : "₹") + INR.format(Math.abs(n));
}

/** get_values output → {header, rows}; every row has every header key plus _row (Sheet row number). */
export function rowsToObjects(values) {
  if (!Array.isArray(values) || values.length === 0) return { header: [], rows: [] };
  const header = values[0].map((h) => String(h).trim());
  const rows = values.slice(1).map((r, i) => {
    const o = { _row: i + 2 };
    header.forEach((h, j) => { o[h] = r[j] === undefined || r[j] === null ? "" : String(r[j]); });
    return o;
  });
  return { header, rows };
}

const pad = (n) => String(n).padStart(2, "0");
const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const parts = (s) => s.split("-").map(Number);
const daysIn = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate(); // m is 1-based

/** Local calendar date as YYYY-MM-DD. */
export function todayLocal(d = new Date()) {
  return iso(d.getFullYear(), d.getMonth() + 1, d.getDate());
}

/** Whole days from date a to date b (negative when b is earlier). */
export function daysBetween(a, b) {
  const [y1, m1, d1] = parts(a);
  const [y2, m2, d2] = parts(b);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}

/** Next date on `dueDay` on or after `today`; day clamped to the month's length. */
export function nextMonthlyDate(dueDay, today) {
  let [y, m] = parts(today);
  const day = Number(dueDay);
  const thisMonth = iso(y, m, Math.min(day, daysIn(y, m)));
  if (thisMonth >= today) return thisMonth;
  m += 1;
  if (m > 12) { m = 1; y += 1; }
  return iso(y, m, Math.min(day, daysIn(y, m)));
}

const isActive = (v) => !/^(no|n|false|0)$/i.test(String(v ?? "").trim());
const maxDate = (rows, key) => rows.reduce((mx, r) => (r[key] > mx ? r[key] : mx), "");

/** Latest NetWorth_Snapshots date: totals and per-class rows. Unreadable values are counted, not summed. */
export function latestSnapshot(nwRows) {
  if (!nwRows || nwRows.length === 0) return null;
  const date = maxDate(nwRows, "snapshot_date");
  let total = 0, invested = 0, unreadable = 0;
  const byClass = [];
  for (const r of nwRows.filter((x) => x.snapshot_date === date)) {
    const cv = num(r.current_value), inv = num(r.invested);
    if (Number.isNaN(cv)) unreadable += 1; else total += cv;
    if (!Number.isNaN(inv)) invested += inv;
    byClass.push({ asset_class: r.asset_class, invested: inv, current_value: cv });
  }
  byClass.sort((a, b) => (Number.isNaN(b.current_value) ? -1 : b.current_value) - (Number.isNaN(a.current_value) ? -1 : a.current_value));
  return { date, total, invested, unreadable, byClass };
}

function sumByDate(rows, field) {
  const m = new Map();
  for (const r of rows || []) {
    const v = num(r[field]);
    m.set(r.snapshot_date, (m.get(r.snapshot_date) || 0) + (Number.isNaN(v) ? 0 : v));
  }
  return m;
}

/** [{date, assets, liabilities, net}] ascending, for every date in either tab. */
export function netWorthSeries(nwRows, liRows) {
  const a = sumByDate(nwRows, "current_value");
  const l = sumByDate(liRows, "outstanding");
  const dates = [...new Set([...a.keys(), ...l.keys()])].filter(Boolean).sort();
  return dates.map((date) => {
    const assets = a.get(date) || 0, liabilities = l.get(date) || 0;
    return { date, assets, liabilities, net: assets - liabilities };
  });
}

const OPEN = new Set(["due", "partial", "overdue"]);

function openStatementView(s, today) {
  const amount_left = num(s.statement_amount) - num(s.paid_amount);
  const days_left = s.due_date ? daysBetween(today, s.due_date) : null;
  return {
    statement_id: s.statement_id, _row: s._row, amount_left, due_date: s.due_date,
    days_left, status: s.status, overdue: days_left !== null && days_left < 0,
  };
}

/** One entry per active card: outstanding (latest liability), limit, utilization, open statement. */
export function cardView(accounts, statements, liRows, today) {
  return (accounts || [])
    .filter((a) => a.type === "card" && isActive(a.active))
    .map((a) => {
      const li = (liRows || []).filter((r) => r.account_id === a.account_id);
      const last = li.length ? li.filter((r) => r.snapshot_date === maxDate(li, "snapshot_date")) : [];
      const outstanding = last.reduce((s, r) => s + (num(r.outstanding) || 0), 0);
      const limit = String(a.credit_limit ?? "").trim() === "" ? null : num(a.credit_limit);
      const utilization = limit ? outstanding / limit : null;
      const open = (statements || [])
        .filter((s) => s.card_id === a.account_id && OPEN.has(String(s.status).toLowerCase()))
        .sort((x, y) => (y.due_date > x.due_date ? 1 : -1));
      const mine = (statements || []).filter((s) => s.card_id === a.account_id && s.due_date)
        .sort((x, y) => (y.due_date > x.due_date ? 1 : -1));
      const lastBill = mine.length ? { statement_id: mine[0].statement_id, amount: num(mine[0].statement_amount),
        due_date: mine[0].due_date, status: mine[0].status } : null;
      return {
        account_id: a.account_id, name: a.name, last4: a.last4, outstanding, limit, utilization,
        statement: open.length ? openStatementView(open[0], today) : null, last: lastBill,
      };
    });
}

/** Open card statements and active monthly bills due within `horizon` days (overdue included). */
export function upcomingDues(statements, bills, accounts, today, horizon = 14) {
  const names = new Map((accounts || []).map((a) => [a.account_id, a.name]));
  const out = [];
  for (const s of statements || []) {
    if (!OPEN.has(String(s.status).toLowerCase()) || !s.due_date) continue;
    const v = openStatementView(s, today);
    if (v.days_left > horizon) continue;
    out.push({ kind: "card", id: s.statement_id, name: names.get(s.card_id) || s.card_id,
      amount: v.amount_left, due_date: s.due_date, days_left: v.days_left, overdue: v.overdue });
  }
  for (const b of bills || []) {
    if (!isActive(b.active) || String(b.frequency).toLowerCase() !== "monthly" || !num(b.due_day)) continue;
    const due_date = nextMonthlyDate(num(b.due_day), today);
    const days_left = daysBetween(today, due_date);
    if (days_left > horizon) continue;
    out.push({ kind: "bill", id: b.bill_id, name: b.name, amount: num(b.amount), due_date, days_left, overdue: false });
  }
  return out.sort((a, b) => (a.due_date < b.due_date ? -1 : a.due_date > b.due_date ? 1 : 0));
}

// ---- Write planning (Task 2) ----

/**
 * Plan an update to one Sheet row. Cells not being changed are null, which the Sheets
 * update_values call skips, so the owner's other values and formulas stay as they are.
 * `conflict` is true when the Sheet row changed after the page loaded it.
 */
export function planRowUpdate(header, stored, changes, loadedUpdatedAt, nowIso) {
  const conflict = (stored?.updated_at ?? "") !== (loadedUpdatedAt ?? "");
  const values = header.map((h) => {
    if (h === "updated_at") return nowIso;
    return Object.prototype.hasOwnProperty.call(changes, h) ? changes[h] : null;
  });
  return { conflict, values };
}

/** A new row in header order; missing fields are "", updated_at stamped. */
export function newRow(header, obj, nowIso) {
  return header.map((h) => (h === "updated_at" ? nowIso : obj[h] ?? ""));
}

/** Changes for recording a payment on a card statement (same fingerprint as the skill). */
export function markPaidChanges(statement, amount, paidDate) {
  const paid_amount = Math.round(((num(statement.paid_amount) || 0) + amount) * 100) / 100;
  const status = paid_amount >= num(statement.statement_amount) - 1 ? "paid" : "partial";
  const prev = String(statement.paid_date || "");
  const paid_date = prev > paidDate ? prev : paidDate;
  const ref = `${paidDate}:${amount.toFixed(2)}`;
  const payment_refs = [String(statement.payment_refs || "").trim(), ref].filter(Boolean).join(",");
  return { paid_amount, status, paid_date, payment_refs };
}

/** Accounts columns the page may edit (the rest come from INDmoney). */
export const ACCOUNT_EDITABLE = ["credit_limit", "statement_day", "due_day", "annual_fee", "fee_waiver_spend", "reward_type", "active"];

function addDays(date, n) {
  const [y, m, d] = parts(date);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return iso(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

const billText = (bill) => `Pay ${bill.name} ${formatINR(num(bill.amount))}`;

/** Arguments for Google Calendar create_event: a monthly all-day reminder for a bill. */
export function billEventInput(bill, today) {
  const day = num(bill.due_day);
  const start = nextMonthlyDate(day, today);
  return {
    summary: billText(bill),
    allDay: true,
    startTime: `${start}T00:00:00`,
    endTime: `${addDays(start, 1)}T00:00:00`,
    recurrenceData: [`RRULE:FREQ=MONTHLY;BYMONTHDAY=${day >= 29 ? -1 : day}`],
    overrideReminders: [{ method: "popup", minutes: 4320 }, { method: "popup", minutes: 1440 }],
  };
}

function ordinal(n) {
  const t = n % 100;
  if (t >= 11 && t <= 13) return `${n}th`;
  return n + ({ 1: "st", 2: "nd", 3: "rd" }[n % 10] || "th");
}

/** One task for Todoist add-tasks: a recurring to-do for a bill. */
export function billTaskInput(bill) {
  const day = num(bill.due_day);
  return { content: billText(bill), dueString: day >= 29 ? "every last day" : `every ${ordinal(day)}`, priority: "p2" };
}

/** prefix_ + 12 hex chars from the first 6 bytes (pass crypto.getRandomValues(new Uint8Array(6))). */
export function makeId(prefix, bytes) {
  return `${prefix}_` + Array.from(bytes.slice(0, 6), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Manual assets (source "manual"): the latest value of each, carried forward until edited. */
export function manualAssets(nwRows) {
  const latest = new Map();
  for (const r of nwRows || []) {
    if (String(r.source).toLowerCase() !== "manual") continue;
    const prev = latest.get(r.asset_class);
    if (!prev || r.snapshot_date >= prev.snapshot_date) latest.set(r.asset_class, r);
  }
  const items = [...latest.values()]
    .map((r) => ({ asset_class: r.asset_class, current_value: num(r.current_value), invested: num(r.invested), date: r.snapshot_date, _row: r._row }))
    .sort((a, b) => b.current_value - a.current_value);
  const total = items.reduce((s, i) => s + (Number.isNaN(i.current_value) ? 0 : i.current_value), 0);
  return { total, items };
}
