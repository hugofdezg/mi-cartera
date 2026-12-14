// Precios en vivo (Alpha Vantage) y gestión de precios manuales

import { DATE_RE, eurP, fmtDate, pad2, ticker } from "./format.js";
import { compute, recordSnapshot } from "./calc.js";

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

export function symbolFor(state, asset) {
  const s = state.symbols && state.symbols[asset];
  if (s) return s;
  return ticker(asset) === "SPYL" ? "SPYL.DEX" : "";
}

export function setManualPrice(state, asset, value) {
  state.prices[asset] = value > 0 ? value : 0;
  state.pricesU[asset] = Date.now();
  // Al introducir un precio manual, limpiar la fecha y variación del último cierre de Alpha Vantage
  delete state.pricesDay[asset];
  if (state.priceMeta) delete state.priceMeta[asset];
  recordSnapshot(state, compute(state));
}

export function priceNote(state, asset) {
  const u = (state.pricesU && state.pricesU[asset.asset]) || 0;
  if (!asset.manual || !u) return "";
  const d = new Date(u);
  const days = Math.floor((Date.now() - u) / 86400000);
  let txt = `Actualizado el ${pad2(d.getDate())}/${pad2(d.getMonth() + 1)} a las ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const day = state.pricesDay && state.pricesDay[asset.asset];
  if (day) txt += ` · cierre del ${fmtDate(day).slice(0, 5)}`;
  else txt += " · manual";
  const warn = days >= 3 ? ` <span class="neg">Lleva ${days} días sin actualizarse.</span>` : "";
  return `<div class="note">${txt}.${warn}</div>`;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export async function fetchLiveQuotes(state) {
  const key = getApiKey();
  if (!key) {
    return { ok: [], errs: [], msg: "Añade tu clave de Alpha Vantage en Más, sección Precios en vivo." };
  }
  const c = compute(state);
  const list = c.assets
    .map((a) => ({ asset: a.asset, sym: symbolFor(state, a.asset) }))
    .filter((x) => x.sym);

  if (!list.length) {
    return { ok: [], errs: [], msg: "Indica el símbolo de tus activos en Más, sección Precios en vivo." };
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
      if (isFinite(chgNum)) {
        state.priceMeta[x.asset] = { changePct: chgNum / 100 };
      } else {
        delete state.priceMeta[x.asset];
      }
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
