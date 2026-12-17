// Fusión de datos entre dispositivos (archivo JSON en iCloud Drive / almacenamiento local)

import { normalize } from "./state.js";

function mergeList(state, name, keyFn, inc, res) {
  const local = state[name];
  const byId = {};
  const counts = {};
  local.forEach((r) => {
    byId[r.id] = r;
    const k = keyFn(r);
    counts[k] = (counts[k] || 0) + 1;
  });

  // Cambios en registros que ya existen: gana el más reciente por marca temporal u
  inc.forEach((r) => {
    const l = byId[r.id];
    if (l && r.u > l.u) {
      local[local.indexOf(l)] = r;
      byId[r.id] = r;
      res.upd++;
    }
  });

  // Registros nuevos: añadir lo que falte evitando duplicados exactos aunque tengan otro id
  const by = {};
  inc.forEach((r) => {
    const k = keyFn(r);
    (by[k] = by[k] || []).push(r);
  });
  Object.keys(by).forEach((k) => {
    const incomingNew = by[k].filter((r) => !byId[r.id]);
    const diff = by[k].length - (counts[k] || 0);
    if (diff > 0) {
      incomingNew.slice(0, diff).forEach((r) => {
        local.push(r);
        byId[r.id] = r;
        res.add++;
      });
    }
  });
}

export function mergeState(state, rawInc) {
  const inc = normalize(rawInc);
  const res = { add: 0, upd: 0, del: 0 };

  // Fusionar borrados (tombstones)
  Object.keys(inc.deleted).forEach((k) => {
    if (!(k in state.deleted) || inc.deleted[k] > state.deleted[k]) {
      state.deleted[k] = inc.deleted[k];
    }
  });

  const before = state.ops.length + state.transfers.length + state.dividends.length;
  state.ops = state.ops.filter((r) => !state.deleted[r.id]);
  state.transfers = state.transfers.filter((r) => !state.deleted[r.id]);
  state.dividends = state.dividends.filter((r) => !state.deleted[r.id]);
  res.del = before - state.ops.length - state.transfers.length - state.dividends.length;

  const incOps = inc.ops.filter((r) => !state.deleted[r.id]);
  const incTr = inc.transfers.filter((r) => !state.deleted[r.id]);
  const incDiv = inc.dividends.filter((r) => !state.deleted[r.id]);

  mergeList(state, "ops", (o) => [o.side, o.platform, o.date, o.asset, o.qty, o.price, o.fee].join("|"), incOps, res);
  mergeList(state, "transfers", (t) => [t.kind, t.platform, t.date, t.amount].join("|"), incTr, res);
  mergeList(state, "dividends", (d) => [d.platform, d.date, d.asset, d.amount, d.tax].join("|"), incDiv, res);

  // Precios y metadatos: gana el más reciente
  Object.keys(inc.prices).forEach((k) => {
    const ui = inc.pricesU[k] || 0;
    const ul = state.pricesU[k] || 0;
    if (!(k in state.prices) || ui > ul) {
      if (state.prices[k] !== inc.prices[k]) res.upd++;
      state.prices[k] = inc.prices[k];
      state.pricesU[k] = ui;
      if (inc.pricesDay[k]) state.pricesDay[k] = inc.pricesDay[k];
      else delete state.pricesDay[k];
      if (inc.priceMeta[k]) state.priceMeta[k] = inc.priceMeta[k];
      else delete state.priceMeta[k];
    }
  });

  // Símbolos: propagar tanto altas como ediciones y borrados usando symbolsU
  const symKeys = new Set([
    ...Object.keys(inc.symbols),
    ...Object.keys(inc.symbolsU)
  ]);
  symKeys.forEach((k) => {
    const ui = inc.symbolsU[k] || 0;
    const ul = state.symbolsU[k] || 0;
    const hasLocal = Boolean(state.symbols[k]);
    const incVal = inc.symbols[k] || "";
    if ((!hasLocal && incVal && ul === 0) || ui > ul) {
      if ((state.symbols[k] || "") !== incVal) res.upd++;
      if (incVal) state.symbols[k] = incVal;
      else delete state.symbols[k];
      state.symbolsU[k] = ui;
    }
  });

  // Meta
  if (inc.goal && (!state.goal || (inc.goal.u || 0) > (state.goal.u || 0))) {
    state.goal = inc.goal;
    res.upd++;
  }

  // Parámetros de proyección
  if ((inc.projU || 0) > (state.projU || 0)) {
    state.proj = inc.proj;
    state.projU = inc.projU;
    res.upd++;
  }

  // Parámetros de cuenta remunerada (TIN / IRPF / fecha de inicio)
  if ((inc.remunU || 0) > (state.remunU || 0)) {
    state.remun = inc.remun;
    state.remunU = inc.remunU;
    res.upd++;
  }

  // Historial diario de saldos de cuenta remunerada
  if (inc.remunHistory && inc.remunHistory.length) {
    const byDate = {};
    (state.remunHistory || []).forEach((h) => { byDate[h.date] = h; });
    inc.remunHistory.forEach((h) => {
      if (!byDate[h.date] || h.u > byDate[h.date].u) byDate[h.date] = h;
    });
    state.remunHistory = Object.keys(byDate).sort().map((d) => byDate[d]);
  }

  // Reglas de traspasos internos bancarios
  if ((inc.bankRulesU || 0) > (state.bankRulesU || 0)) {
    state.bankRules = inc.bankRules;
    state.bankRulesU = inc.bankRulesU;
    res.upd++;
  }

  // Instantáneas históricas de valoración
  if (inc.history && inc.history.length) {
    const byDate = {};
    (state.history || []).forEach((h) => { byDate[h.date] = h; });
    inc.history.forEach((h) => {
      if (!byDate[h.date] || h.u > byDate[h.date].u) byDate[h.date] = h;
    });
    state.history = Object.keys(byDate).sort().map((d) => byDate[d]);
  }

  return res;
}

export function exportData(state) {
  return Object.assign({ app: "mi-cartera", version: 3, savedAt: new Date().toISOString() }, state);
}
