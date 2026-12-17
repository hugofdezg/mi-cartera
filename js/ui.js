// Vistas HTML de cada pestaña (Resumen global, Inversiones con sub-vistas, Banco, Cuenta remunerada y Más)

import {
  MONTH_MS, cls, cmpDate, esc, eur, eurP, eurS, fmtDate,
  pad2, pctF, pctLabel, pctPlain, qtyF, sum, ticker, toTime, todayStr
} from "./format.js";
import { computeRemun, isEmptyState, projSeries } from "./calc.js";
import { allocChart, evoChart, projChart } from "./charts.js";
import { getApiKey, priceNote, symbolFor } from "./quotes.js";
import {
  getIbkrQueryId, getIbkrToken, getIbkrUseSecrets, getLastIbkrSync,
  getWorkerKey, getWorkerUrl, isAutoSyncEnabled, isIbkrConfigured
} from "./ibkr.js";
import {
  accountsByCategory, bankBalanceByCategory, bankConsentDaysLeft,
  formatEbAccountsSecret, hasBankAccounts, inferBankCategory, totalBankBalance
} from "./bank.js";
import { APP_VERSION } from "./state.js";

function metric(k, v, sub = "", c = "", wide = false) {
  return `<div${wide ? ' style="grid-column:1/-1"' : ""}><span>${k}</span><b${c ? ` class="${c}"` : ""}>${v}</b>${sub ? `<small>${sub}</small>` : ""}</div>`;
}

function panelSec(title, inner) {
  return `<section class="sec"><div class="sec-h"><h2>${title}</h2></div><div class="panel" style="margin-top:0">${inner}</div></section>`;
}

export function li(k, v, s = "") {
  return `<div class="li"><span class="k">${k}</span><span class="v">${v}${s ? `<span class="s">${s}</span>` : ""}</span></div>`;
}

function matchQ(txt, q) {
  return !q || txt.toLowerCase().includes(q.toLowerCase().trim());
}

function yearsOf(arr) {
  return Array.from(new Set(arr.map((r) => r.date.slice(0, 4)))).sort().reverse();
}

function fmtShortTs(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function goalPanel(state, c, netWorth) {
  const g = state.goal && !state.goal.off ? state.goal : null;
  if (!g) {
    return panelSec(
      "Meta",
      '<p class="note" style="margin:0 0 4px;font-size:13px">Fija un objetivo de patrimonio y una fecha. La app te dirá cuánto te falta y cuánto tendrías que aportar al mes.</p><button class="btn ghost wide" data-act="goal">Fijar una meta</button>'
    );
  }
  const cur = netWorth !== undefined ? netWorth : c.total;
  const rem = Math.max(g.amount - cur, 0);
  const pct = Math.max(0, Math.min(cur / g.amount, 1));
  const today = todayStr();
  const now = toTime(today);
  const end = toTime(g.date);
  const mLeft = (end - now) / MONTH_MS;

  let h = `<div class="sec-h" style="padding:0 0 4px"><b>${esc(g.name || "Mi meta")}</b><button class="linkbtn" data-act="goal">Editar</button></div>` +
    `<div style="font-family:var(--mono);font-size:15px">${eur.format(cur)} <span style="color:var(--muted)">de ${eur.format(g.amount)}</span></div>` +
    `<div class="bar" role="img" aria-label="Progreso de la meta"><i style="width:${pct * 100}%;background:${rem === 0 ? "var(--pos)" : "var(--blue)"}"></i></div>` +
    `<div class="note" style="margin-top:0">${pctPlain.format(pct)} conseguido</div>`;

  let rows = "";
  if (rem === 0) {
    rows += li("Estado", '<span class="pos">Meta alcanzada</span>');
  } else {
    rows += li("Te faltan", eur.format(rem));
    rows += li(
      "Fecha objetivo",
      fmtDate(g.date),
      mLeft > 0 ? `quedan ${mLeft < 1 ? "menos de 1 mes" : `${qtyF.format(Math.round(mLeft * 10) / 10)} meses`}` : ""
    );
    if (mLeft > 0) {
      rows += li("Aportación mensual necesaria", eur.format(rem / Math.max(1, Math.ceil(mLeft))));
    } else {
      rows += li("Estado", '<span class="neg">La fecha ya ha pasado</span>');
    }

    const deposits = (state.transfers || []).filter((t) => t.kind !== "withdrawal");
    const first = deposits.map((t) => t.date).sort()[0];
    const spanDays = first ? (now - toTime(first)) / (1000 * 60 * 60 * 24) : 0;
    if (spanDays >= 60) {
      const rate = c.transferred / Math.max(1, spanDays / 30.4375);
      rows += li("Tu ritmo neto de aportación", `${eur.format(rate)} al mes`);
      if (rate > 0) {
        const months = rem / rate;
        const when = new Date(now + months * MONTH_MS);
        const txt = when.toLocaleDateString("es-ES", { month: "long", year: "numeric" });
        const ok = mLeft > 0 && months <= mLeft;
        rows += li(
          "A este ritmo llegarías",
          `<span class="${ok ? "pos" : "neg"}">${esc(txt)}</span>`,
          mLeft > 0 ? (ok ? "a tiempo" : "con retraso") : ""
        );
      }
    } else {
      rows += '<div class="note">Para estimar tu ritmo de aportación hacen falta al menos 2 meses de historial.</div>';
    }
  }
  h += `<div class="ledger" style="margin-top:8px">${rows}</div>` +
    '<div class="note">El cálculo no incluye rentabilidad futura: no asume que tus inversiones suban ni bajen.</div>';
  return panelSec("Meta", h);
}

function quoteBlock(ctx) {
  const hasIbkr = isIbkrConfigured();
  const busy = ctx.quoting || ctx.ibkrSyncing;
  const label = busy
    ? "Actualizando…"
    : hasIbkr
      ? "Actualizar IBKR y precios"
      : "Actualizar precios";
  const lastIbkr = hasIbkr && getLastIbkrSync() ? `<div class="note">Última sincronización IBKR: ${fmtShortTs(getLastIbkrSync())}.</div>` : "";
  const statusMsg = [ctx.ibkrMsg, ctx.quoteMsg].filter(Boolean).join(" ");
  return `<button class="btn wide" data-act="${hasIbkr ? "sync-all" : "quotes"}"${busy ? " disabled" : ""}>${label}</button>` +
    (statusMsg ? `<div class="note" style="font-size:13px;color:var(--ink)">${esc(statusMsg)}</div>` : lastIbkr);
}

function wealthSplitChart(invVal, bankVal, remunVal) {
  const items = [];
  if (invVal > 0) items.push({ n: "Inversiones", v: invVal, c: "var(--blue)" });
  if (bankVal > 0) items.push({ n: "Banco", v: bankVal, c: "var(--teal)" });
  if (remunVal > 0) items.push({ n: "Cuenta remunerada", v: remunVal, c: "var(--orange)" });
  const tot = sum(items, (x) => x.v);
  if (!(tot > 0)) return '<div class="empty">Sin datos todavía.</div>';

  let h = '<div class="stack" role="img" aria-label="Distribución del patrimonio total">';
  items.forEach((x) => { h += `<i style="width:${(x.v / tot) * 100}%;background:${x.c}"></i>`; });
  h += "</div>";
  items.forEach((x) => {
    h += `<div class="al"><span><i class="dot" style="background:${x.c}"></i>${esc(x.n)}</span><b>${pctPlain.format(x.v / tot)} · ${eur.format(x.v)}</b></div>`;
  });
  return h;
}

// ---------- 1. RESUMEN GLOBAL ----------

export function viewResumen(state, c, ctx) {
  const bankAccs = accountsByCategory(ctx.bank, "checking");
  const remunAccs = accountsByCategory(ctx.bank, "savings");
  const bankBal = bankBalanceByCategory(ctx.bank, "checking");
  const remunBal = bankBalanceByCategory(ctx.bank, "savings");
  const hasAnyBank = hasBankAccounts(ctx.bank);

  if (isEmptyState(state) && !hasAnyBank) {
    const hasIbkr = isIbkrConfigured();
    return `<div class="panel hero"><div class="lbl">Patrimonio total</div><div class="big">${eur.format(0)}</div></div>` +
      '<div class="empty"><b>Aún no hay datos.</b><br>Registra tu primera transferencia y operación, conecta IBKR o tus bancos en Más, o carga datos de ejemplo.</div>' +
      (hasIbkr ? `<button class="btn wide" data-act="sync-all"${ctx.ibkrSyncing ? " disabled" : ""}>${ctx.ibkrSyncing ? "Sincronizando con IBKR…" : "Traer mi cartera desde IBKR"}</button>` : "") +
      '<div class="row"><button class="btn" data-act="new-trf">Nueva transferencia</button><button class="btn ghost" data-act="new-op">Nueva operación</button></div>' +
      '<button class="btn ghost wide" data-act="seed">Cargar datos de ejemplo</button>' +
      (ctx.ibkrMsg ? `<div class="note" style="font-size:13px;color:var(--ink)">${esc(ctx.ibkrMsg)}</div>` : "");
  }

  const invTotal = c.total;
  const totalBanks = (bankBal || 0) + (remunBal || 0);
  const netWorth = invTotal + totalBanks;
  const remunInfo = computeRemun(remunBal || 0, state.remun, state.remunHistory);

  let chips = "";
  if (!isEmptyState(state)) {
    chips += `<span class="chip">P&amp;L inversiones <b class="${cls(c.pnl)}">${eurS.format(c.pnl)} (${pctF.format(c.pct)})</b></span>`;
    if (c.xirr && c.xirr.rate !== null) {
      chips += `<span class="chip">TIR anual <b class="${cls(c.xirr.rate)}">${pctF.format(c.xirr.rate)}</b></span>`;
    }
  }
  if ((remunBal || 0) > 0 && state.remun.rate > 0) {
    chips += `<span class="chip">Interés remun. <b class="pos">+${eur.format(remunInfo.fullMonthNet)}/mes</b></span>`;
  }

  const busy = ctx.quoting || ctx.ibkrSyncing || ctx.bankBusy;

  let h = `<div class="cols"><div class="col"><div class="panel hero">` +
    `<div class="lbl">Patrimonio total</div>` +
    `<div class="big">${eur.format(netWorth)}</div>` +
    `<div class="sub">Inversiones + Banco + Cuenta remunerada</div>` +
    (chips ? `<div class="chips">${chips}</div>` : "") +
    `</div>`;

  // Pilares clicables para navegar a cada sección
  const invPct = netWorth > 0 ? pctPlain.format(Math.max(0, invTotal) / netWorth) : "0,0 %";
  const bankPct = netWorth > 0 ? pctPlain.format(Math.max(0, bankBal || 0) / netWorth) : "0,0 %";
  const remunPct = netWorth > 0 ? pctPlain.format(Math.max(0, remunBal || 0) / netWorth) : "0,0 %";

  const invSub = isEmptyState(state)
    ? "Sin operaciones registradas"
    : `${c.assets.length} ${c.assets.length === 1 ? "posición" : "posiciones"} · efectivo ${eur.format(c.cash)}`;
  const bankSub = bankAccs.length
    ? bankAccs.map((a) => a.label).join(", ")
    : "Conecta imagin / banco en Más";
  const remunSub = remunAccs.length
    ? `${remunAccs.map((a) => a.label).join(", ")} · ${pctLabel(state.remun.rate)} TIN`
    : "Conecta Trade Republic en Más";

  h += '<div class="pillars">' +
    `<button class="pillar" data-tab="inv">` +
      `<div class="pl-l"><b>Inversiones</b><small>${esc(invSub)}</small></div>` +
      `<div class="pl-r"><b>${eur.format(invTotal)}</b><small class="${cls(c.pnl)}">${isEmptyState(state) ? invPct : `${eurS.format(c.pnl)} · ${invPct}`}</small></div>` +
    `</button>` +
    `<button class="pillar p-bank" data-tab="banco">` +
      `<div class="pl-l"><b>Banco</b><small>${esc(bankSub)}</small></div>` +
      `<div class="pl-r"><b>${bankBal !== null ? eur.format(bankBal) : "—"}</b><small>${bankBal !== null ? bankPct : "Sin conectar"}</small></div>` +
    `</button>` +
    `<button class="pillar p-remun" data-tab="remun">` +
      `<div class="pl-l"><b>Cuenta remunerada</b><small>${esc(remunSub)}</small></div>` +
      `<div class="pl-r"><b>${remunBal !== null ? eur.format(remunBal) : "—"}</b><small class="${(remunBal || 0) > 0 && remunInfo.accruedMonthNet > 0 ? "pos" : ""}">${remunBal !== null ? `+${eur.format(remunInfo.accruedMonthNet)} este mes · ${remunPct}` : "Sin conectar"}</small></div>` +
    `</button>` +
    "</div>";

  // Botón único de refresco total si hay alguna conexión activa
  if (isIbkrConfigured() || hasAnyBank || getWorkerUrl()) {
    const statusMsg = [ctx.ibkrMsg, ctx.quoteMsg, ctx.bankMsg].filter(Boolean).join(" ");
    h += `<button class="btn wide" data-act="sync-everything"${busy ? " disabled" : ""}>${busy ? "Actualizando todo…" : "Actualizar todo"}</button>` +
      (statusMsg ? `<div class="note" style="font-size:13px;color:var(--ink)">${esc(statusMsg)}</div>` : "");
  }

  // Avisos de permisos PSD2 próximos a caducar
  ((ctx.bank && ctx.bank.accounts) || []).forEach((a) => {
    const days = bankConsentDaysLeft(a);
    if (a.expired || (days !== null && days <= 14)) {
      h += `<div class="warn-box">${esc(a.label)}: ${a.expired ? "el permiso PSD2 ha caducado." : `caduca en ${Math.max(0, days)} días.`} ` +
        `<button class="linkbtn" data-act="bank-reauth" data-aspsp="${esc(a.aspspName || "")}" data-country="${esc(a.country || "ES")}" style="color:var(--ink);text-decoration:underline;margin-left:4px">Renovar</button></div>`;
    }
  });

  h += '</div><div class="col">';
  h += panelSec("Distribución del patrimonio", wealthSplitChart(invTotal, bankBal || 0, remunBal || 0));
  if (!isEmptyState(state)) {
    h += panelSec("Evolución de inversiones", evoChart(state, c));
  }
  h += goalPanel(state, c, netWorth);
  h += "</div></div>";
  return h;
}

// ---------- 2. INVERSIONES (Cartera / Operaciones / Transferencias / Proyección) ----------

function viewInvCartera(state, c, ctx) {
  if (isEmptyState(state)) {
    const hasIbkr = isIbkrConfigured();
    return `<div class="panel hero"><div class="lbl">Valor liquidativo neto</div><div class="big">${eur.format(0)}</div></div>` +
      '<div class="empty"><b>Aún no hay operaciones.</b><br>Registra tu primera transferencia y compra, o sincroniza desde IBKR.</div>' +
      (hasIbkr ? `<button class="btn wide" data-act="sync-all"${ctx.ibkrSyncing ? " disabled" : ""}>${ctx.ibkrSyncing ? "Sincronizando con IBKR…" : "Traer mi cartera desde IBKR"}</button>` : "") +
      '<div class="row"><button class="btn" data-act="new-trf">Nueva transferencia</button><button class="btn ghost" data-act="new-op">Nueva operación</button></div>' +
      '<button class="btn ghost wide" data-act="seed">Cargar datos de ejemplo</button>';
  }

  let chips = "";
  if (c.xirr && c.xirr.rate !== null) {
    const recent = c.xirr.spanDays < 90 ? " *" : "";
    chips += `<span class="chip" title="Rentabilidad anualizada ponderada por dinero (XIRR)">TIR anual <b class="${cls(c.xirr.rate)}">${pctF.format(c.xirr.rate)}${recent}</b></span>`;
  } else if (c.deposits > 0) {
    chips += '<span class="chip">TIR anual <b>&lt; 15 días</b></span>';
  }
  if (Math.abs(c.realizedPnl) > 0.005 || c.dividendsNet > 0.005) {
    chips += `<span class="chip">No realizado <b class="${cls(c.unrealizedPnl)}">${eurS.format(c.unrealizedPnl)}</b></span>`;
  }
  if (Math.abs(c.realizedPnl) > 0.005) {
    chips += `<span class="chip">Realizado <b class="${cls(c.realizedPnl)}">${eurS.format(c.realizedPnl)}</b></span>`;
  }
  if (c.dividendsNet > 0.005) {
    chips += `<span class="chip">Dividendos <b class="pos">${eurS.format(c.dividendsNet)}</b></span>`;
  }

  const subTxt = (Math.abs(c.realizedPnl) > 0.005 || c.dividendsNet > 0.005)
    ? "Beneficio total (no realizado + realizado + dividendos), comisiones incluidas"
    : "P&L no realizado, con comisiones incluidas";
  const xirrNote = c.xirr && c.xirr.rate !== null && c.xirr.spanDays < 90
    ? '<div class="note">* Historial menor de 90 días: la TIR anualizada puede ser volátil.</div>'
    : "";

  let h = `<div class="cols"><div class="col"><div class="panel hero">` +
    `<div class="lbl">Valor liquidativo neto (Inversiones)</div>` +
    `<div class="big">${eur.format(c.total)}</div>` +
    `<div class="pnl ${cls(c.pnl)}"><span>${eurS.format(c.pnl)}</span><span>${pctF.format(c.pct)}</span></div>` +
    `<div class="sub">${subTxt}</div>` +
    (chips ? `<div class="chips">${chips}</div>` : "") +
    xirrNote +
    (c.hasOversold ? '<div class="warn-box">Hay alguna venta que supera las participaciones en cartera. Revisa las fechas o cantidades en Operaciones.</div>' : "") +
    `</div>`;

  const trfSub = c.withdrawals > 0 ? `ingr. ${eur.format(c.deposits)} · ret. ${eur.format(c.withdrawals)}` : "";
  const feeSub = c.totalBoughtNet ? `${pctPlain.format(c.fee / c.totalBoughtNet)} de lo comprado` : "";

  h += '<div class="mgrid">' +
    metric("Efectivo bróker", eur.format(c.cash), "", c.cash < 0 ? "neg" : "") +
    metric("Invertido abierto", eur.format(c.gross), c.closedAssets.length ? `${c.assets.length} activas · ${c.closedAssets.length} cerradas` : "") +
    metric("Transferido neto", eur.format(c.transferred), trfSub) +
    metric("Comisiones", eur.format(c.fee), feeSub) +
    "</div>";

  h += '<div class="row"><button class="btn" data-act="new-op">Nueva operación</button><button class="btn ghost" data-act="new-trf">Nueva transferencia</button></div>';

  let t = "";
  if (!c.assets.length) {
    t = '<div class="empty" style="padding:6px 0">No tienes posiciones abiertas ahora mismo.</div>';
    if (isIbkrConfigured()) t += quoteBlock(ctx);
  } else {
    t = '<div class="tbl-wrap"><div class="tbl"><div class="th"><span>Activo</span><span>Cant.</span><span>Últ.</span><span>Valor</span><span>P&amp;L</span></div>';
    c.assets.forEach((a) => {
      const chg = a.changePct !== null && isFinite(a.changePct)
        ? `<small class="p ${cls(a.changePct)}">${pctF.format(a.changePct)} hoy</small>`
        : "";
      t += `<div class="tr">` +
        `<span class="tk"><b>${esc(ticker(a.asset))}</b><small>${esc(a.asset)}</small></span>` +
        `<span>${qtyF.format(a.qty)}</span>` +
        `<span>${eurP.format(a.cur)}${chg}</span>` +
        `<span>${eur.format(a.value)}</span>` +
        `<span class="${cls(a.pnl)}">${eurS.format(a.pnl)}<small class="p">${pctF.format(a.pct)}</small></span>` +
        `</div>`;
    });
    t += '</div></div><div class="pedit">';
    c.assets.forEach((a) => {
      t += `<label>Precio actual de <b>${esc(ticker(a.asset))}</b> (€) · coste medio ${eurP.format(a.avg)}` +
        `<input class="pinput" type="number" inputmode="decimal" step="any" min="0" data-price="${esc(a.asset)}" value="${a.manual ? a.cur : ""}" placeholder="${String(a.cur).replace(".", ",")}" aria-label="Precio actual de ${esc(a.asset)}"></label>` +
        (a.manual
          ? priceNote(state, a)
          : '<div class="note">Usando el último precio de operación. Pulsa Actualizar o escribe el precio de mercado.</div>');
    });
    t += "</div>";
    t += quoteBlock(ctx);
  }
  h += panelSec("Posiciones abiertas", t);

  if (c.closedAssets.length) {
    const rows = c.closedAssets.map((a) => {
      const tot = a.realizedPnl + a.dividendsNet;
      const sub = a.dividendsNet > 0 ? `realizado ${eurS.format(a.realizedPnl)} · div. ${eur.format(a.dividendsNet)}` : "posición cerrada";
      return li(esc(ticker(a.asset)), `<span class="${cls(tot)}">${eurS.format(tot)}</span>`, sub);
    }).join("");
    h += `<details class="acc-box"><summary>Posiciones cerradas (${c.closedAssets.length})</summary><div class="ledger">${rows}</div></details>`;
  }

  h += '</div><div class="col">';
  h += panelSec("Evolución de la cartera", evoChart(state, c));
  h += panelSec("Reparto de la cartera", allocChart(c, ctx.allocMode));
  h += "</div></div>";
  return h;
}

export function viewInversiones(state, c, ctx, fOps, fTrf) {
  const sub = ctx.invTab || "cartera";
  const subnav = '<div class="subnav" role="tablist" aria-label="Secciones de inversiones">' +
    `<button role="tab" data-subtab="cartera" class="${sub === "cartera" ? "on" : ""}">Cartera</button>` +
    `<button role="tab" data-subtab="ops" class="${sub === "ops" ? "on" : ""}">Operaciones</button>` +
    `<button role="tab" data-subtab="trf" class="${sub === "trf" ? "on" : ""}">Transferencias</button>` +
    `<button role="tab" data-subtab="proy" class="${sub === "proy" ? "on" : ""}">Proyección</button>` +
    "</div>";

  const body = sub === "ops"
    ? viewOps(state, c, fOps)
    : sub === "trf"
      ? viewTrf(state, fTrf)
      : sub === "proy"
        ? viewProy(state, c)
        : viewInvCartera(state, c, ctx);

  return subnav + body;
}

export function opsListHtml(state, fOps) {
  const ops = state.ops || [];
  const divs = state.dividends || [];
  if (!ops.length && !divs.length) return '<div class="empty">Todavía no has registrado ninguna operación ni dividendo.</div>';

  const items = [];
  if (fOps.kind !== "div") {
    ops.forEach((o) => {
      if (fOps.kind === "buy" && o.side !== "buy") return;
      if (fOps.kind === "sell" && o.side !== "sell") return;
      items.push({
        kind: o.side,
        id: o.id,
        date: o.date,
        asset: o.asset,
        platform: o.platform,
        note: o.note,
        amount: o.qty * o.price,
        raw: o
      });
    });
  }
  if (fOps.kind === "" || fOps.kind === "div") {
    divs.forEach((d) => {
      items.push({
        kind: "div",
        id: d.id,
        date: d.date,
        asset: d.asset,
        platform: d.platform,
        note: d.note,
        amount: d.amount - (d.tax || 0),
        raw: d
      });
    });
  }

  const filtered = items.filter((it) =>
    (!fOps.year || it.date.slice(0, 4) === fOps.year) &&
    (!fOps.asset || it.asset === fOps.asset) &&
    matchQ([it.asset, it.note, it.platform, fmtDate(it.date), it.kind].join(" "), fOps.q)
  );

  if (!filtered.length) {
    return '<div class="empty">Ningún movimiento coincide con los filtros.<br><button class="linkbtn" data-act="clear-filters">Quitar filtros</button></div>';
  }

  filtered.sort((a, b) => {
    if (fOps.sort === "date-asc") return cmpDate(a, b);
    if (fOps.sort === "amt-desc") return b.amount - a.amount;
    if (fOps.sort === "asset-asc") return a.asset.localeCompare(b.asset, "es");
    return cmpDate(b, a);
  });

  const bought = sum(filtered.filter((x) => x.kind === "buy"), (x) => x.amount);
  const sold = sum(filtered.filter((x) => x.kind === "sell"), (x) => x.amount);
  const divNet = sum(filtered.filter((x) => x.kind === "div"), (x) => x.amount);

  const summaryParts = [];
  if (bought > 0) summaryParts.push(`Compras ${eur.format(bought)}`);
  if (sold > 0) summaryParts.push(`Ventas ${eur.format(sold)}`);
  if (divNet > 0) summaryParts.push(`Div. ${eur.format(divNet)}`);

  let h = `<div class="sumline"><span>${filtered.length} ${filtered.length === 1 ? "movimiento" : "movimientos"}</span><span>${summaryParts.join(" · ")}</span></div><div class="list">`;
  filtered.forEach((it) => {
    if (it.kind === "div") {
      const d = it.raw;
      const taxTxt = d.tax > 0 ? ` · ret. ${eur.format(d.tax)}` : "";
      h += `<button class="item" data-act="edit-div" data-id="${esc(d.id)}">` +
        `<div class="l"><div class="t"><span class="badge div">Div</span>${esc(d.asset)}</div>` +
        `<div class="d">${fmtDate(d.date)} · ${esc(d.platform)} · bruto ${eur.format(d.amount)}${taxTxt}</div>` +
        (d.note ? `<div class="nt">“${esc(d.note)}”</div>` : "") + `</div>` +
        `<div class="r"><b class="pos">+${eur.format(it.amount)}</b><span>neto</span></div></button>`;
    } else {
      const o = it.raw;
      const isSell = o.side === "sell";
      const badge = isSell ? '<span class="badge sell">Venta</span>' : '<span class="badge buy">Compra</span>';
      const feeTxt = o.fee > 0 ? `com. ${eur.format(o.fee)}` : "sin com.";
      h += `<button class="item" data-act="edit-op" data-id="${esc(o.id)}">` +
        `<div class="l"><div class="t">${badge}${esc(o.asset)}</div>` +
        `<div class="d">${fmtDate(o.date)} · ${esc(o.platform)} · ${qtyF.format(o.qty)} × ${eurP.format(o.price)}</div>` +
        (o.note ? `<div class="nt">“${esc(o.note)}”</div>` : "") + `</div>` +
        `<div class="r"><b>${eur.format(it.amount)}</b><span>${feeTxt}</span></div></button>`;
    }
  });
  return h + '</div><div class="note">Toca cualquier movimiento para editarlo o eliminarlo.</div>';
}

export function viewOps(state, c, fOps) {
  let h = '<div class="sec-h" style="margin-top:12px"><h2>Operaciones</h2>' +
    '<div class="sec-actions"><button class="btn ghost small" data-act="new-div">+ Dividendo</button><button class="btn small" data-act="new-op">Añadir</button></div></div>';

  if (!state.ops.length && !state.dividends.length) {
    return h + '<div class="empty">Todavía no has registrado ninguna compra, venta ni dividendo.</div>';
  }

  const allDates = state.ops.concat(state.dividends);
  const years = yearsOf(allDates);
  const assets = Array.from(new Set(allDates.map((o) => o.asset))).sort((a, b) => a.localeCompare(b, "es"));

  h += '<div class="fbar">' +
    `<input id="fq" type="search" placeholder="Buscar por activo, nota, plataforma o fecha" value="${esc(fOps.q)}" aria-label="Buscar" autocomplete="off">` +
    '<div class="two">' +
    `<select id="fyear" aria-label="Año"><option value="">Todos los años</option>${years.map((y) => `<option value="${y}"${fOps.year === y ? " selected" : ""}>${y}</option>`).join("")}</select>` +
    `<select id="fasset" aria-label="Activo"><option value="">Todos los activos</option>${assets.map((a) => `<option value="${esc(a)}"${fOps.asset === a ? " selected" : ""}>${esc(ticker(a))}</option>`).join("")}</select>` +
    '</div><div class="two">' +
    `<select id="fkind" aria-label="Tipo de movimiento">` +
      `<option value=""${fOps.kind === "" ? " selected" : ""}>Todos los movimientos</option>` +
      `<option value="buy"${fOps.kind === "buy" ? " selected" : ""}>Solo compras</option>` +
      `<option value="sell"${fOps.kind === "sell" ? " selected" : ""}>Solo ventas</option>` +
      `<option value="div"${fOps.kind === "div" ? " selected" : ""}>Solo dividendos</option>` +
    `</select>` +
    `<select id="fsort" aria-label="Ordenar por">` +
      `<option value="date-desc"${fOps.sort === "date-desc" ? " selected" : ""}>Fecha (recientes)</option>` +
      `<option value="date-asc"${fOps.sort === "date-asc" ? " selected" : ""}>Fecha (antiguas)</option>` +
      `<option value="amt-desc"${fOps.sort === "amt-desc" ? " selected" : ""}>Mayor importe</option>` +
      `<option value="asset-asc"${fOps.sort === "asset-asc" ? " selected" : ""}>Activo (A-Z)</option>` +
    `</select></div></div>`;

  if (c.byYear.length) {
    const yrRows = c.byYear.map((y) => {
      const parts = [];
      if (y.bought > 0) parts.push(`compras ${eur.format(y.bought)}`);
      if (y.sold > 0) parts.push(`ventas ${eur.format(y.sold)}`);
      if (y.dividendsNet > 0) parts.push(`div. ${eur.format(y.dividendsNet)}`);
      return li(y.year, eur.format(y.bought - y.sold), `${parts.join(" · ")} · com. ${eur.format(y.fees)}`);
    }).join("");
    h += `<details class="acc-box"><summary>Resumen anual</summary><div class="ledger">${yrRows}</div></details>`;
  }

  return h + `<div id="listbox">${opsListHtml(state, fOps)}</div>`;
}

export function trfListHtml(state, fTrf) {
  if (!state.transfers.length) return '<div class="empty">Todavía no has registrado ninguna transferencia.</div>';
  const list = state.transfers.filter((t) =>
    (!fTrf.year || t.date.slice(0, 4) === fTrf.year) &&
    (!fTrf.kind || t.kind === fTrf.kind) &&
    matchQ([t.platform, t.note, fmtDate(t.date), t.kind === "withdrawal" ? "retirada" : "ingreso"].join(" "), fTrf.q)
  ).sort(cmpDate).reverse();

  if (!list.length) {
    return '<div class="empty">Ninguna transferencia coincide con los filtros.<br><button class="linkbtn" data-act="clear-filters">Quitar filtros</button></div>';
  }

  const dep = sum(list.filter((t) => t.kind !== "withdrawal"), (t) => t.amount);
  const wdr = sum(list.filter((t) => t.kind === "withdrawal"), (t) => t.amount);
  const net = dep - wdr;

  let h = `<div class="sumline"><span>${list.length} ${list.length === 1 ? "transferencia" : "transferencias"}</span><span>Neto ${eur.format(net)}${wdr > 0 ? ` (ret. ${eur.format(wdr)})` : ""}</span></div><div class="list">`;
  list.forEach((t) => {
    const isWdr = t.kind === "withdrawal";
    const badge = isWdr ? '<span class="badge wdr">Retirada</span>' : '<span class="badge dep">Ingreso</span>';
    h += `<button class="item" data-act="edit-trf" data-id="${esc(t.id)}">` +
      `<div class="l"><div class="t">${badge}${fmtDate(t.date)}</div>` +
      `<div class="d">${esc(t.platform)}</div>${t.note ? `<div class="nt">“${esc(t.note)}”</div>` : ""}</div>` +
      `<div class="r"><b class="${isWdr ? "neg" : ""}">${isWdr ? "−" : "+"}${eur.format(t.amount)}</b></div></button>`;
  });
  return h + '</div><div class="note">Toca una transferencia para editarla o eliminarla.</div>';
}

export function viewTrf(state, fTrf) {
  const h = '<div class="sec-h" style="margin-top:12px"><h2>Transferencias</h2><button class="btn small" data-act="new-trf">Añadir</button></div>';
  if (!state.transfers.length) return h + '<div class="empty">Todavía no has registrado ninguna transferencia.</div>';
  const years = yearsOf(state.transfers);
  return h +
    '<div class="fbar">' +
    `<input id="fq" type="search" placeholder="Buscar por plataforma, nota o fecha" value="${esc(fTrf.q)}" aria-label="Buscar" autocomplete="off">` +
    '<div class="two">' +
    `<select id="fyear" aria-label="Año"><option value="">Todos los años</option>${years.map((y) => `<option value="${y}"${fTrf.year === y ? " selected" : ""}>${y}</option>`).join("")}</select>` +
    `<select id="fkind" aria-label="Tipo">` +
      `<option value=""${fTrf.kind === "" ? " selected" : ""}>Ingresos y retiradas</option>` +
      `<option value="deposit"${fTrf.kind === "deposit" ? " selected" : ""}>Solo ingresos</option>` +
      `<option value="withdrawal"${fTrf.kind === "withdrawal" ? " selected" : ""}>Solo retiradas</option>` +
    `</select></div></div>` +
    `<div id="listbox">${trfListHtml(state, fTrf)}</div>`;
}

function projField(key, label, val, step) {
  return `<label class="f">${label}<input type="number" inputmode="decimal" step="${step}" data-proj="${key}" value="${val}" aria-label="${label}"></label>`;
}

export function projOut(state, c) {
  const p = state.proj;
  const months = p.years * 12;
  const v0 = Math.max(c.total, 0);
  if (!(v0 > 0) && !(p.contrib > 0)) return '<div class="empty">Escribe una aportación mensual para ver la proyección.</div>';

  const lo = projSeries(v0, p.contrib, p.fee, p.ret - 3, months);
  const mid = projSeries(v0, p.contrib, p.fee, p.ret, months);
  const hi = projSeries(v0, p.contrib, p.fee, p.ret + 3, months);
  const base = [];
  for (let i = 0; i <= months; i++) base.push(v0 + p.contrib * i);

  const end = months;
  const paid = p.contrib * months;
  const fees = p.contrib > 0 ? Math.min(p.fee, p.contrib) * months : 0;

  let h = panelSec("Cómo podría evolucionar", projChart([
    { n: "Solo aportado", c: "--orange", d: base, dash: true },
    { n: `Con ${pctLabel(p.ret - 3)}`, c: "--violet", d: lo },
    { n: `Con ${pctLabel(p.ret)}`, c: "--blue", d: mid, bold: true },
    { n: `Con ${pctLabel(p.ret + 3)}`, c: "--teal", d: hi }
  ], p.years));

  const gain = mid[end] - base[end];
  h += panelSec(
    `Dentro de ${p.years} ${p.years === 1 ? "año" : "años"}`,
    '<div class="ledger">' +
      li("Cartera de hoy", eur.format(v0)) +
      li("Aportaciones nuevas", eur.format(paid)) +
      li("Comisiones pagadas", eur.format(fees)) +
      li("Total aportado", eur.format(base[end])) +
      li(`Con ${pctLabel(p.ret - 3)}`, eur.format(lo[end])) +
      li(`Con ${pctLabel(p.ret)} (tu hipótesis)`, `<b>${eur.format(mid[end])}</b>`) +
      li(`Con ${pctLabel(p.ret + 3)}`, eur.format(hi[end])) +
      li(`Ganancia sobre lo aportado, con ${pctLabel(p.ret)}`, `<span class="${cls(gain)}">${eurS.format(gain)}</span>`) +
      "</div>"
  );

  const g = state.goal && !state.goal.off ? state.goal : null;
  if (g) {
    let hit = -1;
    for (let k = 0; k <= months; k++) {
      if (mid[k] >= g.amount) { hit = k; break; }
    }
    const txt = hit < 0
      ? `No se alcanza en ${p.years} ${p.years === 1 ? "año" : "años"} con esta hipótesis.`
      : hit === 0
        ? "Ya la has alcanzado."
        : `En unos ${hit >= 12 ? `${Math.floor(hit / 12)} a. ${hit % 12} m.` : `${hit} meses`}.`;
    h += panelSec("Tu meta", `<div class="ledger">${li(esc(g.name || "Mi meta"), eur.format(g.amount), `para el ${fmtDate(g.date)}`)}${li(`Con ${pctLabel(p.ret)}`, txt)}</div>`);
  }
  return h;
}

export function viewProy(state, c) {
  const p = state.proj;
  let h = '<div class="sec-h" style="margin-top:12px"><h2>Proyección</h2></div>';
  h += '<section class="panel" style="margin-top:0"><div class="pgrid">' +
    projField("contrib", "Aportación mensual (€)", p.contrib, "any") +
    projField("ret", "Rentabilidad anual (%)", p.ret, "any") +
    projField("years", "Años", p.years, "1") +
    projField("fee", "Comisión por compra (€)", p.fee, "any") +
    `</div><p class="note">Se parte de tus inversiones de hoy (${eur.format(c.total)}) y se supone una compra al mes. Es una hipótesis, no una previsión: los mercados no rinden igual cada año.</p></section>`;
  return h + `<div id="projout">${projOut(state, c)}</div>`;
}

// ---------- 3. BANCO (Cuentas corrientes) ----------

function fmtMonthLabel(ym) {
  const p = String(ym || "").split("-").map(Number);
  if (p.length !== 2) return String(ym || "");
  const d = new Date(p[0], p[1] - 1, 1);
  const txt = d.toLocaleDateString("es-ES", { month: "long", year: "numeric" });
  return txt.charAt(0).toUpperCase() + txt.slice(1);
}

export function viewBanco(state, c, ctx) {
  const accs = accountsByCategory(ctx.bank, "checking");
  const bankBal = bankBalanceByCategory(ctx.bank, "checking");
  const totalBanks = totalBankBalance(ctx.bank) || 0;
  const netWorth = c.total + totalBanks;

  let h = '<div class="sec-h" style="margin-top:6px"><h2>Banco</h2></div>';
  if (!accs.length) {
    return h +
      `<div class="panel hero" style="margin-top:0"><div class="lbl">Saldo en banco</div><div class="big">${eur.format(0)}</div></div>` +
      '<div class="empty"><b>No hay ninguna cuenta corriente vinculada.</b><br>Conecta imagin (u otro banco) desde <b>Más → Cuentas bancarias</b> o cambia la categoría de una cuenta existente a <b>Banco</b>.</div>' +
      '<button class="btn ghost wide" data-tab="mas">Ir a Más → Cuentas bancarias</button>';
  }

  // Selector por cuenta (Todas / imagin / Revolut...) cuando hay más de una cuenta corriente
  const selectedAcc = ctx.bankAccUid ? accs.find((a) => a.uid === ctx.bankAccUid) || null : null;
  const scopedAccs = selectedAcc ? [selectedAcc] : accs;
  const isAll = !selectedAcc;

  if (accs.length > 1) {
    h += '<div class="subnav" role="tablist" aria-label="Cuentas bancarias" style="margin-top:0;margin-bottom:10px">' +
      `<button type="button" data-bankacc="" class="${isAll ? "on" : ""}">Todas (${accs.length})</button>` +
      accs.map((a) => `<button type="button" data-bankacc="${esc(a.uid || "")}" class="${selectedAcc && selectedAcc.uid === a.uid ? "on" : ""}">${esc(a.label)}</button>`).join("") +
      "</div>";
  }

  const now = new Date();
  const curYm = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`;
  const curMonthName = now.toLocaleDateString("es-ES", { month: "long" });

  // Hero principal (total o de la cuenta seleccionada)
  if (selectedAcc) {
    const accBal = typeof selectedAcc.balance === "number" && isFinite(selectedAcc.balance) ? selectedAcc.balance : null;
    const bankShare = bankBal > 0 && accBal !== null ? pctPlain.format(Math.max(0, accBal) / bankBal) : "0,0 %";
    const nwShare = netWorth > 0 && accBal !== null ? pctPlain.format(Math.max(0, accBal) / netWorth) : "0,0 %";
    const subParts = [`${bankShare} de tu banco`, `${nwShare} de tu patrimonio`];
    if (selectedAcc.updatedAt) subParts.push(`act. ${fmtShortTs(selectedAcc.updatedAt)}`);
    h += `<div class="panel hero" style="margin-top:0">` +
      `<div class="lbl">Saldo disponible en ${esc(selectedAcc.label)}</div>` +
      `<div class="big">${accBal !== null ? eur.format(accBal) : "—"}</div>` +
      `<div class="sub">${subParts.join(" · ")}</div>` +
      `</div>`;
  } else {
    const share = netWorth > 0 && bankBal !== null ? pctPlain.format(Math.max(0, bankBal) / netWorth) : "0,0 %";
    h += `<div class="panel hero" style="margin-top:0">` +
      `<div class="lbl">Saldo disponible en banco</div>` +
      `<div class="big">${bankBal !== null ? eur.format(bankBal) : "—"}</div>` +
      `<div class="sub">${accs.length} ${accs.length === 1 ? "cuenta conectada" : "cuentas conectadas"} · ${share} de tu patrimonio total (${eur.format(netWorth)})</div>` +
      `</div>`;
  }

  h += `<button class="btn wide" data-act="bank-refresh-full"${ctx.bankBusy ? " disabled" : ""}>${ctx.bankBusy ? "Actualizando banco…" : "Actualizar saldo e ingresos/gastos"}</button>`;
  if (ctx.bankMsg) h += `<div class="note" style="font-size:13px;color:var(--ink)">${esc(ctx.bankMsg)}</div>`;

  // En vista "Todas" con >1 cuenta, mostrar tarjetas clicables de desglose rápido por banco
  if (isAll && accs.length > 1) {
    h += '<div class="pillars">';
    accs.forEach((a) => {
      const hasBal = typeof a.balance === "number" && isFinite(a.balance);
      const cf = a.cashflow && a.cashflow.month === curYm ? a.cashflow : null;
      const shareAcc = bankBal > 0 && hasBal ? pctPlain.format(Math.max(0, a.balance) / bankBal) : "";
      const leftSub = cf
        ? `ingr. +${eur.format(cf.income || 0)} · gast. −${eur.format(cf.expenses || 0)}`
        : (a.updatedAt ? `actualizado ${fmtShortTs(a.updatedAt)}` : "Pulsa para ver el detalle");
      const rightSub = shareAcc ? `${shareAcc} del banco →` : "Ver detalle →";
      h += `<button type="button" class="pillar p-bank" data-bankacc="${esc(a.uid || "")}">` +
        `<span class="pl-l"><b>${esc(a.label)}</b><small>${esc(leftSub)}</small></span>` +
        `<span class="pl-r"><b>${hasBal ? eur.format(a.balance) : "—"}</b><small>${esc(rightSub)}</small></span>` +
        `</button>`;
    });
    h += "</div>";
  }

  // Agregar flujo de caja del mes actual y totales históricos del ámbito elegido (todas o cuenta concreta)
  let curIncome = 0;
  let curExpenses = 0;
  let curRefunds = 0;
  let curInternalOut = 0;
  let curInternalIn = 0;
  let curCount = 0;
  let curUpdatedAt = 0;
  let hasCashflow = false;
  const recentAll = [];
  const histByMonth = {};

  scopedAccs.forEach((a) => {
    if (a.cashflow && a.cashflow.month === curYm) {
      hasCashflow = true;
      curIncome += a.cashflow.income || 0;
      curExpenses += a.cashflow.expenses || 0;
      curRefunds += a.cashflow.refunds || 0;
      curInternalOut += a.cashflow.internalOut || 0;
      curInternalIn += a.cashflow.internalIn || 0;
      curCount += a.cashflow.count || 0;
      if ((a.cashflow.updatedAt || 0) > curUpdatedAt) curUpdatedAt = a.cashflow.updatedAt;
      (a.cashflow.recent || []).forEach((m) => recentAll.push({ ...m, uid: a.uid, accLabel: a.label }));
    }
    if (a.monthlyTotals && typeof a.monthlyTotals === "object") {
      Object.keys(a.monthlyTotals).forEach((ym) => {
        if (ym >= curYm) return;
        const mt = a.monthlyTotals[ym];
        if (!mt) return;
        const agg = histByMonth[ym] || (histByMonth[ym] = { income: 0, expenses: 0, refunds: 0, internalOut: 0, internalIn: 0, count: 0 });
        agg.income += mt.income || 0;
        agg.expenses += mt.expenses || 0;
        agg.refunds += mt.refunds || 0;
        agg.internalOut += mt.internalOut || 0;
        agg.internalIn += mt.internalIn || 0;
        agg.count += mt.count || 0;
      });
    }
  });

  if (hasCashflow) {
    const curNet = curIncome - curExpenses;
    const savePct = curIncome > 0 ? pctPlain.format(curNet / curIncome) : "";
    const expSub = curRefunds > 0 ? `descontados ${eur.format(curRefunds)} en reembolsos` : "";
    const trSub = curInternalIn > 0
      ? `salidas ${eur.format(curInternalOut)} · entradas ${eur.format(curInternalIn)}`
      : (curInternalOut > 0 ? "excluidos de gastos" : `${curCount} mov. · ${curUpdatedAt ? fmtShortTs(curUpdatedAt) : ""}`);
    h += '<div class="mgrid">' +
      metric(`Ingresos reales (${curMonthName})`, `+${eur.format(curIncome)}`, "", "pos") +
      metric(`Gastos reales (${curMonthName})`, `−${eur.format(curExpenses)}`, expSub, curExpenses > 0 ? "neg" : "") +
      metric("Balance real del mes", eurS.format(curNet), savePct ? `ahorro ${savePct}` : "", cls(curNet)) +
      metric("Traspasos internos", eur.format(curInternalOut + curInternalIn), trSub) +
      "</div>";

    recentAll.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    const dir = ctx.bankMovDir || "all";
    const lim = ctx.bankMovLimit || "5";

    const byDir = dir === "in"
      ? recentAll.filter((m) => m.amount >= 0)
      : dir === "out"
        ? recentAll.filter((m) => m.amount < 0)
        : recentAll;

    const visible = lim === "5"
      ? byDir.slice(0, 5)
      : lim === "10"
        ? byDir.slice(0, 10)
        : byDir;

    const inCount = recentAll.filter((m) => m.amount >= 0).length;
    const outCount = recentAll.length - inCount;

    const dirPills = '<div class="pills full" style="margin-top:0;margin-bottom:6px" role="tablist" aria-label="Tipo de movimientos">' +
      `<button type="button" data-bankdir="all" class="${dir === "all" ? "on" : ""}">Todos (${recentAll.length})</button>` +
      `<button type="button" data-bankdir="in" class="${dir === "in" ? "on" : ""}">Ingresos (${inCount})</button>` +
      `<button type="button" data-bankdir="out" class="${dir === "out" ? "on" : ""}">Gastos (${outCount})</button>` +
      "</div>";

    const limPills = '<div class="pills full" style="margin-top:0;margin-bottom:10px" role="tablist" aria-label="Cantidad a mostrar">' +
      `<button type="button" data-banklimit="5" class="${lim === "5" ? "on" : ""}">Últimos 5</button>` +
      `<button type="button" data-banklimit="10" class="${lim === "10" ? "on" : ""}">Últimos 10</button>` +
      `<button type="button" data-banklimit="all" class="${lim === "all" ? "on" : ""}">Todo el mes</button>` +
      "</div>";

    const showAccTag = isAll && accs.length > 1;
    let recHtml = dirPills + limPills;
    if (!visible.length) {
      recHtml += `<div class="empty" style="padding:8px 0">No hay movimientos en esta vista para ${esc(curMonthName)}.</div>`;
    } else {
      recHtml += '<div class="list" style="border-top:0">';
      visible.forEach((m) => {
        const isIn = m.amount >= 0;
        const kind = m.kind || (m.isInternal ? "internal" : "normal");
        const badge = kind === "internal"
          ? '<span class="badge buy">Traspaso</span>'
          : kind === "refund"
            ? '<span class="badge div">Reembolso</span>'
            : (isIn ? '<span class="badge dep">Ingreso</span>' : '<span class="badge wdr">Gasto</span>');
        const amtCls = kind === "internal" ? "" : (isIn ? "pos" : "neg");
        let actions = "";
        if (isIn) {
          const opts = [];
          if (kind !== "refund") opts.push(`<button class="linkbtn" style="font-size:11px" data-act="bank-set-kind" data-kind="refund" data-uid="${esc(m.uid || "")}" data-txid="${esc(m.id || "")}">Reembolso</button>`);
          if (kind !== "normal") opts.push(`<button class="linkbtn" style="font-size:11px" data-act="bank-set-kind" data-kind="normal" data-uid="${esc(m.uid || "")}" data-txid="${esc(m.id || "")}">Ingreso</button>`);
          if (kind !== "internal") opts.push(`<button class="linkbtn" style="font-size:11px" data-act="bank-set-kind" data-kind="internal" data-uid="${esc(m.uid || "")}" data-txid="${esc(m.id || "")}">Traspaso</button>`);
          actions = `<div style="display:flex;gap:8px;justify-content:flex-end;margin-top:3px">${opts.join("")}</div>`;
        } else {
          const nextK = kind === "internal" ? "normal" : "internal";
          const txt = kind === "internal" ? "Contar gasto" : "Es traspaso";
          actions = `<div style="margin-top:3px"><button class="linkbtn" style="font-size:11px" data-act="bank-set-kind" data-kind="${nextK}" data-uid="${esc(m.uid || "")}" data-txid="${esc(m.id || "")}">${txt}</button></div>`;
        }
        const metaParts = [fmtDate(m.date)];
        if (showAccTag && m.accLabel) metaParts.push(esc(m.accLabel));
        if (kind === "refund") metaParts.push("resta de gastos");
        recHtml += `<div class="item" style="cursor:default">` +
          `<div class="l"><div class="t">${badge}${esc(m.counterparty)}</div><div class="d">${metaParts.join(" · ")}</div></div>` +
          `<div class="r"><b class="${amtCls}">${isIn ? "+" : "−"}${eur.format(Math.abs(m.amount))}</b>${actions}</div>` +
          `</div>`;
      });
      recHtml += "</div>";
    }
    recHtml += '<div class="note"><b>Reembolso</b> resta el Bizum recibido de tus <i>Gastos reales</i> (ideal para cenas compartidas). <b>Traspaso</b> excluye envíos entre tus propias cuentas. Al acabar el mes se borran los movimientos y queda solo el total mensual.</div>';
    const movTitle = selectedAcc ? `Movimientos de ${curMonthName} · ${selectedAcc.label}` : `Movimientos de ${curMonthName}`;
    h += panelSec(movTitle, recHtml);
  } else {
    const emptyTitle = selectedAcc ? `Ingresos y gastos (${curMonthName}) · ${selectedAcc.label}` : `Ingresos y gastos (${curMonthName})`;
    h += panelSec(
      emptyTitle,
      '<p class="note" style="margin:0;font-size:13px">Pulsa <b>Actualizar saldo e ingresos/gastos</b> para cargar el resumen del mes y los movimientos de esta cuenta.</p>'
    );
  }

  // Reglas automáticas de traspasos y reembolsos
  const kwText = ((state.bankRules && state.bankRules.keywords) || []).join(", ");
  const refKwText = ((state.bankRules && state.bankRules.refundKeywords) || []).join(", ");
  h += '<details class="acc-box"><summary>Reglas automáticas (traspasos y reembolsos)</summary>' +
    '<p class="note" style="margin-top:8px"><b>Traspasos internos:</b> movimientos entre tus cuentas (ej. Trade Republic, Revolut, imagin, IBKR o tu nombre) que se excluyen de gastos e ingresos.</p>' +
    `<label class="f">Palabras clave de traspasos (separadas por comas)<input id="bank-rules-kw" autocomplete="off" value="${esc(kwText)}" placeholder="Trade Republic, Revolut, imagin, IBKR…"></label>` +
    '<p class="note" style="margin-top:10px"><b>Reembolsos (solo entradas +):</b> Bizums o devoluciones recibidas que restan de <i>Gastos reales</i>. Los Bizums que tú envías siguen contando como gasto.</p>' +
    `<label class="f">Palabras clave de reembolsos (separadas por comas)<input id="bank-rules-ref" autocomplete="off" value="${esc(refKwText)}" placeholder="Bizum, Devolucion, Reembolso"></label>` +
    `<button class="btn ghost wide" data-act="bank-rules-save"${ctx.bankBusy ? " disabled" : ""}>Guardar reglas y recalcular mes</button></details>`;

  const closedMonths = Object.keys(histByMonth).sort().reverse();
  if (closedMonths.length) {
    const mRows = closedMonths.map((ym) => {
      const m = histByMonth[ym];
      const net = m.income - m.expenses;
      const tr = (m.internalOut + m.internalIn) > 0 ? ` · trasp. ${eur.format(m.internalOut + m.internalIn)}` : "";
      return li(
        esc(fmtMonthLabel(ym)),
        `<span class="${cls(net)}">${eurS.format(net)}</span>`,
        `ingr. +${eur.format(m.income)} · gast. −${eur.format(m.expenses)}${tr}`
      );
    }).join("");
    const histTitle = selectedAcc ? `Histórico mensual · ${selectedAcc.label} (${closedMonths.length})` : `Histórico mensual · solo totales (${closedMonths.length})`;
    h += `<details class="acc-box"><summary>${esc(histTitle)}</summary><div class="ledger">${mRows}</div></details>`;
  }

  let rows = "";
  const warns = [];
  scopedAccs.forEach((a) => {
    const hasBal = typeof a.balance === "number" && isFinite(a.balance);
    const days = bankConsentDaysLeft(a);
    const subParts = [];
    if (a.updatedAt) subParts.push(`actualizado ${fmtShortTs(a.updatedAt)}`);
    if (days !== null && !a.expired) subParts.push(`PSD2 válido ${days} días`);
    if (a.expired) subParts.push("permiso PSD2 caducado");
    const renew = `<div style="margin-top:4px"><button class="linkbtn" data-act="bank-reauth" data-aspsp="${esc(a.aspspName || "")}" data-country="${esc(a.country || "ES")}">Renovar permiso</button></div>`;
    rows += `<div class="li"><span class="k"><b style="color:var(--ink)">${esc(a.label)}</b><span class="s">${esc(subParts.join(" · "))}</span></span>` +
      `<span class="v">${hasBal ? eur.format(a.balance) : "Sin consultar"}${renew}</span></div>`;
    if (a.expired || (days !== null && days <= 14)) warns.push({ a, days });
  });

  const connTitle = selectedAcc ? `Cuenta conectada · ${selectedAcc.label}` : "Cuentas corrientes conectadas";
  const backAll = selectedAcc && accs.length > 1
    ? '<div style="margin-top:8px"><button type="button" class="linkbtn" data-bankacc="">← Ver todas las cuentas juntas</button></div>'
    : "";
  h += panelSec(connTitle, `<div class="ledger">${rows}</div>${backAll}<div class="note">Solo lectura vía PSD2. Nunca se almacenan IBANs ni números de tarjeta.</div>`);

  warns.forEach(({ a, days }) => {
    h += `<div class="warn-box">${esc(a.label)}: ${a.expired ? "el permiso PSD2 ha caducado." : `caduca en ${Math.max(0, days)} días.`} ` +
      `<button class="linkbtn" data-act="bank-reauth" data-aspsp="${esc(a.aspspName || "")}" data-country="${esc(a.country || "ES")}" style="color:var(--ink);text-decoration:underline;margin-left:4px">Renovar ahora</button></div>`;
  });

  return h;
}

// ---------- 4. CUENTA REMUNERADA (Saldo + Intereses diarios/mensuales devengados) ----------

export function remunOutHtml(state, remunBal) {
  const r = computeRemun(remunBal || 0, state.remun, state.remunHistory);
  if (!(r.balance > 0) && !r.dailyLog.length) {
    return '<div class="empty">Cuando tu cuenta remunerada tenga saldo disponible verás aquí los intereses diarios y mensuales devengados.</div>';
  }

  const monthName = new Date().toLocaleDateString("es-ES", { month: "long" });
  const taxNote = r.taxPct > 0 ? `neto (tras ${pctLabel(r.taxPct)} IRPF)` : "sin retención";
  const activeLbl = `${r.dailyLog.length} ${r.dailyLog.length === 1 ? "día" : "días"}`;

  let h = '<div class="mgrid">' +
    metric("Interés de hoy (neto)", `+${eurP.format(r.dailyNet)}`, `bruto +${eurP.format(r.dailyGross)} · saldo hoy`, "pos") +
    metric(`Devengado en ${monthName}`, `+${eur.format(r.accruedMonthNet)}`, `${activeLbl} · bruto +${eur.format(r.accruedMonthGross)}`, "pos") +
    metric("Estimado mes completo", `+${eur.format(r.fullMonthNet)}`, `bruto +${eur.format(r.fullMonthGross)}`, "pos") +
    metric("Estimado 12 meses", `+${eur.format(r.annualCompoundNet)}`, `TAE neta ${pctF.format(r.taeNet)}`, "pos") +
    "</div>";

  // Barra de progreso del mes hasta el abono del día 1
  h += panelSec(
    `Devengo de ${monthName} (abono día 1)`,
    `<div style="display:flex;justify-content:space-between;font-family:var(--mono);font-size:14px">` +
      `<span class="pos">+${eur.format(r.accruedMonthNet)} devengado</span>` +
      `<span style="color:var(--muted)">de +${eur.format(r.fullMonthNet)}</span>` +
    `</div>` +
    `<div class="bar" role="img" aria-label="Progreso del mes"><i style="width:${r.monthProgress * 100}%;background:var(--orange)"></i></div>` +
    `<div class="note" style="margin-top:0">${activeLbl} de ${r.totalActiveMonthDays} días activos en ${monthName} (${r.daysLeft === 0 ? "último día del mes" : `faltan ${r.daysLeft} ${r.daysLeft === 1 ? "día" : "días"}`}). Si retiras o ingresas dinero, el interés de hoy y del resto del mes se recalcula al instante manteniendo lo ya devengado.</div>`
  );

  // Detalle bruto vs neto
  h += panelSec(
    "Detalle de intereses",
    '<div class="ledger">' +
      li("Interés diario (saldo de hoy)", `<span class="pos">+${eurP.format(r.dailyNet)}</span>`, `bruto +${eurP.format(r.dailyGross)} · base ${r.daysInYear} días`) +
      li(`Devengado real hasta hoy (${activeLbl})`, `<span class="pos">+${eur.format(r.accruedMonthNet)}</span>`, `bruto +${eur.format(r.accruedMonthGross)}`) +
      li(`Estimado mes completo (${r.totalActiveMonthDays} d.)`, `<span class="pos">+${eur.format(r.fullMonthNet)}</span>`, `bruto +${eur.format(r.fullMonthGross)}`) +
      li("Anual simple (al saldo actual)", `<span class="pos">+${eur.format(r.annualSimpleNet)}</span>`, `bruto +${eur.format(r.annualSimpleGross)}`) +
      li("Anual compuesto (abono mensual)", `<b class="pos">+${eur.format(r.annualCompoundNet)}</b>`, `TAE bruta ${pctF.format(r.taeGross)} · ${taxNote}`) +
      li("Saldo estimado en 12 meses", `<b>${eur.format(r.endBalance12m)}</b>`, "sin ingresos ni retiradas futuras") +
    "</div>"
  );

  // Historial diario real del mes + ajuste manual de un día concreto
  const dRows = r.dailyLog.slice().reverse().map((d) =>
    li(fmtDate(d.date), `<span class="pos">+${eurP.format(d.net)}</span>`, `saldo ${eur.format(d.balance)} · bruto +${eurP.format(d.gross)}`)
  ).join("");
  h += `<details class="acc-box"><summary>Historial diario de ${monthName} (${activeLbl})</summary>` +
    '<p class="note" style="margin-top:8px">El saldo de cada día se guarda automáticamente al abrir la app. Si retiraste o ingresaste dinero un día que no la abriste, puedes fijar aquí el saldo de esa fecha:</p>' +
    '<div class="two" style="margin-top:8px">' +
      `<label class="f" style="margin-top:0">Fecha<input id="remun-snap-date" type="date" value="${todayStr()}"></label>` +
      `<label class="f" style="margin-top:0">Saldo ese día (€)<input id="remun-snap-bal" type="number" inputmode="decimal" step="any" min="0" value="${r.balance}"></label>` +
    '</div>' +
    '<button class="btn ghost wide" data-act="remun-snap-save">Guardar saldo de esa fecha</button>' +
    `<div class="ledger" style="margin-top:10px">${dRows}</div></details>`;

  // Tabla mes a mes a 12 meses (plegable)
  const mRows = r.months12.map((m) =>
    li(esc(m.label), `<b>${eur.format(m.balance)}</b>`, `+${eur.format(m.interestNet)} neto (bruto +${eur.format(m.interestGross)})`)
  ).join("");
  h += `<details class="acc-box"><summary>Proyección mes a mes (12 meses)</summary><div class="ledger">${mRows}</div></details>`;

  return h;
}

export function viewRemun(state, c, ctx) {
  const accs = accountsByCategory(ctx.bank, "savings");
  const remunBal = bankBalanceByCategory(ctx.bank, "savings");
  const totalBanks = totalBankBalance(ctx.bank) || 0;
  const netWorth = c.total + totalBanks;

  let h = '<div class="sec-h" style="margin-top:6px"><h2>Cuenta remunerada</h2></div>';
  if (!accs.length) {
    return h +
      `<div class="panel hero" style="margin-top:0"><div class="lbl">Saldo remunerado</div><div class="big">${eur.format(0)}</div></div>` +
      '<div class="empty"><b>No hay ninguna cuenta remunerada vinculada.</b><br>Conecta Trade Republic (u otra cuenta remunerada) en <b>Más → Cuentas bancarias</b> o márcala como <b>Remunerada</b>.</div>' +
      '<button class="btn ghost wide" data-tab="mas">Ir a Más → Cuentas bancarias</button>';
  }

  const share = netWorth > 0 && remunBal !== null ? pctPlain.format(Math.max(0, remunBal) / netWorth) : "0,0 %";
  const r = computeRemun(remunBal || 0, state.remun, state.remunHistory);

  h += `<div class="panel hero" style="margin-top:0">` +
    `<div class="lbl">Saldo en cuenta remunerada</div>` +
    `<div class="big">${remunBal !== null ? eur.format(remunBal) : "—"}</div>` +
    `<div class="sub">${accs.map((a) => esc(a.label)).join(", ")} · ${share} de tu patrimonio total (${eur.format(netWorth)})</div>` +
    `<div class="chips">` +
      `<span class="chip">TIN <b>${pctLabel(state.remun.rate)}</b></span>` +
      `<span class="chip">TAE bruta <b>${pctF.format(r.taeGross)}</b></span>` +
      `<span class="chip">IRPF <b>${pctLabel(state.remun.taxPct)}</b></span>` +
    `</div>` +
    `</div>`;

  h += `<button class="btn wide" data-act="bank-refresh"${ctx.bankBusy ? " disabled" : ""}>${ctx.bankBusy ? "Actualizando saldo…" : "Actualizar saldo ahora"}</button>`;
  if (ctx.bankMsg) h += `<div class="note" style="font-size:13px;color:var(--ink)">${esc(ctx.bankMsg)}</div>`;

  // Parámetros editables de TIN, IRPF y fecha de inicio
  h += '<section class="panel"><div class="pgrid">' +
    `<label class="f">Tipo anual TIN (%)<input type="number" inputmode="decimal" step="any" min="0" max="25" data-remun="rate" value="${state.remun.rate}" aria-label="Tipo anual TIN"></label>` +
    `<label class="f">Retención IRPF (%)<input type="number" inputmode="decimal" step="any" min="0" max="50" data-remun="taxPct" value="${state.remun.taxPct}" aria-label="Retención IRPF"></label>` +
    `</div><label class="f">Fecha de inicio del saldo (opcional)<input type="date" data-remun="startDate" value="${esc(state.remun.startDate || "")}" aria-label="Fecha de inicio"></label>` +
    '<div class="note">Si empezaste a mitad de mes (ej. 15/12/2026), pon aquí esa fecha para no contar días anteriores.</div></section>';

  h += `<div id="remunout">${remunOutHtml(state, remunBal)}</div>`;

  // Detalle de cuentas PSD2 remuneradas
  let rows = "";
  accs.forEach((a) => {
    const hasBal = typeof a.balance === "number" && isFinite(a.balance);
    const days = bankConsentDaysLeft(a);
    const subParts = [];
    if (a.updatedAt) subParts.push(`actualizado ${fmtShortTs(a.updatedAt)}`);
    if (days !== null && !a.expired) subParts.push(`PSD2 válido ${days} días`);
    if (a.expired) subParts.push("permiso PSD2 caducado");
    const renew = `<div style="margin-top:4px"><button class="linkbtn" data-act="bank-reauth" data-aspsp="${esc(a.aspspName || "")}" data-country="${esc(a.country || "ES")}">Renovar permiso</button></div>`;
    rows += `<div class="li"><span class="k"><b style="color:var(--ink)">${esc(a.label)}</b><span class="s">${esc(subParts.join(" · "))}</span></span>` +
      `<span class="v">${hasBal ? eur.format(a.balance) : "Sin consultar"}${renew}</span></div>`;
  });
  h += panelSec("Cuentas remuneradas conectadas", `<div class="ledger">${rows}</div>`);

  return h;
}

// ---------- 5. MÁS (Ajustes, Conexiones, Exportación) ----------

function autoConnectionSettings(state, c, ctx) {
  const workerUrl = getWorkerUrl();
  const useSecrets = getIbkrUseSecrets();
  const autoSync = isAutoSyncEnabled();
  const lastIbkr = getLastIbkrSync();

  let h = '<section class="panel" style="margin-top:0"><h3 style="font-size:15px">Conexión automática (Precios e IBKR)</h3>' +
    '<p class="note" style="font-size:13px">Conecta tu propio Cloudflare Worker gratuito para actualizar precios (Yahoo Finance) y sincronizar compras, ventas, transferencias y dividendos de IBKR (Flex solo lectura) automáticamente al abrir la app. Las credenciales se guardan solo en este dispositivo o cifradas en Cloudflare: nunca en GitHub.</p>' +
    `<label class="f">URL de tu Cloudflare Worker<input id="worker-url" type="url" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(workerUrl)}" placeholder="https://mi-cartera-api.tu-cuenta.workers.dev"></label>` +
    `<label class="f">Clave personal del Worker (opcional, si definiste WORKER_SECRET)<input id="worker-key" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(getWorkerKey())}"></label>` +
    '<div class="row">' +
      '<button class="btn ghost" data-act="test-worker">Probar conexión</button>' +
      `<button class="btn" data-act="sync-ibkr"${ctx.ibkrSyncing ? " disabled" : ""}>${ctx.ibkrSyncing ? "Sincronizando…" : "Sincronizar IBKR"}</button>` +
    '</div>' +
    (ctx.workerMsg ? `<div class="note" style="font-size:13px;color:var(--ink)">${esc(ctx.workerMsg)}</div>` : "") +
    (ctx.ibkrMsg ? `<div class="note" style="font-size:13px;color:var(--ink)">${esc(ctx.ibkrMsg)}</div>` : "") +
    (lastIbkr ? `<div class="note">Última sincronización IBKR: ${fmtShortTs(lastIbkr)}.</div>` : "") +
    `<label style="display:flex;align-items:center;gap:8px;margin-top:14px;font-size:13px;color:var(--ink);cursor:pointer"><input id="auto-sync" type="checkbox"${autoSync ? " checked" : ""} style="width:16px;height:16px"> Actualizar precios, IBKR y bancos automáticamente al abrir la app</label>` +
    `<label style="display:flex;align-items:center;gap:8px;margin-top:10px;font-size:13px;color:var(--muted);cursor:pointer"><input id="ibkr-secrets" type="checkbox"${useSecrets ? " checked" : ""} style="width:16px;height:16px"> Mis credenciales IBKR ya están guardadas como Secrets en Cloudflare</label>`;

  if (!useSecrets) {
    h += '<div class="two" style="margin-top:4px">' +
      `<label class="f">IBKR Flex Token (solo lectura)<input id="ibkr-token" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(getIbkrToken())}"></label>` +
      `<label class="f">IBKR Flex Query ID<input id="ibkr-query" inputmode="numeric" autocomplete="off" spellcheck="false" value="${esc(getIbkrQueryId())}" placeholder="Ej. 1234567"></label>` +
      "</div>";
  }

  if (c.assets.length) {
    h += '<div style="margin-top:14px;padding-top:10px;border-top:1px solid var(--line)"><b style="font-size:13px">Símbolos de cotización</b>' +
      '<div class="note">Yahoo Finance: Xetra termina en <code>.DE</code>, Ámsterdam en <code>.AS</code>, Milán en <code>.MI</code>, EE. UU. sin sufijo.</div>';
    c.assets.forEach((a) => {
      h += `<label class="f">Símbolo de ${esc(ticker(a.asset))}<input data-sym="${esc(a.asset)}" autocomplete="off" autocapitalize="characters" spellcheck="false" value="${esc(symbolFor(state, a.asset))}" placeholder="Por ejemplo, SPYL.DE"></label>`;
    });
    h += `<button class="btn wide" data-act="quotes"${ctx.quoting ? " disabled" : ""}>${ctx.quoting ? "Actualizando…" : "Actualizar precios ahora"}</button>` +
      (ctx.quoteMsg ? `<div class="note" style="font-size:13px;color:var(--ink)">${esc(ctx.quoteMsg)}</div>` : "") +
      "</div>";
  } else {
    h += '<div class="note" style="margin-top:10px">Cuando tengas posiciones abiertas podrás ajustar sus símbolos de cotización aquí.</div>';
  }

  h += '<details class="acc-box" style="margin-top:14px;background:var(--bg)"><summary>Respaldo sin Worker: Alpha Vantage</summary>' +
    '<p class="note" style="font-size:12px">Solo se usa si dejas vacía la URL del Worker (25 consultas/día, Xetra termina en .DEX).</p>' +
    `<label class="f">Clave de Alpha Vantage<input id="av-key" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(getApiKey())}"></label>` +
    "</details>";

  return h + "</section>";
}

function bankSettings(ctx) {
  const b = ctx.bank;
  const accounts = (b && b.accounts) || [];
  const readyWorker = Boolean(getWorkerUrl() && getWorkerKey());

  let h = '<section class="panel"><h3 style="font-size:15px">Cuentas bancarias (PSD2 solo saldo)</h3>' +
    '<p class="note" style="font-size:13px">Usa Open Banking europeo regulado (Enable Banking). Elige si cada cuenta se muestra en <b>Banco</b> o en <b>Cuenta remunerada</b>.</p>';

  if (!readyWorker) {
    h += '<div class="note" style="color:var(--orange)">Configura arriba la URL del Worker y tu clave personal (WORKER_SECRET) antes de conectar tus bancos.</div>';
    return h + "</section>";
  }

  if (ctx.bankPendingAccounts && ctx.bankPendingAccounts.length) {
    h += '<div class="note" style="color:var(--ink);font-size:13px;margin-top:10px"><b>Elige qué cuenta quieres añadir:</b></div>';
    ctx.bankPendingAccounts.forEach((acc) => {
      h += `<button class="btn ghost wide" data-act="bank-pick-acc" data-uid="${esc(acc.uid)}" data-label="${esc(acc.label)}" data-ccy="${esc(acc.currency)}">${esc(acc.label)} (${esc(acc.currency)})</button>`;
    });
  }

  if (accounts.length) {
    h += '<div class="ledger" style="margin-top:8px">';
    accounts.forEach((a) => {
      const hasBal = typeof a.balance === "number" && isFinite(a.balance);
      const days = bankConsentDaysLeft(a);
      const cat = a.category || inferBankCategory(a.label, a.aspspName);
      const subParts = [];
      if (a.updatedAt) subParts.push(fmtShortTs(a.updatedAt));
      if (days !== null) subParts.push(a.expired ? "caducado" : `${Math.max(0, days)} días PSD2`);
      const catPills = `<div class="pills" style="margin-top:6px">` +
        `<button type="button" data-act="bank-cat" data-cat="checking" data-uid="${esc(a.uid)}" data-label="${esc(a.label)}" class="${cat === "checking" ? "on" : ""}">Banco</button>` +
        `<button type="button" data-act="bank-cat" data-cat="savings" data-uid="${esc(a.uid)}" data-label="${esc(a.label)}" class="${cat === "savings" ? "on" : ""}">Remunerada</button>` +
        `</div>`;
      const actions = `<div style="display:flex;gap:10px;justify-content:flex-end;margin-top:6px">` +
        `<button class="linkbtn" data-act="bank-reauth" data-aspsp="${esc(a.aspspName || "")}" data-country="${esc(a.country || "ES")}">Renovar</button>` +
        `<button class="linkbtn" style="color:var(--neg)" data-act="bank-remove" data-uid="${esc(a.uid)}" data-label="${esc(a.label)}">Quitar</button>` +
        `</div>`;
      h += `<div class="li"><span class="k"><b style="color:var(--ink)">${esc(a.label)}</b>` +
        (subParts.length ? `<span class="s">${esc(subParts.join(" · "))}</span>` : "") +
        catPills +
        `</span><span class="v">${hasBal ? eur.format(a.balance) : "Sin consultar"}${actions}</span></div>`;
    });
    h += "</div>";
    h += `<button class="btn wide" data-act="bank-refresh"${ctx.bankBusy ? " disabled" : ""}>${ctx.bankBusy ? "Actualizando…" : (accounts.length > 1 ? "Actualizar todos los saldos" : "Actualizar saldo ahora")}</button>`;

    const secretStr = formatEbAccountsSecret(b);
    if (secretStr) {
      h += '<details class="acc-box" style="background:var(--bg)"><summary>Guardar en Cloudflare (Secret EB_ACCOUNTS)</summary>' +
        `<p class="note" style="word-break:break-all;font-family:var(--mono)">${esc(secretStr)}</p>` +
        '<p class="note">Pega este valor como Secret <code>EB_ACCOUNTS</code> en tu Worker para que todas tus cuentas aparezcan automáticamente en móvil y Mac.</p></details>';
    }
  }

  const cc = ctx.bankCountry || "ES";
  const countries = [
    ["ES", "España (ES)"],
    ["DE", "Alemania (DE)"],
    ["IE", "Irlanda (IE)"],
    ["NL", "Países Bajos (NL)"],
    ["FR", "Francia (FR)"],
    ["IT", "Italia (IT)"],
    ["PT", "Portugal (PT)"]
  ];
  h += `<div style="margin-top:14px;padding-top:10px;border-top:1px solid var(--line)"><b style="font-size:13px">${accounts.length ? "Añadir otra cuenta bancaria" : "Conectar cuenta bancaria"}</b>` +
    '<div class="two" style="margin-top:4px">' +
      `<label class="f">País del banco<select id="bank-country">${countries.map(([v, l]) => `<option value="${v}"${cc === v ? " selected" : ""}>${l}</option>`).join("")}</select></label>` +
      `<label class="f">Nombre del banco<input id="bank-search" autocomplete="off" value="${esc(ctx.bankQuery || "")}" placeholder="Trade Republic, imagin…"></label>` +
    "</div>" +
    `<button class="btn ghost wide" data-act="bank-search"${ctx.bankBusy ? " disabled" : ""}>${ctx.bankBusy ? "Buscando…" : "Buscar banco en Enable Banking"}</button>`;
  if (ctx.bankAspsps && ctx.bankAspsps.length) {
    h += '<div class="note" style="color:var(--ink);margin-top:10px">Pulsa tu banco para autorizar solo lectura de saldo en su app oficial:</div>';
    ctx.bankAspsps.forEach((a) => {
      h += `<button class="btn wide" data-act="bank-connect" data-aspsp="${esc(a.name)}" data-country="${esc(a.country || cc)}">Conectar con ${esc(a.name)} (${esc(a.country || cc)})</button>`;
    });
  }
  h += "</div>";

  if (ctx.bankMsg) {
    h += `<div class="note" style="font-size:13px;color:var(--ink)">${esc(ctx.bankMsg)}</div>`;
  }
  return h + "</section>";
}

export function viewMas(state, c, ctx) {
  let h = '<div class="sec-h" style="margin-top:6px"><h2>Más</h2></div>';
  h += autoConnectionSettings(state, c, ctx);
  h += bankSettings(ctx);

  h += '<section class="panel"><h3 style="font-size:15px">Sincronizar móvil y ordenador (archivo JSON)</h3>' +
    '<p class="note" style="font-size:13px">Copia de seguridad y sincronización por archivo en iCloud Drive. Primero trae los cambios del archivo y después guarda el archivo actualizado: nada se pierde.</p>' +
    '<button class="btn ghost wide" data-act="sync-pick">1. Traer cambios del archivo</button>' +
    '<input type="file" id="sync-file" accept=".json,application/json" hidden>' +
    '<button class="btn ghost wide" data-act="sync-save">2. Guardar archivo actualizado</button>' +
    (ctx.syncMsg ? `<div class="note" style="font-size:13px;color:var(--ink)">${esc(ctx.syncMsg)}</div>` : "") +
    "</section>";

  h += '<section class="panel"><h3 style="font-size:15px">Exportar</h3>';
  if (window.XLSX) {
    h += '<button class="btn wide" data-act="exp-xlsx">Descargar Excel (.xlsx)</button>' +
      '<div class="note">Incluye las pestañas OPERATIONS, TRANSFERS, DIVIDENDS y RESUME, con fórmulas dinámicas.</div>';
  }
  h += '<button class="btn ghost wide" data-act="exp-ops">Descargar operaciones (.csv)</button>' +
    '<button class="btn ghost wide" data-act="exp-trf">Descargar transferencias (.csv)</button>';
  if (state.dividends && state.dividends.length) {
    h += '<button class="btn ghost wide" data-act="exp-div">Descargar dividendos (.csv)</button>';
  }
  h += "</section>";

  h += '<section class="panel"><h3 style="font-size:15px">Datos</h3>' +
    '<p class="note" style="font-size:13px">Los datos se guardan localmente en este dispositivo. Si borras los datos del navegador o desinstalas la app, se pierden: conviene guardar una copia de vez en cuando.</p>' +
    '<button class="btn ghost wide" data-act="imp-json">Restaurar desde un archivo (reemplaza todo)</button>' +
    '<input type="file" id="imp-file" accept=".json,application/json" hidden>';
  if (isEmptyState(state)) {
    h += '<button class="btn ghost wide" data-act="seed">Cargar datos de ejemplo</button>';
  } else {
    h += `<button class="btn danger wide" data-act="wipe">${ctx.wipeArmed ? "Pulsa otra vez para borrar todo" : "Borrar todos los datos"}</button>`;
  }
  h += "</section>";

  h += '<section class="panel"><h3 style="font-size:15px">Aplicación</h3>' +
    `<p class="note" style="font-size:13px">Versión ${APP_VERSION}. Si has subido cambios a GitHub y no los ves, pulsa el botón: recarga la app sin tocar tus datos.</p>` +
    '<button class="btn ghost wide" data-act="refresh-app">Buscar actualización</button></section>';
  return h;
}
