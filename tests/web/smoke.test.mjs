// Browser smoke tests for web/index.html with a fake window.claude (no real connectors).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { NW, LI, ACCOUNTS, STATEMENTS, BILLS, TXNS, CATS, RULES } from "./fixtures.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../web");

const FIX = {
  Config: [["key", "value", "updated_at"], ["tax_regime", "new", "t"]],
  Accounts: ACCOUNTS, NetWorth_Snapshots: NW, Liability_Snapshots: LI, Card_Statements: STATEMENTS,
  Bills: [...BILLS, ["bill_power", "Electricity", "1800", "monthly", "12", "", "", "", "yes", "t"]],
  Transactions: TXNS, Categories: CATS, Payee_Rules: RULES,
};
const IND = {
  total_networth: 241403, total_current_value: 378000, total_invested: 170000,
  investments: [{ asset_type: "MF", invested_value: 120000, current_value: 130000 }],
  liabilities: { total: 136597 },
};

// Runs in the page. `cfg` = {fix, ind, indError, conflict}.
function fakeClaude(cfg) {
  const calls = (window.__calls = []);
  const tabOf = (range) => range.split("!")[0];
  const fix = JSON.parse(JSON.stringify(cfg.fix)); // the fake Sheet; update_values writes into it
  const watchers = [];
  const emit = (w) => {
    if (w.server === "INDmoney") {
      if (cfg.indError) w.handler({ type: "error", error: { code: cfg.indError, server: w.server, message: "x" } });
      else w.handler({ type: "data", result: { payload: { result: JSON.stringify(cfg.ind) } } });
    } else w.handler({ type: "data", result: { payload: { range: w.input.range, values: fix[tabOf(w.input.range)] } } });
  };
  const mcp = {
    watchTool(server, tool, input, handler) {
      calls.push({ kind: "watch", server, tool, input });
      const w = { server, input, handler };
      watchers.push(w);
      setTimeout(() => emit(w), 0);
      return () => {};
    },
    async callTool(server, tool, input, opts) {
      calls.push({ kind: "call", server, tool, input, opts });
      if (tool === "get_values") {
        const n = Number(input.range.match(/A(\d+):/)[1]);
        const row = [...fix[tabOf(input.range)][n - 1]];
        if (cfg.conflict) row[row.length - 1] = "changed-in-sheet";
        return { payload: { range: input.range, values: [row] } };
      }
      if (tool === "update_values") {
        const n = Number(input.range.match(/A(\d+)$/)[1]);
        const row = fix[tabOf(input.range)][n - 1];
        input.values[0].forEach((v, i) => { if (v !== null) row[i] = String(v); });
      }
      if (tool === "append_values" && fix[tabOf(input.range)]) fix[tabOf(input.range)].push(input.values[0].map((v) => String(v ?? "")));
      if (tool === "create_event") return { payload: { id: "evt_1" } };
      if (tool === "add-tasks") return { payload: { tasks: [{ id: "task_1" }] } };
      return { payload: { status: "success" } };
    },
    async invalidate(server) { calls.push({ kind: "invalidate", server }); watchers.filter((w) => !server || w.server === server).forEach((w) => setTimeout(() => emit(w), 0)); },
    async listTools() { return { servers: [] }; },
  };
  const db = { doc: () => ({ get: async () => ({ exists: true, data: () => ({ sheetId: "sheet_test" }) }), set: async () => {} }) };
  const user = { id: async () => "u1" };
  window.claude = { use: async (n) => ({ mcp, db, user }[n] ?? null) };
}

let server, browser, base;
before(async () => {
  server = http.createServer(async (req, res) => {
    const p = path.join(WEB, decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/^\/$/, "/index.html"));
    try {
      const body = await readFile(p);
      res.writeHead(200, { "content-type": p.endsWith(".js") ? "text/javascript" : "text/html; charset=utf-8" });
      res.end(body);
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); server?.close(); });

async function open(cfg = {}, viewport = { width: 1100, height: 900 }) {
  const page = await browser.newPage({ viewport });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.clock.setFixedTime(new Date("2026-12-07T10:00:00"));
  await page.addInitScript(fakeClaude, { fix: FIX, ind: IND, ...cfg });
  await page.goto(base + (cfg.hash || ""));
  await page.waitForSelector("[data-ready]");
  return { page, errors };
}
const calls = (page) => page.evaluate(() => window.__calls);

test("smoke: overview renders", async () => {
  const { page, errors } = await open();
  assert.match(await page.textContent("h1"), /₹2,41,403/);
  const dues = await page.$$eval(".due", (els) => els.map((e) => e.textContent));
  assert.equal(dues.length, 2);
  assert.match(dues[0], /HDFC/);
  assert.match(dues[1], /Electricity/);
  assert.equal(await page.$eval(".due", (e) => e.classList.contains("overdue")), true);
  assert.deepEqual(errors, []);
  await page.close();
});

test("smoke: mark paid writes nulls", async () => {
  const { page } = await open({ hash: "#cards" });
  await page.click('[data-act="pay"][data-id="card_a"]');
  await page.fill('#dlg [name="amount"]', "2000");
  await page.click('#dlg [type="submit"]');
  await page.waitForFunction(() => window.__calls.some((c) => c.tool === "update_values"));
  const c = await calls(page);
  const reread = c.find((x) => x.kind === "call" && x.tool === "get_values");
  assert.equal(reread.input.range, "Card_Statements!A2:ZZ2");
  assert.equal(reread.opts.cache, false);
  const up = c.find((x) => x.tool === "update_values");
  assert.equal(up.input.range, "Card_Statements!A2");
  const h = STATEMENTS[0], v = up.input.values[0];
  assert.equal(v[h.indexOf("statement_amount")], null);
  assert.equal(v[h.indexOf("status")], "partial");
  assert.equal(v[h.indexOf("payment_refs")], "2026-12-07:2000.00");
  assert.ok(c.some((x) => x.kind === "invalidate" && x.server === "Google Sheets"));
  await page.close();
});

test("smoke: conflict shows dialog", async () => {
  const { page } = await open({ hash: "#cards", conflict: true });
  await page.click('[data-act="pay"][data-id="card_a"]');
  await page.click('#dlg [type="submit"]');
  await page.waitForSelector("#conflict[open]");
  assert.ok(!(await calls(page)).some((x) => x.tool === "update_values"));
  assert.match(await page.textContent("#conflict"), /changed-in-sheet|status/);
  await page.click('#conflict [value="mine"]');
  await page.waitForFunction(() => window.__calls.some((c) => c.tool === "update_values"));
  await page.close();
});

test("smoke: INDmoney not connected", async () => {
  const { page } = await open({ indError: "server_not_connected" });
  assert.match(await page.textContent("body"), /Add INDmoney in claude\.ai Settings → Connectors/);
  assert.match(await page.textContent("h1"), /₹2,41,403/); // falls back to the Sheet snapshot
  await page.goto(base + "#cards");
  await page.waitForSelector("[data-ready]");
  assert.match(await page.textContent("main"), /HDFC •• 3160/);
  await page.close();
});

test("smoke: no horizontal scroll at 400px", async () => {
  for (const hash of ["", "#net-worth", "#cards", "#bills", "#options", "#spending"]) {
    const { page } = await open({ hash }, { width: 400, height: 800 });
    const w = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(w <= 400, `${hash || "#overview"} is ${w}px wide`);
    await page.close();
  }
});

test("smoke: create reminders runs once even if clicked twice during a refresh", async () => {
  const { page } = await open({ hash: "#bills" });
  await page.evaluate(() => {
    const btn = document.querySelector('[data-act="remind"][data-id="bill_rent"]');
    btn.click();
    window.dispatchEvent(new HashChangeEvent("hashchange")); // re-render mid-flight
    document.querySelector('[data-act="remind"][data-id="bill_rent"]')?.click();
  });
  await page.waitForFunction(() => window.__calls.some((c) => c.tool === "update_values"));
  const c = await calls(page);
  assert.equal(c.filter((x) => x.tool === "create_event").length, 1);
  assert.equal(c.filter((x) => x.tool === "add-tasks").length, 1);
  const up = c.find((x) => x.tool === "update_values");
  const h = BILLS[0];
  assert.equal(up.input.values[0][h.indexOf("calendar_event_id")], "evt_1");
  assert.equal(up.input.values[0][h.indexOf("todoist_task_id")], "task_1");
  assert.equal(up.input.values[0][h.indexOf("name")], null);
  await page.close();
});

test("smoke: night look", async () => {
  const { page } = await open();
  const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  assert.equal(await bg(), "rgb(10, 14, 20)");
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
  assert.equal(await bg(), "rgb(10, 14, 20)");
  await page.close();
});

test("smoke: overview graphics", async () => {
  const { page, errors } = await open();
  await page.waitForSelector("#area path");
  assert.ok((await page.$$("#donut circle")).length >= 2);
  await page.goto(base + "#cards");
  await page.waitForSelector("[data-ready]");
  const rings = await page.$$eval("#cards .cc", (els) => els.map((e) => e.querySelector("svg text")?.textContent || ""));
  assert.equal(rings.length, 3);
  // A card with a limit shows its % used; the card without one shows a dash.
  assert.deepEqual(rings.map((t) => t.endsWith("%") || t === "—"), [true, true, true]);
  assert.equal(rings.filter((t) => t.endsWith("%")).length, 2);
  assert.deepEqual(errors, []);
  await page.close();
});

test("smoke: spending renders", async () => {
  const { page, errors } = await open({ hash: "#spending" });
  assert.match(await page.textContent("h1"), /Spent ₹7,850 of ₹13,000 budget in December · 3 to sort/);
  const cats = await page.$$eval("main .cat", (els) => els.map((e) => ({ text: e.textContent, over: e.classList.contains("over") })));
  assert.equal(cats.length, 3); // Food, Groceries, Shopping (refund larger than spend)
  assert.deepEqual(cats.filter((c) => c.over).map((c) => /Food delivery/.test(c.text)), [true]);
  assert.match(await page.textContent("main"), /Not sorted yet/);
  assert.match(await page.textContent("main"), /Card bill payment/);
  assert.deepEqual(errors, []);
  await page.close();
});

test("smoke: sort with remember", async () => {
  const { page } = await open({ hash: "#spending" });
  await page.click('[data-act="sort"][data-id="t7"]');
  assert.equal(await page.$eval('#dlg [name="remember"]', (e) => e.checked), true);
  await page.selectOption('#dlg [name="category"]', "Household help");
  await page.click('#dlg [type="submit"]');
  await page.waitForFunction(() => window.__calls.filter((c) => c.tool === "update_values").length >= 2);
  const writes = (await calls(page)).filter((x) => ["update_values", "append_values"].includes(x.tool) && !x.input.range.startsWith("Sync_Log"));
  const H = TXNS[0], R = RULES[0];
  assert.deepEqual(writes.map((w) => `${w.tool} ${w.input.range}`), [
    "update_values Transactions!A8", "append_values Payee_Rules!A1", "update_values Transactions!A6"]);
  const first = writes[0].input.values[0], rule = writes[1].input.values[0], sib = writes[2].input.values[0];
  assert.equal(first[H.indexOf("status")], "confirmed");
  assert.equal(first[H.indexOf("category")], "Household help");
  assert.match(first[H.indexOf("rule_id")], /^rule_/);
  assert.equal(first[H.indexOf("amount")], null);
  assert.equal(first[H.indexOf("merchant")], null);
  assert.equal(rule[R.indexOf("rule_id")], first[H.indexOf("rule_id")]);
  assert.equal(rule[R.indexOf("match_type")], "payee");
  assert.equal(rule[R.indexOf("pattern")], "1234@ybl");
  assert.equal(rule[R.indexOf("created_by")], "site");
  assert.equal(sib[H.indexOf("status")], "confirmed");
  assert.equal(sib[H.indexOf("category")], "Household help");
  assert.equal(sib[H.indexOf("txn_id")], null);
  await page.close();
});

test("smoke: ignore excluded", async () => {
  const { page } = await open({ hash: "#spending" });
  await page.click('[data-act="ignore"][data-id="t11"]');
  await page.waitForFunction(() => /Spent ₹7,600 /.test(document.querySelector("h1").textContent));
  const up = (await calls(page)).find((x) => x.tool === "update_values");
  assert.equal(up.input.range, "Transactions!A12");
  assert.equal(up.input.values[0][TXNS[0].indexOf("status")], "ignored");
  assert.match(await page.textContent("h1"), /2 to sort/);
  await page.close();
});

test("smoke: overview spending figure", async () => {
  const { page } = await open();
  const text = await page.textContent("main");
  assert.match(text, /Spent this month/);
  assert.match(text, /₹7,850 of ₹13,000/);
  assert.match(text, /3 to sort/);
  assert.ok(await page.$('main a[href="#spending"]'));
  await page.close();
});

test("smoke: budgets dialog handles a category name with quotes", async () => {
  const fix = { ...FIX, Categories: [...CATS, ['Kids "school"', "needs", "", "t"]] };
  const { page } = await open({ hash: "#spending", fix });
  await page.click('[data-act="budgets"]');
  await page.fill('#dlg input[name="Kids \\"school\\""]', "3000");
  await page.click('#dlg [type="submit"]');
  await page.waitForFunction(() => window.__calls.some((c) => c.tool === "update_values"));
  const up = (await calls(page)).find((x) => x.tool === "update_values");
  assert.equal(up.input.range, `Categories!A${CATS.length + 1}`);
  assert.equal(up.input.values[0][CATS[0].indexOf("monthly_budget")], 3000);
  await page.close();
});

test("smoke: last bill on card face and statement tag on transactions", async () => {
  const stmtHeader = [...TXNS[0].slice(0, -1), "statement_ref", "updated_at"];
  const fix = {
    ...FIX,
    Card_Statements: [...STATEMENTS, ["cs_b_old", "card_b", "2026-11", "5000", "", "2026-11-08", "", "", "history", "", "", "", "t"]],
    Transactions: [stmtHeader, ...TXNS.slice(1).map((r) => [...r.slice(0, -1), "", r.at(-1)]),
      ["s1", "2026-12-06", "99", "debit", "card_t", "STMT LINE", "Shopping", "statement", "stmt:x", "ignored", "", "stmt line", "", "cs_x", "t"]],
  };
  const { page, errors } = await open({ fix, hash: "#cards" });
  assert.match(await page.textContent("#cards"), /Last bill ₹5,000 · due 2026-11-08/);
  await page.goto(page.url().replace(/#.*/, "#spending"));
  await page.waitForSelector("[data-ready]");
  const item = await page.$$eval("main .item", (els) => els.map((e) => e.textContent).find((t) => /STMT LINE/.test(t)));
  assert.match(item, /statement/);
  assert.deepEqual(errors, []);
  await page.close();
});
