// Gráficos SVG interactivos (evolución, reparto y proyección) con tooltips táctiles y de ratón

import { esc, eur, fmtDate, niceMax, pctPlain, sum, ticker, toTime, todayStr } from "./format.js";

const chartRegistry = new Map();
let chartSeq = 0;

export function clearChartRegistry() {
  chartRegistry.clear();
  chartSeq = 0;
}

export function evoChart(state, c) {
  const ev = [];
  (state.transfers || []).forEach((t) => {
    const delta = t.kind === "withdrawal" ? -t.amount : t.amount;
    ev.push({ d: t.date, t: delta, s: 0 });
  });
  (state.ops || []).forEach((o) => {
    const delta = o.side === "sell" ? -(o.qty * o.price - o.fee) : (o.qty * o.price + o.fee);
    ev.push({ d: o.date, t: 0, s: delta });
  });

  if (!ev.length && !(state.history && state.history.length)) {
    return '<div class="empty">Sin datos todavía.</div>';
  }

  ev.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));

  const histMap = {};
  (state.history || []).forEach((h) => { histMap[h.date] = h.total; });
  const td = todayStr();
  histMap[td] = c.total;

  // Unificar fechas de eventos y fechas con instantáneas históricas
  const dateSet = new Set(ev.map((e) => e.d));
  Object.keys(histMap).forEach((d) => dateSet.add(d));
  dateSet.add(td);
  const dates = Array.from(dateSet).sort();

  const pts = [];
  let T = 0;
  let S = 0;
  let ei = 0;
  dates.forEach((d) => {
    while (ei < ev.length && ev[ei].d <= d) {
      T += ev[ei].t;
      S += ev[ei].s;
      ei++;
    }
    const nav = d in histMap ? histMap[d] : null;
    pts.push({ d, T: Math.max(0, T), S: Math.max(0, S), V: nav });
  });

  const W = 340, H = 200, pl = 52, pr = 12, pt = 10, pb = 26;
  const t0 = toTime(pts[0].d);
  const t1 = toTime(pts[pts.length - 1].d);
  const span = t1 - t0;

  let maxVal = 1;
  pts.forEach((p) => {
    if (p.T > maxVal) maxVal = p.T;
    if (p.S > maxVal) maxVal = p.S;
    if (p.V !== null && p.V > maxVal) maxVal = p.V;
  });
  const ymax = niceMax(maxVal);

  const X = (d) => (span ? pl + ((toTime(d) - t0) / span) * (W - pl - pr) : pl + (W - pl - pr) / 2);
  const Y = (v) => pt + (1 - Math.max(0, v) / ymax) * (H - pt - pb);

  let grid = "";
  for (let i = 0; i <= 4; i++) {
    const v = (ymax * i) / 4;
    const y = Y(v);
    grid += `<line x1="${pl}" x2="${W - pr}" y1="${y}" y2="${y}" style="stroke:var(--line)" stroke-width="1"/>` +
      `<text x="${pl - 6}" y="${y + 3.5}" text-anchor="end" font-size="10" style="fill:var(--muted)">${Math.round(v).toLocaleString("es-ES")} €</text>`;
  }

  const stepPath = (key) => {
    let d = "";
    pts.forEach((p, i) => {
      const x = X(p.d).toFixed(1);
      const y = Y(p[key]).toFixed(1);
      if (i === 0) d += `M${x} ${y}`;
      else d += ` L${x} ${Y(pts[i - 1][key]).toFixed(1)} L${x} ${y}`;
    });
    return d;
  };

  const valPts = pts.filter((p) => p.V !== null);
  let valLine = "";
  if (valPts.length >= 2) {
    const vd = valPts.map((p, i) => `${i === 0 ? "M" : " L"}${X(p.d).toFixed(1)} ${Y(p.V).toFixed(1)}`).join("");
    valLine = `<path d="${vd}" fill="none" style="stroke:var(--teal)" stroke-width="2.4" stroke-linejoin="round"/>`;
  }
  const valDots = valPts.map((p) => `<circle cx="${X(p.d).toFixed(1)}" cy="${Y(p.V).toFixed(1)}" r="3.2" style="fill:var(--teal)"/>`).join("");

  const xl = `<text x="${pl}" y="${H - 6}" font-size="10" style="fill:var(--muted)">${fmtDate(pts[0].d).slice(0, 5)}</text>` +
    (span ? `<text x="${W - pr}" y="${H - 6}" text-anchor="end" font-size="10" style="fill:var(--muted)">${fmtDate(pts[pts.length - 1].d).slice(0, 5)}</text>` : "");

  const id = `evo-${++chartSeq}`;
  chartRegistry.set(id, {
    W, pl, pr, pt, pb, H,
    points: pts.map((p) => ({
      x: X(p.d),
      title: fmtDate(p.d),
      rows: [
        { k: "Aportado neto", v: eur.format(p.T), c: "--orange" },
        { k: "Invertido neto", v: eur.format(p.S), c: "--blue" },
        ...(p.V !== null ? [{ k: "Valor cartera", v: eur.format(p.V), c: "--teal" }] : [])
      ]
    }))
  });

  return `<div class="chart" data-chart="${id}">` +
    `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Evolución de lo aportado, invertido y valor de la cartera">` +
    grid +
    `<path d="${stepPath("T")}" fill="none" style="stroke:var(--orange)" stroke-width="2" stroke-linejoin="round"/>` +
    `<path d="${stepPath("S")}" fill="none" style="stroke:var(--blue)" stroke-width="2" stroke-linejoin="round"/>` +
    valLine + valDots + xl +
    `<line class="chart-cross" x1="0" x2="0" y1="${pt}" y2="${H - pb}" style="stroke:var(--muted)" stroke-width="1" stroke-dasharray="3 3" visibility="hidden"/>` +
    `<rect x="${pl}" y="${pt}" width="${W - pl - pr}" height="${H - pt - pb}" fill="transparent" class="chart-hit"/>` +
    `</svg>` +
    `<div class="chart-tip" hidden></div>` +
    `<div class="legend">` +
      `<span><i class="dot" style="background:var(--orange)"></i>Aportado neto</span>` +
      `<span><i class="dot" style="background:var(--blue)"></i>Invertido</span>` +
      `<span><i class="dot" style="background:var(--teal)"></i>Valor cartera</span>` +
    `</div>` +
    `<div class="note">Toca o pasa el cursor sobre el gráfico para ver el detalle por fecha. El valor histórico se registra al actualizar precios u operar.</div>` +
    `</div>`;
}

export function allocChart(c, mode = "asset") {
  const cols = ["var(--blue)", "var(--orange)", "var(--teal)", "var(--violet)", "var(--pos)"];
  let items = [];

  if (mode === "platform" && c.byPlatform.length) {
    items = c.byPlatform.map((p, i) => ({ n: p.name, v: p.value, c: cols[i % cols.length] }));
  } else if (mode === "type" && c.byType.length) {
    items = c.byType.map((t, i) => ({ n: t.name, v: t.value, c: cols[i % cols.length] }));
  } else {
    items = c.assets.map((a, i) => ({ n: `${ticker(a.asset)}`, full: a.asset, v: a.value, c: cols[i % cols.length] }));
  }
  if (c.cash > 0) items.push({ n: "Efectivo", v: c.cash, c: "var(--muted)" });

  const tot = sum(items, (x) => x.v);
  if (!(tot > 0)) return '<div class="empty">Sin datos todavía.</div>';

  const showToggle = c.byPlatform.length > 1 || c.byType.length > 1;
  let h = "";
  if (showToggle) {
    h += `<div class="pills" style="margin-bottom:10px">` +
      `<button data-alloc="asset" class="${mode === "asset" ? "on" : ""}">Activo</button>` +
      `<button data-alloc="type" class="${mode === "type" ? "on" : ""}">Tipo</button>` +
      `<button data-alloc="platform" class="${mode === "platform" ? "on" : ""}">Plataforma</button>` +
      `</div>`;
  }

  h += '<div class="stack" role="img" aria-label="Reparto de la cartera">';
  items.forEach((x) => {
    h += `<i style="width:${(x.v / tot) * 100}%;background:${x.c}"></i>`;
  });
  h += "</div>";
  items.forEach((x) => {
    const label = x.full && x.full !== x.n ? esc(x.full) : esc(x.n);
    h += `<div class="al"><span><i class="dot" style="background:${x.c}"></i>${label}</span><b>${pctPlain.format(x.v / tot)} · ${eur.format(x.v)}</b></div>`;
  });
  return h;
}

export function projChart(series, years) {
  const W = 340, H = 210, pl = 58, pr = 12, pt = 10, pb = 26;
  const months = series[0].d.length - 1;
  let top = 0;
  series.forEach((s) => s.d.forEach((v) => { if (v > top) top = v; }));
  const ymax = niceMax(top || 1);

  const X = (i) => pl + (i / months) * (W - pl - pr);
  const Y = (v) => pt + (1 - v / ymax) * (H - pt - pb);

  let grid = "";
  for (let i = 0; i <= 4; i++) {
    const v = (ymax * i) / 4;
    const y = Y(v);
    grid += `<line x1="${pl}" x2="${W - pr}" y1="${y}" y2="${y}" style="stroke:var(--line)" stroke-width="1"/>` +
      `<text x="${pl - 6}" y="${y + 3.5}" text-anchor="end" font-size="10" style="fill:var(--muted)">${Math.round(v).toLocaleString("es-ES")} €</text>`;
  }

  const step = years <= 6 ? 1 : years <= 12 ? 2 : 5;
  let xl = "";
  for (let yr = 0; yr <= years; yr += step) {
    xl += `<text x="${X(yr * 12)}" y="${H - 8}" text-anchor="middle" font-size="10" style="fill:var(--muted)">${yr}</text>`;
  }

  const lines = series.map((s) => {
    let d = "";
    const inc = months > 120 ? 3 : 1;
    for (let j = 0; j <= months; j += inc) {
      d += `${j === 0 ? "M" : " L"}${X(j).toFixed(1)} ${Y(s.d[j]).toFixed(1)}`;
    }
    d += ` L${X(months).toFixed(1)} ${Y(s.d[months]).toFixed(1)}`;
    return `<path d="${d}" fill="none" style="stroke:var(${s.c})" stroke-width="${s.bold ? 2.6 : 1.8}"${s.dash ? ' stroke-dasharray="5 4"' : ""} stroke-linejoin="round"/>`;
  }).join("");

  const id = `proj-${++chartSeq}`;
  const points = [];
  for (let yr = 0; yr <= years; yr++) {
    const m = Math.min(yr * 12, months);
    points.push({
      x: X(m),
      title: yr === 0 ? "Hoy" : `Año ${yr}`,
      rows: series.map((s) => ({ k: s.n, v: eur.format(s.d[m]), c: s.c }))
    });
  }
  chartRegistry.set(id, { W, pl, pr, pt, pb, H, points });

  return `<div class="chart" data-chart="${id}">` +
    `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Proyección de la cartera">` +
    grid + lines + xl +
    `<line class="chart-cross" x1="0" x2="0" y1="${pt}" y2="${H - pb}" style="stroke:var(--muted)" stroke-width="1" stroke-dasharray="3 3" visibility="hidden"/>` +
    `<rect x="${pl}" y="${pt}" width="${W - pl - pr}" height="${H - pt - pb}" fill="transparent" class="chart-hit"/>` +
    `</svg>` +
    `<div class="chart-tip" hidden></div>` +
    `<div class="legend">${series.map((s) => `<span><i class="dot" style="background:var(${s.c})"></i>${esc(s.n)}</span>`).join("")}</div>` +
    `<div class="note">Eje horizontal: años desde hoy. Toca o desliza sobre el gráfico para inspeccionar cada año.</div>` +
    `</div>`;
}

export function handleChartPointer(e) {
  const wrap = e.target.closest && e.target.closest(".chart[data-chart]");
  if (!wrap) return;
  const spec = chartRegistry.get(wrap.dataset.chart);
  if (!spec || !spec.points.length) return;
  const svg = wrap.querySelector("svg");
  const tip = wrap.querySelector(".chart-tip");
  const cross = wrap.querySelector(".chart-cross");
  if (!svg || !tip || !cross) return;

  if (e.type === "pointerleave") {
    tip.hidden = true;
    cross.setAttribute("visibility", "hidden");
    return;
  }

  const rect = svg.getBoundingClientRect();
  if (!rect.width) return;
  const svgX = ((e.clientX - rect.left) / rect.width) * spec.W;

  let best = spec.points[0];
  let bestDist = Math.abs(svgX - best.x);
  for (let i = 1; i < spec.points.length; i++) {
    const dist = Math.abs(svgX - spec.points[i].x);
    if (dist < bestDist) {
      bestDist = dist;
      best = spec.points[i];
    }
  }

  cross.setAttribute("x1", best.x.toFixed(1));
  cross.setAttribute("x2", best.x.toFixed(1));
  cross.setAttribute("visibility", "visible");

  tip.innerHTML = `<div class="ct-h">${esc(best.title)}</div>` +
    best.rows.map((r) => `<div class="ct-r"><span class="ct-k"><i class="dot" style="background:var(${r.c})"></i>${esc(r.k)}</span><span>${esc(r.v)}</span></div>`).join("");
  tip.hidden = false;

  // Posicionar el tooltip a la izquierda o derecha para no salirse del contenedor
  const pctX = best.x / spec.W;
  if (pctX > 0.55) {
    tip.style.left = "8px";
    tip.style.right = "auto";
  } else {
    tip.style.left = "auto";
    tip.style.right = "8px";
  }
}
