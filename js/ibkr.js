// Integración con Cloudflare Worker propio y parser de informes IBKR Flex Web Service v3

import { DATE_RE, round, ticker } from "./format.js";
import { compute, recordSnapshot } from "./calc.js";

const K_WORKER_URL = "mi-cartera.workerUrl";
const K_WORKER_KEY = "mi-cartera.workerKey";
const K_IBKR_TOKEN = "mi-cartera.ibkrToken";
const K_IBKR_QUERY = "mi-cartera.ibkrQueryId";
const K_IBKR_USE_SECRETS = "mi-cartera.ibkrUseSecrets";
const K_AUTO_SYNC = "mi-cartera.autoSync";
const K_LAST_IBKR = "mi-cartera.lastIbkrSync";

function lsGet(k, fallback = "") {
  try { return localStorage.getItem(k) ?? fallback; } catch (e) { return fallback; }
}
function lsSet(k, v) {
  try {
    if (v !== "" && v !== null && v !== undefined) localStorage.setItem(k, String(v));
    else localStorage.removeItem(k);
  } catch (e) {}
}

export function getWorkerUrl() {
  return lsGet(K_WORKER_URL).trim().replace(/\/+$/, "");
}
export function setWorkerUrl(v) {
  lsSet(K_WORKER_URL, String(v || "").trim().replace(/\/+$/, ""));
}
export function getWorkerKey() {
  return lsGet(K_WORKER_KEY).trim();
}
export function setWorkerKey(v) {
  lsSet(K_WORKER_KEY, String(v || "").trim());
}
export function getIbkrToken() {
  return lsGet(K_IBKR_TOKEN).trim();
}
export function setIbkrToken(v) {
  lsSet(K_IBKR_TOKEN, String(v || "").trim());
}
export function getIbkrQueryId() {
  return lsGet(K_IBKR_QUERY).trim();
}
export function setIbkrQueryId(v) {
  lsSet(K_IBKR_QUERY, String(v || "").trim());
}
export function getIbkrUseSecrets() {
  return lsGet(K_IBKR_USE_SECRETS) === "1";
}
export function setIbkrUseSecrets(v) {
  lsSet(K_IBKR_USE_SECRETS, v ? "1" : "");
}
export function isAutoSyncEnabled() {
  return lsGet(K_AUTO_SYNC, "1") !== "0";
}
export function setAutoSyncEnabled(v) {
  lsSet(K_AUTO_SYNC, v ? "1" : "0");
}
export function getLastIbkrSync() {
  return Number(lsGet(K_LAST_IBKR, "0")) || 0;
}
export function setLastIbkrSync(ts) {
  lsSet(K_LAST_IBKR, ts ? String(ts) : "");
}
export function isIbkrConfigured() {
  return Boolean(getWorkerUrl() && (getIbkrUseSecrets() || (getIbkrToken() && getIbkrQueryId())));
}

export function workerHeaders(extra = {}) {
  const h = { ...extra };
  const key = getWorkerKey();
  if (key) h["X-Worker-Key"] = key;
  return h;
}

export async function testWorkerConnection() {
  const base = getWorkerUrl();
  if (!base) return { ok: false, msg: "Escribe primero la URL de tu Cloudflare Worker." };
  try {
    const r = await fetch(`${base}/health`, { headers: workerHeaders() });
    if (!r.ok) return { ok: false, msg: `El Worker respondió HTTP ${r.status}.` };
    const j = await r.json();
    if (!j || !j.ok) return { ok: false, msg: "Respuesta inesperada del Worker." };
    if (j.hasIbkrSecrets) setIbkrUseSecrets(true);
    const notes = [];
    if (j.hasIbkrSecrets) notes.push("IBKR en Secrets");
    if (j.hasBankSecrets) notes.push("Enable Banking (PSD2) listo");
    if (j.hasBankAccountSecret) notes.push("cuenta bancaria en Secrets");
    const extra = notes.length ? ` Detectado: ${notes.join(", ")}.` : "";
    return {
      ok: true,
      hasIbkrSecrets: Boolean(j.hasIbkrSecrets),
      hasBankSecrets: Boolean(j.hasBankSecrets),
      hasBankAccountSecret: Boolean(j.hasBankAccountSecret),
      requiresKey: Boolean(j.requiresKey),
      msg: `Conexión correcta.${extra}`
    };
  } catch (e) {
    return { ok: false, msg: "No se pudo conectar con el Worker (revisa la URL y ALLOWED_ORIGINS)." };
  }
}

// ---------- Parser XML ligero (sin dependencia del DOM) ----------

function decodeXml(s) {
  return String(s || "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function parseElements(xml, tagName) {
  const out = [];
  const re = new RegExp(`<${tagName}\\b([^>]*)/?>`, "g");
  const attrRe = /([A-Za-z0-9_:-]+)="([^"]*)"/g;
  let m;
  while ((m = re.exec(xml)) !== null) {
    const attrs = {};
    let am;
    attrRe.lastIndex = 0;
    while ((am = attrRe.exec(m[1])) !== null) {
      attrs[am[1]] = decodeXml(am[2]);
    }
    out.push(attrs);
  }
  return out;
}

function parseIbkrDate(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  const head = s.split(/[;T ]/)[0];
  if (DATE_RE.test(head)) return head;
  if (/^\d{8}$/.test(head)) {
    return `${head.slice(0, 4)}-${head.slice(4, 6)}-${head.slice(6, 8)}`;
  }
  return "";
}

const EXCHANGE_SUFFIX = {
  IBIS: ".DE", IBIS2: ".DE", XETR: ".DE", GETTEX: ".DE", FWB: ".DE",
  AEB: ".AS", EAM: ".AS",
  BVME: ".MI", MIL: ".MI",
  LSE: ".L", LSEETF: ".L",
  BM: ".MC", XMAD: ".MC",
  SBF: ".PA", EPA: ".PA",
  EBS: ".SW", SWX: ".SW",
  TSE: ".TO", ASX: ".AX"
};

export function inferYahooSymbol(symbol, listingExchange, exchange) {
  const sym = String(symbol || "").trim().toUpperCase().replace(/\s+/g, "-");
  if (!sym) return "";
  if (sym.includes(".")) return sym;
  const ex = String(listingExchange || exchange || "").trim().toUpperCase();
  const suffix = EXCHANGE_SUFFIX[ex] || "";
  return `${sym}${suffix}`;
}

function inferAssetType(assetCategory, description) {
  const cat = String(assetCategory || "").toUpperCase();
  const desc = String(description || "").toUpperCase();
  if (desc.includes("ETF") || desc.includes("UCIT")) return "ETF";
  if (cat === "BOND") return "Renta fija";
  if (cat === "FUND") return "Fondo";
  if (cat === "STK") return "Acción";
  if (cat === "CRYPTO") return "Cripto";
  return "ETF";
}

function stableHash(parts) {
  const str = parts.join("|");
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

export function parseIbkrFlexXml(xml) {
  if (!xml || typeof xml !== "string") throw new Error("XML vacío.");
  if (!xml.includes("<FlexQueryResponse") && !xml.includes("<FlexStatements") && !xml.includes("<FlexStatement")) {
    throw new Error("El archivo no es un informe Flex XML de IBKR.");
  }

  const accounts = parseElements(xml, "AccountInformation");
  const baseCurrency = (accounts[0] && accounts[0].currency) ? accounts[0].currency.toUpperCase() : "EUR";

  // 1. Operaciones (<Trade>)
  const rawTrades = parseElements(xml, "Trade");
  const hasExecutions = rawTrades.some((t) => t.levelOfDetail === "EXECUTION");
  const filteredTrades = rawTrades.filter((t) => {
    const cat = String(t.assetCategory || "").toUpperCase();
    if (cat === "CASH") return false; // ignorar conversiones FX
    const lod = String(t.levelOfDetail || "").toUpperCase();
    if (lod && lod !== "EXECUTION" && lod !== "ORDER") return false;
    if (hasExecutions && lod === "ORDER") return false;
    return true;
  });

  const ops = [];
  const symbolHints = {};

  filteredTrades.forEach((t) => {
    const sym = String(t.symbol || "").trim();
    const date = parseIbkrDate(t.tradeDate || t.dateTime);
    const rawQty = parseFloat(t.quantity);
    const rawPrice = parseFloat(t.tradePrice);
    if (!sym || !date || !isFinite(rawQty) || rawQty === 0 || !(rawPrice > 0)) return;

    const side = String(t.buySell || "").toUpperCase() === "SELL" || rawQty < 0 ? "sell" : "buy";
    const qty = Math.abs(rawQty);
    const fx = parseFloat(t.fxRateToBase);
    const rate = isFinite(fx) && fx > 0 ? fx : 1;
    const price = round(rawPrice * rate, 6);

    const rawComm = Math.abs(parseFloat(t.ibCommission) || 0);
    const commCcy = String(t.ibCommissionCurrency || t.currency || baseCurrency).toUpperCase();
    const fee = round(commCcy === baseCurrency ? rawComm : rawComm * rate, 4);

    const desc = String(t.description || "").trim();
    const assetName = desc && desc.toUpperCase() !== sym.toUpperCase() ? `${sym} (${desc})` : sym;
    const type = inferAssetType(t.assetCategory, desc);
    const tradeId = t.tradeID || t.execID || t.ibExecID || t.orderID || stableHash([date, side, sym, qty, price, fee]);

    const ySym = inferYahooSymbol(sym, t.listingExchange, t.exchange);
    if (ySym) symbolHints[sym.toUpperCase()] = ySym;

    ops.push({
      id: `ibkr-tr-${tradeId}`,
      side,
      platform: "IBKR",
      type,
      date,
      asset: assetName,
      ticker: sym.toUpperCase(),
      qty,
      price,
      fee,
      note: t.currency && t.currency.toUpperCase() !== baseCurrency ? `IBKR (${t.currency.toUpperCase()})` : "IBKR",
      u: Date.now()
    });
  });

  // 2. Movimientos de efectivo (<CashTransaction>): depósitos, retiradas, dividendos y retenciones
  const rawCash = parseElements(xml, "CashTransaction");
  const transfers = [];
  const rawDivs = [];
  const rawTaxes = [];

  rawCash.forEach((ct) => {
    const lod = String(ct.levelOfDetail || "").toUpperCase();
    if (lod && lod !== "DETAIL") return;
    const type = String(ct.type || "").trim();
    const date = parseIbkrDate(ct.dateTime || ct.reportDate || ct.tradeDate);
    const rawAmt = parseFloat(ct.amount);
    if (!date || !isFinite(rawAmt) || rawAmt === 0) return;

    const fx = parseFloat(ct.fxRateToBase);
    const rate = isFinite(fx) && fx > 0 ? fx : 1;
    const amt = round(rawAmt * rate, 4);
    const txId = ct.transactionID || stableHash([date, type, ct.symbol || "", amt, ct.description || ""]);

    if (type === "Deposits/Withdrawals") {
      transfers.push({
        id: `ibkr-ct-${txId}`,
        kind: amt < 0 ? "withdrawal" : "deposit",
        platform: "IBKR",
        date,
        amount: Math.abs(amt),
        note: String(ct.description || "IBKR").slice(0, 200),
        u: Date.now()
      });
    } else if (type === "Dividends" || type === "Payment In Lieu Of Dividends") {
      if (amt > 0) {
        const sym = String(ct.symbol || "").trim();
        const desc = String(ct.description || "").trim();
        const asset = sym || desc.split(/[(\s]/)[0] || "Dividendo IBKR";
        rawDivs.push({
          id: `ibkr-dv-${txId}`,
          platform: "IBKR",
          date,
          asset,
          ticker: sym.toUpperCase() || ticker(asset).toUpperCase(),
          conid: ct.conid || "",
          amount: amt,
          tax: 0,
          note: desc.slice(0, 200),
          u: Date.now()
        });
      }
    } else if (type === "Withholding Tax" && amt < 0) {
      rawTaxes.push({
        date,
        ticker: String(ct.symbol || "").trim().toUpperCase(),
        conid: ct.conid || "",
        tax: Math.abs(amt),
        used: false
      });
    }
  });

  // Emparejar retenciones fiscales con su dividendo correspondiente (mismo activo y fecha cercana)
  rawDivs.forEach((dv) => {
    for (let i = 0; i < rawTaxes.length; i++) {
      const tx = rawTaxes[i];
      if (tx.used) continue;
      const sameAsset = (dv.conid && tx.conid && dv.conid === tx.conid) || (dv.ticker && tx.ticker && dv.ticker === tx.ticker);
      if (!sameAsset) continue;
      const dDiff = Math.abs(new Date(dv.date) - new Date(tx.date)) / 86400000;
      if (dDiff <= 3 && dv.tax + tx.tax <= dv.amount) {
        dv.tax = round(dv.tax + tx.tax, 4);
        tx.used = true;
      }
    }
  });

  // 3. Posiciones abiertas opcionales (<OpenPosition>) como pista de símbolo y último precio de marca
  const rawPos = parseElements(xml, "OpenPosition");
  const markPrices = {};
  rawPos.forEach((p) => {
    const sym = String(p.symbol || "").trim().toUpperCase();
    const mp = parseFloat(p.markPrice);
    const fx = parseFloat(p.fxRateToBase);
    const rate = isFinite(fx) && fx > 0 ? fx : 1;
    if (sym && mp > 0) {
      markPrices[sym] = { price: round(mp * rate, 4), date: parseIbkrDate(p.reportDate) };
    }
    const ySym = inferYahooSymbol(sym, p.listingExchange, "");
    if (sym && ySym && !symbolHints[sym]) symbolHints[sym] = ySym;
  });

  return { ops, transfers, dividends: rawDivs, symbolHints, markPrices };
}

export function applyIbkrData(state, parsed) {
  const res = { opsAdd: 0, trfAdd: 0, divAdd: 0, pricesUpd: 0 };

  // Mapa ticker -> nombre de activo ya usado por el usuario para no crear duplicados visuales
  const tickerToAsset = {};
  state.ops.concat(state.dividends || []).forEach((r) => {
    const tk = ticker(r.asset).toUpperCase();
    if (tk && !tickerToAsset[tk]) tickerToAsset[tk] = r.asset;
  });

  const existingOpIds = new Set(state.ops.map((o) => o.id));
  parsed.ops.forEach((o) => {
    if (existingOpIds.has(o.id) || state.deleted[o.id]) return;
    const canonicalAsset = tickerToAsset[o.ticker] || o.asset;
    tickerToAsset[o.ticker] = canonicalAsset;

    // Evitar duplicar operaciones que el usuario ya registró manualmente antes de activar IBKR
    const dupManual = state.ops.some((ex) =>
      ex.date === o.date &&
      ex.side === o.side &&
      ticker(ex.asset).toUpperCase() === o.ticker &&
      Math.abs(ex.qty - o.qty) <= 1e-4 &&
      Math.abs(ex.price - o.price) <= Math.max(0.02, o.price * 0.005)
    );
    if (dupManual) return;

    state.ops.push({
      id: o.id,
      side: o.side,
      platform: o.platform,
      type: o.type,
      date: o.date,
      asset: canonicalAsset,
      qty: o.qty,
      price: o.price,
      fee: o.fee,
      note: o.note,
      u: o.u
    });
    existingOpIds.add(o.id);
    res.opsAdd++;
  });

  // Limpiar duplicados manuales si ya existe la transferencia oficial de IBKR (±3 días por liquidación SEPA)
  const ibkrTrfs = state.transfers.filter((x) => String(x.id).startsWith("ibkr-ct-"));
  if (ibkrTrfs.length) {
    state.transfers = state.transfers.filter((ex) => {
      if (String(ex.id).startsWith("ibkr-")) return true;
      const exMs = new Date(ex.date).getTime();
      const shadowed = ibkrTrfs.some((it) =>
        it.kind === ex.kind &&
        Math.abs(it.amount - ex.amount) <= 0.02 &&
        Math.abs(new Date(it.date).getTime() - exMs) / 86400000 <= 3
      );
      if (shadowed) state.deleted[ex.id] = Date.now();
      return !shadowed;
    });
  }

  const existingTrfIds = new Set(state.transfers.map((t) => t.id));
  parsed.transfers.forEach((t) => {
    if (existingTrfIds.has(t.id) || state.deleted[t.id]) return;
    const tMs = new Date(t.date).getTime();
    const dupManual = state.transfers.some((ex) => {
      if (ex.kind !== t.kind || Math.abs(ex.amount - t.amount) > 0.02) return false;
      if (ex.date === t.date) return true;
      // Las transferencias SEPA suelen liquidar en IBKR 1-3 días después de emitirlas manualmente
      if (!String(ex.id).startsWith("ibkr-")) {
        const diffDays = Math.abs(new Date(ex.date).getTime() - tMs) / 86400000;
        if (diffDays <= 3) return true;
      }
      return false;
    });
    if (dupManual) return;

    state.transfers.push(t);
    existingTrfIds.add(t.id);
    res.trfAdd++;
  });

  const existingDivIds = new Set((state.dividends || []).map((d) => d.id));
  parsed.dividends.forEach((d) => {
    if (existingDivIds.has(d.id) || state.deleted[d.id]) return;
    const canonicalAsset = tickerToAsset[d.ticker] || d.asset;
    const dupManual = (state.dividends || []).some((ex) =>
      ex.date === d.date &&
      ticker(ex.asset).toUpperCase() === d.ticker &&
      Math.abs(ex.amount - d.amount) <= 0.02
    );
    if (dupManual) return;

    state.dividends.push({
      id: d.id,
      platform: d.platform,
      date: d.date,
      asset: canonicalAsset,
      amount: d.amount,
      tax: d.tax,
      note: d.note,
      u: d.u
    });
    existingDivIds.add(d.id);
    res.divAdd++;
  });

  // Autocompletar símbolos de Yahoo para los activos nuevos sin sobrescribir preferencias manuales
  Object.keys(parsed.symbolHints || {}).forEach((tk) => {
    const assetName = tickerToAsset[tk];
    if (assetName && !state.symbols[assetName]) {
      state.symbols[assetName] = parsed.symbolHints[tk];
      state.symbolsU[assetName] = Date.now();
    }
  });

  // Usar markPrice de OpenPosition solo si el activo no tiene precio todavía
  Object.keys(parsed.markPrices || {}).forEach((tk) => {
    const assetName = tickerToAsset[tk];
    const mp = parsed.markPrices[tk];
    if (assetName && mp && mp.price > 0 && !(state.prices[assetName] > 0)) {
      state.prices[assetName] = mp.price;
      state.pricesU[assetName] = Date.now();
      if (mp.date) state.pricesDay[assetName] = mp.date;
      res.pricesUpd++;
    }
  });

  if (res.opsAdd || res.trfAdd || res.divAdd || res.pricesUpd) {
    recordSnapshot(state, compute(state));
  }

  return res;
}

export async function syncIbkrFlex(state) {
  const base = getWorkerUrl();
  if (!base) {
    return { ok: false, added: 0, msg: "Configura la URL de tu Cloudflare Worker en Más → Conexión automática." };
  }
  const useSecrets = getIbkrUseSecrets();
  const token = getIbkrToken();
  const queryId = getIbkrQueryId();
  if (!useSecrets && (!token || !queryId)) {
    return { ok: false, added: 0, msg: "Configura tu Flex Token y Query ID de IBKR en Más → Conexión automática." };
  }

  try {
    const body = useSecrets ? {} : { token, queryId };
    const r = await fetch(`${base}/ibkr-flex`, {
      method: "POST",
      headers: workerHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(body)
    });
    if (!r.ok) {
      let errMsg = `Error HTTP ${r.status}`;
      try {
        const j = await r.json();
        if (j && j.error) errMsg = j.error;
      } catch (e) {}
      return { ok: false, added: 0, msg: `IBKR: ${errMsg}` };
    }
    const xml = await r.text();
    const parsed = parseIbkrFlexXml(xml);
    const res = applyIbkrData(state, parsed);
    setLastIbkrSync(Date.now());

    const parts = [];
    if (res.opsAdd) parts.push(`${res.opsAdd} ${res.opsAdd === 1 ? "operación" : "operaciones"}`);
    if (res.trfAdd) parts.push(`${res.trfAdd} ${res.trfAdd === 1 ? "transferencia" : "transferencias"}`);
    if (res.divAdd) parts.push(`${res.divAdd} ${res.divAdd === 1 ? "dividendo" : "dividendos"}`);

    const totalAdded = res.opsAdd + res.trfAdd + res.divAdd;
    const msg = totalAdded
      ? `IBKR sincronizado: +${parts.join(", ")}.`
      : "IBKR al día: no había movimientos nuevos.";
    return { ok: true, added: totalAdded, res, msg };
  } catch (e) {
    return { ok: false, added: 0, msg: `No se pudo sincronizar con IBKR (${e && e.message ? e.message : "sin conexión"}).` };
  }
}
