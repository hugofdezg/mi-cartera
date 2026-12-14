// Precios en vivo (Cloudflare Worker + Yahoo Finance, o Alpha Vantage como respaldo) y precios manuales

import { DATE_RE, eurP, fmtDate, pad2, ticker, todayStr } from "./format.js";
import { compute, recordSnapshot } from "./calc.js";
import { getWorkerUrl, workerHeaders } from "./ibkr.js";

const AV_KEY = "mi-cartera.avkey";

export function getApiKey() {
  try {
    return localStorage.getItem(AV_KEY) || "";
  } catch (e) {
    return "";
  }
}

export function setApiKey(v) {
  try {
    if (v) localStorage.setItem(AV_KEY, v);
    else localStorage.removeItem(AV_KEY);
  } catch (e) {}
}

export function normalizeYahooSymbol(sym) {
  const s = String(sym || "").trim().toUpperCase();
  if (!s) return "";
  // Compatibilidad automática con símbolos antiguos de Alpha Vantage para Xetra (.DEX -> .DE)
  if (s.endsWith(".DEX")) return `${s.slice(0, -4)}.DE`;
  return s;
}

export function symbolFor(state, asset) {
  const s = state.symbols && state.symbols[asset];
  if (s) return s;
  if (ticker(asset).toUpperCase() === "SPYL") {
    return getWorkerUrl() ? "SPYL.DE" : "SPYL.DEX";
  }
  return "";
}

export function setManualPrice(state, asset, value) {
  state.prices[asset] = value > 0 ? value : 0;
  state.pricesU[asset] = Date.now();
  delete state.pricesDay[asset];
  if (state.priceMeta) delete state.priceMeta[asset];
  recordSnapshot(state, compute(state));
}

export function needsAutoQuoteRefresh(state, maxAgeMs = 5 * 60 * 1000) {
  if (!getWorkerUrl()) return false;
  const c = compute(state);
  if (!c.assets.length) return false;
  const list = c.assets.filter((a) => normalizeYahooSymbol(symbolFor(state, a.asset)));
  if (!list.length) return false;
  const now = Date.now();
  return list.some((a) => !state.pricesU[a.asset] || (now - state.pricesU[a.asset]) > maxAgeMs);
}

export function priceNote(state, asset) {
  const u = (state.pricesU && state.pricesU[asset.asset]) || 0;
  if (!asset.manual || !u) return "";
  const d = new Date(u);
  const days = Math.floor((Date.now() - u) / 86400000);
  let txt = `Actualizado el ${pad2(d.getDate())}/${pad2(d.getMonth() + 1)} a las ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const day = state.pricesDay && state.pricesDay[asset.asset];
  if (day) txt += ` · mercado ${fmtDate(day).slice(0, 5)}`;
  else txt += " · manual";
  const warn = days >= 3 ? ` <span class="neg">Lleva ${days} días sin actualizarse.</span>` : "";
  return `<div class="note">${txt}.${warn}</div>`;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchViaWorker(state, c, base) {
  const pairs = c.assets
    .map((a) => ({ asset: a.asset, sym: normalizeYahooSymbol(symbolFor(state, a.asset)) }))
    .filter((x) => x.sym);

  if (!pairs.length) {
    return { ok: [], errs: [], msg: "Indica el símbolo de tus activos en Más → Conexión automática (ej. SPYL.DE)." };
  }

  const query = encodeURIComponent(pairs.map((p) => p.sym).join(","));
  let data;
  try {
    const r = await fetch(`${base}/quotes?symbols=${query}`, { headers: workerHeaders() });
    if (!r.ok) {
      let detail = `HTTP ${r.status}`;
      try {
        const j = await r.json();
        if (j && j.error) detail = j.error;
      } catch (e) {}
      return { ok: [], errs: [detail], msg: `No se pudieron actualizar precios (${detail}).` };
    }
    data = await r.json();
  } catch (e) {
    return { ok: [], errs: ["conexión"], msg: "No se pudo conectar con tu Worker (sin internet o error de CORS)." };
  }

  const ok = [];
  const errs = [];
  const quotes = (data && data.quotes) || {};
  const errors = (data && data.errors) || {};

  pairs.forEach((x) => {
    const q = quotes[x.sym];
    const p = q ? Number(q.priceEur || q.price) : NaN;
    if (p > 0 && isFinite(p)) {
      state.prices[x.asset] = p;
      state.pricesU[x.asset] = Date.now();
      const dayStr = q.marketTime ? todayStr(new Date(q.marketTime)) : todayStr();
      state.pricesDay[x.asset] = dayStr;
      if (q.changePct !== null && q.changePct !== undefined && isFinite(Number(q.changePct))) {
        state.priceMeta[x.asset] = { changePct: Number(q.changePct) };
      } else {
        delete state.priceMeta[x.asset];
      }
      ok.push(`${ticker(x.asset)} ${eurP.format(p)}`);
    } else {
      errs.push(`${ticker(x.asset)} (${x.sym}): ${errors[x.sym] || "sin datos"}`);
    }
  });

  if (ok.length) {
    recordSnapshot(state, compute(state));
  }
  const msg = (
    (ok.length ? `Precios actualizados: ${ok.join(", ")}. ` : "") +
    (errs.length ? `${errs.join(". ")}.` : "")
  ).trim();
  return { ok, errs, msg };
}

async function fetchViaAlphaVantage(state, c) {
  const key = getApiKey();
  if (!key) {
    return { ok: [], errs: [], msg: "Configura tu Cloudflare Worker (recomendado) o una clave de Alpha Vantage en Más." };
  }
  const list = c.assets
    .map((a) => ({ asset: a.asset, sym: symbolFor(state, a.asset) }))
    .filter((x) => x.sym);

  if (!list.length) {
    return { ok: [], errs: [], msg: "Indica el símbolo de tus activos en Más." };
  }

  const ok = [];
  const errs = [];
  for (let i = 0; i < list.length; i++) {
    const x = list[i];
    try {
      const url = `https://www.alphavantage.co/query?function=GLOBAL_QUOTE&symbol=${encodeURIComponent(x.sym)}&apikey=${encodeURIComponent(key)}`;
      const r = await fetch(url);
      if (!r.ok) throw new Error("http");
      const j = await r.json();
      const q = j && j["Global Quote"];
      const p = q ? parseFloat(q["05. price"]) : NaN;
      if (!(p > 0)) {
        const apiMsg = j && (j.Note || j.Information || j["Error Message"]);
        throw new Error(apiMsg ? "limit" : "empty");
      }
      state.prices[x.asset] = p;
      state.pricesU[x.asset] = Date.now();
      const day = q["07. latest trading day"];
      if (DATE_RE.test(String(day))) state.pricesDay[x.asset] = day;
      else delete state.pricesDay[x.asset];

      const chgRaw = q["10. change percent"];
      const chgNum = chgRaw ? parseFloat(String(chgRaw).replace("%", "")) : NaN;
      if (isFinite(chgNum)) state.priceMeta[x.asset] = { changePct: chgNum / 100 };
      else delete state.priceMeta[x.asset];
      ok.push(`${ticker(x.asset)} ${eurP.format(p)}`);
    } catch (e) {
      const why = e instanceof TypeError
        ? "no se pudo conectar (sin internet o bloqueo CORS)"
        : e.message === "limit"
          ? "Alpha Vantage rechazó la consulta (límite diario o clave inválida)"
          : e.message === "empty"
            ? `sin datos para ${x.sym}`
            : "error de conexión";
      errs.push(`${ticker(x.asset)}: ${why}`);
    }
    if (i < list.length - 1) await sleep(1300);
  }

  if (ok.length) {
    recordSnapshot(state, compute(state));
  }
  const msg = (
    (ok.length ? `Precio actualizado: ${ok.join(", ")}. ` : "") +
    (errs.length ? `${errs.join(". ")}. Puedes escribir el precio a mano.` : "")
  ).trim();
  return { ok, errs, msg };
}

export async function fetchLiveQuotes(state) {
  const c = compute(state);
  const base = getWorkerUrl();
  if (base) return fetchViaWorker(state, c, base);
  return fetchViaAlphaVantage(state, c);
}
