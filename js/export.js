// Exportación a CSV, Excel (.xlsx con fórmulas dinámicas) y guardado multiplataforma

import { cmpDate, fmtDate, sum } from "./format.js";
import { compute } from "./calc.js";

function csvCell(v) {
  const s = String(v);
  return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function nc(n) {
  return String(n).replace(".", ",");
}

function dateObj(s) {
  const p = s.split("-").map(Number);
  return new Date(p[0], p[1] - 1, p[2], 12);
}

export function csvOps(state) {
  const rows = [["Plataforma", "Tipo", "Sentido", "Fecha", "Activo", "Cantidad", "Precio (€)", "Importe neto (€)", "Comisión (€)", "Flujo caja (€)", "Nota"]];
  state.ops.slice().sort(cmpDate).forEach((o) => {
    const g = o.qty * o.price;
    const isSell = o.side === "sell";
    const flow = isSell ? (g - o.fee) : -(g + o.fee);
    rows.push([
      o.platform,
      o.type,
      isSell ? "Venta" : "Compra",
      fmtDate(o.date),
      o.asset,
      nc(o.qty),
      nc(o.price),
      nc(+g.toFixed(4)),
      nc(o.fee),
      nc(+flow.toFixed(4)),
      o.note || ""
    ]);
  });
  return "\ufeff" + rows.map((r) => r.map(csvCell).join(";")).join("\r\n");
}

export function csvTrf(state) {
  const rows = [["Plataforma", "Tipo", "Fecha", "Cantidad (€)", "Importe neto (€)", "Nota"]];
  state.transfers.slice().sort(cmpDate).forEach((t) => {
    const isWdr = t.kind === "withdrawal";
    rows.push([
      t.platform,
      isWdr ? "Retirada" : "Ingreso",
      fmtDate(t.date),
      nc(t.amount),
      nc(isWdr ? -t.amount : t.amount),
      t.note || ""
    ]);
  });
  return "\ufeff" + rows.map((r) => r.map(csvCell).join(";")).join("\r\n");
}

export function csvDiv(state) {
  const rows = [["Plataforma", "Fecha", "Activo", "Bruto (€)", "Retención (€)", "Neto (€)", "Nota"]];
  (state.dividends || []).slice().sort(cmpDate).forEach((d) => {
    rows.push([
      d.platform,
      fmtDate(d.date),
      d.asset,
      nc(d.amount),
      nc(d.tax || 0),
      nc(+(d.amount - (d.tax || 0)).toFixed(4)),
      d.note || ""
    ]);
  });
  return "\ufeff" + rows.map((r) => r.map(csvCell).join(";")).join("\r\n");
}

export function buildXlsx(state) {
  const X = window.XLSX;
  const wb = X.utils.book_new();
  const EUR = '#,##0.00 "€"';

  // 1. OPERATIONS
  const ops = state.ops.slice().sort(cmpDate);
  const opsEnd = Math.max(ops.length + 2, 3);
  const a1 = [
    ["HISTORIAL DE OPERACIONES"],
    ["Plataforma", "Tipo", "Sentido", "Fecha", "Activo", "Cantidad", "Precio (€)", "Importe neto (€)", "Comisión (€)", "Flujo caja (€)", "Nota"]
  ];
  ops.forEach((o) => {
    a1.push([o.platform, o.type, o.side === "sell" ? "Venta" : "Compra", dateObj(o.date), o.asset, o.qty, o.price, null, o.fee, null, o.note || ""]);
  });
  const w1 = X.utils.aoa_to_sheet(a1, { cellDates: true });
  ops.forEach((o, k) => {
    const n = k + 3;
    const notional = o.qty * o.price;
    const isSell = o.side === "sell";
    const flow = isSell ? (notional - o.fee) : -(notional + o.fee);
    w1["D" + n].z = "dd/mm/yyyy";
    w1["G" + n].z = "0.0000";
    w1["I" + n].z = EUR;
    w1["H" + n] = { t: "n", f: `F${n}*G${n}`, v: notional, z: EUR };
    w1["J" + n] = { t: "n", f: `IF(C${n}="Venta",H${n}-I${n},-(H${n}+I${n}))`, v: flow, z: EUR };
  });
  w1["!ref"] = `A1:K${ops.length + 2}`;
  w1["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 10 } }];
  w1["!cols"] = [{ wch: 11 }, { wch: 10 }, { wch: 9 }, { wch: 12 }, { wch: 36 }, { wch: 10 }, { wch: 11 }, { wch: 16 }, { wch: 13 }, { wch: 15 }, { wch: 28 }];
  X.utils.book_append_sheet(wb, w1, "OPERATIONS");

  // 2. TRANSFERS
  const trf = state.transfers.slice().sort(cmpDate);
  const trfEnd = Math.max(trf.length + 2, 3);
  const a2 = [
    ["HISTORIAL DE TRANSFERENCIAS"],
    ["Plataforma", "Tipo", "Fecha", "Cantidad (€)", "Importe neto (€)", "Nota"]
  ];
  trf.forEach((t) => {
    a2.push([t.platform, t.kind === "withdrawal" ? "Retirada" : "Ingreso", dateObj(t.date), t.amount, null, t.note || ""]);
  });
  const w2 = X.utils.aoa_to_sheet(a2, { cellDates: true });
  trf.forEach((t, k) => {
    const n = k + 3;
    const signed = t.kind === "withdrawal" ? -t.amount : t.amount;
    w2["C" + n].z = "dd/mm/yyyy";
    w2["D" + n].z = EUR;
    w2["E" + n] = { t: "n", f: `IF(B${n}="Retirada",-D${n},D${n})`, v: signed, z: EUR };
  });
  w2["!ref"] = `A1:F${trf.length + 2}`;
  w2["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 5 } }];
  w2["!cols"] = [{ wch: 11 }, { wch: 10 }, { wch: 12 }, { wch: 14 }, { wch: 16 }, { wch: 28 }];
  X.utils.book_append_sheet(wb, w2, "TRANSFERS");

  // 3. DIVIDENDS (siempre incluida para que las fórmulas de RESUME funcionen sin error)
  const divs = (state.dividends || []).slice().sort(cmpDate);
  const divEnd = Math.max(divs.length + 2, 3);
  const aDiv = [
    ["DIVIDENDOS"],
    ["Plataforma", "Fecha", "Activo", "Bruto (€)", "Retención (€)", "Neto (€)", "Nota"]
  ];
  divs.forEach((d) => {
    aDiv.push([d.platform, dateObj(d.date), d.asset, d.amount, d.tax || 0, null, d.note || ""]);
  });
  const wDiv = X.utils.aoa_to_sheet(aDiv, { cellDates: true });
  divs.forEach((d, k) => {
    const n = k + 3;
    wDiv["B" + n].z = "dd/mm/yyyy";
    wDiv["D" + n].z = EUR;
    wDiv["E" + n].z = EUR;
    wDiv["F" + n] = { t: "n", f: `D${n}-E${n}`, v: d.amount - (d.tax || 0), z: EUR };
  });
  wDiv["!ref"] = `A1:G${divs.length + 2}`;
  wDiv["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 6 } }];
  wDiv["!cols"] = [{ wch: 11 }, { wch: 12 }, { wch: 36 }, { wch: 13 }, { wch: 13 }, { wch: 13 }, { wch: 28 }];
  X.utils.book_append_sheet(wb, wDiv, "DIVIDENDS");

  // 4. RESUME
  const c = compute(state);
  const a3 = [
    ["RESUMEN"],
    ["Activo", "Cantidad actual", "Precio actual (€)", "Valor actual (€)", "Coste abierto (€)", "P&L no realizado (€)"]
  ];
  c.assets.forEach((a) => {
    a3.push([a.asset, null, a.cur, null, a.cost, null]);
  });
  a3.push(["Suma posiciones abiertas", null, null, null, null, null]);
  const w3 = X.utils.aoa_to_sheet(a3);
  const last = c.assets.length + 2;
  c.assets.forEach((a, k) => {
    const n = k + 3;
    w3["B" + n] = {
      t: "n",
      f: `SUMIFS(OPERATIONS!$F$3:$F$${opsEnd},OPERATIONS!$E$3:$E$${opsEnd},$A${n},OPERATIONS!$C$3:$C$${opsEnd},"Compra")-SUMIFS(OPERATIONS!$F$3:$F$${opsEnd},OPERATIONS!$E$3:$E$${opsEnd},$A${n},OPERATIONS!$C$3:$C$${opsEnd},"Venta")`,
      v: a.qty
    };
    w3["C" + n].z = "0.0000";
    w3["D" + n] = { t: "n", f: `B${n}*C${n}`, v: a.value, z: EUR };
    w3["E" + n].z = EUR;
    w3["F" + n] = { t: "n", f: `D${n}-E${n}`, v: a.pnl, z: EUR };
  });
  const tn = last + 1;
  if (c.assets.length) {
    w3["B" + tn] = { t: "n", f: `SUM(B3:B${last})`, v: sum(c.assets, (a) => a.qty) };
    w3["D" + tn] = { t: "n", f: `SUM(D3:D${last})`, v: c.value, z: EUR };
    w3["E" + tn] = { t: "n", f: `SUM(E3:E${last})`, v: c.openCost, z: EUR };
    w3["F" + tn] = { t: "n", f: `SUM(F3:F${last})`, v: c.unrealizedPnl, z: EUR };
  }

  const base = tn + 2;
  const extra = [
    ["Total transferido neto", `SUM(TRANSFERS!E3:E${trfEnd})`, c.transferred, EUR],
    ["Flujo neto de operaciones", `SUM(OPERATIONS!J3:J${opsEnd})`, c.cash - c.transferred - c.dividendsNet, EUR],
    ["Dividendos netos", `SUM(DIVIDENDS!F3:F${divEnd})`, c.dividendsNet, EUR],
    ["Comisiones totales", `SUM(OPERATIONS!I3:I${opsEnd})`, c.fee, EUR],
    ["Efectivo en cartera", `B${base}+B${base + 1}+B${base + 2}`, c.cash, EUR],
    ["Valor actual de las posiciones", c.assets.length ? `D${tn}` : null, c.value, EUR],
    ["Valor liquidativo neto", `B${base + 4}+B${base + 5}`, c.total, EUR],
    ["P&L no realizado (€)", c.assets.length ? `F${tn}` : null, c.unrealizedPnl, EUR],
    ["P&L realizado (€)", null, c.realizedPnl, EUR],
    ["Beneficio total (€)", `B${base + 6}-B${base}`, c.pnl, EUR],
    ["Rentabilidad total (%)", `IF(B${base}<=0,0,B${base + 9}/B${base})`, c.pct, "0.00%"],
    ...(c.xirr && c.xirr.rate !== null ? [["TIR anualizada (XIRR)", null, c.xirr.rate, "0.00%"]] : [])
  ];
  extra.forEach((r, k) => {
    const n = base + k;
    w3["A" + n] = { t: "s", v: r[0] };
    w3["B" + n] = r[1] ? { t: "n", f: r[1], v: r[2], z: r[3] } : { t: "n", v: r[2], z: r[3] };
  });
  w3["!ref"] = `A1:F${base + extra.length - 1}`;
  w3["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 5 } }];
  w3["!cols"] = [{ wch: 36 }, { wch: 16 }, { wch: 16 }, { wch: 16 }, { wch: 16 }, { wch: 18 }];
  X.utils.book_append_sheet(wb, w3, "RESUME");

  return X.write(wb, { bookType: "xlsx", type: "array" });
}

export async function saveFile(name, data) {
  const type = /\.xlsx$/.test(name)
    ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    : /\.json$/.test(name)
      ? "application/json"
      : "text/csv;charset=utf-8";
  const blob = new Blob([data], { type });

  if (/\.json$/.test(name) && window.showSaveFilePicker) {
    try {
      const fh = await window.showSaveFilePicker({
        suggestedName: name,
        types: [{ description: "Archivo de Mi cartera", accept: { "application/json": [".json"] } }]
      });
      const w = await fh.createWritable();
      await w.write(blob);
      await w.close();
      return true;
    } catch (e) {
      if (e && e.name === "AbortError") return false;
    }
  }

  try {
    const file = new File([blob], name, { type });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: name });
      return true;
    }
  } catch (e) {
    if (e && e.name === "AbortError") return false;
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
    a.remove();
  }, 1500);
  return true;
}
