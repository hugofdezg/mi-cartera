// Motor de cálculos financieros: compras/ventas (coste medio), retiradas, dividendos, XIRR y proyecciones

import { DAY_MS, DATE_RE, cmpDate, pad2, sum, toTime, todayStr } from "./format.js";

const EPS = 1e-9;

function sortOpsChrono(ops) {
  return ops.slice().sort((a, b) => {
    const d = cmpDate(a, b);
    if (d !== 0) return d;
    // En la misma fecha, procesar compras antes que ventas para evitar saldos negativos intermedios
    if (a.side !== b.side) return a.side === "buy" ? -1 : 1;
    return (a.u || 0) - (b.u || 0);
  });
}

export function computeXirr(transfers, totalValue, asOfDate = todayStr()) {
  const flows = [];
  (transfers || []).forEach((t) => {
    const amt = Number(t.amount);
    if (!(amt > 0)) return;
    // Desde el punto de vista del inversor: ingreso a cartera = flujo negativo; retirada = flujo positivo
    flows.push({ t: toTime(t.date), cf: t.kind === "withdrawal" ? amt : -amt });
  });
  const endT = toTime(asOfDate);
  if (totalValue > 0) {
    flows.push({ t: endT, cf: totalValue });
  }
  if (flows.length < 2) return { rate: null, spanDays: 0 };

  let hasPos = false;
  let hasNeg = false;
  let minT = Infinity;
  let maxT = -Infinity;
  flows.forEach((f) => {
    if (f.cf > 0) hasPos = true;
    if (f.cf < 0) hasNeg = true;
    if (f.t < minT) minT = f.t;
    if (f.t > maxT) maxT = f.t;
  });

  const spanDays = Math.max(0, (maxT - minT) / DAY_MS);
  if (!hasPos || !hasNeg || spanDays < 15) return { rate: null, spanDays };

  const npv = (r) => {
    const base = 1 + r;
    if (base <= 0) return Infinity;
    let total = 0;
    for (let i = 0; i < flows.length; i++) {
      const yrs = (flows[i].t - minT) / (365 * DAY_MS);
      total += flows[i].cf / Math.pow(base, yrs);
    }
    return total;
  };

  // Búsqueda de intervalo con cambio de signo (garantiza convergencia sin divergencias de Newton)
  const grid = [-0.999, -0.95, -0.8, -0.5, -0.25, -0.1, 0, 0.05, 0.15, 0.35, 0.75, 1.5, 3, 6, 15, 50, 200];
  let lo = null;
  let hi = null;
  let fLo = null;

  for (let i = 0; i < grid.length; i++) {
    const r = grid[i];
    const val = npv(r);
    if (!isFinite(val)) continue;
    if (Math.abs(val) < 1e-9) return { rate: r, spanDays };
    if (lo !== null && ((fLo > 0 && val < 0) || (fLo < 0 && val > 0))) {
      hi = r;
      break;
    }
    lo = r;
    fLo = val;
  }

  if (lo === null || hi === null) return { rate: null, spanDays };

  for (let iter = 0; iter < 80; iter++) {
    const mid = (lo + hi) / 2;
    const fMid = npv(mid);
    if (!isFinite(fMid) || Math.abs(fMid) < 1e-10 || Math.abs(hi - lo) < 1e-10) {
      return { rate: mid, spanDays };
    }
    if ((fLo > 0 && fMid > 0) || (fLo < 0 && fMid < 0)) {
      lo = mid;
      fLo = fMid;
    } else {
      hi = mid;
    }
  }
  return { rate: (lo + hi) / 2, spanDays };
}

export function compute(state, asOfDate = todayStr()) {
  const by = {};
  let buyOutflows = 0;
  let sellInflows = 0;
  let totalFees = 0;
  let totalBoughtNet = 0;
  let totalSoldNet = 0;

  sortOpsChrono(state.ops || []).forEach((o) => {
    const a = by[o.asset] || (by[o.asset] = {
      asset: o.asset,
      type: o.type || "ETF",
      platform: o.platform || "IBKR",
      qty: 0,
      gross: 0,
      openFee: 0,
      realizedPnl: 0,
      dividendsNet: 0,
      totalBought: 0,
      totalSold: 0,
      totalFees: 0,
      last: o.price,
      oversold: false
    });

    a.type = o.type || a.type;
    a.platform = o.platform || a.platform;
    a.last = o.price;
    a.totalFees += o.fee;
    totalFees += o.fee;

    const notional = o.qty * o.price;
    if (o.side === "sell") {
      const proceeds = notional - o.fee;
      sellInflows += proceeds;
      totalSoldNet += notional;
      a.totalSold += notional;

      if (o.qty > a.qty + EPS) {
        a.oversold = true;
      }
      const sellQty = Math.min(o.qty, a.qty);
      const frac = a.qty > EPS ? sellQty / a.qty : 0;
      const removedGross = a.gross * frac;
      const removedFee = a.openFee * frac;
      a.realizedPnl += proceeds - (removedGross + removedFee);
      a.qty = Math.max(0, a.qty - o.qty);
      if (a.qty < EPS) {
        a.qty = 0;
        a.gross = 0;
        a.openFee = 0;
      } else {
        a.gross = Math.max(0, a.gross - removedGross);
        a.openFee = Math.max(0, a.openFee - removedFee);
      }
    } else {
      buyOutflows += notional + o.fee;
      totalBoughtNet += notional;
      a.qty += o.qty;
      a.gross += notional;
      a.openFee += o.fee;
      a.totalBought += notional;
    }
  });

  // Dividendos
  let dividendsGross = 0;
  let dividendsTax = 0;
  let dividendsNet = 0;
  (state.dividends || []).forEach((d) => {
    const net = d.amount - (d.tax || 0);
    dividendsGross += d.amount;
    dividendsTax += d.tax || 0;
    dividendsNet += net;
    if (by[d.asset]) {
      by[d.asset].dividendsNet += net;
    }
  });

  let openGross = 0;
  let openCost = 0;
  let value = 0;
  let realizedPnl = 0;
  let hasOversold = false;

  const allAssets = Object.keys(by).map((k) => {
    const a = by[k];
    const manual = Number(state.prices && state.prices[a.asset]);
    a.manual = manual > 0;
    a.cur = a.manual ? manual : a.last;
    a.value = a.qty * a.cur;
    a.cost = a.gross + a.openFee;
    a.pnl = a.value - a.cost;
    a.pct = a.cost > EPS ? a.pnl / a.cost : 0;
    a.avg = a.qty > EPS ? a.gross / a.qty : 0;
    a.changePct = state.priceMeta && state.priceMeta[a.asset] ? state.priceMeta[a.asset].changePct : null;

    openGross += a.gross;
    openCost += a.cost;
    value += a.value;
    realizedPnl += a.realizedPnl;
    if (a.oversold) hasOversold = true;
    return a;
  });

  const assets = allAssets.filter((a) => a.qty > EPS);
  const closedAssets = allAssets.filter((a) => a.qty <= EPS);

  let deposits = 0;
  let withdrawals = 0;
  (state.transfers || []).forEach((t) => {
    if (t.kind === "withdrawal") withdrawals += t.amount;
    else deposits += t.amount;
  });

  const transferred = deposits - withdrawals;
  const cash = transferred + dividendsNet - buyOutflows + sellInflows;
  const total = value + cash;
  const unrealizedPnl = value - openCost;
  const totalPnl = unrealizedPnl + realizedPnl + dividendsNet;

  // Base para el porcentaje de rentabilidad global:
  // si solo hay compras sin ventas ni dividendos, mantiene la coherencia sobre el capital invertido o transferido
  const hasRealizedOrDiv = Math.abs(realizedPnl) > EPS || dividendsNet > EPS || withdrawals > EPS;
  const pctBase = hasRealizedOrDiv
    ? (transferred > EPS ? transferred : (totalBoughtNet + totalFees))
    : (openCost > EPS ? openCost : transferred);
  const pct = pctBase > EPS ? totalPnl / pctBase : 0;

  const xirr = computeXirr(state.transfers || [], total, asOfDate);

  // Desgloses por plataforma y tipo de activo (posiciones abiertas)
  const byPlatformMap = {};
  const byTypeMap = {};
  assets.forEach((a) => {
    const p = byPlatformMap[a.platform] || (byPlatformMap[a.platform] = { name: a.platform, value: 0, cost: 0, count: 0 });
    p.value += a.value;
    p.cost += a.cost;
    p.count += 1;

    const ty = byTypeMap[a.type] || (byTypeMap[a.type] = { name: a.type, value: 0, cost: 0, count: 0 });
    ty.value += a.value;
    ty.cost += a.cost;
    ty.count += 1;
  });

  // Resumen anual combinado (operaciones, dividendos y transferencias)
  const yearMap = {};
  const getYear = (y) => yearMap[y] || (yearMap[y] = {
    year: y,
    bought: 0,
    sold: 0,
    fees: 0,
    dividendsNet: 0,
    deposits: 0,
    withdrawals: 0,
    opsCount: 0
  });
  (state.ops || []).forEach((o) => {
    const row = getYear(o.date.slice(0, 4));
    const n = o.qty * o.price;
    if (o.side === "sell") row.sold += n;
    else row.bought += n;
    row.fees += o.fee;
    row.opsCount += 1;
  });
  (state.dividends || []).forEach((d) => {
    const row = getYear(d.date.slice(0, 4));
    row.dividendsNet += d.amount - (d.tax || 0);
  });
  (state.transfers || []).forEach((t) => {
    const row = getYear(t.date.slice(0, 4));
    if (t.kind === "withdrawal") row.withdrawals += t.amount;
    else row.deposits += t.amount;
  });
  const byYear = Object.keys(yearMap).sort().reverse().map((y) => {
    const r = yearMap[y];
    r.netTransferred = r.deposits - r.withdrawals;
    return r;
  });

  return {
    assets,
    closedAssets,
    allAssets,
    gross: openGross,
    openCost,
    spent: buyOutflows,
    totalBoughtNet,
    totalSoldNet,
    fee: totalFees,
    value,
    deposits,
    withdrawals,
    transferred,
    dividendsGross,
    dividendsTax,
    dividendsNet,
    cash,
    total,
    unrealizedPnl,
    realizedPnl,
    pnl: totalPnl,
    pct,
    xirr,
    hasOversold,
    byPlatform: Object.values(byPlatformMap).sort((a, b) => b.value - a.value),
    byType: Object.values(byTypeMap).sort((a, b) => b.value - a.value),
    byYear
  };
}

export function projSeries(v0, contrib, fee, ratePct, months) {
  const m = Math.pow(1 + ratePct / 100, 1 / 12) - 1;
  const net = contrib > 0 ? Math.max(0, contrib - fee) : 0;
  let v = v0;
  const out = [v0];
  for (let i = 1; i <= months; i++) {
    v = Math.max(0, v * (1 + m) + net);
    out.push(v);
  }
  return out;
}

export function recordSnapshot(state, computed, dateStr = todayStr()) {
  const empty = !(state.ops && state.ops.length) && !(state.transfers && state.transfers.length) && !(state.dividends && state.dividends.length);
  if (empty) return;
  if (!Array.isArray(state.history)) state.history = [];
  const entry = {
    date: dateStr,
    value: +computed.value.toFixed(2),
    total: +computed.total.toFixed(2),
    invested: +computed.openCost.toFixed(2),
    cash: +computed.cash.toFixed(2),
    u: Date.now()
  };
  const idx = state.history.findIndex((h) => h.date === dateStr);
  if (idx >= 0) state.history[idx] = entry;
  else {
    state.history.push(entry);
    state.history.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  }
}

export function isEmptyState(state) {
  return !(state.ops && state.ops.length) && !(state.transfers && state.transfers.length) && !(state.dividends && state.dividends.length);
}

export function recordRemunSnapshot(state, balance, dateStr = todayStr()) {
  const b = Number(balance);
  if (!isFinite(b) || b < 0 || !DATE_RE.test(dateStr)) return false;
  if (!Array.isArray(state.remunHistory)) state.remunHistory = [];
  const val = +b.toFixed(2);
  const idx = state.remunHistory.findIndex((h) => h.date === dateStr);
  if (idx >= 0) {
    if (Math.abs(state.remunHistory[idx].balance - val) < 0.005) return false;
    state.remunHistory[idx] = { date: dateStr, balance: val, u: Date.now() };
  } else {
    state.remunHistory.push({ date: dateStr, balance: val, u: Date.now() });
    state.remunHistory.sort((a, b2) => (a.date < b2.date ? -1 : a.date > b2.date ? 1 : 0));
  }
  return true;
}

// Cálculo exacto día a día de intereses devengados (soporta fecha de inicio y cambios/retiradas de saldo en el mes)
export function computeRemun(balance, rateOrCfg, taxPctOrHist = 19, maybeNowOrHist = null, maybeNow = null) {
  let ratePct = 2.5;
  let taxPct = 19;
  let startDate = "";
  let history = [];
  let now = new Date();

  if (rateOrCfg && typeof rateOrCfg === "object") {
    ratePct = Number(rateOrCfg.rate) || 0;
    taxPct = rateOrCfg.taxPct !== undefined ? Number(rateOrCfg.taxPct) : 19;
    startDate = DATE_RE.test(String(rateOrCfg.startDate || "")) ? String(rateOrCfg.startDate) : "";
    history = Array.isArray(taxPctOrHist) ? taxPctOrHist : [];
    now = maybeNowOrHist instanceof Date ? maybeNowOrHist : new Date();
  } else {
    ratePct = Number(rateOrCfg) || 0;
    taxPct = Number(taxPctOrHist) || 0;
    if (Array.isArray(maybeNowOrHist)) {
      history = maybeNowOrHist;
      now = maybeNow instanceof Date ? maybeNow : new Date();
    } else if (maybeNowOrHist instanceof Date) {
      now = maybeNowOrHist;
    }
  }

  const P = Math.max(0, Number(balance) || 0);
  const tin = Math.max(0, ratePct) / 100;
  const tax = Math.min(50, Math.max(0, taxPct)) / 100;
  const netMult = 1 - tax;

  const year = now.getFullYear();
  const month = now.getMonth();
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || (year % 400 === 0);
  const daysInYear = isLeap ? 366 : 365;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const dayOfMonth = Math.min(daysInMonth, Math.max(1, now.getDate()));
  const daysLeft = Math.max(0, daysInMonth - dayOfMonth);

  const monthPrefix = `${year}-${pad2(month + 1)}-`;
  const today = `${monthPrefix}${pad2(dayOfMonth)}`;
  const effectiveStart = startDate || `${monthPrefix}01`;

  // Construir línea temporal de saldos (historial guardado + saldo vivo de hoy)
  const snapMap = {};
  history.forEach((h) => {
    if (h && DATE_RE.test(h.date) && isFinite(Number(h.balance)) && Number(h.balance) >= 0) {
      snapMap[h.date] = Number(h.balance);
    }
  });
  snapMap[today] = P;
  const snapDates = Object.keys(snapMap).sort();

  const balanceOn = (ds) => {
    if (ds < effectiveStart) return 0;
    let found = null;
    for (let i = 0; i < snapDates.length; i++) {
      if (snapDates[i] <= ds) found = snapMap[snapDates[i]];
      else break;
    }
    return found !== null ? found : P;
  };

  let accruedMonthGross = 0;
  let accruedMonthNet = 0;
  let activeDays = 0;
  const dailyLog = [];

  for (let d = 1; d <= dayOfMonth; d++) {
    const ds = `${monthPrefix}${pad2(d)}`;
    if (ds < effectiveStart) continue;
    const dayBal = balanceOn(ds);
    const dg = (dayBal * tin) / daysInYear;
    const dn = dg * netMult;
    accruedMonthGross += dg;
    accruedMonthNet += dn;
    if (dayBal > 0) activeDays++;
    dailyLog.push({ date: ds, balance: dayBal, gross: dg, net: dn });
  }

  const todayActive = today >= effectiveStart;
  const dailyGross = todayActive ? (P * tin) / daysInYear : 0;
  const dailyNet = dailyGross * netMult;

  const fullMonthGross = accruedMonthGross + daysLeft * dailyGross;
  const fullMonthNet = accruedMonthNet + daysLeft * dailyNet;

  const totalActiveMonthDays = dailyLog.length + daysLeft;
  const monthProgress = totalActiveMonthDays > 0 ? dailyLog.length / totalActiveMonthDays : 0;

  const annualSimpleGross = P * tin;
  const annualSimpleNet = annualSimpleGross * netMult;

  const monthlyRateGross = tin / 12;
  const monthlyRateNet = monthlyRateGross * netMult;
  const taeGross = Math.pow(1 + monthlyRateGross, 12) - 1;
  const taeNet = Math.pow(1 + monthlyRateNet, 12) - 1;

  let cur = P;
  const months12 = [];
  for (let i = 1; i <= 12; i++) {
    const d = new Date(year, month + i, 1);
    const label = d.toLocaleDateString("es-ES", { month: "short", year: "2-digit" });
    const intGross = cur * monthlyRateGross;
    const intNet = intGross * netMult;
    cur += intNet;
    months12.push({ month: i, label, interestGross: intGross, interestNet: intNet, balance: cur });
  }

  return {
    balance: P,
    ratePct: tin * 100,
    taxPct: tax * 100,
    startDate: effectiveStart,
    daysInYear,
    daysInMonth,
    dayOfMonth,
    activeDays,
    totalActiveMonthDays,
    daysLeft,
    monthProgress,
    dailyGross,
    dailyNet,
    accruedMonthGross,
    accruedMonthNet,
    fullMonthGross,
    fullMonthNet,
    annualSimpleGross,
    annualSimpleNet,
    annualCompoundNet: cur - P,
    endBalance12m: cur,
    taeGross,
    taeNet,
    dailyLog,
    months12
  };
}
