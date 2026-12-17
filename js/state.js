// Esquema del estado, normalización compatible con versiones anteriores y persistencia local

import { DATE_RE, clampNum } from "./format.js";

export const LS_KEY = "mi-cartera.v1";
export const APP_VERSION = "31";
export const DEFAULT_TRANSFER_KEYWORDS = ["Trade Republic", "Interactive Brokers", "IBKR", "Traspaso"];
export const DEFAULT_REFUND_KEYWORDS = ["Bizum", "Devolucion", "Reembolso"];

export function blank() {
  return {
    ops: [],
    transfers: [],
    dividends: [],
    prices: {},
    pricesU: {},
    pricesDay: {},
    priceMeta: {},
    deleted: {},
    goal: null,
    proj: { contrib: 150, ret: 5, years: 4, fee: 1.25 },
    projU: 0,
    remun: { rate: 2.5, taxPct: 19, startDate: "" },
    remunU: 0,
    remunHistory: [],
    bankRules: {
      keywords: DEFAULT_TRANSFER_KEYWORDS.slice(),
      refundKeywords: DEFAULT_REFUND_KEYWORDS.slice(),
      forceInternal: [],
      forceRefund: [],
      forceNormal: []
    },
    bankRulesU: 0,
    symbols: {},
    symbolsU: {},
    history: [],
    defaults: { platform: "IBKR", type: "ETF", asset: "", fee: 1.25 }
  };
}

export function cleanOp(o) {
  if (!o || typeof o.id !== "string" || !DATE_RE.test(o.date) || typeof o.asset !== "string" || !o.asset.trim()) return null;
  const q = Number(o.qty);
  const p = Number(o.price);
  const f = Number(o.fee);
  if (!(q > 0) || !(p > 0) || !(f >= 0) || !isFinite(q + p + f)) return null;
  const side = o.side === "sell" ? "sell" : "buy";
  return {
    id: o.id,
    side,
    platform: String(o.platform || "IBKR").trim() || "IBKR",
    type: String(o.type || "ETF").trim() || "ETF",
    date: o.date,
    asset: o.asset.trim(),
    qty: q,
    price: p,
    fee: f,
    note: String(o.note || "").slice(0, 200),
    u: Number(o.u) || 0
  };
}

export function cleanTrf(t) {
  if (!t || typeof t.id !== "string" || !DATE_RE.test(t.date)) return null;
  const m = Number(t.amount);
  if (!(m > 0) || !isFinite(m)) return null;
  const kind = t.kind === "withdrawal" ? "withdrawal" : "deposit";
  return {
    id: t.id,
    kind,
    platform: String(t.platform || "IBKR").trim() || "IBKR",
    date: t.date,
    amount: m,
    note: String(t.note || "").slice(0, 200),
    u: Number(t.u) || 0
  };
}

export function cleanDiv(d) {
  if (!d || typeof d.id !== "string" || !DATE_RE.test(d.date) || typeof d.asset !== "string" || !d.asset.trim()) return null;
  const amount = Number(d.amount);
  const tax = Number(d.tax || 0);
  if (!(amount > 0) || !(tax >= 0) || tax > amount || !isFinite(amount + tax)) return null;
  return {
    id: d.id,
    platform: String(d.platform || "IBKR").trim() || "IBKR",
    date: d.date,
    asset: d.asset.trim(),
    amount,
    tax,
    note: String(d.note || "").slice(0, 200),
    u: Number(d.u) || 0
  };
}

export function cleanHistoryEntry(h) {
  if (!h || !DATE_RE.test(String(h.date))) return null;
  const value = Number(h.value);
  const total = Number(h.total);
  const invested = Number(h.invested);
  const cash = Number(h.cash);
  if (!isFinite(value) || !isFinite(total) || !isFinite(invested) || !isFinite(cash)) return null;
  return {
    date: String(h.date),
    value,
    total,
    invested,
    cash,
    u: Number(h.u) || 0
  };
}

export function numMap(o) {
  const r = {};
  if (o && typeof o === "object") {
    Object.keys(o).forEach((k) => {
      const v = Number(o[k]);
      if (isFinite(v) && v >= 0) r[k] = v;
    });
  }
  return r;
}

export function cleanSymbols(o) {
  const r = {};
  if (o && typeof o === "object") {
    Object.keys(o).forEach((k) => {
      const v = String(o[k] || "").trim().toUpperCase().slice(0, 30);
      if (v && /^[A-Z0-9.\-^=]+$/.test(v)) r[k] = v;
    });
  }
  return r;
}

export function cleanDays(o) {
  const r = {};
  if (o && typeof o === "object") {
    Object.keys(o).forEach((k) => {
      if (DATE_RE.test(String(o[k]))) r[k] = String(o[k]);
    });
  }
  return r;
}

export function cleanPriceMeta(o) {
  const r = {};
  if (o && typeof o === "object") {
    Object.keys(o).forEach((k) => {
      const entry = o[k];
      if (!entry || typeof entry !== "object") return;
      const changePct = Number(entry.changePct);
      if (isFinite(changePct)) r[k] = { changePct };
    });
  }
  return r;
}

export function cleanProj(p) {
  const src = p && typeof p === "object" ? p : {};
  return {
    contrib: clampNum(src.contrib, 150, 0, 1000000),
    ret: clampNum(src.ret, 5, -20, 30),
    years: Math.round(clampNum(src.years, 4, 1, 40)),
    fee: clampNum(src.fee, 1.25, 0, 1000)
  };
}

export function cleanRemun(r) {
  const src = r && typeof r === "object" ? r : {};
  const sd = DATE_RE.test(String(src.startDate || "")) ? String(src.startDate) : "";
  return {
    rate: clampNum(src.rate, 2.5, 0, 25),
    taxPct: clampNum(src.taxPct, 19, 0, 50),
    startDate: sd
  };
}

export function cleanRemunHistoryEntry(h) {
  if (!h || !DATE_RE.test(String(h.date))) return null;
  const balance = Number(h.balance);
  if (!isFinite(balance) || balance < 0) return null;
  return { date: String(h.date), balance, u: Number(h.u) || 0 };
}

export function cleanBankRules(r) {
  const src = r && typeof r === "object" ? r : {};
  const cleanKw = (arr, def) => Array.isArray(arr)
    ? Array.from(new Set(arr.map((s) => String(s || "").trim().slice(0, 40)).filter((s) => s.length >= 2))).slice(0, 30)
    : def.slice();
  const cleanIds = (arr) => Array.from(new Set(
    (Array.isArray(arr) ? arr : []).map((s) => String(s || "").trim()).filter((s) => /^[a-z0-9_-]{3,32}$/i.test(s))
  )).slice(-60);
  return {
    keywords: cleanKw(src.keywords, DEFAULT_TRANSFER_KEYWORDS),
    refundKeywords: cleanKw(src.refundKeywords, DEFAULT_REFUND_KEYWORDS),
    forceInternal: cleanIds(src.forceInternal),
    forceRefund: cleanIds(src.forceRefund),
    forceNormal: cleanIds(src.forceNormal)
  };
}

export function cleanGoal(g) {
  if (!g || typeof g !== "object") return null;
  if (g.off) return { off: true, u: Number(g.u) || 0 };
  const a = Number(g.amount);
  if (!(a > 0) || !isFinite(a) || !DATE_RE.test(g.date)) return null;
  return { name: String(g.name || "").slice(0, 60), amount: a, date: g.date, u: Number(g.u) || 0 };
}

export function normalize(s) {
  const b = blank();
  if (!s || typeof s !== "object") return b;
  b.ops = (Array.isArray(s.ops) ? s.ops : []).map(cleanOp).filter(Boolean);
  b.transfers = (Array.isArray(s.transfers) ? s.transfers : []).map(cleanTrf).filter(Boolean);
  b.dividends = (Array.isArray(s.dividends) ? s.dividends : []).map(cleanDiv).filter(Boolean);
  b.prices = numMap(s.prices);
  b.pricesU = numMap(s.pricesU);
  b.pricesDay = cleanDays(s.pricesDay);
  b.priceMeta = cleanPriceMeta(s.priceMeta);
  b.deleted = numMap(s.deleted);
  b.goal = cleanGoal(s.goal);
  b.proj = cleanProj(s.proj);
  b.projU = Number(s.projU) || 0;
  b.remun = cleanRemun(s.remun);
  b.remunU = Number(s.remunU) || 0;
  const rHist = {};
  (Array.isArray(s.remunHistory) ? s.remunHistory : []).map(cleanRemunHistoryEntry).filter(Boolean).forEach((h) => {
    if (!rHist[h.date] || h.u >= rHist[h.date].u) rHist[h.date] = h;
  });
  b.remunHistory = Object.keys(rHist).sort().map((d) => rHist[d]);
  b.bankRules = cleanBankRules(s.bankRules);
  b.bankRulesU = Number(s.bankRulesU) || 0;
  b.symbols = cleanSymbols(s.symbols);
  b.symbolsU = numMap(s.symbolsU);

  // Deduplicar instantáneas históricas por fecha (gana la más reciente)
  const histByDate = {};
  (Array.isArray(s.history) ? s.history : []).map(cleanHistoryEntry).filter(Boolean).forEach((h) => {
    if (!histByDate[h.date] || h.u >= histByDate[h.date].u) histByDate[h.date] = h;
  });
  b.history = Object.keys(histByDate).sort().map((d) => histByDate[d]);

  const d = s.defaults && typeof s.defaults === "object" ? s.defaults : {};
  b.defaults = {
    platform: String(d.platform || "IBKR"),
    type: String(d.type || "ETF"),
    asset: String(d.asset || ""),
    fee: isFinite(Number(d.fee)) ? Number(d.fee) : 1.25
  };
  return b;
}

export function loadState() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) return normalize(JSON.parse(raw));
  } catch (e) {}
  return blank();
}

export function saveState(state) {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(state));
    return true;
  } catch (e) {
    return false;
  }
}

// Datos de ejemplo completamente anónimos para probar la app desde cero
export function createDemoSeed() {
  const etf = "VWCE (Vanguard FTSE All-World ETF)";
  const bond = "AGGH (iShares Global Aggregate Bond)";
  return {
    ops: [
      { id: "demo-op-1", side: "buy", platform: "IBKR", type: "ETF", date: "2026-01-15", asset: etf, qty: 10, price: 120.5, fee: 1.25, note: "Aportación inicial", u: 0 },
      { id: "demo-op-2", side: "buy", platform: "IBKR", type: "ETF", date: "2026-03-10", asset: etf, qty: 4, price: 124.2, fee: 1.25, note: "DCA mensual", u: 0 },
      { id: "demo-op-3", side: "buy", platform: "IBKR", type: "Renta fija", date: "2026-05-05", asset: bond, qty: 80, price: 4.85, fee: 1.25, note: "Diversificación", u: 0 },
      { id: "demo-op-4", side: "sell", platform: "IBKR", type: "ETF", date: "2026-07-20", asset: etf, qty: 2, price: 132.0, fee: 1.25, note: "Rebalanceo parcial", u: 0 }
    ],
    transfers: [
      { id: "demo-tr-1", kind: "deposit", platform: "IBKR", date: "2026-01-14", amount: 1500, note: "Ingreso inicial", u: 0 },
      { id: "demo-tr-2", kind: "deposit", platform: "IBKR", date: "2026-03-09", amount: 500, note: "Aportación", u: 0 },
      { id: "demo-tr-3", kind: "deposit", platform: "IBKR", date: "2026-05-04", amount: 400, note: "Aportación", u: 0 }
    ],
    dividends: [
      { id: "demo-div-1", platform: "IBKR", date: "2026-06-15", asset: bond, amount: 12.5, tax: 2.38, note: "Cupón semestral", u: 0 }
    ],
    prices: { [etf]: 136.4, [bond]: 4.92 },
    symbols: { [etf]: "VWCE.DEX" },
    defaults: { platform: "IBKR", type: "ETF", asset: etf, fee: 1.25 }
  };
}
