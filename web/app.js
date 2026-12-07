// Personal Finance page: reads the "Personal Finance (Master)" Sheet and INDmoney through the
// viewer's connectors, and writes edits back to the Sheet (two-way sync). Pure logic is in core.js.
import {
  num, formatINR, rowsToObjects, todayLocal, latestSnapshot, netWorthSeries, cardView, upcomingDues,
  planRowUpdate, newRow, markPaidChanges, ACCOUNT_EDITABLE, billEventInput, billTaskInput, makeId, manualAssets,
} from "./core.js";

{
const TABS = ["Config", "Accounts", "NetWorth_Snapshots", "Liability_Snapshots", "Card_Statements", "Bills"];
const SHEETS = "Google Sheets", IND = "INDmoney";
const DRIVE_QUERY = "title = 'Personal Finance (Master)' and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false";
const SYNC_LOG_HEADER = ["run_id", "run_at", "actor", "workflow", "rows_written", "status", "message", "updated_at"];
const BILLS_HEADER = ["bill_id", "name", "amount", "frequency", "due_day", "account_id", "calendar_event_id", "todoist_task_id", "active", "updated_at"];
const NW_HEADER = ["snapshot_id", "snapshot_date", "asset_class", "invested", "current_value", "source", "updated_at"];
const DENIALS = new Set(["needs_reauth", "server_not_connected", "blocked_by_policy", "approval_required", "not_in_manifest", "selection_required", "not_granted", "capability_disabled"]);
const VIEWS = ["overview", "net-worth", "cards", "bills", "options"];

const S = { sheetId: null, sheetNote: "", choices: [], tabs: {}, tabAt: {}, tabErr: {}, ind: null, indAt: null, indErr: null, servers: null };
let mcp = null, db = null, uid = null, unwatch = [];
const $ = (id) => document.getElementById(id);

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const p2 = (n) => String(Math.floor(n)).padStart(2, "0");
function nowIso(d = new Date()) {
  const o = -d.getTimezoneOffset(), a = Math.abs(o);
  return `${todayLocal(d)}T${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}${o >= 0 ? "+" : "-"}${p2(a / 60)}:${p2(a % 60)}`;
}
const hhmm = (ms) => (ms ? new Date(ms).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }) : "");
const dmy = (iso) => { if (!iso) return ""; const [y, m, d] = iso.split("-").map(Number); return new Date(y, m - 1, d).toLocaleDateString("en-IN", { day: "numeric", month: "short" }); };
const rows = (t) => S.tabs[t]?.rows || [];
const say = (t) => { $("msg").textContent = t; };

// ---- Errors: one message per code, each naming the fix ----
function errText(e) {
  const s = e.server || "the connector";
  switch (e.code) {
    case "server_not_connected": return `Add ${s} in claude.ai Settings → Connectors.`;
    case "needs_reauth": return `Reconnect ${s} in claude.ai Settings → Connectors.`;
    case "selection_required": return `Choose which ${s} to use in the prompt above.`;
    case "approval_required": return `${s} needs your approval for this page.`;
    case "not_in_manifest": return `${s} is turned off for this page. Turn it on in the page's connector settings.`;
    case "blocked_by_policy": return `Your organization blocks ${s} for this page.`;
    case "not_granted": case "capability_disabled": return "Connectors are not available in this view. Open the page in claude.ai.";
    default: return `${s}: ${e.message || e.code}`;
  }
}
function errHtml(e, at) {
  if (!e) return "";
  if (!DENIALS.has(e.code) && at) return `<p class="note">Couldn't refresh ${esc(e.server || "")}, showing ${esc(hhmm(at))}.</p>`;
  const btn = e.code === "approval_required" ? ` <button type="button" data-act="allow" data-server="${esc(e.server)}">Allow ${esc(e.server)}</button>` : "";
  return `<div class="err">${esc(errText(e))}${btn}</div>`;
}
const sheetErr = () => { const t = TABS.find((x) => S.tabErr[x]); return t ? errHtml({ ...S.tabErr[t], server: SHEETS }, S.tabAt[t]) : ""; };

// ---- Reading: watches keep the Sheet and INDmoney current while the page is open ----
function onTab(tab) {
  return (ev) => {
    if (ev.type === "data") {
      S.tabs[tab] = rowsToObjects(ev.result?.payload?.values || []);
      S.tabAt[tab] = ev.result?.cache?.storedAt || Date.now();
      S.tabErr[tab] = null;
    } else {
      S.tabErr[tab] = ev.error;
      if (DENIALS.has(ev.error?.code)) S.tabs[tab] = null;
    }
    render();
  };
}
function parseInd(payload) {
  const r = payload?.result ?? payload;
  return typeof r === "string" ? JSON.parse(r) : r;
}
function onInd(ev) {
  if (ev.type === "data") {
    try { S.ind = parseInd(ev.result?.payload); S.indAt = ev.result?.cache?.storedAt || Date.now(); S.indErr = null; }
    catch { S.indErr = { code: "upstream_error", server: IND, message: "INDmoney sent data this page can't read." }; }
  } else {
    S.indErr = ev.error;
    if (DENIALS.has(ev.error?.code)) S.ind = null;
  }
  render();
}
function startWatches() {
  unwatch.forEach((u) => u()); unwatch = [];
  for (const t of TABS) unwatch.push(mcp.watchTool(SHEETS, "get_values", { spreadsheetId: S.sheetId, range: `${t}!A:ZZ` }, onTab(t), { refetchInterval: 300000 }));
  unwatch.push(mcp.watchTool(IND, "networth_snapshot", {}, onInd, { refetchInterval: 900000 }));
}
async function allow(server) {
  try {
    if (server === IND) onInd({ type: "data", result: await mcp.callTool(IND, "networth_snapshot", {}) });
    else for (const t of TABS) onTab(t)({ type: "data", result: await mcp.callTool(SHEETS, "get_values", { spreadsheetId: S.sheetId, range: `${t}!A:ZZ` }) });
  } catch (e) { say(errText(e)); }
}

// ---- Finding the Sheet: saved per person in db, else Drive search ----
const settingsDoc = () => (db && uid ? db.doc(`data/users/${uid}/settings`) : null);
async function saveSheetId(id) {
  S.sheetId = id; S.choices = []; S.sheetNote = "";
  try { await settingsDoc()?.set({ sheetId: id }); } catch { say("Couldn't remember this Sheet for next time; it is used for this visit."); }
  startWatches(); render();
}
async function findSheet() {
  try { const s = await settingsDoc()?.get(); const id = s?.exists && s.data()?.sheetId; if (id) return saveSheetId(String(id)); } catch {}
  try {
    const r = await mcp.callTool("Google Drive", "search_files", { query: DRIVE_QUERY, pageSize: 10, excludeContentSnippets: true });
    const p = r.payload || {};
    const files = (p.files || p.results || p.items || []).filter((f) => f && f.id);
    if (files.length === 1) return saveSheetId(String(files[0].id));
    S.choices = files.map((f) => ({ id: String(f.id), title: String(f.title || f.name || f.id) }));
    S.sheetNote = files.length ? "More than one Sheet is called Personal Finance (Master). Choose one." : "No Sheet called Personal Finance (Master) yet. Ask Claude: “set up my finance sheet”.";
  } catch (e) { S.sheetNote = errText(e); }
  render();
}

// ---- Writing: re-read the row, check for a conflict, write only the changed cells ----
async function logRun(workflow, message) {
  try {
    await mcp.callTool(SHEETS, "append_values", { spreadsheetId: S.sheetId, range: "Sync_Log!A1",
      values: [newRow(SYNC_LOG_HEADER, { run_id: makeId("run", crypto.getRandomValues(new Uint8Array(6))), run_at: nowIso(), actor: "site", workflow, rows_written: 1, status: "ok", message }, nowIso())] });
  } catch {}
}
function chooseConflict(header, stored, changes) {
  const cols = Object.keys(changes);
  $("conflictForm").innerHTML = `<h2>The Sheet changed since this page loaded</h2>
    <p class="note">Row ${esc(stored._row)} was edited in the Sheet (updated ${esc(stored.updated_at || "unknown")}). Keep the Sheet's values, or write yours over them?</p>
    <div class="scroll"><table><thead><tr><th>Column</th><th>In the Sheet</th><th>Yours</th></tr></thead><tbody>
    ${cols.map((c) => `<tr><td>${esc(c)}</td><td>${esc(stored[c])}</td><td>${esc(changes[c])}</td></tr>`).join("")}</tbody></table></div>
    <div class="row"><button value="sheet">Keep Sheet</button><button value="mine" class="primary">Use mine</button></div>`;
  return new Promise((res) => { $("conflict").addEventListener("close", () => res($("conflict").returnValue || "sheet"), { once: true }); $("conflict").returnValue = ""; $("conflict").showModal(); });
}
async function saveRow(tab, row, changes) {
  const header = S.tabs[tab].header;
  const r = await mcp.callTool(SHEETS, "get_values", { spreadsheetId: S.sheetId, range: `${tab}!A${row._row}:ZZ${row._row}` }, { cache: false });
  const cells = r.payload?.values?.[0] || [];
  const stored = { _row: row._row };
  header.forEach((h, i) => { stored[h] = cells[i] === undefined ? "" : String(cells[i]); });
  if (stored[header[0]] !== row[header[0]]) { say("That row moved in the Sheet. Refreshing; try again."); await mcp.invalidate(SHEETS); return false; }
  const plan = planRowUpdate(header, stored, changes, row.updated_at, nowIso());
  if (plan.conflict && (await chooseConflict(header, stored, changes)) !== "mine") { await mcp.invalidate(SHEETS); say("Kept the Sheet's values."); return false; }
  await mcp.callTool(SHEETS, "update_values", { spreadsheetId: S.sheetId, range: `${tab}!A${row._row}`, values: [plan.values] });
  await mcp.invalidate(SHEETS);
  logRun(`edit:${tab}`, `row ${row._row}: ${Object.keys(changes).join(", ")}`);
  return true;
}
async function appendRow(tab, header, obj) {
  await mcp.callTool(SHEETS, "append_values", { spreadsheetId: S.sheetId, range: `${tab}!A1`, values: [newRow(header, obj, nowIso())] });
  await mcp.invalidate(SHEETS);
  logRun(`add:${tab}`, obj[header[0]]);
}
const inflight = new Set(); // survives re-renders, so a refreshed button can't start a write twice
async function run(btn, label, fn) {
  const key = btn ? `${btn.dataset.act}:${btn.dataset.id || ""}` : "";
  if (inflight.has(key)) return;
  inflight.add(key);
  if (btn) btn.disabled = true;
  say(label);
  try { const ok = await fn(); if (ok !== false) say("Saved to the Sheet."); }
  catch (e) {
    const ambiguous = ["server_unavailable", "upstream_error", "cancelled"].includes(e?.code);
    say(ambiguous ? "No answer from the connector: the change may or may not be saved. Refreshing so you can check." : errText(e || {}));
    if (ambiguous) mcp.invalidate(SHEETS).catch(() => {});
  } finally { inflight.delete(key); if (btn) btn.disabled = false; }
}

// ---- Forms (one dialog) ----
function openForm(title, fields, submit = "Save") {
  $("dlgForm").innerHTML = `<h2>${esc(title)}</h2>${fields.map((f) => `<label>${esc(f.label)}${
    f.options ? `<select name="${f.name}">${f.options.map((o) => `<option${o === f.value ? " selected" : ""}>${esc(o)}</option>`).join("")}</select>`
    : `<input name="${f.name}" type="${f.type || "text"}" value="${esc(f.value ?? "")}"${f.type === "number" ? ` step="any" min="${f.min ?? 0}"` : ""}${f.max ? ` max="${f.max}"` : ""}${f.required ? " required" : ""}>`}</label>`).join("")}
    <div class="row"><button type="button" value="cancel" data-close>Cancel</button><button type="submit" class="primary">${esc(submit)}</button></div>`;
  const dlg = $("dlg");
  return new Promise((res) => {
    const form = $("dlgForm");
    form.querySelector("[data-close]").onclick = () => dlg.close("cancel");
    form.onsubmit = (e) => { e.preventDefault(); res(Object.fromEntries(new FormData(form))); dlg.close("ok"); };
    dlg.addEventListener("close", () => { if (dlg.returnValue !== "ok") res(null); }, { once: true });
    dlg.returnValue = "";
    dlg.showModal();
  });
}

// ---- Views ----
function figures() {
  const today = todayLocal();
  const nwAll = rows("NetWorth_Snapshots");
  const auto = nwAll.filter((r) => String(r.source).toLowerCase() !== "manual");
  const manual = manualAssets(nwAll);
  const series = netWorthSeries(auto, rows("Liability_Snapshots"));
  const last = series.at(-1), prev = series.at(-2);
  let net = null, assets = null, liab = null, source = "";
  if (S.ind && Number.isFinite(num(S.ind.total_networth))) {
    net = num(S.ind.total_networth); assets = num(S.ind.total_current_value); liab = num(S.ind.liabilities?.total);
    source = `INDmoney, ${hhmm(S.indAt)}`;
  } else if (last) { net = last.net; assets = last.assets; liab = last.liabilities; source = `Sheet snapshot ${dmy(last.date)}`; }
  if (net !== null) net += manual.total;
  const dues = upcomingDues(rows("Card_Statements"), rows("Bills"), rows("Accounts"), today);
  return { today, auto, manual, series, last, prev, net, assets, liab, source, dues };
}
function titleText(f) {
  const over = f.dues.filter((d) => d.overdue).length;
  const soon = f.dues.length - over;
  const parts = [f.net === null ? "Net worth not loaded yet" : `Net worth ${formatINR(f.net)}`];
  if (over) parts.push(`${over} overdue`);
  if (soon) { const n = f.dues.find((d) => !d.overdue); parts.push(`${soon} due ${n.days_left === 0 ? "today" : `in ${n.days_left} day${n.days_left === 1 ? "" : "s"}`}`); }
  if (!f.dues.length && S.tabs.Card_Statements) parts.push("nothing due in 14 days");
  return parts.join(" · ");
}
function dueRow(d) {
  const n = d.overdue ? `${-d.days_left}<small>days late</small>` : d.days_left === 0 ? `0<small>today</small>` : `${d.days_left}<small>day${d.days_left === 1 ? "" : "s"}</small>`;
  return `<div class="due${d.overdue ? " overdue" : ""}"><div class="big">${n}</div><div><strong>${esc(d.name)}</strong><div class="note">${d.kind === "card" ? "Card bill" : "Bill"} · ${esc(dmy(d.due_date))}</div></div><div class="amt">${esc(formatINR(d.amount))}</div></div>`;
}
function viewOverview(f) {
  const ch = f.last && f.prev ? f.last.net - f.prev.net : null;
  return `${errHtml(S.indErr, S.indAt)}${sheetErr()}
  <div class="figs">
    <div><div class="lbl">Net worth · ${esc(f.source || "no data yet")}${f.manual.total ? ` · incl. ${esc(formatINR(f.manual.total))} manual` : ""}</div><div class="fig-n">${esc(f.net === null ? "—" : formatINR(f.net))}</div></div>
    <div><div class="lbl">Investments</div><div class="fig-n">${esc(f.assets === null ? "—" : formatINR(f.assets))}</div></div>
    <div><div class="lbl">Loans and cards owed</div><div class="fig-n">${esc(f.liab === null ? "—" : formatINR(f.liab))}</div></div>
    <div><div class="lbl">${ch === null ? "Change since last snapshot" : `Change since ${esc(dmy(f.prev.date))} (Sheet)`}</div><div class="fig-n${ch < 0 ? " trouble" : ""}">${ch === null ? "—" : `${ch >= 0 ? "+" : ""}${esc(formatINR(ch))}`}</div></div>
  </div>
  <div class="two">
    <section><h2>Net worth by snapshot</h2><div class="fig" id="chart"><svg role="img" aria-label="Net worth trend"></svg></div>
      <p class="note">${f.series.length < 2 ? "The line starts after the second monthly snapshot." : "Investments minus loans and card dues, from the Sheet's monthly snapshots."}</p></section>
    <section><h2>Due in 14 days</h2>${f.dues.length ? f.dues.map(dueRow).join("") : `<p class="note">${S.tabs.Card_Statements ? "Nothing due in the next 14 days." : "Waiting for the Sheet…"}</p>`}</section>
  </div>`;
}
function drawChart(series) {
  const box = $("chart"); if (!box) return;
  const svg = box.querySelector("svg");
  const draw = () => {
    const W = svg.clientWidth, H = svg.clientHeight, small = W < 520;
    if (!W || !series.length) { svg.innerHTML = ""; return; }
    const pad = { l: small ? 8 : 70, r: small ? 8 : 16, t: 24, b: 28 };
    const t0 = Date.parse(series[0].date), t1 = Date.parse(series.at(-1).date) || t0 + 1;
    const vals = series.map((s) => s.net), lo = Math.min(0, ...vals), hi = Math.max(...vals) || 1;
    const x = (d) => pad.l + (series.length < 2 ? (W - pad.l - pad.r) / 2 : ((Date.parse(d) - t0) / (t1 - t0 || 1)) * (W - pad.l - pad.r));
    const y = (v) => pad.t + (1 - (v - lo) / (hi - lo || 1)) * (H - pad.t - pad.b);
    const ticks = small ? [] : [lo, (lo + hi) / 2, hi];
    const pts = series.map((s) => `${x(s.date).toFixed(1)},${y(s.net).toFixed(1)}`).join(" ");
    const lastS = series.at(-1), lx = x(lastS.date);
    svg.innerHTML = `${ticks.map((v) => `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}" stroke="var(--rule)"/><text x="${pad.l - 8}" y="${y(v) + 4}" text-anchor="end" font-size="12" fill="var(--grey)">${esc(formatINR(Math.round(v)))}</text>`).join("")}
      <line x1="${pad.l}" x2="${W - pad.r}" y1="${y(0)}" y2="${y(0)}" stroke="var(--ink)"/>
      <polyline points="${pts}" fill="none" stroke="var(--ink)" stroke-width="3"/>
      ${series.map((s) => `<circle cx="${x(s.date)}" cy="${y(s.net)}" r="4.5" fill="var(--bg)" stroke="var(--ink)" stroke-width="2"><title>${esc(s.date)}: ${esc(formatINR(s.net))}</title></circle>`).join("")}
      <text x="${Math.min(lx, W - pad.r)}" y="${y(lastS.net) - 12}" text-anchor="end" font-size="14" font-weight="700" fill="var(--ink)">${esc(formatINR(lastS.net))}</text>
      ${[series[0], lastS].filter((s, i, a) => i === 0 || s !== a[0]).map((s, i) => `<text x="${x(s.date)}" y="${H - 8}" text-anchor="${i ? "end" : "start"}" font-size="12" fill="var(--grey)">${esc(dmy(s.date))}</text>`).join("")}`;
  };
  new ResizeObserver(draw).observe(svg);
}
function viewNetWorth(f) {
  const targets = new Map(rows("Config").filter((r) => r.key.startsWith("target_")).map((r) => [r.key.slice(7), num(r.value)]));
  const snap = latestSnapshot(f.auto);
  const live = S.ind?.investments?.map((i) => ({ asset_class: i.asset_type, invested: num(i.invested_value), current_value: num(i.current_value) }));
  const items = [...(live || snap?.byClass || []), ...f.manual.items.map((m) => ({ ...m, manual: true }))];
  const total = items.reduce((s, i) => s + (Number.isNaN(i.current_value) ? 0 : i.current_value), 0) || 1;
  const src = live ? `INDmoney, ${hhmm(S.indAt)}` : snap ? `Sheet snapshot ${dmy(snap.date)}` : "";
  return `${errHtml(S.indErr, S.indAt)}${sheetErr()}<h2>Where the money is</h2><p class="note">${esc(src)}${f.manual.items.length ? " · manual entries are carried forward until you change them" : ""}</p>
  <table class="stack"><thead><tr><th>Asset</th><th class="n">Invested</th><th class="n">Now</th><th>Share</th><th class="n">Target</th></tr></thead><tbody>
  ${items.map((i) => { const share = Number.isNaN(i.current_value) ? 0 : (i.current_value / total) * 100; const t = targets.get(i.asset_class);
    const drift = t === undefined ? "" : ` (${share - t >= 0 ? "+" : ""}${(share - t).toFixed(1)} pts)`;
    return `<tr><td>${esc(i.asset_class)}${i.manual ? ' <span class="note">manual</span>' : ""}</td><td class="n">${esc(i.invested ? formatINR(i.invested) : "—")}</td><td class="n">${esc(formatINR(i.current_value))}</td>
    <td>${share.toFixed(1)}%<div class="bar"><i style="width:${Math.min(100, share).toFixed(1)}%"></i></div></td><td class="n${t !== undefined && Math.abs(share - t) > 5 ? " trouble" : ""}">${t === undefined ? "—" : `${t}%${drift}`}</td></tr>`; }).join("")}
  </tbody></table>${items.length ? "" : '<p class="note">No snapshot yet. Ask Claude for a “monthly finance review”.</p>'}
  <div class="row"><button type="button" data-act="add-asset" class="primary">Add manual asset</button><button type="button" data-act="targets">Set target %</button></div>`;
}
function viewCards(f) {
  const cards = cardView(rows("Accounts"), rows("Card_Statements"), rows("Liability_Snapshots"), f.today);
  const liDate = rows("Liability_Snapshots").reduce((m, r) => (r.snapshot_date > m ? r.snapshot_date : m), "");
  return `${sheetErr()}<h2>Credit cards</h2><p class="note">Outstanding from the Sheet's ${esc(dmy(liDate) || "latest")} snapshot. Paying happens in your bank's app or INDmoney; record it here.</p>
  <div class="cards">${cards.map((c) => { const st = c.statement, u = c.utilization;
    return `<div class="card"><strong>${esc(c.name)}</strong><div class="big">${esc(formatINR(c.outstanding))}</div>
    <div class="note">${c.limit === null ? "Add the credit limit to see utilization" : `${(u * 100).toFixed(1)}% of ${esc(formatINR(c.limit))} limit${u > 0.3 ? " · above 30%" : ""}`}</div>
    ${c.limit === null ? "" : `<div class="bar${u > 0.3 ? " hot" : ""}"><i style="width:${Math.min(100, u * 100).toFixed(1)}%"></i></div>`}
    <p class="${st?.overdue ? "trouble" : ""}">${st ? `${esc(formatINR(st.amount_left))} ${st.status === "partial" ? "left " : ""}due ${esc(dmy(st.due_date))}${st.overdue ? ` · ${-st.days_left} days late` : st.days_left === 0 ? " · today" : ` · in ${st.days_left} days`}` : "No open bill"}</p>
    <div class="row">${st ? `<button type="button" class="primary" data-act="pay" data-id="${esc(c.account_id)}">Mark paid</button>` : ""}<button type="button" data-act="edit-card" data-id="${esc(c.account_id)}">Edit card</button></div></div>`; }).join("")}</div>
  ${cards.length ? "" : `<p class="note">${S.tabs.Accounts ? "No active cards in Accounts." : "Waiting for the Sheet…"}</p>`}`;
}
function viewBills() {
  const bills = rows("Bills");
  return `${sheetErr()}<h2>Bills</h2><p class="note">Monthly bills get a repeating Calendar event (reminders 3 days and 1 day before) and a repeating Todoist task.</p>
  <table class="stack"><thead><tr><th>Bill</th><th class="n">Amount</th><th>Due</th><th>Reminders</th><th></th></tr></thead><tbody>
  ${bills.map((b) => { const has = b.calendar_event_id && b.todoist_task_id; const monthly = String(b.frequency).toLowerCase() === "monthly";
    return `<tr><td>${esc(b.name)}${/^(no|n|false|0)$/i.test(b.active) ? ' <span class="note">inactive</span>' : ""}</td><td class="n">${esc(formatINR(num(b.amount)))}</td><td>day ${esc(b.due_day)}, ${esc(b.frequency || "monthly")}</td>
    <td>${has ? "Calendar and Todoist" : b.calendar_event_id ? "Calendar only" : b.todoist_task_id ? "Todoist only" : "None"}</td>
    <td><div class="row" style="margin:0"><button type="button" data-act="edit-bill" data-id="${esc(b.bill_id)}">Edit</button>${!has && monthly && !/^(no|n|false|0)$/i.test(b.active) ? `<button type="button" data-act="remind" data-id="${esc(b.bill_id)}">Create reminders</button>` : ""}</div></td></tr>`; }).join("")}
  </tbody></table>${bills.length ? "" : `<p class="note">${S.tabs.Bills ? "No bills yet." : "Waiting for the Sheet…"}</p>`}
  <div class="row"><button type="button" class="primary" data-act="add-bill">Add bill</button></div>`;
}
function viewOptions() {
  const link = S.sheetId ? `https://docs.google.com/spreadsheets/d/${encodeURIComponent(S.sheetId)}/edit` : "";
  const servers = S.servers ? S.servers.map((s) => `<tr><td>${esc(s.server)}</td><td>${esc(s.authStatus === "needs_reauth" ? "Reconnect in claude.ai Settings → Connectors" : s.authStatus === "connected" ? "Connected" : "Asks on first use")}</td></tr>`).join("") : "";
  return `<h2>Your Sheet</h2>${link ? `<p><a href="${link}">Open Personal Finance (Master) in Google Sheets</a></p>` : `<p class="note">No Sheet chosen.</p>`}
  <p class="note">Edits made in the Sheet show here within 5 minutes, or press Refresh.</p>
  <div class="row"><button type="button" data-act="change-sheet">Use a different Sheet</button><button type="button" data-act="targets">Set target %</button></div>
  ${servers ? `<h2 style="margin-top:28px">Connectors</h2><table><tbody>${servers}</tbody></table>` : ""}
  <p class="note" style="margin-top:28px">This page stores only your Sheet's ID, privately for you. Every figure comes from the Sheet or INDmoney.</p>`;
}
function viewPickSheet() {
  return `<h2>Choose your Sheet</h2><p>${esc(S.sheetNote)}</p>${S.choices.map((c) => `<div class="row"><button type="button" data-act="pick" data-id="${esc(c.id)}">${esc(c.title)} (${esc(c.id.slice(0, 8))}…)</button></div>`).join("")}
  <div class="row"><button type="button" data-act="change-sheet">Paste a Sheet link</button></div>`;
}

function view() { const h = location.hash.slice(1); return VIEWS.includes(h) ? h : "overview"; }
function render() {
  const v = view();
  document.querySelectorAll("nav a").forEach((a) => { if (a.getAttribute("href") === `#${v}`) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); });
  if (!mcp) { $("main").innerHTML = `<div class="err">Connectors are not available in this view. Open this page in claude.ai, signed in.</div>`; $("main").dataset.ready = ""; return; }
  if (!S.sheetId) { $("main").innerHTML = S.sheetNote ? viewPickSheet() : '<p class="note">Looking for your Sheet…</p>'; if (S.sheetNote) $("main").dataset.ready = ""; return; }
  const f = figures();
  $("title").textContent = titleText(f);
  const at = Math.min(...TABS.map((t) => S.tabAt[t] || Infinity));
  $("sync").textContent = `Sheet read ${Number.isFinite(at) ? hhmm(at) : "…"}${S.indAt ? ` · INDmoney ${hhmm(S.indAt)}` : ""}`;
  $("main").innerHTML = { overview: viewOverview, "net-worth": viewNetWorth, cards: viewCards, bills: viewBills, options: viewOptions }[v](f);
  if (v === "overview") drawChart(f.series);
  if (TABS.every((t) => S.tabs[t] || S.tabErr[t])) $("main").dataset.ready = "";
}

// ---- Actions ----
async function act(btn) {
  const a = btn.dataset.act, id = btn.dataset.id, today = todayLocal();
  if (a === "allow") return allow(btn.dataset.server);
  if (a === "pick") return saveSheetId(id);
  if (a === "pay") {
    const card = cardView(rows("Accounts"), rows("Card_Statements"), rows("Liability_Snapshots"), today).find((c) => c.account_id === id);
    const st = rows("Card_Statements").find((s) => s.statement_id === card?.statement?.statement_id);
    if (!st) return say("That bill is no longer open. Refreshing.");
    const v = await openForm(`Record a payment on ${card.name}`, [
      { name: "amount", label: "Amount paid (₹)", type: "number", value: card.statement.amount_left, min: 1, required: true },
      { name: "date", label: "Paid on", type: "date", value: today, required: true }], "Save payment");
    if (!v || !(num(v.amount) > 0)) return;
    return run(btn, "Saving payment…", () => saveRow("Card_Statements", st, markPaidChanges(st, num(v.amount), v.date)));
  }
  if (a === "edit-card") {
    const acc = rows("Accounts").find((r) => r.account_id === id);
    const v = await openForm(`Edit ${acc.name}`, ACCOUNT_EDITABLE.map((k) => k === "active" ? { name: k, label: "Active", options: ["yes", "no"], value: /^(no|n|false|0)$/i.test(acc.active) ? "no" : "yes" }
      : { name: k, label: k.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()), type: k === "reward_type" ? "text" : "number", value: acc[k], max: k.endsWith("_day") ? 31 : undefined }));
    if (!v) return;
    const changes = Object.fromEntries(Object.entries(v).filter(([k, x]) => x !== acc[k]).map(([k, x]) => [k, k === "reward_type" || k === "active" || x === "" ? x : num(x)]));
    if (!Object.keys(changes).length) return say("Nothing changed.");
    return run(btn, "Saving card…", () => saveRow("Accounts", acc, changes));
  }
  if (a === "add-bill" || a === "edit-bill") {
    const b = a === "edit-bill" ? rows("Bills").find((r) => r.bill_id === id) : {};
    const v = await openForm(b.bill_id ? `Edit ${b.name}` : "Add a bill", [
      { name: "name", label: "Name", value: b.name, required: true },
      { name: "amount", label: "Amount (₹)", type: "number", value: b.amount, required: true },
      { name: "due_day", label: "Due day of month (29–31 means last day)", type: "number", value: b.due_day, min: 1, max: 31, required: true },
      { name: "frequency", label: "Repeats", options: ["monthly", "quarterly", "yearly"], value: b.frequency || "monthly" },
      { name: "active", label: "Active", options: ["yes", "no"], value: /^(no|n|false|0)$/i.test(b.active) ? "no" : "yes" }]);
    if (!v) return;
    const vals = { ...v, amount: num(v.amount), due_day: num(v.due_day) };
    if (b.bill_id) {
      const changes = Object.fromEntries(Object.entries(vals).filter(([k, x]) => String(x) !== String(b[k])));
      if (!Object.keys(changes).length) return say("Nothing changed.");
      return run(btn, "Saving bill…", () => saveRow("Bills", b, changes));
    }
    return run(btn, "Adding bill…", () => appendRow("Bills", S.tabs.Bills?.header?.length ? S.tabs.Bills.header : BILLS_HEADER, { ...vals, bill_id: makeId("bill", crypto.getRandomValues(new Uint8Array(6))) }));
  }
  if (a === "remind") {
    const b = rows("Bills").find((r) => r.bill_id === id);
    return run(btn, "Creating Calendar event and Todoist task…", async () => {
      const ids = {};
      let failure = null;
      if (!b.calendar_event_id) {
        try { ids.calendar_event_id = String((await mcp.callTool("Google Calendar", "create_event", billEventInput(b, today))).payload?.id || ""); } catch (e) { failure = e; }
      }
      if (!b.todoist_task_id) {
        try { ids.todoist_task_id = String((await mcp.callTool("Todoist", "add-tasks", { tasks: [billTaskInput(b)] })).payload?.tasks?.[0]?.id || ""); } catch (e) { failure = failure || e; }
      }
      const got = Object.fromEntries(Object.entries(ids).filter(([, x]) => x));
      if (Object.keys(got).length) await saveRow("Bills", b, got);
      if (failure) throw failure;
    });
  }
  if (a === "add-asset") {
    const v = await openForm("Add a manual asset", [
      { name: "asset_class", label: "What is it (e.g. Gold at home, Cash)", required: true },
      { name: "current_value", label: "Value today (₹)", type: "number", required: true },
      { name: "invested", label: "Amount put in (₹, optional)", type: "number" }]);
    if (!v) return;
    return run(btn, "Adding asset…", () => appendRow("NetWorth_Snapshots", S.tabs.NetWorth_Snapshots?.header?.length ? S.tabs.NetWorth_Snapshots.header : NW_HEADER,
      { snapshot_id: makeId("nw", crypto.getRandomValues(new Uint8Array(6))), snapshot_date: today, asset_class: v.asset_class.trim(), invested: v.invested === "" ? "" : num(v.invested), current_value: num(v.current_value), source: "manual" }));
  }
  if (a === "targets") {
    const classes = [...new Set([...(S.ind?.investments || []).map((i) => i.asset_type), ...(latestSnapshot(figures().auto)?.byClass || []).map((c) => c.asset_class)])];
    const cfg = rows("Config");
    const v = await openForm("Target allocation (% of investments)", classes.map((c) => ({ name: c, label: c, type: "number", max: 100, value: cfg.find((r) => r.key === `target_${c}`)?.value ?? "" })));
    if (!v) return;
    return run(btn, "Saving targets…", async () => {
      for (const [c, x] of Object.entries(v)) {
        const row = cfg.find((r) => r.key === `target_${c}`);
        if (row && row.value !== x) await saveRow("Config", row, { value: x === "" ? "" : num(x) });
        else if (!row && x !== "") await appendRow("Config", ["key", "value", "updated_at"], { key: `target_${c}`, value: num(x) });
      }
    });
  }
  if (a === "change-sheet") {
    const v = await openForm("Use a different Sheet", [{ name: "url", label: "Sheet link or ID", required: true }], "Use this Sheet");
    const m = v && String(v.url).match(/\/d\/([A-Za-z0-9_-]{20,})|^([A-Za-z0-9_-]{20,})$/);
    if (v && !m) return say("That doesn't look like a Google Sheets link.");
    if (m) { S.tabs = {}; S.tabAt = {}; S.tabErr = {}; return saveSheetId(m[1] || m[2]); }
  }
}

document.addEventListener("click", (e) => { const b = e.target.closest("button[data-act]"); if (b) act(b); });
addEventListener("hashchange", render);
$("refresh").onclick = async () => { say("Refreshing…"); try { await mcp?.invalidate(); } catch {} say(""); };

(async () => {
  const w = window.claude;
  if (!w?.use) { render(); return; }
  [mcp, db] = await Promise.all([w.use("mcp"), w.use("db")]);
  const user = await w.use("user");
  try { uid = (await user?.id()) || null; } catch { uid = null; }
  render();
  if (!mcp) return;
  mcp.listTools().then((r) => { S.servers = r.servers.filter((s) => s.kind !== "artifact"); render(); }).catch(() => {});
  await findSheet();
})();
}
