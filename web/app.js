// Personal Finance page: reads the "Personal Finance (Master)" Sheet and INDmoney through the
// viewer's connectors, and writes edits back to the Sheet (two-way sync). Pure logic is in core.js.
import {
  num, formatINR, rowsToObjects, todayLocal, latestSnapshot, netWorthSeries, cardView, upcomingDues,
  planRowUpdate, newRow, markPaidChanges, ACCOUNT_EDITABLE, billEventInput, billTaskInput, makeId, manualAssets,
} from "./core.js";
import { categoryIcon, monthOf, monthSpending, toSortQueue, samePayeeReview, suggestBudget } from "./spending.js";

{
const CORE_TABS = ["Config", "Accounts", "NetWorth_Snapshots", "Liability_Snapshots", "Card_Statements", "Bills"];
const SPEND_TABS = ["Transactions", "Categories", "Payee_Rules"];
const TABS = [...CORE_TABS, ...SPEND_TABS];
const SHEETS = "Google Sheets", IND = "INDmoney";
const DRIVE_QUERY = "title = 'Personal Finance (Master)' and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false";
const SYNC_LOG_HEADER = ["run_id", "run_at", "actor", "workflow", "rows_written", "status", "message", "updated_at"];
const BILLS_HEADER = ["bill_id", "name", "amount", "frequency", "due_day", "account_id", "calendar_event_id", "todoist_task_id", "active", "updated_at"];
const NW_HEADER = ["snapshot_id", "snapshot_date", "asset_class", "invested", "current_value", "source", "updated_at"];
const TXN_HEADER = ["txn_id", "txn_date", "amount", "direction", "account_id", "merchant", "category", "source", "source_ref", "status", "notes", "payee_key", "rule_id", "updated_at"];
const RULES_HEADER = ["rule_id", "match_type", "pattern", "category", "created_by", "active", "updated_at"];
const DENIALS = new Set(["needs_reauth", "server_not_connected", "blocked_by_policy", "approval_required", "not_in_manifest", "selection_required", "not_granted", "capability_disabled"]);
const VIEWS = ["overview", "spending", "net-worth", "cards", "bills", "options"];

const S = { month: null, txnFilter: "", sheetId: null, sheetNote: "", choices: [], tabs: {}, tabAt: {}, tabErr: {}, ind: null, indAt: null, indErr: null, servers: null };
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
const sheetErr = (tabs = CORE_TABS) => { const t = tabs.find((x) => S.tabErr[x]); return t ? errHtml({ ...S.tabErr[t], server: SHEETS }, S.tabAt[t]) : ""; };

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
  $("dlgForm").innerHTML = `<h2>${esc(title)}</h2>${fields.map((f) => f.type === "note" ? `<p class="note">${esc(f.text)}</p>`
    : f.type === "checkbox" ? `<label class="check"><input type="checkbox" name="${esc(f.name)}"${f.checked ? " checked" : ""}> ${esc(f.label)}</label>`
    : `<label>${esc(f.label)}${
    f.options ? `<select name="${esc(f.name)}">${f.options.map((o) => `<option${o === f.value ? " selected" : ""}>${esc(o)}</option>`).join("")}</select>`
    : `<input name="${esc(f.name)}" type="${f.type || "text"}" value="${esc(f.value ?? "")}"${f.type === "number" ? ` step="any" min="${f.min ?? 0}"` : ""}${f.max ? ` max="${f.max}"` : ""}${f.required ? " required" : ""}>`}</label>`).join("")}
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

// ---- Graphics (Night): tiles, rings, area chart, donut, icons ----
const SERIES = ["#2dd4a7", "#4f8cff", "#f5b84b", "#ff7a8a", "#a78bfa", "#5eead4"];
const C = { tile: "#121821", tile2: "#18202b", line: "#222c39", ink: "#eef2f7", mute: "#8b97a8", bad: "#ff6b7d", amber: "#f5b84b" };
const CARD_FACES = [["#1e3a8a", "#0f172a"], ["#f97316", "#7c2d12"], ["#0f766e", "#064e3b"], ["#7c3aed", "#312e81"], ["#be185d", "#4c0519"], ["#334155", "#0f172a"]];
const ICONS = {
  cart: '<path d="M3 4h2l2 11h10l2-8H6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="9" cy="19" r="1.6" fill="currentColor"/><circle cx="16" cy="19" r="1.6" fill="currentColor"/>',
  bowl: '<path d="M3 11h18a9 9 0 0 1-18 0z M8 7c0-2 2-2 2-4 M13 7c0-2 2-2 2-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  home: '<path d="M3 11 12 4l9 7v9H3z M9 20v-6h6v6" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>',
  car: '<path d="M4 16v-4l2-5h12l2 5v4z M4 16v3 M20 16v3 M4 12h16" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><circle cx="8" cy="14" r="1.3" fill="currentColor"/><circle cx="16" cy="14" r="1.3" fill="currentColor"/>',
  bag: '<path d="M5 8h14l-1 12H6z M9 8a3 3 0 0 1 6 0" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>',
  bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>',
  heart: '<path d="M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.5A4 4 0 0 1 19 10c0 5.5-7 10-7 10z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>',
  shield: '<path d="M12 3 5 6v5c0 4.5 3 8 7 10 4-2 7-5.5 7-10V6z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>',
  plane: '<path d="M10 14 3 12l1-2 7 1 4-6h2l-2 7 5 1 1-2h1.5l-1 4-.5 1-4 .5-7 1-2 3H6l1-4z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
  gift: '<path d="M4 10h16v10H4z M3 7h18v3H3z M12 7v13 M12 7c-2-4-6-3-5 0 M12 7c2-4 6-3 5 0" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>',
  book: '<path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z M4 21V5 M8 7h7" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>',
  dots: '<circle cx="6" cy="12" r="1.8" fill="currentColor"/><circle cx="12" cy="12" r="1.8" fill="currentColor"/><circle cx="18" cy="12" r="1.8" fill="currentColor"/>',
};
const iconSvg = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ICONS.dots}</svg>`;
const iconTile = (name, colour) => `<div class="ic" style="background:color-mix(in srgb,${colour} 16%,transparent);color:${colour}">${iconSvg(name)}</div>`;
const tile = (title, sub, body, span = 12, cls = "") =>
  `<section class="tile s${span}${cls ? ` ${cls}` : ""}">${title ? `<h2>${esc(title)}</h2>` : ""}${sub ? `<div class="mute">${sub}</div>` : ""}${body}</section>`;
function ring(r, frac, colour, width) {
  const c = 2 * Math.PI * r, f = Math.max(0, Math.min(1, Number.isFinite(frac) ? frac : 0));
  if (f === 0) return ""; // a zero-length arc with round caps would still draw a dot
  return `<circle class="ring-arc" r="${r}" fill="none" stroke="${colour}" stroke-width="${width}" stroke-dasharray="${(c * f).toFixed(2)} ${c.toFixed(2)}" stroke-linecap="round" transform="rotate(-90)"/>`;
}
const compactINR = (n) => { const a = Math.abs(n), s = n < 0 ? "−" : "";
  return a >= 1e7 ? `${s}₹${(a / 1e7).toFixed(2)}Cr` : a >= 1e5 ? `${s}₹${(a / 1e5).toFixed(2)}L` : a >= 1e3 ? `${s}₹${(a / 1e3).toFixed(1)}K` : `${s}₹${Math.round(a)}`; };

let observers = [];
function areaChart(svgEl, points) {
  if (!svgEl) return;
  const draw = () => {
    const W = svgEl.clientWidth, H = svgEl.clientHeight;
    if (!W || !points.length) { svgEl.innerHTML = ""; return; }
    const v = points.map((p) => p.value), small = W < 520;
    let lo = Math.min(...v), hi = Math.max(...v);
    const padV = (hi - lo) * 0.08 || Math.abs(hi) * 0.05 || 1; lo -= padV; hi += padV;
    const x = (i) => (points.length < 2 ? W / 2 : 12 + (i * (W - 24)) / (points.length - 1));
    const y = (n) => 12 + (1 - (n - lo) / (hi - lo)) * (H - 40);
    const pts = v.map((n, i) => [x(i), y(n)]);
    const line = points.length < 2 ? `M12,${pts[0][1]} L${W - 12},${pts[0][1]}`
      : pts.map((p, i) => { if (!i) return `M${p[0]},${p[1]}`; const q = pts[i - 1], cx = (q[0] + p[0]) / 2; return `C${cx},${q[1]} ${cx},${p[1]} ${p[0]},${p[1]}`; }).join(" ");
    const first = points.length < 2 ? 12 : x(0), lastX = points.length < 2 ? W - 12 : x(points.length - 1);
    const end = pts.at(-1);
    svgEl.innerHTML = `<defs><linearGradient id="areaFill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${SERIES[0]}" stop-opacity=".35"/><stop offset="1" stop-color="${SERIES[0]}" stop-opacity="0"/></linearGradient></defs>
      ${[0, 0.5, 1].map((f) => `<line x1="0" x2="${W}" y1="${12 + f * (H - 40)}" y2="${12 + f * (H - 40)}" stroke="${C.line}" stroke-dasharray="3 5"/>`).join("")}
      <path d="${line} L${lastX},${H - 28} L${first},${H - 28}Z" fill="url(#areaFill)"/>
      <path d="${line}" fill="none" stroke="${SERIES[0]}" stroke-width="3" stroke-linecap="round"/>
      ${points.map((p, i) => `<circle cx="${pts[i][0]}" cy="${pts[i][1]}" r="${i === points.length - 1 ? 6 : 3}" fill="${i === points.length - 1 ? C.tile : SERIES[0]}" stroke="${SERIES[0]}" stroke-width="${i === points.length - 1 ? 3 : 0}"><title>${esc(p.label)}: ${esc(formatINR(p.value))}</title></circle>`).join("")}
      <text x="${Math.min(end[0], W - 4)}" y="${Math.max(14, end[1] - 14)}" text-anchor="end" font-size="13" font-weight="700" fill="${C.ink}">${esc(formatINR(points.at(-1).value))}</text>
      ${points.map((p, i) => ((small && i % 2 && i !== points.length - 1) || (points.length > 8 && i % Math.ceil(points.length / 6) && i !== points.length - 1)) ? ""
        : `<text x="${x(i)}" y="${H - 8}" text-anchor="${i === 0 ? "start" : i === points.length - 1 ? "end" : "middle"}" font-size="12" fill="${C.mute}">${esc(p.label)}</text>`).join("")}`;
  };
  const ro = new ResizeObserver(draw); ro.observe(svgEl); observers.push(ro);
}
function donut(svgEl, items) {
  if (!svgEl) return;
  const parts = items.filter((i) => Number.isFinite(i.value) && i.value > 0);
  const total = parts.reduce((s, i) => s + i.value, 0);
  const R = 58, c = 2 * Math.PI * R;
  let off = 0;
  svgEl.innerHTML = `<g transform="translate(75 75)"><circle r="${R}" fill="none" stroke="${C.tile2}" stroke-width="18"/>
    ${parts.map((p, i) => { const f = p.value / total, gap = parts.length > 1 ? 2 : 0;
      const s = `<circle r="${R}" fill="none" stroke="${SERIES[i % SERIES.length]}" stroke-width="18" stroke-dasharray="${Math.max(0, c * f - gap).toFixed(2)} ${c.toFixed(2)}" stroke-dashoffset="${(-c * off).toFixed(2)}" transform="rotate(-90)"><title>${esc(p.label)}: ${esc(formatINR(p.value))}</title></circle>`;
      off += f; return s; }).join("")}
    <text text-anchor="middle" y="-2" font-size="13" fill="${C.mute}">${parts.length} type${parts.length === 1 ? "" : "s"}</text>
    <text text-anchor="middle" y="18" font-size="17" font-weight="800" fill="${C.ink}">${esc(total ? compactINR(total) : "—")}</text></g>`;
}
const legend = (items) => { const total = items.reduce((s, i) => s + (i.value > 0 ? i.value : 0), 0) || 1;
  return `<div class="legend">${items.filter((i) => i.value > 0).map((i, k) => `<div><i style="background:${SERIES[k % SERIES.length]}"></i><span>${esc(i.label)}</span><span>${((i.value / total) * 100).toFixed(0)}%</span></div>`).join("")}</div>`; };

// ---- Views ----
function figures() {
  const today = todayLocal();
  const nwAll = rows("NetWorth_Snapshots");
  const auto = nwAll.filter((r) => String(r.source).toLowerCase() !== "manual");
  const manual = manualAssets(nwAll);
  const series = netWorthSeries(auto, rows("Liability_Snapshots"));
  const last = series.at(-1), prev = series.at(-2);
  const snap = latestSnapshot(auto);
  let net = null, assets = null, liab = null, invested = null, source = "";
  if (S.ind && Number.isFinite(num(S.ind.total_networth))) {
    net = num(S.ind.total_networth); assets = num(S.ind.total_current_value); liab = num(S.ind.liabilities?.total);
    invested = num(S.ind.total_invested); source = `INDmoney, ${hhmm(S.indAt)}`;
  } else if (last) { net = last.net; assets = last.assets; liab = last.liabilities; invested = snap?.invested ?? null; source = `Sheet snapshot ${dmy(last.date)}`; }
  if (net !== null) net += manual.total;
  const dues = upcomingDues(rows("Card_Statements"), rows("Bills"), rows("Accounts"), today);
  return { today, auto, manual, series, last, prev, snap, net, assets, liab, invested, source, dues };
}
function allocation(f) {
  const live = S.ind?.investments?.map((i) => ({ asset_class: i.asset_type, invested: num(i.invested_value), current_value: num(i.current_value) }));
  const items = [...(live || f.snap?.byClass || []), ...f.manual.items.map((m) => ({ ...m, manual: true }))]
    .sort((a, b) => (Number.isNaN(b.current_value) ? -1 : b.current_value) - (Number.isNaN(a.current_value) ? -1 : a.current_value));
  const total = items.reduce((s, i) => s + (Number.isNaN(i.current_value) ? 0 : i.current_value), 0);
  const src = live ? `INDmoney, ${hhmm(S.indAt)}` : f.snap ? `Sheet snapshot ${dmy(f.snap.date)}` : "";
  return { items, total, src };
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
function reminderText(d) {
  if (d.overdue) return "Overdue · pay in your bank's app or INDmoney";
  if (d.kind === "card") return `Card bill · ${esc(dmy(d.due_date))}`;
  const b = rows("Bills").find((x) => x.bill_id === d.id);
  const r = b?.calendar_event_id && b?.todoist_task_id ? "reminders in Calendar and Todoist" : b?.calendar_event_id ? "Calendar reminder" : b?.todoist_task_id ? "Todoist reminder" : "no reminder yet";
  return `Bill · ${esc(dmy(d.due_date))} · ${r}`;
}
function dueRow(d) {
  const n = d.overdue ? `<b>${-d.days_left}</b><small>days late</small>` : d.days_left === 0 ? `<b>0</b><small>today</small>` : `<b>${d.days_left}</b><small>day${d.days_left === 1 ? "" : "s"}</small>`;
  return `<div class="due${d.overdue ? " overdue" : ""}"><div class="d">${n}</div><div><b style="font-size:15px">${esc(d.name)}</b><div class="mute">${reminderText(d)}</div></div><div class="amt">${esc(formatINR(d.amount))}</div></div>`;
}
function changeChip(f) {
  if (!f.last || !f.prev) return `<span class="chip dim">Change shows after two snapshots</span>`;
  const ch = f.last.net - f.prev.net, pct = f.prev.net ? (ch / Math.abs(f.prev.net)) * 100 : null;
  return `<span class="chip${ch < 0 ? " bad" : ""}">${ch < 0 ? "▼" : "▲"} ${esc(formatINR(Math.abs(ch)))}${pct === null ? "" : ` · ${Math.abs(pct).toFixed(1)}%`} since ${esc(dmy(f.prev.date))}</span>`;
}
function cardFace(c, i) {
  const st = c.statement, u = c.utilization, [g1, g2] = CARD_FACES[i % CARD_FACES.length];
  const pill = !st ? `<span class="pill">${c.last ? `Last bill ${esc(formatINR(c.last.amount))} · due ${esc(c.last.due_date)}` : "No open bill"}</span>` : st.overdue ? `<span class="pill late">Overdue ${-st.days_left} day${st.days_left === -1 ? "" : "s"}</span>`
    : `<span class="pill">${esc(formatINR(st.amount_left))} due ${st.days_left === 0 ? "today" : `in ${st.days_left} day${st.days_left === 1 ? "" : "s"}`}</span>`;
  const label = u === null ? "Add the credit limit to see how much is used" : `${(u * 100).toFixed(0)}% of ${formatINR(c.limit)} limit used`;
  return `<div class="cc" style="background:linear-gradient(135deg,${g1},${g2})"><div class="cr"><div><div style="font-weight:700">${esc(c.name)}</div><div class="num">•••• ${esc(c.last4 || "")}</div></div><div class="chipgfx"></div></div>
    <div class="cr"><div><div style="font-size:12px;opacity:.8">Outstanding</div><div class="owe">${esc(formatINR(c.outstanding))}</div>${pill}</div>
    <svg width="64" height="64" viewBox="-32 -32 64 64" role="img" aria-label="${esc(label)}"><circle r="26" fill="none" stroke="rgb(255 255 255/.22)" stroke-width="7"/>${u === null ? "" : ring(26, u, u > 0.3 ? C.amber : "#fff", 7)}<text text-anchor="middle" y="5" font-size="14" font-weight="800" fill="#fff">${u === null ? "—" : `${(u * 100).toFixed(0)}%`}</text></svg></div></div>`;
}
function viewOverview(f) {
  const al = allocation(f);
  return `${errHtml(S.indErr, S.indAt)}${sheetErr()}<div class="grid">
  ${tile("Net worth", `${esc(f.source || "no data yet")}${f.manual.total ? ` · incl. ${esc(formatINR(f.manual.total))} manual` : ""}`,
    `<div style="display:flex;flex-wrap:wrap;gap:12px;align-items:center;margin-top:10px"><div class="big">${esc(f.net === null ? "—" : formatINR(f.net))}</div>${changeChip(f)}</div>
    <div class="fig" id="area"><svg role="img" aria-label="Net worth over time, from the Sheet's monthly snapshots"></svg></div>
    ${f.series.length < 2 ? `<p class="note">The chart fills in as monthly snapshots are added.</p>` : ""}
    <div class="kpis"><div><span class="mute">Investments</span><b>${esc(f.assets === null ? "—" : formatINR(f.assets))}</b></div><div><span class="mute">You owe</span><b>${esc(f.liab === null ? "—" : formatINR(f.liab))}</b></div><div><span class="mute">Invested</span><b>${esc(f.invested === null || !Number.isFinite(f.invested) ? "—" : formatINR(f.invested))}</b></div></div>`, 8, "hero")}
  ${tile("Where it's invested", al.total ? `Share of ${esc(formatINR(al.total))} · ${esc(al.src)}` : "No snapshot yet",
    `<div class="ringrow"><svg id="donut" width="150" height="150" viewBox="0 0 150 150" role="img" aria-label="Allocation by asset type"></svg>${legend(al.items.map((i) => ({ label: i.asset_class, value: i.current_value })))}</div>`, 4)}
  ${overviewSpending()}
  ${tile("Coming up", "Next 14 days", f.dues.length ? `<div class="tl">${f.dues.map(dueRow).join("")}</div>` : `<p class="note">${S.tabs.Card_Statements ? "Nothing due in the next 14 days." : "Waiting for the Sheet…"}</p>`, 5)}
  </div>`;
}
function viewNetWorth(f) {
  const targets = new Map(rows("Config").filter((r) => String(r.key).startsWith("target_")).map((r) => [r.key.slice(7), num(r.value)]));
  const al = allocation(f), total = al.total || 1;
  return `${errHtml(S.indErr, S.indAt)}${sheetErr()}<div class="grid">
  ${tile("Where the money is", esc(al.src || "No snapshot yet"), `<div class="ringrow"><svg id="donut" width="150" height="150" viewBox="0 0 150 150" role="img" aria-label="Allocation by asset type"></svg>${legend(al.items.map((i) => ({ label: i.asset_class, value: i.current_value })))}</div>`, 5)}
  ${tile("By asset, against your targets", f.manual.items.length ? "Manual entries are carried forward until you change them" : "",
    `<table class="stack"><thead><tr><th>Asset</th><th class="n">Invested</th><th class="n">Now</th><th>Share</th><th class="n">Target</th></tr></thead><tbody>
    ${al.items.map((i, k) => { const share = Number.isNaN(i.current_value) ? 0 : (i.current_value / total) * 100; const t = targets.get(i.asset_class);
      const drift = t === undefined ? "" : ` (${share - t >= 0 ? "+" : ""}${(share - t).toFixed(1)} pts)`;
      return `<tr><td>${esc(i.asset_class)}${i.manual ? ' <span class="mute">manual</span>' : ""}</td><td class="n">${esc(i.invested ? formatINR(i.invested) : "—")}</td><td class="n">${esc(formatINR(i.current_value))}</td>
      <td>${share.toFixed(1)}%<div class="track"><i style="width:${Math.min(100, share).toFixed(1)}%;background:${SERIES[k % SERIES.length]}"></i>${t === undefined ? "" : `<b style="left:${Math.min(100, t)}%"></b>`}</div></td><td class="n${t !== undefined && Math.abs(share - t) > 5 ? " trouble" : ""}">${t === undefined ? "—" : `${t}%${drift}`}</td></tr>`; }).join("")}
    </tbody></table>${al.items.length ? "" : '<p class="note">No snapshot yet. Ask Claude for a “monthly finance review”.</p>'}
    <div class="row"><button type="button" data-act="add-asset" class="primary">Add manual asset</button><button type="button" data-act="targets">Set target %</button></div>`, 7)}
  </div>`;
}
function viewCards(f) {
  const cards = cardView(rows("Accounts"), rows("Card_Statements"), rows("Liability_Snapshots"), f.today);
  const liDate = rows("Liability_Snapshots").reduce((m, r) => (r.snapshot_date > m ? r.snapshot_date : m), "");
  return `${sheetErr()}<div class="grid">${tile("Credit cards", `Outstanding from the Sheet's ${esc(dmy(liDate) || "latest")} snapshot. Paying happens in your bank's app or INDmoney; record it here.`,
    `<div class="cards" id="cards">${cards.map((c, i) => `<div class="ccw">${cardFace(c, i)}
      <div class="row">${c.statement ? `<button type="button" class="primary" data-act="pay" data-id="${esc(c.account_id)}">Mark paid</button>` : ""}<button type="button" data-act="edit-card" data-id="${esc(c.account_id)}">Edit card</button></div></div>`).join("")}</div>
    ${cards.length ? "" : `<p class="note">${S.tabs.Accounts ? "No active cards in Accounts." : "Waiting for the Sheet…"}</p>`}`)}</div>`;
}
function viewBills() {
  const bills = rows("Bills");
  const inactive = (b) => /^(no|n|false|0)$/i.test(b.active);
  return `${sheetErr()}<div class="grid">${tile("Bills", "Monthly bills get a repeating Calendar event (reminders 3 days and 1 day before) and a repeating Todoist task.",
    `<div class="list">${bills.map((b, i) => { const has = b.calendar_event_id && b.todoist_task_id; const monthly = String(b.frequency || "monthly").toLowerCase() === "monthly";
      const status = has ? "Calendar and Todoist" : b.calendar_event_id ? "Calendar only" : b.todoist_task_id ? "Todoist only" : "No reminders";
      return `<div class="item">${iconTile(categoryIcon(b.name), SERIES[i % SERIES.length])}<div><b>${esc(b.name)}</b>${inactive(b) ? ' <span class="chip dim">inactive</span>' : ""}
        <div class="mute">Day ${esc(b.due_day)}, ${esc(b.frequency || "monthly")} · ${status}</div></div><div class="amt">${esc(formatINR(num(b.amount)))}</div>
        <div class="row"><button type="button" data-act="edit-bill" data-id="${esc(b.bill_id)}">Edit</button>${!has && monthly && !inactive(b) ? `<button type="button" data-act="remind" data-id="${esc(b.bill_id)}">Create reminders</button>` : ""}</div></div>`; }).join("")}</div>
    ${bills.length ? "" : `<p class="note">${S.tabs.Bills ? "No bills yet." : "Waiting for the Sheet…"}</p>`}
    <div class="row"><button type="button" class="primary" data-act="add-bill">Add bill</button></div>`)}</div>`;
}
function viewOptions() {
  const link = S.sheetId ? `https://docs.google.com/spreadsheets/d/${encodeURIComponent(S.sheetId)}/edit` : "";
  const servers = S.servers ? S.servers.map((s) => `<tr><td>${esc(s.server)}</td><td>${esc(s.authStatus === "needs_reauth" ? "Reconnect in claude.ai Settings → Connectors" : s.authStatus === "connected" ? "Connected" : "Asks on first use")}</td></tr>`).join("") : "";
  return `<div class="grid">${tile("Your Sheet", "Edits made in the Sheet show here within 5 minutes, or press Refresh.",
    `${link ? `<p><a href="${link}">Open Personal Finance (Master) in Google Sheets</a></p>` : `<p class="note">No Sheet chosen.</p>`}
    <div class="row"><button type="button" data-act="change-sheet">Use a different Sheet</button><button type="button" data-act="targets">Set target %</button></div>
    <p class="note" style="margin-top:20px">This page stores only your Sheet's ID, privately for you. Every figure comes from the Sheet or INDmoney.</p>`, 6)}
  ${servers ? tile("Connectors", "", `<table><tbody>${servers}</tbody></table>`, 6) : ""}</div>`;
}
function viewPickSheet() {
  return `<div class="grid">${tile("Choose your Sheet", esc(S.sheetNote), `${S.choices.map((c) => `<div class="row"><button type="button" data-act="pick" data-id="${esc(c.id)}">${esc(c.title)} (${esc(c.id.slice(0, 8))}…)</button></div>`).join("")}
  <div class="row"><button type="button" data-act="change-sheet">Paste a Sheet link</button></div>`)}</div>`;
}

// ---- Spending (Phase 3) ----
const monthLabel = (month) => { const [y, m] = month.split("-").map(Number); const d = new Date(y, m - 1, 1);
  return d.toLocaleDateString("en-IN", y === Number(todayLocal().slice(0, 4)) ? { month: "long" } : { month: "long", year: "numeric" }); };
const shiftMonth = (month, by) => { let [y, m] = month.split("-").map(Number); m += by; while (m < 1) { m += 12; y -= 1; } while (m > 12) { m -= 12; y += 1; } return `${y}-${String(m).padStart(2, "0")}`; };
const spendData = (month) => ({ m: monthSpending(rows("Transactions"), rows("Categories"), month), queue: toSortQueue(rows("Transactions")) });
const accountName = (id) => rows("Accounts").find((a) => a.account_id === id)?.name || id || "";
const suggestion = (t) => (String(t.notes || "").match(/^suggested:\s*(.+)$/i) || [])[1]?.trim() || "";
function spendTitle(m, queue) {
  const parts = [`Spent ${formatINR(m.total)}${m.budget === null ? "" : ` of ${formatINR(m.budget)} budget`} in ${monthLabel(m.month)}`];
  if (queue.length) parts.push(`${queue.length} to sort`);
  return parts.join(" · ");
}
function budgetRing(m, size = 140) {
  const r = size / 2 - 14, frac = m.budget ? m.total / m.budget : 0, over = m.budget !== null && m.total > m.budget;
  const label = m.budget === null ? "No budget set" : `${Math.round(frac * 100)}% of budget used`;
  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img" aria-label="${esc(label)}"><g transform="translate(${size / 2} ${size / 2})"><circle r="${r}" fill="none" stroke="${C.tile2}" stroke-width="14"/>${ring(r, frac, over ? C.bad : SERIES[0], 14)}
    <text text-anchor="middle" y="-4" font-size="22" font-weight="800" fill="${over ? C.bad : C.ink}">${m.budget === null ? "—" : `${Math.round(frac * 100)}%`}</text><text text-anchor="middle" y="16" font-size="12" fill="${C.mute}">${m.budget === null ? "no budget" : "of budget"}</text></g></svg>`;
}
function catRow(c, i) {
  const col = c.over ? C.bad : SERIES[i % SERIES.length];
  const max = Math.max(c.spent, c.budget || 0) || 1, f = Math.max(0, c.spent) / max;
  return `<div class="cat${c.over ? " over" : ""}">${iconTile(categoryIcon(c.category), col)}<div><div style="font-weight:600;font-size:14px">${esc(c.category)}${c.over ? ' <span class="chip bad" style="padding:1px 7px;font-size:11px">over</span>' : ""}</div>
    <div class="track"><i style="width:${(f * 100).toFixed(1)}%;background:${col}"></i>${c.budget ? `<b style="left:${Math.min(100, (c.budget / max) * 100).toFixed(1)}%"></b>` : ""}</div></div>
    <div class="v${c.over ? " trouble" : ""}">${esc(formatINR(c.spent))}<small>${c.budget === null ? "no budget" : `of ${esc(formatINR(c.budget))}`}</small></div></div>`;
}
function sortStrip(queue, link) {
  if (!queue.length) return `<div class="strip"><span class="mute">Nothing to sort. New payments arrive with the weekly run.</span></div>`;
  const amount = queue.reduce((s, t) => s + (num(t.amount) || 0), 0);
  return `<div class="strip"><span><b>${queue.length} to sort</b> <span class="mute">· ${esc(formatINR(amount))}</span></span>${link
    ? `<a href="#spending" class="mute" style="font-weight:700;color:var(--ink)">Sort on the Spending tab →</a>` : `<button type="button" class="primary" data-act="sort" data-id="${esc(queue[0].txn_id)}">Sort now</button>`}</div>`;
}
function overviewSpending() {
  if (!S.tabs.Transactions) return tile("Spending", "", `<div class="strip"><span class="mute">${S.tabErr.Transactions ? "Your Sheet has no Transactions tab yet. Ask Claude to “update my finance sheet”." : "Waiting for the Sheet…"}</span></div>`, 7);
  if (!rows("Transactions").length) return tile("Spending", "", `<div class="strip"><span class="mute">Spending appears after the first weekly run. Ask Claude for a “weekly spending check”.</span></div>`, 7);
  const { m, queue } = spendData(monthOf(todayLocal()));
  return tile("Spent this month", `${esc(formatINR(m.total))}${m.budget === null ? "" : ` of ${esc(formatINR(m.budget))}`} · ${esc(monthLabel(m.month))}`,
    `<div class="ringrow" style="align-items:flex-start">${budgetRing(m)}<div class="cats" style="flex:1;min-width:220px">${m.byCategory.slice(0, 4).map(catRow).join("") || '<p class="note">No sorted spending this month yet.</p>'}</div></div>${sortStrip(queue, true)}`, 7);
}
function txnItem(t, i) {
  const credit = String(t.direction).toLowerCase() === "credit", ignored = t.status === "ignored";
  const what = t.status === "review" ? '<span class="chip dim">not sorted</span>' : ignored ? '<span class="chip dim">ignored</span>' : esc(t.category);
  return `<div class="item"${ignored ? ' style="opacity:.55"' : ""}>${iconTile(categoryIcon(t.category), SERIES[i % SERIES.length])}<div><b>${esc(t.merchant || t.payee_key || "Unknown")}</b>
    <div class="mute">${esc(dmy(t.txn_date))} · ${esc(accountName(t.account_id))} · ${what}${t.source === "statement" ? ' <span class="chip dim">statement</span>' : ""}${t.notes && !suggestion(t) ? ` · ${esc(t.notes)}` : ""}</div></div>
    <div class="amt${credit ? "" : ""}"${credit ? ` style="color:${SERIES[0]}"` : ""}>${credit ? "+" : ""}${esc(formatINR(num(t.amount)))}</div>
    <div class="row"><button type="button" data-act="edit-txn" data-id="${esc(t.txn_id)}">Edit</button>${ignored
      ? `<button type="button" data-act="restore" data-id="${esc(t.txn_id)}">Restore</button>` : `<button type="button" data-act="ignore" data-id="${esc(t.txn_id)}">Ignore</button>`}</div></div>`;
}
function viewSpending() {
  if (!S.tabs.Transactions) return `<div class="grid">${tile("Spending", "", `<div class="err">${S.tabErr.Transactions ? "Your Sheet has no Transactions tab yet. Ask Claude to “update my finance sheet”, then press Refresh." : "Waiting for the Sheet…"}</div>`)}</div>`;
  const month = S.month || monthOf(todayLocal());
  const { m, queue } = spendData(month);
  const list = rows("Transactions").filter((t) => monthOf(t.txn_date) === month && (!S.txnFilter || (S.txnFilter === "__review" ? t.status === "review" : t.category === S.txnFilter)))
    .sort((a, b) => String(b.txn_date).localeCompare(String(a.txn_date)));
  const cats = [...new Set(rows("Transactions").filter((t) => monthOf(t.txn_date) === month && t.category).map((t) => t.category))].sort();
  return `${sheetErr(SPEND_TABS)}<div class="grid">
  ${tile("", "", `<div class="row" style="margin:0 0 6px;align-items:center;justify-content:space-between"><button type="button" data-act="month" data-id="-1" aria-label="Previous month">‹</button><h2 style="margin:0">${esc(monthLabel(month))}</h2><button type="button" data-act="month" data-id="1" aria-label="Next month">›</button></div>
    <div class="ringrow" style="justify-content:center">${budgetRing(m)}</div>
    <div class="kpis"><div><span class="mute">Needs</span><b>${esc(formatINR(m.groups.needs))}</b></div><div><span class="mute">Wants</span><b>${esc(formatINR(m.groups.wants))}</b></div><div><span class="mute">Not sorted yet</span><b>${esc(formatINR(m.unsorted))}</b></div></div>
    <div class="row"><button type="button" data-act="budgets">Set budgets</button><button type="button" data-act="add-txn">Add transaction</button></div>`, 5)}
  ${tile("By category", "Spent = payments minus refunds. Ignored entries are left out.", `<div class="cats" style="margin-top:12px">${m.byCategory.map(catRow).join("")}
    ${m.unsorted ? `<div class="catu">${iconTile("dots", C.mute)}<div><div style="font-weight:600;font-size:14px">Not sorted yet</div><div class="mute">Sort these below to place them</div></div><div class="v">${esc(formatINR(m.unsorted))}</div></div>` : ""}</div>
    ${m.byCategory.length || m.unsorted ? "" : '<p class="note">No spending recorded for this month.</p>'}
    ${m.notSpending.length ? `<p class="note" style="margin-top:16px">Not counted as spending: ${m.notSpending.map((n) => `${esc(n.category)} ${esc(formatINR(n.net))}`).join(" · ")}</p>` : ""}`, 7)}
  ${tile("To sort", "All months, oldest first. Sorting a payee teaches the weekly run.", `${sortStrip(queue, false)}<div class="list">${queue.map((t, i) => `<div class="item">${iconTile("dots", SERIES[i % SERIES.length])}<div><b>${esc(t.merchant || t.payee_key)}</b>
      <div class="mute">${esc(dmy(t.txn_date))} · ${esc(accountName(t.account_id))}${suggestion(t) ? ` · suggested ${esc(suggestion(t))}` : ""}</div></div><div class="amt">${esc(formatINR(num(t.amount)))}</div>
      <div class="row"><button type="button" class="primary" data-act="sort" data-id="${esc(t.txn_id)}">Sort</button><button type="button" data-act="ignore" data-id="${esc(t.txn_id)}">Ignore</button></div></div>`).join("")}</div>`, 12)}
  ${tile(`Transactions in ${monthLabel(month)}`, "", `<label style="margin-top:12px;max-width:320px">Show<select id="txnFilter"><option value="">All</option><option value="__review"${S.txnFilter === "__review" ? " selected" : ""}>Not sorted</option>${cats.map((c) => `<option${S.txnFilter === c ? " selected" : ""}>${esc(c)}</option>`).join("")}</select></label>
    <div class="list">${list.map(txnItem).join("")}</div>${list.length ? "" : '<p class="note">No transactions for this month.</p>'}`, 12)}
  </div>`;
}
async function sortTxn(btn, id) {
  const t = rows("Transactions").find((r) => r.txn_id === id);
  if (!t || t.status !== "review") return say("That entry is already sorted. Refreshing.");
  const names = rows("Categories").map((c) => c.category).filter(Boolean);
  const sug = suggestion(t);
  const v = await openForm(`Sort ${formatINR(num(t.amount))} to ${t.merchant || t.payee_key}`, [
    { type: "note", text: `${dmy(t.txn_date)} · ${accountName(t.account_id)}${sug ? ` · suggested ${sug}` : ""}` },
    { name: "category", label: "Category", options: names, value: names.includes(sug) ? sug : names[0] },
    { name: "remember", label: `Remember this payee (${t.payee_key || "this payee"}) for next time`, type: "checkbox", checked: Boolean(t.payee_key) }], "Save");
  if (!v) return;
  const remember = Boolean(v.remember) && Boolean(t.payee_key);
  const siblings = remember ? samePayeeReview(rows("Transactions"), t.payee_key, t.txn_id) : []; // captured before the Sheet re-reads
  return run(btn, "Saving…", async () => {
    const ruleId = remember ? makeId("rule", crypto.getRandomValues(new Uint8Array(6))) : "";
    const changes = { category: v.category, status: "confirmed", rule_id: ruleId };
    if (!(await saveRow("Transactions", t, changes))) return false;
    if (remember) await appendRow("Payee_Rules", S.tabs.Payee_Rules?.header?.length ? S.tabs.Payee_Rules.header : RULES_HEADER,
      { rule_id: ruleId, match_type: "payee", pattern: t.payee_key, category: v.category, created_by: "site", active: "yes" });
    for (const [i, sib] of siblings.entries()) {
      say(`Sorting ${i + 1} of ${siblings.length} more from this payee…`);
      await saveRow("Transactions", sib, changes);
    }
  });
}
async function editTxn(btn, id) {
  const t = rows("Transactions").find((r) => r.txn_id === id);
  if (!t) return say("That entry moved. Refreshing.");
  const names = ["", ...rows("Categories").map((c) => c.category).filter(Boolean)];
  const rule = t.rule_id ? rows("Payee_Rules").find((r) => r.rule_id === t.rule_id) : null;
  const v = await openForm(`Edit ${t.merchant || t.payee_key} · ${formatINR(num(t.amount))}`, [
    { type: "note", text: `${dmy(t.txn_date)} · ${accountName(t.account_id)}` },
    { name: "category", label: "Category (empty = not sorted)", options: names, value: t.category },
    { name: "notes", label: "Notes", value: t.notes },
    ...(t.status === "auto" && rule ? [{ name: "rule", label: `Also change the rule for this payee (${rule.pattern})?`, type: "checkbox" }] : [])]);
  if (!v) return;
  const changes = {};
  if (v.category !== t.category) { changes.category = v.category; if (t.status !== "ignored") changes.status = v.category ? "confirmed" : "review"; }
  if (v.notes !== t.notes) changes.notes = v.notes;
  if (!Object.keys(changes).length) return say("Nothing changed.");
  return run(btn, "Saving…", async () => {
    if (!(await saveRow("Transactions", t, changes))) return false;
    if (v.rule && rule && v.category && v.category !== rule.category) await saveRow("Payee_Rules", rule, { category: v.category });
  });
}
async function addTxn(btn) {
  const names = rows("Categories").map((c) => c.category).filter(Boolean);
  const accounts = rows("Accounts");
  const v = await openForm("Add a transaction", [
    { name: "txn_date", label: "Date", type: "date", value: todayLocal(), required: true },
    { name: "amount", label: "Amount (₹)", type: "number", min: 1, required: true },
    { name: "direction", label: "Type", options: ["debit", "credit"], value: "debit" },
    { name: "merchant", label: "Paid to (or from, for a refund)", required: true },
    { name: "category", label: "Category", options: names, value: names[0] },
    { name: "account", label: "Paid with", options: ["Cash", ...accounts.map((a) => a.name)], value: "Cash" }], "Add");
  if (!v || !(num(v.amount) > 0)) return;
  const acct = accounts.find((a) => a.name === v.account);
  return run(btn, "Adding…", () => appendRow("Transactions", S.tabs.Transactions?.header?.length ? S.tabs.Transactions.header : TXN_HEADER, {
    txn_id: makeId("txn", crypto.getRandomValues(new Uint8Array(6))), txn_date: v.txn_date, amount: num(v.amount), direction: v.direction,
    account_id: acct ? acct.account_id : "cash", merchant: v.merchant.trim(), category: v.category, source: "manual", source_ref: "",
    status: "confirmed", notes: "", payee_key: v.merchant.trim().toLowerCase().split(/\s+/).join(" "), rule_id: "" }));
}
async function editBudgets(btn) {
  const cats = rows("Categories").filter((c) => c.group === "needs" || c.group === "wants");
  const v = await openForm("Monthly budgets (₹, empty = none)", cats.map((c) => { const sug = suggestBudget(rows("Transactions"), c.category, todayLocal());
    return { name: c.category, label: `${c.category}${sug ? ` · suggested ${formatINR(sug)}` : ""}`, type: "number", value: c.monthly_budget }; }));
  if (!v) return;
  const changed = cats.filter((c) => String(v[c.category] ?? "") !== String(c.monthly_budget ?? ""));
  if (!changed.length) return say("Nothing changed.");
  return run(btn, "Saving budgets…", async () => {
    for (const c of changed) await saveRow("Categories", c, { monthly_budget: v[c.category] === "" ? "" : num(v[c.category]) });
  });
}

function view() { const h = location.hash.slice(1); return VIEWS.includes(h) ? h : "overview"; }
function render() {
  const v = view();
  document.querySelectorAll("nav a").forEach((a) => { if (a.getAttribute("href") === `#${v}`) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); });
  if (!mcp) { $("main").innerHTML = `<div class="err">Connectors are not available in this view. Open this page in claude.ai, signed in.</div>`; $("main").dataset.ready = ""; return; }
  if (!S.sheetId) { $("main").innerHTML = S.sheetNote ? viewPickSheet() : '<p class="note">Looking for your Sheet…</p>'; if (S.sheetNote) $("main").dataset.ready = ""; return; }
  const f = figures();
  $("title").textContent = v === "spending" && S.tabs.Transactions ? (() => { const d = spendData(S.month || monthOf(f.today)); return spendTitle(d.m, d.queue); })() : titleText(f);
  const at = Math.min(...TABS.map((t) => S.tabAt[t] || Infinity));
  $("sync").textContent = `Sheet read ${Number.isFinite(at) ? hhmm(at) : "…"}${S.indAt ? ` · INDmoney ${hhmm(S.indAt)}` : ""}`;
  observers.forEach((o) => o.disconnect()); observers = [];
  $("main").innerHTML = { overview: viewOverview, spending: viewSpending, "net-worth": viewNetWorth, cards: viewCards, bills: viewBills, options: viewOptions }[v](f);
  if (v === "overview") areaChart($("area")?.querySelector("svg"), f.series.map((s) => ({ label: dmy(s.date), value: s.net })));
  if (v === "overview" || v === "net-worth") donut($("donut"), allocation(f).items.map((i) => ({ label: i.asset_class, value: i.current_value })));
  if (TABS.every((t) => S.tabs[t] || S.tabErr[t])) $("main").dataset.ready = "";
}

// ---- Actions ----
async function act(btn) {
  const a = btn.dataset.act, id = btn.dataset.id, today = todayLocal();
  if (a === "allow") return allow(btn.dataset.server);
  if (a === "pick") return saveSheetId(id);
  if (a === "month") { S.month = shiftMonth(S.month || monthOf(today), Number(id)); S.txnFilter = ""; return render(); }
  if (a === "sort") return sortTxn(btn, id);
  if (a === "edit-txn") return editTxn(btn, id);
  if (a === "add-txn") return addTxn(btn);
  if (a === "budgets") return editBudgets(btn);
  if (a === "ignore" || a === "restore") {
    const t = rows("Transactions").find((r) => r.txn_id === id);
    if (!t) return say("That entry moved. Refreshing.");
    const status = a === "ignore" ? "ignored" : t.category ? "confirmed" : "review";
    return run(btn, a === "ignore" ? "Ignoring…" : "Restoring…", () => saveRow("Transactions", t, { status }));
  }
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
document.addEventListener("change", (e) => { if (e.target.id === "txnFilter") { S.txnFilter = e.target.value; render(); } });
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
