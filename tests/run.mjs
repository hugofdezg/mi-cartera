// Suite de tests unitarios sin dependencias (compatible con Node.js, JavaScriptCore `jsc -m` y navegador)

import { blank, createDemoSeed, normalize } from "../js/state.js";
import { compute, computeRemun, computeXirr, projSeries, recordRemunSnapshot, recordSnapshot } from "../js/calc.js";
import { mergeState } from "../js/sync.js";
import { normalizeYahooSymbol, setManualPrice } from "../js/quotes.js";
import { applyIbkrData, inferYahooSymbol, parseIbkrFlexXml } from "../js/ibkr.js";
import {
  accountsByCategory, applyBankCashflowResponse, bankBalanceByCategory,
  bankConsentDaysLeft, blankBankAccount, formatEbAccountsSecret, generateCsrfState,
  inferBankCategory, normalizeBank, reconcileSecretBankAccounts, rolloverBankCashflow,
  setBankAccountCategory, setMovementKind, toggleMovementInternal, totalBankBalance,
  upsertBankAccount, validateCallbackState
} from "../js/bank.js";
import { csvDiv, csvOps, csvTrf } from "../js/export.js";
import { viewBanco } from "../js/ui.js";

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

// 14. IBKR Flex XML: parser de compras, ventas, FX, depósitos, retiradas, dividendos y retenciones
test("parseIbkrFlexXml parsea operaciones, FX, transferencias, dividendos y retenciones", () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
  <FlexQueryResponse queryName="Mi cartera" type="AF">
    <FlexStatements count="1">
      <FlexStatement accountId="U123456">
        <AccountInformation currency="EUR" />
        <Trades>
          <Trade assetCategory="STK" symbol="SPYL" description="SPDR S&amp;P 500 UCITS ETF" listingExchange="IBIS2" tradeDate="20260410" buySell="BUY" quantity="10" tradePrice="17.50" ibCommission="-1.25" ibCommissionCurrency="EUR" currency="EUR" fxRateToBase="1" tradeID="T1001" levelOfDetail="EXECUTION" />
          <Trade assetCategory="STK" symbol="AAPL" description="APPLE INC" listingExchange="NASDAQ" tradeDate="20260415" buySell="BUY" quantity="2" tradePrice="200" ibCommission="-1.0" ibCommissionCurrency="USD" currency="USD" fxRateToBase="0.90" tradeID="T1002" levelOfDetail="EXECUTION" />
          <Trade assetCategory="STK" symbol="SPYL" description="SPDR S&amp;P 500 UCITS ETF" listingExchange="IBIS2" tradeDate="20260501" buySell="SELL" quantity="-3" tradePrice="18.20" ibCommission="-1.25" ibCommissionCurrency="EUR" currency="EUR" fxRateToBase="1" tradeID="T1003" levelOfDetail="EXECUTION" />
          <Trade assetCategory="CASH" symbol="EUR.USD" tradeDate="20260415" buySell="SELL" quantity="-400" tradePrice="1.11" ibCommission="-2" currency="USD" fxRateToBase="0.90" tradeID="FX1" levelOfDetail="EXECUTION" />
        </Trades>
        <CashTransactions>
          <CashTransaction type="Deposits/Withdrawals" dateTime="20260409" amount="1000" currency="EUR" fxRateToBase="1" description="SEPA Deposit" transactionID="C1001" levelOfDetail="DETAIL" />
          <CashTransaction type="Deposits/Withdrawals" dateTime="20260510" amount="-150" currency="EUR" fxRateToBase="1" description="SEPA Withdrawal" transactionID="C1002" levelOfDetail="DETAIL" />
          <CashTransaction type="Dividends" dateTime="20260512" symbol="AAPL" conid="265598" amount="10" currency="USD" fxRateToBase="0.90" description="AAPL Cash Dividend" transactionID="D1001" levelOfDetail="DETAIL" />
          <CashTransaction type="Withholding Tax" dateTime="20260512" symbol="AAPL" conid="265598" amount="-1.5" currency="USD" fxRateToBase="0.90" description="AAPL US Tax" transactionID="W1001" levelOfDetail="DETAIL" />
        </CashTransactions>
        <OpenPositions>
          <OpenPosition symbol="SPYL" listingExchange="IBIS2" markPrice="18.55" fxRateToBase="1" reportDate="20260515" />
        </OpenPositions>
      </FlexStatement>
    </FlexStatements>
  </FlexQueryResponse>`;

  const parsed = parseIbkrFlexXml(xml);
  assert(parsed.ops.length === 3, "debe importar 3 operaciones e ignorar CASH FX");
  assert(parsed.ops[0].side === "buy" && parsed.ops[0].type === "ETF", "SPYL detectado como compra ETF");
  assertNear(parsed.ops[1].price, 180, 1e-6, "AAPL convertido a EUR con fxRateToBase");
  assertNear(parsed.ops[1].fee, 0.9, 1e-6, "comisión USD convertida a EUR");
  assert(parsed.ops[2].side === "sell" && parsed.ops[2].qty === 3, "venta parseada correctamente");
  assert(parsed.transfers.length === 2, "depósito y retirada parseados");
  assert(parsed.transfers[0].kind === "deposit" && parsed.transfers[1].kind === "withdrawal", "sentido de transferencias");
  assert(parsed.dividends.length === 1, "1 dividendo parseado");
  assertNear(parsed.dividends[0].amount, 9.0, 1e-6, "dividendo bruto en EUR");
  assertNear(parsed.dividends[0].tax, 1.35, 1e-6, "retención emparejada en EUR");
  assert(parsed.symbolHints.SPYL === "SPYL.DE", "sufijo Xetra .DE inferido");
  assert(parsed.symbolHints.AAPL === "AAPL", "símbolo NASDAQ sin sufijo");
});

// 15. Deduplicación inteligente al sincronizar IBKR (manuales + re-sincronización)
test("applyIbkrData no duplica operaciones manuales existentes ni re-sincronizaciones", () => {
  const s = normalize({
    ops: [
      { id: "manual-1", side: "buy", platform: "IBKR", type: "ETF", date: "2026-04-10", asset: "SPYL (Mi nombre propio)", qty: 10, price: 17.5, fee: 1.25, u: 1 }
    ],
    transfers: [
      { id: "manual-t1", kind: "deposit", platform: "IBKR", date: "2026-04-09", amount: 1000, u: 1 }
    ]
  });
  const parsed = parseIbkrFlexXml(`<FlexQueryResponse><FlexStatements><FlexStatement>
    <Trades>
      <Trade assetCategory="STK" symbol="SPYL" description="SPDR S&amp;P 500 UCITS ETF" listingExchange="IBIS2" tradeDate="20260410" buySell="BUY" quantity="10" tradePrice="17.50" ibCommission="-1.25" currency="EUR" fxRateToBase="1" tradeID="T1001" levelOfDetail="EXECUTION" />
      <Trade assetCategory="STK" symbol="SPYL" description="SPDR S&amp;P 500 UCITS ETF" listingExchange="IBIS2" tradeDate="20260501" buySell="BUY" quantity="5" tradePrice="18.00" ibCommission="-1.25" currency="EUR" fxRateToBase="1" tradeID="T1002" levelOfDetail="EXECUTION" />
    </Trades>
    <CashTransactions>
      <CashTransaction type="Deposits/Withdrawals" dateTime="20260409" amount="1000" currency="EUR" fxRateToBase="1" transactionID="C1001" levelOfDetail="DETAIL" />
    </CashTransactions>
  </FlexStatement></FlexStatements></FlexQueryResponse>`);

  const r1 = applyIbkrData(s, parsed);
  assert(r1.opsAdd === 1 && r1.trfAdd === 0, "solo añade la compra nueva y omite los manuales");
  assert(s.ops[1].asset === "SPYL (Mi nombre propio)", "reutiliza el nombre de activo ya usado por el usuario");
  assert(s.symbols["SPYL (Mi nombre propio)"] === "SPYL.DE", "autocompleta símbolo Yahoo .DE");

  const r2 = applyIbkrData(s, parsed);
  assert(r2.opsAdd === 0 && r2.trfAdd === 0 && r2.divAdd === 0, "segunda sincronización es idempotente (0 duplicados)");
});

// 16. Traducción automática de símbolos (.DEX -> .DE) e inferencia de bolsas
test("normalizeYahooSymbol e inferYahooSymbol manejan bolsas europeas y EE. UU.", () => {
  assert(normalizeYahooSymbol("SPYL.DEX") === "SPYL.DE", ".DEX se convierte a .DE");
  assert(normalizeYahooSymbol("vwce.de") === "VWCE.DE", "normaliza mayúsculas");
  assert(inferYahooSymbol("CSPX", "AEB", "") === "CSPX.AS", "Ámsterdam -> .AS");
  assert(inferYahooSymbol("VWCE", "IBIS2", "") === "VWCE.DE", "Xetra -> .DE");
  assert(inferYahooSymbol("MSFT", "NASDAQ", "") === "MSFT", "NASDAQ sin sufijo");
});

// 17. Seguridad bancaria PSD2: CSRF state y caducidad de consentimiento
test("bank.js valida estado CSRF, caducidad de 15 min y días restantes PSD2", () => {
  const st = generateCsrfState();
  assert(st.length === 40 && /^[0-9a-f]+$/.test(st), "CSRF state hexadecimal de 40 caracteres");
  const now = Date.now();
  assert(validateCallbackState(st, { state: st, ts: now - 5000 }, now) === true, "estado válido aceptado");
  assert(validateCallbackState("otro", { state: st, ts: now - 5000 }, now) === false, "estado distinto rechazado");
  assert(validateCallbackState(st, { state: st, ts: now - 20 * 60 * 1000 }, now) === false, "estado caducado (>15m) rechazado");
  assert(validateCallbackState(st, null, now) === false, "sin estado guardado rechazado");

  const b = blankBankAccount();
  b.validUntil = new Date(now + 45 * 86400 * 1000).toISOString();
  const days = bankConsentDaysLeft(b, now);
  assert(days === 45, "calcula 45 días restantes de permiso PSD2");
});

// 18. Multi-cuenta bancaria: migración v21 -> v22, suma total y formato EB_ACCOUNTS
test("bank.js migra cuenta única v21, suma múltiples bancos y formatea EB_ACCOUNTS", () => {
  const legacy = { accountUid: "uid-imagin-1", accountLabel: "imagin ••••1234", aspspName: "imagin", balance: 1200.5, currency: "EUR", updatedAt: 1000 };
  let b = normalizeBank(legacy);
  assert(b.accounts.length === 1 && b.accounts[0].uid === "uid-imagin-1", "migra cuenta única v21");

  b = upsertBankAccount(b, { uid: "uid-tr-2", label: "Trade Republic ••••9876", aspspName: "Trade Republic", country: "DE", balance: 3500.25 });
  assert(b.accounts.length === 2, "mantiene ambas cuentas sin sobrescribir");
  assertNear(totalBankBalance(b), 4700.75, 1e-6, "suma total bancos");
  assert(formatEbAccountsSecret(b) === "imagin:uid-imagin-1,Trade Republic:uid-tr-2", "formato EB_ACCOUNTS correcto");
});

// 19. Cuenta remunerada: intereses diarios, devengado del mes, mes completo y compuesto 12m (IRPF 19 %)
test("computeRemun calcula intereses diarios, devengados del mes y compuesto tras IRPF", () => {
  // 15 de diciembre de 2026 (año no bisiesto: 365 días, diciembre: 31 días)
  const r = computeRemun(1600, 2.0, 19, new Date(2026, 11, 15));
  assert(r.daysInYear === 365 && r.daysInMonth === 31 && r.dayOfMonth === 15, "calendario dic 2026");
  const expDailyGross = (1600 * 0.02) / 365;
  assertNear(r.dailyGross, expDailyGross, 1e-9, "interés diario bruto");
  assertNear(r.dailyNet, expDailyGross * 0.81, 1e-9, "interés diario neto (19% IRPF)");
  assertNear(r.accruedMonthNet, expDailyGross * 0.81 * 15, 1e-9, "devengado 15 días neto");
  assertNear(r.fullMonthNet, expDailyGross * 0.81 * 31, 1e-9, "mes completo neto");
  assert(r.annualCompoundNet > r.annualSimpleNet, "compuesto mensual supera simple anual");
  assert(r.months12.length === 12, "proyección 12 meses");

  // Año bisiesto (2028: 366 días, febrero: 29 días)
  const leap = computeRemun(1000, 3.66, 0, new Date(2028, 1, 10));
  assert(leap.daysInYear === 366 && leap.daysInMonth === 29, "año bisiesto");
  assertNear(leap.dailyGross, 0.1, 1e-9, "base 366 exacta");
});

// 20. Clasificación automática Banco vs Cuenta remunerada
test("bank.js clasifica automáticamente imagin en Banco y Trade Republic en Remunerada", () => {
  assert(inferBankCategory("imagin", "imagin") === "checking", "imagin -> Banco");
  assert(inferBankCategory("Trade Republic", "Trade Republic") === "savings", "Trade Republic -> Remunerada");
  let b = normalizeBank({
    accounts: [
      { uid: "u1", label: "imagin", aspspName: "imagin", balance: 156.26 },
      { uid: "u2", label: "Trade Republic", aspspName: "Trade Republic", balance: 1600 }
    ]
  });
  assert(accountsByCategory(b, "checking").length === 1, "1 cuenta en Banco");
  assert(accountsByCategory(b, "savings").length === 1, "1 cuenta en Remunerada");
  assertNear(bankBalanceByCategory(b, "checking"), 156.26, 1e-6, "saldo Banco");
  assertNear(bankBalanceByCategory(b, "savings"), 1600, 1e-6, "saldo Remunerada");

  b = setBankAccountCategory(b, "u1", "imagin", "savings");
  assert(accountsByCategory(b, "savings").length === 2, "reclasificación manual funciona");
});

// 21. Limpieza automática de cuentas bancarias duplicadas frente a EB_ACCOUNTS
test("reconcileSecretBankAccounts elimina cuentas locales viejas/duplicadas y conserva saldos", () => {
  const dirty = normalizeBank({
    accounts: [
      { uid: "old-tr-uid", label: "CHECKING_ACCOUNT ••••6811", aspspName: "Trade Republic", balance: 1600 },
      { uid: "new-tr-uid", label: "Trade Republic", aspspName: "Trade Republic", balance: 1600, fromSecret: true },
      { uid: "new-im-uid", label: "Imagin", aspspName: "Imagin", balance: 156.26, fromSecret: true }
    ]
  });
  const clean = reconcileSecretBankAccounts(dirty, [
    { label: "Trade Republic", uid: "new-tr-uid" },
    { label: "Imagin", uid: "new-im-uid" }
  ]);
  assert(clean.accounts.length === 2, "elimina el duplicado viejo CHECKING_ACCOUNT");
  assertNear(totalBankBalance(clean), 1756.26, 1e-6, "conserva los saldos exactos sin sumar doble");
});

// 22. IBKR auto-limpia transferencias manuales duplicadas con margen SEPA (±3 días)
test("applyIbkrData evita y limpia transferencias manuales duplicadas por liquidación SEPA (±3 días)", () => {
  const s = normalize({
    transfers: [
      { id: "manual-1", kind: "deposit", platform: "IBKR", date: "2026-11-23", amount: 150, u: 1 },
      { id: "ibkr-ct-999", kind: "deposit", platform: "IBKR", date: "2026-11-24", amount: 150, u: 2 }
    ]
  });
  const parsed = parseIbkrFlexXml(`<FlexQueryResponse><FlexStatements><FlexStatement>
    <CashTransactions>
      <CashTransaction type="Deposits/Withdrawals" dateTime="20261124" amount="150" currency="EUR" fxRateToBase="1" transactionID="999" levelOfDetail="DETAIL" />
      <CashTransaction type="Deposits/Withdrawals" dateTime="20261203" amount="200" currency="EUR" fxRateToBase="1" transactionID="1000" levelOfDetail="DETAIL" />
    </CashTransactions>
  </FlexStatement></FlexStatements></FlexQueryResponse>`);
  // Añadir también una manual del 01/12 (2 días antes del 03/12) para verificar prevención
  s.transfers.push({ id: "manual-2", kind: "deposit", platform: "IBKR", date: "2026-12-01", amount: 200, u: 1 });

  applyIbkrData(s, parsed);
  assert(s.transfers.length === 2, "debe quedar 1 transferencia de 150 y 1 de 200 (0 duplicados)");
  assert(s.transfers.filter((t) => t.amount === 150).length === 1, "duplicado existente de 150 limpiado");
  assert(s.transfers.filter((t) => t.amount === 200).length === 1, "duplicado nuevo de 200 prevenido");
});

// 23. Cuenta remunerada: fecha de inicio a mitad de mes + retirada de efectivo en un día concreto
test("computeRemun contabiliza fecha de inicio y retiradas de saldo día a día", () => {
  const s = blank();
  s.remun = { rate: 2.5, taxPct: 19, startDate: "2026-12-15" };
  recordRemunSnapshot(s, 1600, "2026-12-15");
  recordRemunSnapshot(s, 1100, "2026-12-20"); // retirada de 500 € el día 20

  // Simular día 22 de diciembre con saldo actual 1100 €:
  // días 15..19 (5 días) a 1600 € + días 20..22 (3 días) a 1100 €; días 23..31 (9 días) estimados a 1100 €
  const r = computeRemun(1100, s.remun, s.remunHistory, new Date(2026, 11, 22));
  assert(r.dailyLog.length === 8, "solo 8 días activos del 15 al 22");
  assert(r.totalActiveMonthDays === 17, "17 días activos en diciembre (del 15 al 31)");
  const expDailyTodayGross = (1100 * 0.025) / 365;
  const expAccruedGross = (5 * 1600 + 3 * 1100) * 0.025 / 365;
  const expFullGross = expAccruedGross + 9 * expDailyTodayGross;
  assertNear(r.dailyGross, expDailyTodayGross, 1e-9, "interés diario refleja la retirada (1100 €)");
  assertNear(r.accruedMonthGross, expAccruedGross, 1e-9, "devengado real respeta 1600 € días 15-19 y 1100 € días 20-22");
  assertNear(r.fullMonthGross, expFullGross, 1e-9, "mes completo = devengado real + 9 días restantes a 1100 €");
});

// 24. Flujo de caja bancario: conserva movimientos del mes en curso y al acabar el mes archiva solo el total
test("bank.js guarda movimientos del mes actual y al acabar el mes archiva solo el total", () => {
  let b = normalizeBank({ accounts: [{ uid: "u-im", label: "imagin", aspspName: "imagin", balance: 156.26 }] });
  const dec15 = new Date(2026, 11, 15);
  const recent7 = [1, 2, 3, 4, 5, 6, 7].map((i) => ({ date: `2026-12-0${i}`, amount: -10 * i, currency: "EUR", counterparty: `Comercio ${i}` }));
  b = applyBankCashflowResponse(b, "u-im", {
    current: { month: "2026-12", income: 1200, expenses: 450, net: 750, count: 7 },
    previous: { month: "2026-11", income: 1100, expenses: 600, net: 500, count: 14 },
    recent: recent7,
    fetchedAt: dec15.getTime()
  }, dec15);

  const acc = b.accounts[0];
  assert(acc.cashflow.recent.length === 7, "conserva los movimientos del mes actual para filtrar por ingresos/gastos");
  assert(acc.monthlyTotals["2026-11"].net === 500, "guarda total del mes cerrado anterior");

  // Al cambiar a enero 2027, los movimientos de diciembre se borran y solo queda el total de 2026-12
  rolloverBankCashflow(acc, new Date(2027, 0, 1));
  assert(acc.cashflow === null, "al acabar el mes borra los movimientos individuales");
  assert(acc.monthlyTotals["2026-12"].income === 1200 && acc.monthlyTotals["2026-12"].expenses === 450, "archiva solo el total de diciembre");
  assert(!("recent" in acc.monthlyTotals["2026-12"]), "el archivo mensual nunca guarda movimientos individuales");
});

// 25. Traspasos internos: toggle de 1 toque recalcula gastos reales e internalOut al instante
test("toggleMovementInternal excluye traspasos de 1600 € de gastos y los restaura si se desmarca", () => {
  const s = blank();
  let b = normalizeBank({ accounts: [{ uid: "u-im", label: "imagin", aspspName: "imagin", balance: 156.26 }] });
  const dec15 = new Date(2026, 11, 15);
  b = applyBankCashflowResponse(b, "u-im", {
    current: { month: "2026-12", income: 2000, expenses: 1850, net: 150, internalOut: 0, internalIn: 0, count: 2, internalCount: 0 },
    recent: [
      { id: "tx-tr1600", date: "2026-12-15", amount: -1600, currency: "EUR", counterparty: "Trade Republic", isInternal: false },
      { id: "tx-sup", date: "2026-12-14", amount: -250, currency: "EUR", counterparty: "Mercadona", isInternal: false }
    ],
    fetchedAt: dec15.getTime()
  }, dec15);

  const r1 = toggleMovementInternal(b, s, "u-im", "tx-tr1600");
  assert(r1.ok && r1.isInternal === true, "marcado como traspaso");
  const cf1 = r1.bank.accounts[0].cashflow;
  assertNear(cf1.expenses, 250, 1e-6, "gastos reales bajan a 250 €");
  assertNear(cf1.internalOut, 1600, 1e-6, "traspasos internos suben a 1600 €");
  assertNear(cf1.net, 1750, 1e-6, "balance real del mes sube a +1750 €");
  assert(s.bankRules.forceInternal.includes("tx-tr1600"), "id guardado en forceInternal");

  const r2 = toggleMovementInternal(r1.bank, s, "u-im", "tx-tr1600");
  assert(r2.ok && r2.isInternal === false, "desmarcado vuelve a gasto");
  assertNear(r2.bank.accounts[0].cashflow.expenses, 1850, 1e-6, "gastos restaurados a 1850 €");
  assert(s.bankRules.forceNormal.includes("tx-tr1600") && !s.bankRules.forceInternal.includes("tx-tr1600"), "id movido a forceNormal");
});

// 26. Reembolsos (Bizums de cena compartida): restan de gastos sin inflar ingresos
test("setMovementKind con refund descuenta Bizums recibidos de gastos reales", () => {
  const s = blank();
  let b = normalizeBank({ accounts: [{ uid: "u-im", label: "imagin", aspspName: "imagin", balance: 156.26 }] });
  const dec17 = new Date(2026, 11, 17);
  b = applyBankCashflowResponse(b, "u-im", {
    current: { month: "2026-12", income: 2090, grossExpenses: 120, refunds: 0, expenses: 120, net: 1970, internalOut: 0, internalIn: 0, count: 3, internalCount: 0, refundCount: 0 },
    recent: [
      { id: "tx-biz1", date: "2026-12-17", amount: 90, currency: "EUR", counterparty: "Bizum amigos", kind: "normal" },
      { id: "tx-cena", date: "2026-12-17", amount: -120, currency: "EUR", counterparty: "Restaurante", kind: "normal" }
    ],
    fetchedAt: dec17.getTime()
  }, dec17);

  const r1 = setMovementKind(b, s, "u-im", "tx-biz1", "refund");
  const cf = r1.bank.accounts[0].cashflow;
  assert(r1.ok && r1.kind === "refund", "marcado como reembolso");
  assertNear(cf.income, 2000, 1e-6, "ingresos reales bajan a 2000 € (sin ingresos falsos)");
  assertNear(cf.expenses, 30, 1e-6, "gastos reales bajan de 120 € a 30 €");
  assertNear(cf.refunds, 90, 1e-6, "registra 90 € de reembolsos");
  assertNear(cf.net, 1970, 1e-6, "balance real del mes intacto");
  assert(s.bankRules.forceRefund.includes("tx-biz1"), "id guardado en forceRefund");

  // Volver a pasarlo a ingreso restaura exactamente los importes
  const r2 = setMovementKind(r1.bank, s, "u-im", "tx-biz1", "normal");
  assertNear(r2.bank.accounts[0].cashflow.expenses, 120, 1e-6, "gastos vuelven a 120 €");
  assertNear(r2.bank.accounts[0].cashflow.income, 2090, 1e-6, "ingresos vuelven a 2090 €");
});

// 27. Desglose por cuenta en Banco (Todas vs imagin vs Revolut)
test("viewBanco muestra desglose separado por cuenta corriente (Todas, imagin, Revolut)", () => {
  const s = blank();
  const c = compute(s);
  const now = new Date();
  const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const d1 = `${ym}-15`;
  const d2 = `${ym}-14`;
  let b = normalizeBank({
    accounts: [
      { uid: "u-im", label: "imagin", aspspName: "imagin", balance: 150 },
      { uid: "u-rev", label: "Revolut", aspspName: "Revolut", balance: 300 }
    ]
  });
  b = applyBankCashflowResponse(b, "u-im", {
    current: { month: ym, income: 1000, expenses: 200, net: 800, internalOut: 0, internalIn: 0, count: 2, internalCount: 0 },
    recent: [
      { id: "im-1", date: d1, amount: 1000, currency: "EUR", counterparty: "Nomina imagin", kind: "normal" },
      { id: "im-2", date: d2, amount: -200, currency: "EUR", counterparty: "Compra imagin", kind: "normal" }
    ],
    fetchedAt: now.getTime()
  }, now);
  b = applyBankCashflowResponse(b, "u-rev", {
    current: { month: ym, income: 50, expenses: 35, net: 15, internalOut: 0, internalIn: 0, count: 2, internalCount: 0 },
    recent: [
      { id: "rv-1", date: d1, amount: 50, currency: "EUR", counterparty: "Ingreso Revolut", kind: "normal" },
      { id: "rv-2", date: d2, amount: -35, currency: "EUR", counterparty: "Cafe Revolut", kind: "normal" }
    ],
    fetchedAt: now.getTime()
  }, now);

  const baseCtx = { bank: b, bankBusy: false, bankMsg: "", bankAccUid: "", bankMovDir: "all", bankMovLimit: "all" };
  const htmlAll = viewBanco(s, c, baseCtx);
  assert(htmlAll.includes("Todas (2)"), "muestra subpestaña Todas (2)");
  assert(htmlAll.includes("Nomina imagin") && htmlAll.includes("Cafe Revolut"), "vista Todas incluye movimientos de ambas cuentas");
  assert(htmlAll.includes("Todos (4)"), "vista Todas suma 4 movimientos");

  const htmlIm = viewBanco(s, c, { ...baseCtx, bankAccUid: "u-im" });
  assert(htmlIm.includes("Saldo disponible en imagin"), "hero dedicado de imagin");
  assert(htmlIm.includes("Nomina imagin") && !htmlIm.includes("Cafe Revolut"), "vista imagin aísla sus movimientos");
  assert(htmlIm.includes("Todos (2)"), "vista imagin muestra solo 2 movimientos");

  const htmlRev = viewBanco(s, c, { ...baseCtx, bankAccUid: "u-rev" });
  assert(htmlRev.includes("Saldo disponible en Revolut"), "hero dedicado de Revolut");
  assert(htmlRev.includes("Cafe Revolut") && !htmlRev.includes("Nomina imagin"), "vista Revolut aísla sus movimientos");
  assert(htmlRev.includes("Todos (2)"), "vista Revolut muestra solo 2 movimientos");
});

out(`\nResultado: ${passed} pasados, ${failed} fallidos.`);
if (failed > 0 && typeof process !== "undefined" && process.exit) process.exit(1);
if (failed > 0 && typeof quit === "function") quit(1);
export { passed, failed, logs };
