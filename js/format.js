// Utilidades de formato, fechas y helpers numéricos

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const DAY_MS = 1000 * 60 * 60 * 24;
export const MONTH_MS = DAY_MS * 30.4375;

export const eur = new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR" });
export const eurS = new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR", signDisplay: "exceptZero" });
export const eurP = new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR", minimumFractionDigits: 2, maximumFractionDigits: 4 });
export const qtyF = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 6 });
export const pctF = new Intl.NumberFormat("es-ES", { style: "percent", minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: "exceptZero" });
export const pctPlain = new Intl.NumberFormat("es-ES", { style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[c]);
}

export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

export function pad2(n) {
  return String(n).padStart(2, "0");
}

export function todayStr(now = new Date()) {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

export function fmtDate(s) {
  const p = String(s).split("-");
  return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : String(s);
}

export function toTime(s) {
  const p = String(s).split("-").map(Number);
  return new Date(p[0], p[1] - 1, p[2], 12).getTime();
}

export function cls(n) {
  return n > 0 ? "pos" : n < 0 ? "neg" : "";
}

export function cmpDate(a, b) {
  return a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
}

export function sum(arr, fn) {
  return arr.reduce((t, x) => t + fn(x), 0);
}

export function ticker(name) {
  const m = String(name).trim().split(/[\s(]/)[0];
  return m || String(name);
}

export function clampNum(v, fallback, lo, hi) {
  if (v === undefined || v === null || v === "") return fallback;
  const n = Number(v);
  if (!isFinite(n)) return fallback;
  return Math.min(hi, Math.max(lo, n));
}

export function round(n, decimals) {
  return +n.toFixed(decimals);
}

export function pctLabel(n) {
  return `${String(Math.round(n * 10) / 10).replace(".", ",")} %`;
}

export function niceMax(v) {
  if (!(v > 0)) return 100;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}
