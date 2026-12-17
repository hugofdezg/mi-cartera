// Integración bancaria PSD2 multi-cuenta (Enable Banking) - Solo lectura de saldo, almacenamiento local

import { DAY_MS, pad2 } from "./format.js";
import { getWorkerKey, getWorkerUrl, workerHeaders } from "./ibkr.js";

const K_BANK = "mi-cartera.bank";
const K_OAUTH = "mi-cartera.bankOauth";

const YM_RE = /^\d{4}-\d{2}$/;

function currentYm(now = new Date()) {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`;
}

function cleanMonthlyTotal(m) {
  if (!m || typeof m !== "object") return null;
  const income = Number(m.income);
  const rawExp = Number(m.expenses);
  const refunds = Number(m.refunds) || 0;
  const grossExpenses = m.grossExpenses !== undefined && isFinite(Number(m.grossExpenses))
    ? Number(m.grossExpenses)
    : (isFinite(rawExp) ? rawExp + Math.max(0, refunds) : NaN);
  const internalOut = Number(m.internalOut) || 0;
  const internalIn = Number(m.internalIn) || 0;
  const count = Number(m.count) || 0;
  const internalCount = Number(m.internalCount) || 0;
  const refundCount = Number(m.refundCount) || 0;
  if (!isFinite(income) || !isFinite(grossExpenses)) return null;
  const cleanGross = +Math.max(0, grossExpenses).toFixed(2);
  const cleanRef = +Math.max(0, refunds).toFixed(2);
  const cleanExp = +Math.max(0, cleanGross - cleanRef).toFixed(2);
  const cleanInc = +Math.max(0, income).toFixed(2);
  return {
    income: cleanInc,
    grossExpenses: cleanGross,
    refunds: cleanRef,
    expenses: cleanExp,
    net: +(cleanInc - cleanExp).toFixed(2),
    internalOut: +Math.max(0, internalOut).toFixed(2),
    internalIn: +Math.max(0, internalIn).toFixed(2),
    count,
    internalCount,
    refundCount
  };
}

function cleanCashflow(cf) {
  if (!cf || typeof cf !== "object" || !YM_RE.test(String(cf.month || ""))) return null;
  const base = cleanMonthlyTotal(cf);
  if (!base) return null;
  const recent = (Array.isArray(cf.recent) ? cf.recent : []).slice(0, 120).map((r) => {
    if (!r || typeof r !== "object") return null;
    const amt = Number(r.amount);
    if (!isFinite(amt)) return null;
    const date = String(r.date || "").slice(0, 10);
    const counterparty = String(r.counterparty || (amt >= 0 ? "Ingreso" : "Gasto")).slice(0, 72);
    const id = String(r.id || `${date}_${amt}_${counterparty.slice(0, 12)}`).replace(/[^a-z0-9_-]/gi, "").slice(0, 32);
    let kind = r.kind === "internal" || r.kind === "refund" || r.kind === "normal"
      ? r.kind
      : (r.isInternal ? "internal" : "normal");
    if (kind === "refund" && amt < 0) kind = "normal";
    return {
      id,
      date,
      amount: +amt.toFixed(2),
      currency: String(r.currency || "EUR").toUpperCase(),
      counterparty,
      kind,
      isInternal: kind === "internal"
    };
  }).filter(Boolean);
  return {
    month: String(cf.month),
    ...base,
    recent,
    updatedAt: Number(cf.updatedAt) || 0
  };
}

export function rolloverBankCashflow(acc, now = new Date()) {
  if (!acc || typeof acc !== "object") return acc;
  if (!acc.monthlyTotals || typeof acc.monthlyTotals !== "object") acc.monthlyTotals = {};
  const ym = currentYm(now);
  if (acc.cashflow && acc.cashflow.month && acc.cashflow.month < ym) {
    // Al acabar el mes, archivar SOLO el total numérico y borrar todos los movimientos individuales
    if (acc.cashflow.count > 0 || acc.cashflow.income > 0 || acc.cashflow.expenses > 0) {
      acc.monthlyTotals[acc.cashflow.month] = cleanMonthlyTotal(acc.cashflow);
    }
    acc.cashflow = null;
  }
  return acc;
}

export function inferBankCategory(label = "", aspspName = "") {
  const txt = `${label} ${aspspName}`;
  return /trade\s*republic|remunerad|ahorro|saving|myinvestor/i.test(txt) ? "savings" : "checking";
}

export function blankBankAccount(overrides = {}) {
  const label = overrides.label || "Cuenta bancaria";
  const aspspName = overrides.aspspName || "";
  return Object.assign({
    uid: "",
    label,
    aspspName,
    country: "ES",
    category: inferBankCategory(label, aspspName),
    balance: null,
    currency: "EUR",
    updatedAt: 0,
    validUntil: "",
    expired: false,
    fromSecret: false,
    pendingSecret: false,
    cashflow: null,
    monthlyTotals: {}
  }, overrides);
}

export function blankBank() {
  return { accounts: [] };
}

export function normalizeBank(raw) {
  if (!raw || typeof raw !== "object") return blankBank();
  // Migración automática desde el formato v20/v21 de una sola cuenta
  if (!Array.isArray(raw.accounts)) {
    if (raw.accountUid || raw.useAccountSecret || (typeof raw.balance === "number" && isFinite(raw.balance))) {
      return {
        accounts: [blankBankAccount({
          uid: raw.accountUid || "",
          label: raw.accountLabel || raw.aspspName || "imagin",
          aspspName: raw.aspspName || "imagin",
          country: raw.country || "ES",
          balance: typeof raw.balance === "number" && isFinite(raw.balance) ? raw.balance : null,
          currency: raw.currency || "EUR",
          updatedAt: Number(raw.updatedAt) || 0,
          validUntil: raw.validUntil || "",
          expired: Boolean(raw.expired),
          fromSecret: Boolean(raw.useAccountSecret)
        })]
      };
    }
    return blankBank();
  }
  const seen = new Set();
  const accounts = [];
  raw.accounts.forEach((a) => {
    if (!a || typeof a !== "object") return;
    const label = String(a.label || a.aspspName || "Cuenta bancaria").trim();
    const aspspName = String(a.aspspName || "").trim();
    const category = a.category === "savings" || a.category === "checking"
      ? a.category
      : inferBankCategory(label, aspspName);
    const monthlyTotals = {};
    if (a.monthlyTotals && typeof a.monthlyTotals === "object") {
      Object.keys(a.monthlyTotals).forEach((k) => {
        if (!YM_RE.test(k)) return;
        const t = cleanMonthlyTotal(a.monthlyTotals[k]);
        if (t) monthlyTotals[k] = t;
      });
    }
    const acc = rolloverBankCashflow(blankBankAccount({
      uid: String(a.uid || "").trim(),
      label,
      aspspName,
      country: String(a.country || "ES").toUpperCase().slice(0, 2) || "ES",
      category,
      balance: typeof a.balance === "number" && isFinite(a.balance) ? a.balance : null,
      currency: String(a.currency || "EUR").toUpperCase(),
      updatedAt: Number(a.updatedAt) || 0,
      validUntil: String(a.validUntil || ""),
      expired: Boolean(a.expired),
      fromSecret: Boolean(a.fromSecret),
      pendingSecret: Boolean(a.pendingSecret),
      cashflow: cleanCashflow(a.cashflow),
      monthlyTotals
    }));
    const key = acc.uid || `secret:${acc.label}`;
    if (seen.has(key)) return;
    seen.add(key);
    accounts.push(acc);
  });
  return { accounts };
}

export function loadBank() {
  try {
    const raw = localStorage.getItem(K_BANK);
    if (!raw) return blankBank();
    return normalizeBank(JSON.parse(raw));
  } catch (e) {
    return blankBank();
  }
}

export function saveBank(b) {
  try {
    localStorage.setItem(K_BANK, JSON.stringify(normalizeBank(b)));
  } catch (e) {}
}

export function clearBank() {
  try {
    localStorage.removeItem(K_BANK);
    localStorage.removeItem(K_OAUTH);
  } catch (e) {}
  return blankBank();
}

export function hasBankAccounts(b) {
  return Boolean(b && Array.isArray(b.accounts) && b.accounts.length > 0);
}

export function isBankReady() {
  return Boolean(getWorkerUrl() && getWorkerKey());
}

export function totalBankBalance(b) {
  if (!hasBankAccounts(b)) return null;
  let sum = 0;
  let hasAny = false;
  b.accounts.forEach((a) => {
    if (typeof a.balance === "number" && isFinite(a.balance)) {
      sum += a.balance;
      hasAny = true;
    }
  });
  return hasAny ? sum : null;
}

export function accountsByCategory(b, category) {
  if (!hasBankAccounts(b)) return [];
  return b.accounts.filter((a) => (a.category || inferBankCategory(a.label, a.aspspName)) === category);
}

export function bankBalanceByCategory(b, category) {
  const list = accountsByCategory(b, category);
  let sum = 0;
  let hasAny = false;
  list.forEach((a) => {
    if (typeof a.balance === "number" && isFinite(a.balance)) {
      sum += a.balance;
      hasAny = true;
    }
  });
  return hasAny ? sum : null;
}

export function setBankAccountCategory(b, uid, label, category) {
  const bank = normalizeBank(b);
  const cat = category === "savings" ? "savings" : "checking";
  bank.accounts.forEach((a) => {
    if ((uid && a.uid === uid) || (!uid && a.label === label)) {
      a.category = cat;
    }
  });
  saveBank(bank);
  return bank;
}

export function bankConsentDaysLeft(acc, now = Date.now()) {
  if (!acc || !acc.validUntil) return null;
  const end = Date.parse(acc.validUntil);
  if (!isFinite(end)) return null;
  return Math.ceil((end - now) / DAY_MS);
}

// Límite PSD2: en segundo plano sin interacción directa refrescar como máximo cada 6 h (~4 veces/día)
export function needsAutoBankRefresh(b, maxAgeMs = 6 * 60 * 60 * 1000) {
  if (!isBankReady() || !hasBankAccounts(b)) return false;
  const now = Date.now();
  return b.accounts.some((a) => !a.expired && (a.uid || a.fromSecret) && (!a.updatedAt || (now - a.updatedAt) > maxAgeMs));
}

export function upsertBankAccount(b, incoming) {
  const bank = normalizeBank(b);
  const acc = blankBankAccount(incoming);
  let idx = bank.accounts.findIndex((x) => acc.uid && x.uid && x.uid === acc.uid);
  // Si había una cuenta migrada de v21 sin UID (solo fromSecret), fusionarla limpiamente
  if (idx < 0 && acc.fromSecret) {
    idx = bank.accounts.findIndex((x) => !x.uid && x.fromSecret);
  }
  if (idx >= 0) {
    // Conservar la categoría elegida manualmente por el usuario si ya existía
    const keepCat = bank.accounts[idx].category;
    bank.accounts[idx] = Object.assign({}, bank.accounts[idx], acc, {
      category: incoming.category || keepCat || acc.category,
      balance: acc.balance !== null ? acc.balance : bank.accounts[idx].balance,
      updatedAt: acc.updatedAt || bank.accounts[idx].updatedAt
    });
  } else {
    bank.accounts.push(acc);
  }
  saveBank(bank);
  return bank;
}

export function removeBankAccount(b, uid, label = "") {
  const bank = normalizeBank(b);
  bank.accounts = bank.accounts.filter((a) => (uid ? a.uid !== uid : a.label !== label));
  saveBank(bank);
  return bank;
}

export function formatEbAccountsSecret(b) {
  if (!hasBankAccounts(b)) return "";
  return b.accounts
    .filter((a) => a.uid)
    .map((a) => `${(a.aspspName || a.label || "Cuenta").replace(/[,:]/g, "").trim()}:${a.uid}`)
    .join(",");
}

export function generateCsrfState() {
  const arr = new Uint8Array(20);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(arr);
  } else {
    for (let i = 0; i < arr.length; i++) arr[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function validateCallbackState(returnedState, stored, now = Date.now()) {
  if (!returnedState || !stored || !stored.state) return false;
  if (returnedState !== stored.state) return false;
  if (!stored.ts || (now - stored.ts) > 15 * 60 * 1000) return false;
  return true;
}

export async function fetchSpanishBanks(query = "imagin", country = "ES") {
  const base = getWorkerUrl();
  if (!base || !getWorkerKey()) {
    return { ok: false, aspsps: [], msg: "Configura primero la URL y la clave personal (WORKER_SECRET) de tu Worker." };
  }
  const cc = String(country || "ES").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 2) || "ES";
  try {
    const q = query ? `&q=${encodeURIComponent(query)}` : "";
    const r = await fetch(`${base}/bank/aspsps?country=${encodeURIComponent(cc)}${q}`, { headers: workerHeaders() });
    const j = await r.json().catch(() => null);
    if (!r.ok) {
      return { ok: false, aspsps: [], msg: (j && j.error) || `Error HTTP ${r.status}` };
    }
    return { ok: true, aspsps: (j && j.aspsps) || [], msg: "" };
  } catch (e) {
    return { ok: false, aspsps: [], msg: "No se pudo consultar la lista de bancos en tu Worker." };
  }
}

export async function startBankAuth(aspspName, country = "ES") {
  const base = getWorkerUrl();
  if (!base || !getWorkerKey()) {
    return { ok: false, msg: "Configura primero la URL y la clave personal (WORKER_SECRET) de tu Worker." };
  }
  if (!aspspName) {
    return { ok: false, msg: "Selecciona primero tu banco." };
  }
  const cc = String(country || "ES").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 2) || "ES";

  const state = generateCsrfState();
  const redirectUrl = `${window.location.origin}${window.location.pathname}`;
  try {
    localStorage.setItem(K_OAUTH, JSON.stringify({ state, aspspName, country: cc, ts: Date.now() }));
  } catch (e) {}

  try {
    const r = await fetch(`${base}/bank/auth`, {
      method: "POST",
      headers: workerHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ aspspName, country: cc, redirectUrl, state })
    });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || !j.url) {
      return { ok: false, msg: (j && j.error) || `No se pudo iniciar la autorización bancaria (HTTP ${r.status}).` };
    }
    window.location.assign(j.url);
    return { ok: true, msg: "Redirigiendo a la autorización oficial del banco…" };
  } catch (e) {
    return { ok: false, msg: "No se pudo conectar con tu Worker para iniciar la autorización." };
  }
}

export function reconcileSecretBankAccounts(bankObj, secretList) {
  const prev = normalizeBank(bankObj);
  if (!Array.isArray(secretList) || !secretList.length) return prev;

  const secretUids = new Set(secretList.map((s) => s && s.uid).filter(Boolean));
  const nextAccounts = [];

  secretList.forEach((sa) => {
    if (!sa || !sa.uid) return;
    const label = sa.label || "Cuenta bancaria";
    // Conservar saldo, validez y categoría locales si ya existía esa cuenta (por UID o por mismo nombre/banco)
    const old = prev.accounts.find((x) => x.uid === sa.uid)
      || prev.accounts.find((x) => !secretUids.has(x.uid) && (
        (x.aspspName && x.aspspName.toLowerCase() === label.toLowerCase()) ||
        (x.label && x.label.toLowerCase() === label.toLowerCase()) ||
        (!x.uid && x.fromSecret)
      ));
    nextAccounts.push(blankBankAccount({
      uid: sa.uid,
      label,
      aspspName: label,
      country: (old && old.country) || "ES",
      category: (old && old.category) || inferBankCategory(label, label),
      balance: old && typeof old.balance === "number" && isFinite(old.balance) ? old.balance : null,
      currency: (old && old.currency) || "EUR",
      updatedAt: (old && old.updatedAt) || 0,
      validUntil: old && old.uid === sa.uid ? (old.validUntil || "") : "",
      expired: old && old.uid === sa.uid ? Boolean(old.expired) : false,
      fromSecret: true,
      pendingSecret: false,
      cashflow: old ? old.cashflow : null,
      monthlyTotals: old && old.monthlyTotals ? old.monthlyTotals : {}
    }));
  });

  // Mantener solo cuentas recién vinculadas manualmente que aún no se copiaron a EB_ACCOUNTS
  // y que no compartan banco/saldo exacto con una cuenta ya incluida en EB_ACCOUNTS
  const secretLabels = new Set(nextAccounts.map((a) => a.label.toLowerCase()));
  prev.accounts.forEach((old) => {
    if (!old.pendingSecret || !old.uid || secretUids.has(old.uid)) return;
    const sameName = old.aspspName && secretLabels.has(old.aspspName.toLowerCase());
    if (!sameName) nextAccounts.push(old);
  });

  const next = { accounts: nextAccounts };
  saveBank(next);
  return next;
}

export async function syncSecretBankAccounts(bankObj = null) {
  let bank = normalizeBank(bankObj || loadBank());
  const base = getWorkerUrl();
  if (!base || !getWorkerKey()) return { ok: false, bank, count: 0 };
  try {
    const r = await fetch(`${base}/bank/accounts`, { headers: workerHeaders() });
    if (!r.ok) return { ok: false, bank, count: 0 };
    const j = await r.json().catch(() => null);
    const list = (j && Array.isArray(j.accounts)) ? j.accounts : [];
    if (list.length) {
      bank = reconcileSecretBankAccounts(bank, list);
    }
    return { ok: true, bank, count: list.length };
  } catch (e) {
    return { ok: false, bank, count: 0 };
  }
}

export async function handleBankCallbackIfPresent() {
  if (typeof window === "undefined" || !window.location || !window.location.search) return null;
  const params = new URLSearchParams(window.location.search);
  const code = params.get("code");
  const returnedState = params.get("state");
  const errParam = params.get("error");
  if (!code && !errParam) return null;

  try {
    window.history.replaceState({}, "", window.location.pathname);
  } catch (e) {}

  let stored = null;
  try {
    const raw = localStorage.getItem(K_OAUTH);
    if (raw) stored = JSON.parse(raw);
    localStorage.removeItem(K_OAUTH);
  } catch (e) {}

  if (errParam) {
    return { ok: false, msg: `Autorización bancaria cancelada o rechazada (${errParam}).` };
  }
  if (!validateCallbackState(returnedState, stored)) {
    return { ok: false, msg: "Autorización rechazada por seguridad (estado CSRF inválido o caducado). Inténtalo de nuevo." };
  }

  const base = getWorkerUrl();
  if (!base || !getWorkerKey()) {
    return { ok: false, msg: "Falta configurar el Worker en este navegador." };
  }

  try {
    const r = await fetch(`${base}/bank/session`, {
      method: "POST",
      headers: workerHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ code })
    });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j) {
      return { ok: false, msg: (j && j.error) || `Error al completar la sesión bancaria (HTTP ${r.status}).` };
    }
    const accounts = Array.isArray(j.accounts) ? j.accounts : [];
    if (!accounts.length) {
      return { ok: false, msg: "El banco no devolvió ninguna cuenta autorizada." };
    }

    const aspspName = (stored && stored.aspspName) || "Banco";
    const country = (stored && stored.country) || "ES";
    const validUntil = j.validUntil || "";

    if (accounts.length === 1) {
      let bank = upsertBankAccount(loadBank(), {
        uid: accounts[0].uid,
        label: accounts[0].label || aspspName,
        aspspName,
        country,
        currency: accounts[0].currency || "EUR",
        validUntil,
        expired: false,
        pendingSecret: true
      });
      const balRes = await fetchBankBalance(bank, accounts[0].uid);
      bank = balRes.bank;
      return {
        ok: true,
        accounts,
        bank,
        msg: balRes.ok ? `Cuenta añadida (${accounts[0].label || aspspName}) y saldo actualizado.` : `Cuenta añadida (${accounts[0].label || aspspName}). ${balRes.msg}`
      };
    }

    return {
      ok: true,
      needsSelection: true,
      pendingMeta: { aspspName, country, validUntil },
      accounts,
      bank: loadBank(),
      msg: `Se encontraron ${accounts.length} cuentas en ${aspspName}. Elige la que quieres añadir en Más → Cuentas bancarias.`
    };
  } catch (e) {
    return { ok: false, msg: "Error de red al finalizar la conexión con el banco." };
  }
}

async function requestBalanceRaw(base, acc) {
  const extra = {};
  if (acc.uid) extra["X-Bank-Account"] = acc.uid;
  try {
    const r = await fetch(`${base}/bank/balance`, {
      method: "GET",
      headers: workerHeaders(extra)
    });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j) {
      return { ok: false, expired: Boolean(j && j.expired), msg: (j && j.error) || `Error HTTP ${r.status}` };
    }
    return { ok: true, data: j };
  } catch (e) {
    return { ok: false, msg: `No se pudo consultar el saldo de ${acc.label}.` };
  }
}

export async function fetchBankBalance(bankObj = null, targetUid = "") {
  const bank = normalizeBank(bankObj || loadBank());
  const base = getWorkerUrl();
  if (!base || !getWorkerKey()) {
    return { ok: false, bank, msg: "Configura la URL y la clave personal del Worker." };
  }
  const acc = targetUid
    ? bank.accounts.find((a) => a.uid === targetUid)
    : bank.accounts[0];
  if (!acc || (!acc.uid && !acc.fromSecret)) {
    return { ok: false, bank, msg: "No hay ninguna cuenta bancaria vinculada todavía." };
  }

  const res = await requestBalanceRaw(base, acc);
  if (!res.ok) {
    if (res.expired) {
      acc.expired = true;
      saveBank(bank);
    }
    return { ok: false, bank, expired: Boolean(res.expired), msg: res.msg };
  }
  const j = res.data;
  if (j.uid && !acc.uid) acc.uid = j.uid;
  acc.balance = Number(j.balance);
  acc.currency = j.currency || "EUR";
  acc.updatedAt = j.fetchedAt || Date.now();
  acc.expired = false;
  saveBank(bank);
  return { ok: true, bank, msg: `Saldo de ${acc.label} actualizado.` };
}

export async function fetchAllBankBalances(bankObj = null) {
  const bank = normalizeBank(bankObj || loadBank());
  if (!bank.accounts.length) {
    return { ok: false, bank, msg: "No hay cuentas bancarias conectadas." };
  }
  const base = getWorkerUrl();
  if (!base || !getWorkerKey()) {
    return { ok: false, bank, msg: "Configura la URL y la clave personal del Worker." };
  }

  const settled = await Promise.all(
    bank.accounts.map((a) => (a.uid || a.fromSecret)
      ? requestBalanceRaw(base, a).then((res) => ({ acc: a, res }))
      : Promise.resolve({ acc: a, res: { ok: false, msg: "Cuenta sin identificador." } })
    )
  );

  const okLabels = [];
  const errs = [];
  let anyExpired = false;

  settled.forEach(({ acc, res }) => {
    if (res.ok && res.data) {
      const j = res.data;
      if (j.uid && !acc.uid) acc.uid = j.uid;
      acc.balance = Number(j.balance);
      acc.currency = j.currency || "EUR";
      acc.updatedAt = j.fetchedAt || Date.now();
      acc.expired = false;
      okLabels.push(acc.label);
    } else {
      if (res.expired) {
        acc.expired = true;
        anyExpired = true;
      }
      errs.push(`${acc.label}: ${res.msg}`);
    }
  });

  saveBank(bank);
  const msg = errs.length
    ? (okLabels.length ? `Actualizado: ${okLabels.join(", ")}. Error en ${errs.join(" · ")}` : errs.join(" · "))
    : (okLabels.length > 1 ? `Saldos actualizados (${okLabels.join(", ")}).` : "Saldo bancario actualizado.");
  return { ok: okLabels.length > 0 && !errs.length, anyOk: okLabels.length > 0, expired: anyExpired, bank, msg };
}

export function applyBankCashflowResponse(bankObj, uid, payload, now = new Date()) {
  const bank = normalizeBank(bankObj);
  const acc = uid ? bank.accounts.find((a) => a.uid === uid) : bank.accounts[0];
  if (!acc || !payload || typeof payload !== "object") return bank;

  rolloverBankCashflow(acc, now);
  if (payload.current && YM_RE.test(String(payload.current.month || ""))) {
    acc.cashflow = cleanCashflow({
      ...payload.current,
      recent: Array.isArray(payload.recent) ? payload.recent.slice(0, 120) : [],
      updatedAt: payload.fetchedAt || Date.now()
    });
  }
  if (payload.previous && YM_RE.test(String(payload.previous.month || ""))) {
    const prevTot = cleanMonthlyTotal(payload.previous);
    if (prevTot) acc.monthlyTotals[payload.previous.month] = prevTot;
  }
  rolloverBankCashflow(acc, now);
  saveBank(bank);
  return bank;
}

export function needsAutoCashflowRefresh(b, maxAgeMs = 6 * 60 * 60 * 1000) {
  if (!isBankReady()) return false;
  const checking = accountsByCategory(b, "checking");
  if (!checking.length) return false;
  const now = Date.now();
  const ym = currentYm();
  return checking.some((a) => !a.expired && a.uid && (!a.cashflow || a.cashflow.month !== ym || !a.cashflow.updatedAt || (now - a.cashflow.updatedAt) > maxAgeMs));
}

export function setMovementKind(bankObj, state, uid, txId, nextKind) {
  const bank = normalizeBank(bankObj);
  const acc = uid ? bank.accounts.find((a) => a.uid === uid) : accountsByCategory(bank, "checking")[0];
  if (!acc || !acc.cashflow || !Array.isArray(acc.cashflow.recent)) return { ok: false, bank };

  const mv = acc.cashflow.recent.find((m) => m.id === txId);
  if (!mv) return { ok: false, bank };

  const isCredit = mv.amount >= 0;
  const validNext = nextKind === "internal" ? "internal" : (nextKind === "refund" && isCredit ? "refund" : "normal");
  const prevKind = mv.kind || (mv.isInternal ? "internal" : "normal");
  if (validNext === prevKind) return { ok: true, bank, kind: validNext, counterparty: mv.counterparty };

  const absAmt = Math.abs(mv.amount);
  const cf = acc.cashflow;

  // 1. Revertir efecto del tipo anterior
  if (prevKind === "internal") {
    if (isCredit) cf.internalIn = +Math.max(0, cf.internalIn - absAmt).toFixed(2);
    else cf.internalOut = +Math.max(0, cf.internalOut - absAmt).toFixed(2);
    cf.internalCount = Math.max(0, (cf.internalCount || 0) - 1);
  } else if (prevKind === "refund") {
    cf.refunds = +Math.max(0, (cf.refunds || 0) - absAmt).toFixed(2);
    cf.refundCount = Math.max(0, (cf.refundCount || 0) - 1);
  } else {
    if (isCredit) cf.income = +Math.max(0, cf.income - absAmt).toFixed(2);
    else cf.grossExpenses = +Math.max(0, cf.grossExpenses - absAmt).toFixed(2);
    cf.count = Math.max(0, (cf.count || 0) - 1);
  }

  // 2. Aplicar efecto del nuevo tipo
  if (validNext === "internal") {
    if (isCredit) cf.internalIn = +(cf.internalIn + absAmt).toFixed(2);
    else cf.internalOut = +(cf.internalOut + absAmt).toFixed(2);
    cf.internalCount = (cf.internalCount || 0) + 1;
  } else if (validNext === "refund") {
    cf.refunds = +((cf.refunds || 0) + absAmt).toFixed(2);
    cf.refundCount = (cf.refundCount || 0) + 1;
  } else {
    if (isCredit) cf.income = +(cf.income + absAmt).toFixed(2);
    else cf.grossExpenses = +(cf.grossExpenses + absAmt).toFixed(2);
    cf.count = (cf.count || 0) + 1;
  }

  cf.expenses = +Math.max(0, cf.grossExpenses - (cf.refunds || 0)).toFixed(2);
  cf.net = +(cf.income - cf.expenses).toFixed(2);
  mv.kind = validNext;
  mv.isInternal = validNext === "internal";

  if (state && state.bankRules) {
    const fi = new Set(state.bankRules.forceInternal || []);
    const fr = new Set(state.bankRules.forceRefund || []);
    const fn = new Set(state.bankRules.forceNormal || []);
    fi.delete(txId); fr.delete(txId); fn.delete(txId);
    if (validNext === "internal") fi.add(txId);
    else if (validNext === "refund") fr.add(txId);
    else fn.add(txId);
    state.bankRules.forceInternal = Array.from(fi).slice(-60);
    state.bankRules.forceRefund = Array.from(fr).slice(-60);
    state.bankRules.forceNormal = Array.from(fn).slice(-60);
    state.bankRulesU = Date.now();
  }

  saveBank(bank);
  return { ok: true, bank, kind: validNext, isInternal: validNext === "internal", counterparty: mv.counterparty };
}

export function toggleMovementInternal(bankObj, state, uid, txId) {
  const bank = normalizeBank(bankObj);
  const acc = uid ? bank.accounts.find((a) => a.uid === uid) : accountsByCategory(bank, "checking")[0];
  const mv = acc && acc.cashflow && Array.isArray(acc.cashflow.recent) ? acc.cashflow.recent.find((m) => m.id === txId) : null;
  const next = mv && (mv.kind === "internal" || mv.isInternal) ? "normal" : "internal";
  return setMovementKind(bank, state, uid, txId, next);
}

function buildRuleHeaders(bankRules) {
  const h = {};
  if (!bankRules || typeof bankRules !== "object") return h;
  if (Array.isArray(bankRules.keywords) && bankRules.keywords.length) {
    h["X-Transfer-Rules"] = encodeURIComponent(bankRules.keywords.join(","));
  }
  if (Array.isArray(bankRules.refundKeywords) && bankRules.refundKeywords.length) {
    h["X-Refund-Rules"] = encodeURIComponent(bankRules.refundKeywords.join(","));
  }
  if (Array.isArray(bankRules.forceInternal) && bankRules.forceInternal.length) {
    h["X-Transfer-Ids"] = bankRules.forceInternal.join(",");
  }
  if (Array.isArray(bankRules.forceRefund) && bankRules.forceRefund.length) {
    h["X-Refund-Ids"] = bankRules.forceRefund.join(",");
  }
  if (Array.isArray(bankRules.forceNormal) && bankRules.forceNormal.length) {
    h["X-Keep-Ids"] = bankRules.forceNormal.join(",");
  }
  return h;
}

async function requestCashflowRaw(base, acc, bankRules) {
  try {
    const r = await fetch(`${base}/bank/cashflow`, {
      method: "GET",
      headers: workerHeaders({ "X-Bank-Account": acc.uid, ...buildRuleHeaders(bankRules) })
    });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j) {
      return { ok: false, expired: Boolean(j && j.expired), msg: (j && j.error) || `Error HTTP ${r.status}` };
    }
    return { ok: true, data: j };
  } catch (e) {
    return { ok: false, msg: `No se pudieron leer los movimientos de ${acc.label}.` };
  }
}

export async function fetchBankCashflow(bankObj = null, targetUid = "", bankRules = null) {
  let bank = normalizeBank(bankObj || loadBank());
  const base = getWorkerUrl();
  if (!base || !getWorkerKey()) {
    return { ok: false, bank, msg: "Configura la URL y la clave personal del Worker." };
  }
  const acc = targetUid
    ? bank.accounts.find((a) => a.uid === targetUid)
    : accountsByCategory(bank, "checking")[0];
  if (!acc || !acc.uid) {
    return { ok: false, bank, msg: "No hay ninguna cuenta corriente vinculada." };
  }

  const res = await requestCashflowRaw(base, acc, bankRules);
  if (!res.ok) {
    if (res.expired) {
      acc.expired = true;
      saveBank(bank);
    }
    return { ok: false, bank, expired: Boolean(res.expired), msg: res.msg };
  }
  bank = applyBankCashflowResponse(bank, acc.uid, res.data);
  return { ok: true, bank, msg: `Ingresos y gastos de ${acc.label} actualizados.` };
}

export async function fetchCheckingCashflows(bankObj = null, bankRules = null) {
  let bank = normalizeBank(bankObj || loadBank());
  const base = getWorkerUrl();
  const checking = accountsByCategory(bank, "checking").filter((a) => a.uid && !a.expired);
  if (!checking.length) return { ok: false, anyOk: false, bank, msg: "" };
  if (!base || !getWorkerKey()) {
    return { ok: false, anyOk: false, bank, msg: "Configura la URL y la clave personal del Worker." };
  }

  const settled = await Promise.all(
    checking.map((a) => requestCashflowRaw(base, a, bankRules).then((res) => ({ acc: a, res })))
  );

  let anyOk = false;
  const errs = [];
  settled.forEach(({ acc, res }) => {
    if (res.ok && res.data) {
      bank = applyBankCashflowResponse(bank, acc.uid, res.data);
      anyOk = true;
    } else {
      if (res.expired) {
        const ref = bank.accounts.find((x) => x.uid === acc.uid);
        if (ref) ref.expired = true;
      }
      errs.push(`${acc.label}: ${res.msg}`);
    }
  });
  saveBank(bank);
  return { ok: anyOk && !errs.length, anyOk, bank, msg: errs.join(" · ") };
}

export async function fetchAllBanksAndCashflows(bankObj = null, bankRules = null, includeCashflow = true) {
  let bank = normalizeBank(bankObj || loadBank());
  if (!bank.accounts.length) {
    return { ok: false, anyOk: false, expired: false, bank, msg: "No hay cuentas bancarias conectadas.", cfErr: "" };
  }
  const base = getWorkerUrl();
  if (!base || !getWorkerKey()) {
    return { ok: false, anyOk: false, expired: false, bank, msg: "Configura la URL y la clave personal del Worker.", cfErr: "" };
  }

  const checking = includeCashflow
    ? accountsByCategory(bank, "checking").filter((a) => a.uid && !a.expired)
    : [];

  const [balSettled, cfSettled] = await Promise.all([
    Promise.all(
      bank.accounts.map((a) => (a.uid || a.fromSecret)
        ? requestBalanceRaw(base, a).then((res) => ({ acc: a, res }))
        : Promise.resolve({ acc: a, res: { ok: false, msg: "Cuenta sin identificador." } })
      )
    ),
    Promise.all(
      checking.map((a) => requestCashflowRaw(base, a, bankRules).then((res) => ({ acc: a, res })))
    )
  ]);

  const okLabels = [];
  const errs = [];
  let anyExpired = false;

  balSettled.forEach(({ acc, res }) => {
    if (res.ok && res.data) {
      const j = res.data;
      if (j.uid && !acc.uid) acc.uid = j.uid;
      acc.balance = Number(j.balance);
      acc.currency = j.currency || "EUR";
      acc.updatedAt = j.fetchedAt || Date.now();
      acc.expired = false;
      okLabels.push(acc.label);
    } else {
      if (res.expired) {
        acc.expired = true;
        anyExpired = true;
      }
      errs.push(`${acc.label}: ${res.msg}`);
    }
  });

  const cfErrs = [];
  cfSettled.forEach(({ acc, res }) => {
    if (res.ok && res.data) {
      bank = applyBankCashflowResponse(bank, acc.uid, res.data);
    } else {
      if (res.expired) {
        const ref = bank.accounts.find((x) => x.uid === acc.uid);
        if (ref) ref.expired = true;
        anyExpired = true;
      }
      cfErrs.push(`${acc.label}: ${res.msg}`);
    }
  });

  saveBank(bank);
  const msg = errs.length
    ? (okLabels.length ? `Actualizado: ${okLabels.join(", ")}. Error en ${errs.join(" · ")}` : errs.join(" · "))
    : (okLabels.length > 1 ? `Saldos actualizados (${okLabels.join(", ")}).` : "Saldo bancario actualizado.");
  return {
    ok: okLabels.length > 0 && !errs.length,
    anyOk: okLabels.length > 0,
    expired: anyExpired,
    bank,
    msg,
    cfErr: cfErrs.join(" · ")
  };
}
