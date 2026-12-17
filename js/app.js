// Punto de entrada de Mi cartera: estado en memoria, formularios, eventos, auto-refresco y ciclo de renderizado

import { esc, eur, fmtDate, qtyF, round, todayStr, uid } from "./format.js";
import { blank, createDemoSeed, loadState, normalize, saveState } from "./state.js";
import { compute, isEmptyState, recordRemunSnapshot, recordSnapshot } from "./calc.js";
import { clearChartRegistry, handleChartPointer } from "./charts.js";
import { exportData, mergeState } from "./sync.js";
import { fetchLiveQuotes, needsAutoQuoteRefresh, setApiKey, setManualPrice } from "./quotes.js";
import {
  getLastIbkrSync, getWorkerUrl, isAutoSyncEnabled, isIbkrConfigured,
  setAutoSyncEnabled, setIbkrQueryId, setIbkrToken, setIbkrUseSecrets,
  setWorkerKey, setWorkerUrl, syncIbkrFlex, testWorkerConnection
} from "./ibkr.js";
import {
  bankBalanceByCategory, fetchAllBanksAndCashflows, fetchBankBalance, fetchCheckingCashflows,
  fetchSpanishBanks, handleBankCallbackIfPresent, hasBankAccounts, loadBank,
  needsAutoBankRefresh, needsAutoCashflowRefresh, removeBankAccount,
  setBankAccountCategory, setMovementKind, startBankAuth, syncSecretBankAccounts,
  upsertBankAccount
} from "./bank.js";
import { buildXlsx, csvDiv, csvOps, csvTrf, saveFile } from "./export.js";
import {
  opsListHtml, projOut, remunOutHtml, trfListHtml,
  viewBanco, viewInversiones, viewMas, viewRemun, viewResumen
} from "./ui.js";

let state = loadState();
let tab = "resumen";
const ctx = {
  quoting: false,
  quoteMsg: "",
  ibkrSyncing: false,
  ibkrMsg: "",
  workerMsg: "",
  syncMsg: "",
  wipeArmed: false,
  allocMode: "asset",
  invTab: "cartera",
  bank: loadBank(),
  bankBusy: false,
  bankMsg: "",
  bankCountry: "ES",
  bankQuery: "Trade Republic",
  bankAccUid: "",
  bankMovDir: "all",
  bankMovLimit: "5",
  bankAspsps: [],
  bankPendingAccounts: [],
  bankPendingMeta: null
};

let fOps = { q: "", year: "", asset: "", kind: "", sort: "date-desc" };
let fTrf = { q: "", year: "", kind: "" };

let editing = null; // { kind: "op"|"div"|"trf"|"goal", id, side?, trfKind? }
let delArmed = false;
let lastSrc = "price";
let toastTimer = null;

function showToast(msg, isErr = false) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.toggle("err-t", isErr);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3800);
}

function persist(withSnapshot = false) {
  if (withSnapshot) recordSnapshot(state, compute(state));
  saveState(state);
}

async function refreshApp() {
  try {
    if ("serviceWorker" in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
    }
    if (window.caches) {
      const ks = await caches.keys();
      await Promise.all(ks.map((k) => caches.delete(k)));
    }
  } catch (e) {}
  location.reload();
}

function render() {
  clearChartRegistry();
  const c = compute(state);
  const accEl = document.getElementById("acc");
  if (accEl) accEl.textContent = `${state.defaults.platform || "IBKR"} · ${fmtDate(todayStr())}`;

  const html = tab === "resumen"
    ? viewResumen(state, c, ctx)
    : tab === "inv"
      ? viewInversiones(state, c, ctx, fOps, fTrf)
      : tab === "banco"
        ? viewBanco(state, c, ctx)
        : tab === "remun"
          ? viewRemun(state, c, ctx)
          : viewMas(state, c, ctx);

  const isWide = tab === "resumen" || (tab === "inv" && ctx.invTab === "cartera");
  document.getElementById("app").innerHTML = `<div class="wrap${isWide ? " wide" : ""}">${html}</div>`;
  document.querySelectorAll("#nav button").forEach((b) => {
    const active = b.dataset.tab === tab;
    b.classList.toggle("on", active);
    if (active) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
}

function val(id) {
  return (document.getElementById(id) || {}).value || "";
}

function num(id) {
  return parseFloat(String(val(id)).replace(",", "."));
}

function setVal(id, v) {
  const el = document.getElementById(id);
  if (el) el.value = String(v);
}

function fail(m) {
  const el = document.getElementById("f-err");
  if (el) el.textContent = m;
}

function currentHoldingFor(asset, excludeOpId) {
  const tmpOps = excludeOpId ? state.ops.filter((o) => o.id !== excludeOpId) : state.ops;
  const c = compute({ ...state, ops: tmpOps });
  const found = c.assets.find((a) => a.asset === asset);
  return found ? found.qty : 0;
}

function openSheet(kind, id = null) {
  lastSrc = "price";
  delArmed = false;
  const d = state.defaults;
  let h = "";

  if (kind === "op") {
    const o = id ? state.ops.find((x) => x.id === id) : null;
    const side = o ? o.side : "buy";
    editing = { kind: "op", id: id || null, side };
    const assets = Array.from(new Set(state.ops.concat(state.dividends).map((x) => x.asset)));
    h = `<h3>${o ? "Editar operación" : "Nueva operación"}</h3>` +
      '<div class="pills full" role="group" aria-label="Tipo de operación">' +
        `<button type="button" data-side="buy" class="${side === "buy" ? "on" : ""}">Compra</button>` +
        `<button type="button" data-side="sell" class="${side === "sell" ? "on" : ""}">Venta</button>` +
      "</div>" +
      `<label class="f">Fecha<input id="f-date" type="date" value="${o ? o.date : todayStr()}"></label>` +
      `<label class="f">Activo<input id="f-asset" list="assets" autocomplete="off" value="${esc(o ? o.asset : d.asset)}" placeholder="Por ejemplo, VWCE"></label>` +
      `<datalist id="assets">${assets.map((a) => `<option value="${esc(a)}">`).join("")}</datalist>` +
      '<div class="two">' +
        `<label class="f">Cantidad<input id="f-qty" type="number" inputmode="decimal" step="any" min="0" value="${o ? o.qty : ""}"></label>` +
        `<label class="f">Precio (€)<input id="f-price" type="number" inputmode="decimal" step="any" min="0" value="${o ? o.price : ""}"></label>` +
      "</div>" +
      `<label class="f">Importe neto (€), cantidad × precio<input id="f-netin" type="number" inputmode="decimal" step="any" min="0" value="${o ? String(+(o.qty * o.price).toFixed(4)) : ""}"></label>` +
      '<div class="note" id="f-hint">Escribe la cantidad y el importe neto para calcular el precio, o viceversa.</div>' +
      '<div class="two">' +
        `<label class="f">Comisión (€)<input id="f-fee" type="number" inputmode="decimal" step="any" min="0" value="${o ? o.fee : d.fee}"></label>` +
        `<label class="f">Plataforma<input id="f-platform" value="${esc(o ? o.platform : d.platform)}"></label>` +
      "</div>" +
      `<label class="f">Tipo de activo<input id="f-type" value="${esc(o ? o.type : d.type)}"></label>` +
      `<label class="f">Nota (opcional)<input id="f-note" maxlength="200" autocomplete="off" value="${esc(o ? o.note : "")}"></label>` +
      '<div class="preview"><span id="f-total-lbl">Bruto (neto + comisión)</span><span id="f-total">0,00 €</span></div>';
  } else if (kind === "div") {
    const dv = id ? state.dividends.find((x) => x.id === id) : null;
    editing = { kind: "div", id: id || null };
    const assets = Array.from(new Set(state.ops.concat(state.dividends).map((x) => x.asset)));
    h = `<h3>${dv ? "Editar dividendo" : "Nuevo dividendo"}</h3>` +
      `<label class="f">Fecha de cobro<input id="f-date" type="date" value="${dv ? dv.date : todayStr()}"></label>` +
      `<label class="f">Activo<input id="f-asset" list="assets" autocomplete="off" value="${esc(dv ? dv.asset : d.asset)}" placeholder="Por ejemplo, AGGH"></label>` +
      `<datalist id="assets">${assets.map((a) => `<option value="${esc(a)}">`).join("")}</datalist>` +
      '<div class="two">' +
        `<label class="f">Importe bruto (€)<input id="f-amount" type="number" inputmode="decimal" step="any" min="0" value="${dv ? dv.amount : ""}"></label>` +
        `<label class="f">Retención / impuesto (€)<input id="f-tax" type="number" inputmode="decimal" step="any" min="0" value="${dv ? dv.tax : 0}"></label>` +
      "</div>" +
      `<label class="f">Plataforma<input id="f-platform" value="${esc(dv ? dv.platform : d.platform)}"></label>` +
      `<label class="f">Nota (opcional)<input id="f-note" maxlength="200" autocomplete="off" value="${esc(dv ? dv.note : "")}"></label>` +
      '<div class="preview"><span>Neto recibido en efectivo</span><span id="f-total">0,00 €</span></div>';
  } else if (kind === "trf") {
    const t = id ? state.transfers.find((x) => x.id === id) : null;
    const trfKind = t ? t.kind : "deposit";
    editing = { kind: "trf", id: id || null, trfKind };
    h = `<h3>${t ? "Editar transferencia" : "Nueva transferencia"}</h3>` +
      '<div class="pills full" role="group" aria-label="Tipo de transferencia">' +
        `<button type="button" data-trfkind="deposit" class="${trfKind === "deposit" ? "on" : ""}">Ingreso</button>` +
        `<button type="button" data-trfkind="withdrawal" class="${trfKind === "withdrawal" ? "on" : ""}">Retirada</button>` +
      "</div>" +
      `<label class="f">Fecha<input id="f-date" type="date" value="${t ? t.date : todayStr()}"></label>` +
      `<label class="f">Cantidad (€)<input id="f-amount" type="number" inputmode="decimal" step="any" min="0" value="${t ? t.amount : ""}"></label>` +
      `<label class="f">Plataforma<input id="f-platform" value="${esc(t ? t.platform : d.platform)}"></label>` +
      `<label class="f">Nota (opcional)<input id="f-note" maxlength="200" autocomplete="off" value="${esc(t ? t.note : "")}"></label>`;
  } else {
    const g = id && state.goal && !state.goal.off ? state.goal : null;
    editing = { kind: "goal", id: g ? "goal" : null };
    h = `<h3>${g ? "Editar meta" : "Fijar una meta"}</h3>` +
      `<label class="f">Nombre (opcional)<input id="f-gname" maxlength="60" autocomplete="off" value="${esc(g ? g.name : "")}" placeholder="Por ejemplo, fondo de emergencia o entrada de piso"></label>` +
      `<label class="f">Importe objetivo (€)<input id="f-amount" type="number" inputmode="decimal" step="any" min="0" value="${g ? g.amount : ""}"></label>` +
      `<label class="f">Fecha objetivo<input id="f-date" type="date" min="${todayStr()}" value="${g ? g.date : ""}"></label>` +
      '<p class="note">La meta se compara con el valor liquidativo neto de tu cartera: posiciones más efectivo.</p>';
  }

  h += '<div class="err" id="f-err" role="alert"></div>' +
    '<div class="row"><button type="button" class="btn ghost" data-act="close">Cancelar</button><button type="button" class="btn" data-act="save">Guardar</button></div>' +
    (editing.id ? '<button type="button" class="btn danger wide" data-act="del" id="f-del">Eliminar</button>' : "");

  const sh = document.getElementById("sheet");
  sh.innerHTML = h;
  document.getElementById("overlay").hidden = false;
  updateTotal();

  const firstId = kind === "op" ? "f-asset" : "f-amount";
  const first = document.getElementById(firstId);
  if (first && !id) setTimeout(() => { try { first.focus(); } catch (e) {} }, 60);
}

function closeSheet() {
  document.getElementById("overlay").hidden = true;
  editing = null;
}

function syncFields(src) {
  const q = num("f-qty");
  const p = num("f-price");
  const n = num("f-netin");
  if (src === "price") {
    lastSrc = "price";
    if (q > 0 && p > 0) setVal("f-netin", round(q * p, 4));
  } else if (src === "net") {
    lastSrc = "net";
    if (q > 0 && n > 0) setVal("f-price", round(n / q, 6));
  } else if (lastSrc === "net") {
    if (q > 0 && n > 0) setVal("f-price", round(n / q, 6));
  } else if (q > 0 && p > 0) {
    setVal("f-netin", round(q * p, 4));
  }
}

function updateTotal() {
  const el = document.getElementById("f-total");
  if (!el || !editing) return;
  if (editing.kind === "div") {
    const amt = num("f-amount");
    const tax = num("f-tax");
    const net = (isFinite(amt) ? amt : 0) - (isFinite(tax) ? tax : 0);
    el.textContent = eur.format(Math.max(0, net));
    return;
  }
  if (editing.kind !== "op") return;
  const q = num("f-qty");
  const p = num("f-price");
  const f = num("f-fee");
  const nt = num("f-netin");
  const base = (lastSrc === "net" && nt > 0) ? nt : (isFinite(q) && isFinite(p) ? q * p : 0);
  const fee = isFinite(f) ? f : 0;
  const isSell = editing.side === "sell";
  const lbl = document.getElementById("f-total-lbl");
  if (lbl) lbl.textContent = isSell ? "Neto recibido (venta − comisión)" : "Bruto (compra + comisión)";
  el.textContent = eur.format(isSell ? Math.max(0, base - fee) : base + fee);

  const hint = document.getElementById("f-hint");
  if (hint) {
    if (isSell) {
      const asset = val("f-asset").trim();
      const held = asset ? currentHoldingFor(asset, editing.id) : 0;
      if (asset) {
        hint.textContent = held > 0
          ? `Tienes ${qtyF.format(held)} participaciones disponibles de este activo.`
          : "No hay participaciones abiertas registradas para este activo.";
      } else {
        hint.textContent = "Indica el activo y la cantidad vendida.";
      }
    } else {
      hint.textContent = "Escribe la cantidad y el importe neto para calcular el precio, o viceversa.";
    }
  }
}

function saveGoal() {
  const amount = num("f-amount");
  const date = val("f-date");
  const name = val("f-gname").trim().slice(0, 60);
  if (!(amount > 0)) return fail("El importe de la meta debe ser mayor que 0.");
  if (!date) return fail("Elige la fecha objetivo.");
  if (date <= todayStr()) return fail("La fecha objetivo debe ser posterior a hoy.");
  state.goal = { name, amount, date, u: Date.now() };
  persist(false);
  closeSheet();
  render();
  showToast("Meta guardada.");
}

function save() {
  if (!editing) return;
  if (editing.kind === "goal") return saveGoal();

  const date = val("f-date");
  const platform = val("f-platform").trim();
  if (!date) return fail("Elige una fecha.");
  if (!platform) return fail("Escribe la plataforma.");

  if (editing.kind === "op") {
    const asset = val("f-asset").trim();
    const type = val("f-type").trim() || "ETF";
    const qty = num("f-qty");
    let price = num("f-price");
    const fee = num("f-fee");
    const netv = num("f-netin");
    if (lastSrc === "net" && qty > 0 && netv > 0) price = netv / qty;
    if (!asset) return fail("Escribe el nombre del activo.");
    if (!(qty > 0)) return fail("La cantidad debe ser mayor que 0.");
    if (!(price > 0)) return fail("El precio debe ser mayor que 0.");
    if (!(fee >= 0)) return fail("Escribe la comisión (0 si no hay).");

    const rec = {
      id: editing.id || uid(),
      side: editing.side === "sell" ? "sell" : "buy",
      platform,
      type,
      date,
      asset,
      qty,
      price,
      fee,
      note: val("f-note").trim().slice(0, 200),
      u: Date.now()
    };
    if (editing.id) state.ops = state.ops.map((x) => (x.id === editing.id ? rec : x));
    else state.ops.push(rec);
    state.defaults = { platform, type, asset, fee };
  } else if (editing.kind === "div") {
    const asset = val("f-asset").trim();
    const amount = num("f-amount");
    const tax = num("f-tax");
    if (!asset) return fail("Escribe el nombre del activo.");
    if (!(amount > 0)) return fail("El importe bruto debe ser mayor que 0.");
    if (!(tax >= 0) || tax > amount) return fail("La retención debe estar entre 0 y el importe bruto.");
    const rec = {
      id: editing.id || uid(),
      platform,
      date,
      asset,
      amount,
      tax,
      note: val("f-note").trim().slice(0, 200),
      u: Date.now()
    };
    if (editing.id) state.dividends = state.dividends.map((x) => (x.id === editing.id ? rec : x));
    else state.dividends.push(rec);
    state.defaults.platform = platform;
  } else {
    const amount = num("f-amount");
    if (!(amount > 0)) return fail("La cantidad debe ser mayor que 0.");
    const rec = {
      id: editing.id || uid(),
      kind: editing.trfKind === "withdrawal" ? "withdrawal" : "deposit",
      platform,
      date,
      amount,
      note: val("f-note").trim().slice(0, 200),
      u: Date.now()
    };
    if (editing.id) state.transfers = state.transfers.map((x) => (x.id === editing.id ? rec : x));
    else state.transfers.push(rec);
    state.defaults.platform = platform;
  }

  persist(true);
  closeSheet();
  render();
  showToast("Cambios guardados.");
}

function del() {
  if (!editing || !editing.id) return;
  const b = document.getElementById("f-del");
  if (!delArmed) {
    delArmed = true;
    b.textContent = "Pulsa otra vez para eliminar";
    return;
  }
  if (editing.kind === "goal") {
    state.goal = { off: true, u: Date.now() };
    persist(false);
    closeSheet();
    render();
    showToast("Meta eliminada.");
    return;
  }
  state.deleted[editing.id] = Date.now();
  if (editing.kind === "op") state.ops = state.ops.filter((x) => x.id !== editing.id);
  else if (editing.kind === "div") state.dividends = state.dividends.filter((x) => x.id !== editing.id);
  else state.transfers = state.transfers.filter((x) => x.id !== editing.id);
  persist(true);
  closeSheet();
  render();
  showToast("Registro eliminado.");
}

function applyFilter() {
  const q = document.getElementById("fq");
  const y = document.getElementById("fyear");
  const a = document.getElementById("fasset");
  const k = document.getElementById("fkind");
  const s = document.getElementById("fsort");
  const inOps = tab === "inv" && ctx.invTab === "ops";
  const inTrf = tab === "inv" && ctx.invTab === "trf";
  if (inOps) {
    if (q) fOps.q = q.value;
    if (y) fOps.year = y.value;
    if (a) fOps.asset = a.value;
    if (k) fOps.kind = k.value;
    if (s) fOps.sort = s.value;
  } else if (inTrf) {
    if (q) fTrf.q = q.value;
    if (y) fTrf.year = y.value;
    if (k) fTrf.kind = k.value;
  }
  const box = document.getElementById("listbox");
  if (box) box.innerHTML = inOps ? opsListHtml(state, fOps) : trfListHtml(state, fTrf);
}

function readJsonFile(file, cb) {
  const r = new FileReader();
  r.onload = () => {
    try {
      const d = JSON.parse(r.result);
      if (!d || !Array.isArray(d.ops) || !Array.isArray(d.transfers)) throw new Error("formato");
      cb(normalize(d));
    } catch (e) {
      showToast("Ese archivo no es válido para Mi cartera.", true);
    }
  };
  r.readAsText(file);
}

function importJson(file) {
  readJsonFile(file, (d) => {
    if (!isEmptyState(state) && !window.confirm("Se reemplazarán los datos actuales por los del archivo. ¿Continuar?")) return;
    state = d;
    persist(false);
    render();
    showToast("Datos restaurados correctamente.");
  });
}

function syncFromFile(file) {
  readJsonFile(file, (d) => {
    const r = mergeState(state, d);
    persist(true);
    const parts = [];
    if (r.add) parts.push(`${r.add} nuevo${r.add === 1 ? "" : "s"}`);
    if (r.upd) parts.push(`${r.upd} actualizado${r.upd === 1 ? "" : "s"}`);
    if (r.del) parts.push(`${r.del} borrado${r.del === 1 ? "" : "s"}`);
    ctx.syncMsg = parts.length
      ? `Cambios traídos: ${parts.join(", ")}. Ahora guarda el archivo actualizado.`
      : "No había cambios nuevos en el archivo. Guarda el archivo actualizado si quieres dejarlo al día.";
    render();
    showToast(parts.length ? `Sincronizado: ${parts.join(", ")}.` : "Sin cambios nuevos.");
  });
}

async function runQuotes(silent = false) {
  if (ctx.quoting) return;
  ctx.quoting = true;
  if (!silent) { ctx.quoteMsg = ""; render(); }
  const res = await fetchLiveQuotes(state);
  ctx.quoting = false;
  if (!silent || res.ok.length) {
    ctx.quoteMsg = silent ? "" : res.msg;
    persist(false);
    render();
  }
}

async function runIbkrSync(silent = false) {
  if (ctx.ibkrSyncing) return false;
  ctx.ibkrSyncing = true;
  if (!silent) { ctx.ibkrMsg = ""; render(); }
  const res = await syncIbkrFlex(state);
  ctx.ibkrSyncing = false;
  if (!silent) {
    ctx.ibkrMsg = res.msg;
    persist(false);
    render();
    showToast(res.msg, !res.ok);
  } else if (res.ok && res.added > 0) {
    persist(false);
    render();
    showToast(res.msg);
  }
  return res.ok;
}

async function runFullRefresh() {
  if (ctx.quoting || ctx.ibkrSyncing) return;
  ctx.ibkrMsg = "";
  ctx.quoteMsg = "";
  if (isIbkrConfigured()) {
    await runIbkrSync(false);
  }
  if (compute(state).assets.length) {
    await runQuotes(false);
  }
}

async function runRefreshEverything() {
  if (ctx.quoting || ctx.ibkrSyncing || ctx.bankBusy) return;
  ctx.ibkrMsg = "";
  ctx.quoteMsg = "";
  ctx.bankMsg = "";
  if (isIbkrConfigured()) await runIbkrSync(false);
  if (compute(state).assets.length) await runQuotes(false);
  if (hasBankAccounts(ctx.bank)) await runBankRefresh(false, true);
}

async function runTestWorker() {
  ctx.workerMsg = "Probando conexión…";
  render();
  const res = await testWorkerConnection();
  ctx.workerMsg = res.msg;
  if (res.ok && res.hasBankAccountSecret) {
    const synced = await syncSecretBankAccounts(ctx.bank);
    ctx.bank = synced.bank;
  }
  render();
  showToast(res.msg, !res.ok);
}

async function runBankSearch() {
  if (ctx.bankBusy) return;
  const inp = document.getElementById("bank-search");
  const sel = document.getElementById("bank-country");
  if (inp) ctx.bankQuery = inp.value.trim();
  if (sel) ctx.bankCountry = sel.value || "ES";
  ctx.bankBusy = true;
  ctx.bankMsg = "";
  render();
  const res = await fetchSpanishBanks(ctx.bankQuery, ctx.bankCountry);
  ctx.bankBusy = false;
  ctx.bankAspsps = res.aspsps || [];
  ctx.bankMsg = res.ok
    ? (ctx.bankAspsps.length ? "" : `No se encontraron bancos en ${ctx.bankCountry} con «${ctx.bankQuery}». Prueba cambiando de país (ES / DE) o dejando el campo vacío.`)
    : res.msg;
  render();
}

async function runBankConnect(aspspName, country = "ES") {
  if (ctx.bankBusy) return;
  ctx.bankBusy = true;
  ctx.bankMsg = "Iniciando autorización oficial PSD2…";
  render();
  const res = await startBankAuth(aspspName, country);
  if (!res.ok) {
    ctx.bankBusy = false;
    ctx.bankMsg = res.msg;
    render();
    showToast(res.msg, true);
  }
}

function syncRemunSnapshot() {
  const bal = bankBalanceByCategory(ctx.bank, "savings");
  if (bal !== null && recordRemunSnapshot(state, bal)) {
    persist(false);
  }
}

async function runBankRefresh(silent = false, includeCashflow = false) {
  if (ctx.bankBusy) return;
  ctx.bankBusy = true;
  if (!silent) { ctx.bankMsg = ""; render(); }
  const res = await fetchAllBanksAndCashflows(ctx.bank, state.bankRules, includeCashflow);
  ctx.bank = res.bank;
  syncRemunSnapshot();
  ctx.bankBusy = false;
  const fullMsg = [res.msg, res.cfErr].filter(Boolean).join(" ");
  if (!silent) {
    ctx.bankMsg = (res.ok && !res.cfErr) ? "" : fullMsg;
    render();
    showToast(fullMsg || "Banco actualizado.", !res.ok || Boolean(res.cfErr));
  } else if (res.anyOk || res.expired || includeCashflow) {
    render();
  }
}

async function initBankAndAutoRefresh() {
  // 1. Procesar retorno de autorización bancaria PSD2 si venimos del banco / Enable Banking
  const cb = await handleBankCallbackIfPresent();
  if (cb) {
    ctx.bank = cb.bank || loadBank();
    ctx.bankPendingAccounts = cb.needsSelection ? (cb.accounts || []) : [];
    ctx.bankPendingMeta = cb.pendingMeta || null;
    ctx.bankMsg = cb.msg;
    if (cb.needsSelection || !cb.ok) tab = "mas";
    render();
    showToast(cb.msg, !cb.ok);
  }

  if (!getWorkerUrl() || !isAutoSyncEnabled()) return;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;

  // 2. Si IBKR está configurado y han pasado > 15 min, sincronizar en segundo plano
  if (isIbkrConfigured() && (Date.now() - getLastIbkrSync() > 15 * 60 * 1000)) {
    await runIbkrSync(true);
  }

  // 3. Si los precios tienen > 5 min de antigüedad, actualizarlos automáticamente
  if (needsAutoQuoteRefresh(state, 5 * 60 * 1000)) {
    await runQuotes(true);
  }

  // 4. Sincronizar lista de cuentas guardadas en Cloudflare (EB_ACCOUNTS) y refrescar saldos si tienen > 6 h
  if (!cb) {
    const prevKey = JSON.stringify((ctx.bank.accounts || []).map((a) => `${a.uid}|${a.label}`));
    const synced = await syncSecretBankAccounts(ctx.bank);
    if (synced.ok) {
      ctx.bank = synced.bank;
      const nextKey = JSON.stringify((ctx.bank.accounts || []).map((a) => `${a.uid}|${a.label}`));
      if (nextKey !== prevKey) render();
    }
    if (needsAutoBankRefresh(ctx.bank)) {
      await runBankRefresh(true, needsAutoCashflowRefresh(ctx.bank));
    } else if (needsAutoCashflowRefresh(ctx.bank)) {
      const cf = await fetchCheckingCashflows(ctx.bank, state.bankRules);
      ctx.bank = cf.bank;
      if (cf.anyOk) render();
    }
  }
}

function loadDemo() {
  const demo = createDemoSeed();
  state = normalize(demo);
  persist(true);
  render();
  showToast("Datos de ejemplo cargados.");
}

// ---------- Eventos globales ----------
document.addEventListener("click", (e) => {
  if (e.target.id === "overlay") { closeSheet(); return; }

  const sideBtn = e.target.closest("[data-side]");
  if (sideBtn && editing && editing.kind === "op") {
    editing.side = sideBtn.dataset.side;
    document.querySelectorAll("#sheet [data-side]").forEach((b) => b.classList.toggle("on", b.dataset.side === editing.side));
    updateTotal();
    return;
  }

  const trfKindBtn = e.target.closest("[data-trfkind]");
  if (trfKindBtn && editing && editing.kind === "trf") {
    editing.trfKind = trfKindBtn.dataset.trfkind;
    document.querySelectorAll("#sheet [data-trfkind]").forEach((b) => b.classList.toggle("on", b.dataset.trfkind === editing.trfKind));
    return;
  }

  const allocBtn = e.target.closest("[data-alloc]");
  if (allocBtn) {
    ctx.allocMode = allocBtn.dataset.alloc;
    render();
    return;
  }

  const bankAccBtn = e.target.closest("[data-bankacc]");
  if (bankAccBtn) {
    ctx.bankAccUid = bankAccBtn.dataset.bankacc || "";
    window.scrollTo(0, 0);
    render();
    return;
  }

  const bankDirBtn = e.target.closest("[data-bankdir]");
  if (bankDirBtn) {
    ctx.bankMovDir = bankDirBtn.dataset.bankdir || "all";
    render();
    return;
  }

  const bankLimBtn = e.target.closest("[data-banklimit]");
  if (bankLimBtn) {
    ctx.bankMovLimit = bankLimBtn.dataset.banklimit || "5";
    render();
    return;
  }

  const subBtn = e.target.closest("[data-subtab]");
  if (subBtn) {
    ctx.invTab = subBtn.dataset.subtab;
    window.scrollTo(0, 0);
    render();
    return;
  }

  const t = e.target.closest("[data-tab],[data-act]");
  if (!t) return;
  if (t.dataset.tab) {
    tab = t.dataset.tab;
    ctx.wipeArmed = false;
    window.scrollTo(0, 0);
    render();
    return;
  }

  const a = t.dataset.act;
  if (a === "new-op") openSheet("op");
  else if (a === "new-div") openSheet("div");
  else if (a === "new-trf") openSheet("trf");
  else if (a === "edit-op") openSheet("op", t.dataset.id);
  else if (a === "edit-div") openSheet("div", t.dataset.id);
  else if (a === "edit-trf") openSheet("trf", t.dataset.id);
  else if (a === "close") closeSheet();
  else if (a === "save") save();
  else if (a === "del") del();
  else if (a === "seed") loadDemo();
  else if (a === "quotes") runQuotes(false);
  else if (a === "sync-ibkr") runIbkrSync(false);
  else if (a === "sync-all") runFullRefresh();
  else if (a === "sync-everything") runRefreshEverything();
  else if (a === "test-worker") runTestWorker();
  else if (a === "bank-cat") {
    ctx.bank = setBankAccountCategory(ctx.bank, t.dataset.uid || "", t.dataset.label || "", t.dataset.cat);
    syncRemunSnapshot();
    render();
    showToast(t.dataset.cat === "savings" ? "Movida a Cuenta remunerada." : "Movida a Banco.");
  } else if (a === "remun-snap-save") {
    const dt = val("remun-snap-date");
    const bal = num("remun-snap-bal");
    if (!dt || !isFinite(bal) || bal < 0) {
      showToast("Indica una fecha y un saldo válido (≥ 0).", true);
      return;
    }
    recordRemunSnapshot(state, bal, dt);
    persist(false);
    render();
    showToast(`Saldo del ${fmtDate(dt)} guardado (${eur.format(bal)}).`);
  }
  else if (a === "bank-search") runBankSearch();
  else if (a === "bank-connect") runBankConnect(t.dataset.aspsp, t.dataset.country || ctx.bankCountry || "ES");
  else if (a === "bank-reauth") {
    const aspsp = t.dataset.aspsp || "";
    const cc = t.dataset.country || "ES";
    if (aspsp) runBankConnect(aspsp, cc);
    else { tab = "mas"; render(); runBankSearch(); }
  } else if (a === "bank-refresh") runBankRefresh(false, false);
  else if (a === "bank-refresh-full") runBankRefresh(false, true);
  else if (a === "bank-set-kind") {
    const nextKind = t.dataset.kind || "normal";
    const res = setMovementKind(ctx.bank, state, t.dataset.uid || "", t.dataset.txid || "", nextKind);
    if (res.ok) {
      ctx.bank = res.bank;
      persist(false);
      render();
      const msg = res.kind === "internal"
        ? `Excluido como traspaso interno (${res.counterparty}).`
        : res.kind === "refund"
          ? `Marcado como reembolso: descuenta de gastos (${res.counterparty}).`
          : `Vuelve a contar en el mes (${res.counterparty}).`;
      showToast(msg);
    }
  } else if (a === "bank-rules-save") {
    const parseKw = (raw) => Array.from(new Set(String(raw || "").split(",").map((s) => s.trim().slice(0, 40)).filter((s) => s.length >= 2))).slice(0, 30);
    state.bankRules.keywords = parseKw(val("bank-rules-kw"));
    state.bankRules.refundKeywords = parseKw(val("bank-rules-ref"));
    state.bankRulesU = Date.now();
    persist(false);
    showToast("Reglas guardadas. Recalculando mes…");
    runBankRefresh(false, true);
  }
  else if (a === "bank-pick-acc") {
    const meta = ctx.bankPendingMeta || {};
    ctx.bank = upsertBankAccount(ctx.bank, {
      uid: t.dataset.uid || "",
      label: t.dataset.label || meta.aspspName || "Cuenta bancaria",
      aspspName: meta.aspspName || "",
      country: meta.country || ctx.bankCountry || "ES",
      currency: t.dataset.ccy || "EUR",
      validUntil: meta.validUntil || "",
      expired: false,
      pendingSecret: true
    });
    ctx.bankPendingAccounts = [];
    ctx.bankPendingMeta = null;
    fetchBankBalance(ctx.bank, t.dataset.uid).then((r) => {
      ctx.bank = r.bank;
      ctx.bankMsg = r.ok ? "" : r.msg;
      render();
      showToast(r.msg, !r.ok);
    });
  } else if (a === "bank-remove") {
    ctx.bank = removeBankAccount(ctx.bank, t.dataset.uid || "", t.dataset.label || "");
    ctx.bankMsg = "Cuenta bancaria quitada de este dispositivo.";
    render();
    showToast("Cuenta bancaria quitada.");
  }
  else if (a === "refresh-app") refreshApp();
  else if (a === "goal") openSheet("goal", state.goal && !state.goal.off ? "goal" : null);
  else if (a === "clear-filters") {
    fOps = { q: "", year: "", asset: "", kind: "", sort: "date-desc" };
    fTrf = { q: "", year: "", kind: "" };
    render();
  } else if (a === "wipe") {
    if (!ctx.wipeArmed) { ctx.wipeArmed = true; render(); return; }
    ctx.wipeArmed = false;
    const gone = state.deleted;
    state.ops.concat(state.transfers, state.dividends).forEach((r) => { gone[r.id] = Date.now(); });
    const hadGoal = state.goal && !state.goal.off;
    state = blank();
    state.deleted = gone;
    if (hadGoal) state.goal = { off: true, u: Date.now() };
    persist(false);
    render();
    showToast("Todos los datos han sido borrados.");
  } else if (a === "sync-save") {
    saveFile("mi-cartera-sync.json", JSON.stringify(exportData(state), null, 2));
  } else if (a === "sync-pick") {
    const sp = document.getElementById("sync-file");
    if (sp) sp.click();
  } else if (a === "imp-json") {
    const inp = document.getElementById("imp-file");
    if (inp) inp.click();
  } else if (a === "exp-xlsx") {
    saveFile("mi-cartera.xlsx", buildXlsx(state));
  } else if (a === "exp-ops") {
    saveFile("operaciones.csv", csvOps(state));
  } else if (a === "exp-trf") {
    saveFile("transferencias.csv", csvTrf(state));
  } else if (a === "exp-div") {
    saveFile("dividendos.csv", csvDiv(state));
  }
});

document.addEventListener("input", (e) => {
  const id = e.target.id;
  if (id === "f-qty") syncFields("qty");
  else if (id === "f-price") syncFields("price");
  else if (id === "f-netin") syncFields("net");
  if (["f-qty", "f-price", "f-fee", "f-netin", "f-asset", "f-amount", "f-tax"].includes(id)) updateTotal();
  if (id === "fq") applyFilter();

  const pk = e.target.dataset && e.target.dataset.proj;
  if (pk) {
    const raw = e.target.value;
    if (raw === "") return;
    let pv = parseFloat(String(raw).replace(",", "."));
    if (!isFinite(pv)) return;
    const lim = { contrib: [0, 1000000], ret: [-20, 30], years: [1, 40], fee: [0, 1000] }[pk];
    pv = Math.min(lim[1], Math.max(lim[0], pv));
    if (pk === "years") pv = Math.round(pv);
    state.proj[pk] = pv;
    state.projU = Date.now();
    persist(false);
    const box = document.getElementById("projout");
    if (box) box.innerHTML = projOut(state, compute(state));
  }

  const rk = e.target.dataset && e.target.dataset.remun;
  if (rk && rk !== "startDate") {
    const raw = e.target.value;
    if (raw === "") return;
    let rv = parseFloat(String(raw).replace(",", "."));
    if (!isFinite(rv)) return;
    const lim = { rate: [0, 25], taxPct: [0, 50] }[rk];
    rv = Math.min(lim[1], Math.max(lim[0], rv));
    state.remun[rk] = rv;
    state.remunU = Date.now();
    persist(false);
    const box = document.getElementById("remunout");
    if (box) box.innerHTML = remunOutHtml(state, bankBalanceByCategory(ctx.bank, "savings"));
  }
});

document.addEventListener("change", (e) => {
  const id = e.target.id;
  if (e.target.dataset && e.target.dataset.remun === "startDate") {
    state.remun.startDate = e.target.value || "";
    state.remunU = Date.now();
    persist(false);
    const box = document.getElementById("remunout");
    if (box) box.innerHTML = remunOutHtml(state, bankBalanceByCategory(ctx.bank, "savings"));
    return;
  }
  if (id === "sync-file") {
    if (e.target.files[0]) syncFromFile(e.target.files[0]);
    e.target.value = "";
    return;
  }
  if (id === "imp-file") {
    if (e.target.files[0]) importJson(e.target.files[0]);
    e.target.value = "";
    return;
  }
  if (["fyear", "fasset", "fkind", "fsort"].includes(id)) {
    applyFilter();
    return;
  }
  if (id === "bank-search") {
    ctx.bankQuery = e.target.value.trim();
    return;
  }
  if (id === "bank-country") {
    ctx.bankCountry = e.target.value || "ES";
    ctx.bankAspsps = [];
    render();
    return;
  }
  if (id === "worker-url") {
    setWorkerUrl(e.target.value);
    ctx.workerMsg = "";
    render();
    showToast("URL del Worker guardada en este dispositivo.");
    return;
  }
  if (id === "worker-key") {
    setWorkerKey(e.target.value);
    render();
    showToast("Clave del Worker guardada en este dispositivo.");
    return;
  }
  if (id === "ibkr-token") {
    setIbkrToken(e.target.value);
    showToast("Flex Token guardado solo en este dispositivo.");
    return;
  }
  if (id === "ibkr-query") {
    setIbkrQueryId(e.target.value);
    showToast("Flex Query ID guardado.");
    return;
  }
  if (id === "ibkr-secrets") {
    setIbkrUseSecrets(e.target.checked);
    render();
    return;
  }
  if (id === "auto-sync") {
    setAutoSyncEnabled(e.target.checked);
    showToast(e.target.checked ? "Actualización automática activada." : "Actualización automática desactivada.");
    return;
  }
  if (id === "av-key") {
    setApiKey(e.target.value.trim());
    showToast("Clave de Alpha Vantage guardada en este dispositivo.");
    return;
  }
  if (e.target.dataset && e.target.dataset.sym !== undefined) {
    const sy = String(e.target.value).trim().toUpperCase().slice(0, 30);
    const an = e.target.dataset.sym;
    if (sy && /^[A-Z0-9.\-^=]+$/.test(sy)) state.symbols[an] = sy;
    else delete state.symbols[an];
    state.symbolsU[an] = Date.now();
    persist(false);
    render();
    return;
  }
  const asset = e.target.dataset && e.target.dataset.price;
  if (asset === undefined) return;
  const v = parseFloat(String(e.target.value).replace(",", "."));

  const nextActive = document.activeElement;
  const nextPriceAsset = nextActive && nextActive.dataset ? nextActive.dataset.price : null;
  const scrollY = window.scrollY;

  setManualPrice(state, asset, isFinite(v) && v > 0 ? v : 0);
  persist(false);
  render();

  window.scrollTo(0, scrollY);
  if (nextPriceAsset) {
    const inputs = document.querySelectorAll("input[data-price]");
    for (let i = 0; i < inputs.length; i++) {
      if (inputs[i].dataset.price === nextPriceAsset) {
        inputs[i].focus();
        break;
      }
    }
  }
});

document.addEventListener("keydown", (e) => {
  if (!editing) return;
  if (e.key === "Escape") {
    closeSheet();
  } else if (e.key === "Enter" && e.target && e.target.tagName === "INPUT") {
    e.preventDefault();
    save();
  }
});

// Interactividad en gráficos SVG (ratón y táctil)
const appEl = document.getElementById("app");
appEl.addEventListener("pointermove", handleChartPointer);
appEl.addEventListener("pointerdown", handleChartPointer);
appEl.addEventListener("pointerleave", handleChartPointer, true);

syncRemunSnapshot();
render();
window.__MC_BOOTED = true;
initBankAndAutoRefresh();

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  });
}
if (navigator.storage && navigator.storage.persist) {
  navigator.storage.persist().catch(() => {});
}
