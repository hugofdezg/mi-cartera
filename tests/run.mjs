// Suite de tests unitarios sin dependencias (compatible con Node.js, JavaScriptCore `jsc -m` y navegador)

import { blank, createDemoSeed, normalize } from "../js/state.js";
import { compute, computeXirr, projSeries, recordSnapshot } from "../js/calc.js";
import { mergeState } from "../js/sync.js";
import { setManualPrice } from "../js/quotes.js";
import { csvDiv, csvOps, csvTrf } from "../js/export.js";

let passed = 0;
let failed = 0;
const logs = [];

function out(line) {
  logs.push(line);
  if (typeof print === "function" && typeof window === "undefined") print(line);
  else if (typeof console !== "undefined") console.log(line);
}

function test(name, fn) {
  try {
    fn();
    passed++;
    out(`PASS  ${name}`);
  } catch (e) {
    failed++;
    out(`FAIL  ${name}\n      ${e && e.message ? e.message : e}`);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg || "Assertion failed");
}

function assertNear(actual, expected, tol = 1e-6, label = "") {
  if (!isFinite(actual) || Math.abs(actual - expected) > tol) {
    throw new Error(`${label ? label + ": " : ""}esperado ${expected}, obtenido ${actual}`);
  }
}

// 1. Retrocompatibilidad con formato v1/v2
test("Normalización retrocompatible con datos v1/v2", () => {
  const legacy = {
    ops: [{ id: "op1", platform: "IBKR", type: "ETF", date: "2026-01-10", asset: "SPYL", qty: 5, price: 20, fee: 1.25, u: 100 }],
    transfers: [{ id: "tr1", platform: "IBKR", date: "2026-01-09", amount: 200, u: 100 }],
    prices: { SPYL: 22 },
    pricesU: { SPYL: 100 },
    deleted: {}
  };
  const s = normalize(legacy);
  assert(s.ops.length === 1 && s.ops[0].side === "buy", "side debe ser 'buy' por defecto");
  assert(s.transfers.length === 1 && s.transfers[0].kind === "deposit", "kind debe ser 'deposit' por defecto");
  assert(Array.isArray(s.dividends) && s.dividends.length === 0, "dividends debe inicializarse vacío");
  assert(Array.isArray(s.history) && s.history.length === 0, "history debe inicializarse vacío");
});

// 2. Solo compras (paridad con cálculo original)
test("Cálculo básico con solo compras", () => {
  const s = normalize({
    ops: [
      { id: "o1", platform: "IBKR", type: "ETF", date: "2026-01-10", asset: "ETF1", qty: 8, price: 17, fee: 1.25, u: 1 },
      { id: "o2", platform: "IBKR", type: "ETF", date: "2026-02-10", asset: "ETF1", qty: 5, price: 16, fee: 1.25, u: 2 }
    ],
    transfers: [
      { id: "t1", platform: "IBKR", date: "2026-01-09", amount: 300, u: 1 }
    ],
    prices: { ETF1: 18 }
  });
  const c = compute(s, "2026-03-01");
  assertNear(c.assets[0].qty, 13, 1e-9, "qty");
  assertNear(c.gross, 216, 1e-9, "gross");
  assertNear(c.fee, 2.5, 1e-9, "fee");
  assertNear(c.value, 234, 1e-9, "value");
  assertNear(c.cash, 300 - 218.5, 1e-9, "cash");
  assertNear(c.pnl, 234 - 218.5, 1e-9, "pnl");
  assertNear(c.total, 300 + c.pnl, 1e-9, "total");
});

// 3. Compras + venta parcial + dividendo + retirada (identidad contable exacta)
test("Identidad contable exacta con venta parcial, dividendos y retirada", () => {
  const s = normalize({
    ops: [
      { id: "o1", side: "buy", platform: "IBKR", type: "ETF", date: "2026-01-05", asset: "VWCE", qty: 10, price: 50, fee: 2, u: 1 },
      { id: "o2", side: "sell", platform: "IBKR", type: "ETF", date: "2026-03-05", asset: "VWCE", qty: 4, price: 60, fee: 2, u: 2 }
    ],
    transfers: [
      { id: "t1", kind: "deposit", platform: "IBKR", date: "2026-01-01", amount: 1000, u: 1 },
      { id: "t2", kind: "withdrawal", platform: "IBKR", date: "2026-04-01", amount: 100, u: 2 }
    ],
    dividends: [
      { id: "d1", platform: "IBKR", date: "2026-03-20", asset: "VWCE", amount: 15, tax: 3, u: 1 }
    ],
    prices: { VWCE: 65 }
  });
  const c = compute(s, "2026-05-01");
  assertNear(c.assets[0].qty, 6, 1e-9, "qty restante");
  assertNear(c.assets[0].avg, 50, 1e-9, "coste medio");
  assertNear(c.assets[0].cost, 301.2, 1e-9, "coste abierto con comisiones");
  assertNear(c.realizedPnl, 37.2, 1e-9, "P&L realizado");
  assertNear(c.unrealizedPnl, 88.8, 1e-9, "P&L no realizado");
  assertNear(c.dividendsNet, 12, 1e-9, "dividendos netos");
  assertNear(c.transferred, 900, 1e-9, "transferido neto");
  assertNear(c.cash, 648, 1e-9, "efectivo");
  assertNear(c.total, 1038, 1e-9, "valor liquidativo neto");
  assertNear(c.total - c.transferred, c.unrealizedPnl + c.realizedPnl + c.dividendsNet, 1e-9, "identidad contable");
});

// 4. Posición completamente cerrada
test("Cierre total de posición mueve el activo a closedAssets", () => {
  const s = normalize({
    ops: [
      { id: "o1", side: "buy", platform: "IBKR", type: "Acción", date: "2026-01-10", asset: "ACME", qty: 5, price: 100, fee: 1, u: 1 },
      { id: "o2", side: "sell", platform: "IBKR", type: "Acción", date: "2026-02-10", asset: "ACME", qty: 5, price: 120, fee: 1, u: 2 }
    ],
    transfers: [{ id: "t1", kind: "deposit", platform: "IBKR", date: "2026-01-01", amount: 600, u: 1 }]
  });
  const c = compute(s, "2026-03-01");
  assert(c.assets.length === 0, "no debe haber posiciones abiertas");
  assert(c.closedAssets.length === 1, "debe haber 1 posición cerrada");
  assertNear(c.realizedPnl, 98, 1e-9, "P&L realizado");
  assertNear(c.cash, 698, 1e-9, "efectivo final");
  assertNear(c.total, 698, 1e-9, "total final");
});

// 5. Detección de sobreventa sin NaN ni cantidades negativas
test("Sobreventa activa hasOversold sin romper cálculos", () => {
  const s = normalize({
    ops: [
      { id: "o1", side: "buy", platform: "IBKR", type: "ETF", date: "2026-01-10", asset: "TEST", qty: 2, price: 50, fee: 0, u: 1 },
      { id: "o2", side: "sell", platform: "IBKR", type: "ETF", date: "2026-01-20", asset: "TEST", qty: 5, price: 55, fee: 0, u: 2 }
    ]
  });
  const c = compute(s, "2026-02-01");
  assert(c.hasOversold === true, "debe señalar oversold");
  assert(c.assets.length === 0, "cantidad no debe quedar negativa");
  assert(isFinite(c.total), "total debe ser finito");
});

// 6. XIRR: ganancia exacta 10 % anual
test("XIRR converge con precisión en ganancia del 10 % anual", () => {
  const res = computeXirr(
    [{ kind: "deposit", date: "2025-01-01", amount: 1000 }],
    1100,
    "2026-01-01"
  );
  assertNear(res.rate, 0.10, 1e-4, "XIRR 10%");
});

// 7. XIRR: múltiples aportaciones
test("XIRR con múltiples flujos en distintas fechas", () => {
  const expectedFinal = 1000 * 1.1 + 1000 * Math.pow(1.1, 183 / 365);
  const res = computeXirr(
    [
      { kind: "deposit", date: "2025-01-01", amount: 1000 },
      { kind: "deposit", date: "2025-07-02", amount: 1000 }
    ],
    expectedFinal,
    "2026-01-01"
  );
  assertNear(res.rate, 0.10, 1e-3, "XIRR multi-flujo");
});

// 8. XIRR: pérdidas y periodo corto
test("XIRR en pérdidas (-20 %) y periodo corto (< 15 días)", () => {
  const loss = computeXirr(
    [{ kind: "deposit", date: "2025-01-01", amount: 1000 }],
    800,
    "2026-01-01"
  );
  assertNear(loss.rate, -0.20, 1e-4, "XIRR -20%");

  const short = computeXirr(
    [{ kind: "deposit", date: "2026-01-01", amount: 1000 }],
    1010,
    "2026-01-10"
  );
  assert(short.rate === null, "XIRR debe ser null con menos de 15 días");
});

// 9. Precio manual limpia pricesDay y priceMeta y guarda snapshot histórico
test("setManualPrice limpia fecha de cierre de Alpha Vantage y registra historial", () => {
  const s = normalize(createDemoSeed());
  const asset = s.ops[0].asset;
  s.pricesDay[asset] = "2026-07-19";
  s.priceMeta[asset] = { changePct: 0.012 };
  setManualPrice(s, asset, 140.5);
  assert(s.prices[asset] === 140.5, "precio actualizado");
  assert(!(asset in s.pricesDay), "pricesDay debe eliminarse al poner precio manual");
  assert(!(asset in s.priceMeta), "priceMeta debe eliminarse al poner precio manual");
  assert(s.history.length >= 1, "debe registrar instantánea en history");
});

// 10. Sincronización (mergeState) con símbolos, proyección, dividendos y borrados
test("mergeState fusiona operaciones, dividendos, símbolos (incl. borrados) y proyección", () => {
  const local = normalize({
    ops: [{ id: "o1", side: "buy", platform: "IBKR", type: "ETF", date: "2026-01-10", asset: "A", qty: 2, price: 10, fee: 1, u: 100 }],
    symbols: { A: "OLD.DEX", B: "DEL.DEX" },
    symbolsU: { A: 100, B: 100 },
    proj: { contrib: 100, ret: 5, years: 5, fee: 1 },
    projU: 100
  });
  const incoming = normalize({
    ops: [
      { id: "o1", side: "buy", platform: "IBKR", type: "ETF", date: "2026-01-10", asset: "A", qty: 3, price: 10, fee: 1, u: 200 },
      { id: "o2", side: "sell", platform: "IBKR", type: "ETF", date: "2026-02-10", asset: "A", qty: 1, price: 12, fee: 1, u: 200 }
    ],
    dividends: [{ id: "d1", platform: "IBKR", date: "2026-03-01", asset: "A", amount: 5, tax: 1, u: 200 }],
    symbols: { A: "NEW.DEX" },
    symbolsU: { A: 200, B: 200 },
    proj: { contrib: 250, ret: 7, years: 10, fee: 1.25 },
    projU: 200,
    history: [{ date: "2026-02-10", value: 24, total: 30, invested: 20, cash: 6, u: 200 }]
  });
  const res = mergeState(local, incoming);
  assert(local.ops.length === 2, "debe tener 2 operaciones");
  assert(local.ops.find((o) => o.id === "o1").qty === 3, "o1 debe actualizarse");
  assert(local.dividends.length === 1, "debe fusionar dividendos");
  assert(local.symbols.A === "NEW.DEX", "debe propagar edición de símbolo");
  assert(!("B" in local.symbols), "debe propagar borrado de símbolo");
  assert(local.proj.contrib === 250 && local.proj.years === 10, "debe sincronizar proyección");
  assert(local.history.length === 1, "debe sincronizar historial");
  assert(res.add >= 2 && res.upd >= 3, "contadores de fusión coherentes");
});

// 11. Proyección
test("projSeries calcula interés compuesto y comisiones correctamente", () => {
  const flat = projSeries(1000, 100, 2, 0, 12);
  assertNear(flat[12], 1000 + 98 * 12, 1e-6, "0% retorno con comisión");
  const comp = projSeries(1000, 0, 0, 10, 12);
  assertNear(comp[12], 1100, 1e-6, "10% anual sin aportaciones");
});

// 12. CSV sin encabezados duplicados y con signos correctos
test("Exportación CSV corrige encabezados y signos de venta/retirada/dividendo", () => {
  const s = normalize(createDemoSeed());
  const opsCsv = csvOps(s);
  const trfCsv = csvTrf(s);
  const divCsv = csvDiv(s);
  assert(opsCsv.includes("Plataforma;Tipo;Sentido;Fecha;Activo;"), "encabezado de operaciones corregido");
  assert(opsCsv.includes(";Venta;"), "incluye ventas");
  assert(trfCsv.includes("Plataforma;Tipo;Fecha;Cantidad (€);Importe neto (€);Nota"), "encabezado de transferencias");
  assert(divCsv.includes("Bruto (€);Retención (€);Neto (€)"), "encabezado de dividendos");
});

// 13. Desgloses por plataforma, tipo y año
test("Desgloses byPlatform, byType y byYear", () => {
  const s = normalize(createDemoSeed());
  const c = compute(s, "2026-08-01");
  assert(c.byType.length === 2, "debe distinguir ETF y Renta fija");
  assert(c.byPlatform.length === 1 && c.byPlatform[0].name === "IBKR", "plataforma IBKR");
  assert(c.byYear.length === 1 && c.byYear[0].year === "2026", "resumen anual 2026");
  recordSnapshot(s, c, "2026-08-01");
  assert(s.history.some((h) => h.date === "2026-08-01"), "snapshot registrado");
});

out(`\nResultado: ${passed} pasados, ${failed} fallidos.`);
if (failed > 0 && typeof process !== "undefined" && process.exit) process.exit(1);
if (failed > 0 && typeof quit === "function") quit(1);
export { passed, failed, logs };
