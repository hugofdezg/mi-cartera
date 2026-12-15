// Integración bancaria PSD2 (Enable Banking) - Solo lectura de saldo, almacenamiento estrictamente local

import { DAY_MS } from "./format.js";
import { getWorkerKey, getWorkerUrl, workerHeaders } from "./ibkr.js";

const K_BANK = "mi-cartera.bank";
const K_OAUTH = "mi-cartera.bankOauth";

export function blankBank() {
  return {
    aspspName: "",
    accountUid: "",
    accountLabel: "Cuenta bancaria",
    balance: null,
    currency: "EUR",
    updatedAt: 0,
    validUntil: "",
    expired: false,
    useAccountSecret: false
  };
}

export function loadBank() {
  try {
    const raw = localStorage.getItem(K_BANK);
    if (!raw) return blankBank();
    const d = JSON.parse(raw);
    return Object.assign(blankBank(), d && typeof d === "object" ? d : {});
  } catch (e) {
    return blankBank();
  }
}

export function saveBank(b) {
  try {
    localStorage.setItem(K_BANK, JSON.stringify(b));
  } catch (e) {}
}

export function clearBank() {
  try {
    localStorage.removeItem(K_BANK);
    localStorage.removeItem(K_OAUTH);
  } catch (e) {}
  return blankBank();
}

export function isBankConnected(b) {
  return Boolean(getWorkerUrl() && getWorkerKey() && b && (b.accountUid || b.useAccountSecret));
}

export function bankConsentDaysLeft(b, now = Date.now()) {
  if (!b || !b.validUntil) return null;
  const end = Date.parse(b.validUntil);
  if (!isFinite(end)) return null;
  return Math.ceil((end - now) / DAY_MS);
}

// Límite PSD2: en segundo plano sin interacción directa refrescar como máximo cada 6 h (~4 veces/día)
export function needsAutoBankRefresh(b, maxAgeMs = 6 * 60 * 60 * 1000) {
  if (!isBankConnected(b) || b.expired) return false;
  return !b.updatedAt || (Date.now() - b.updatedAt) > maxAgeMs;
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
  // El flujo de autorización caduca a los 15 minutos
  if (!stored.ts || (now - stored.ts) > 15 * 60 * 1000) return false;
  return true;
}

export async function fetchSpanishBanks(query = "caixa") {
  const base = getWorkerUrl();
  if (!base || !getWorkerKey()) {
    return { ok: false, aspsps: [], msg: "Configura primero la URL y la clave personal (WORKER_SECRET) de tu Worker." };
  }
  try {
    const q = query ? `&q=${encodeURIComponent(query)}` : "";
    const r = await fetch(`${base}/bank/aspsps?country=ES${q}`, { headers: workerHeaders() });
    const j = await r.json().catch(() => null);
    if (!r.ok) {
      return { ok: false, aspsps: [], msg: (j && j.error) || `Error HTTP ${r.status}` };
    }
    return { ok: true, aspsps: (j && j.aspsps) || [], msg: "" };
  } catch (e) {
    return { ok: false, aspsps: [], msg: "No se pudo consultar la lista de bancos en tu Worker." };
  }
}

export async function startBankAuth(aspspName) {
  const base = getWorkerUrl();
  if (!base || !getWorkerKey()) {
    return { ok: false, msg: "Configura primero la URL y la clave personal (WORKER_SECRET) de tu Worker." };
  }
  if (!aspspName) {
    return { ok: false, msg: "Selecciona primero tu banco (imagin / CaixaBank)." };
  }

  const state = generateCsrfState();
  const redirectUrl = `${window.location.origin}${window.location.pathname}`;
  try {
    // Usar localStorage (mismo origen, TTL 15 min y borrado de un solo uso) para sobrevivir al salto de app en iOS
    localStorage.setItem(K_OAUTH, JSON.stringify({ state, aspspName, ts: Date.now() }));
  } catch (e) {}

  try {
    const r = await fetch(`${base}/bank/auth`, {
      method: "POST",
      headers: workerHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ aspspName, country: "ES", redirectUrl, state })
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

export async function handleBankCallbackIfPresent() {
  if (typeof window === "undefined" || !window.location || !window.location.search) return null;
  const params = new URLSearchParams(window.location.search);
  const code = params.get("code");
  const returnedState = params.get("state");
  const errParam = params.get("error");
  if (!code && !errParam) return null;

  // Limpiar de inmediato los parámetros sensibles de la barra de direcciones e historial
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

    const bank = loadBank();
    bank.aspspName = (stored && stored.aspspName) || bank.aspspName || "imagin";
    bank.validUntil = j.validUntil || "";
    bank.expired = false;

    if (accounts.length === 1) {
      bank.accountUid = accounts[0].uid;
      bank.accountLabel = accounts[0].label || bank.aspspName;
      bank.currency = accounts[0].currency || "EUR";
      saveBank(bank);
      const balRes = await fetchBankBalance(bank);
      return {
        ok: true,
        accounts,
        bank,
        msg: balRes.ok ? `Cuenta conectada (${bank.accountLabel}) y saldo actualizado.` : `Cuenta conectada (${bank.accountLabel}). ${balRes.msg}`
      };
    }

    // Si hay varias cuentas, dejar que el usuario elija cuál mostrar
    saveBank(bank);
    return {
      ok: true,
      needsSelection: true,
      accounts,
      bank,
      msg: `Se encontraron ${accounts.length} cuentas. Elige la que quieres mostrar en Más → Cuenta bancaria.`
    };
  } catch (e) {
    return { ok: false, msg: "Error de red al finalizar la conexión con el banco." };
  }
}

export async function fetchBankBalance(bankObj = null) {
  const bank = bankObj || loadBank();
  const base = getWorkerUrl();
  if (!base || !getWorkerKey()) {
    return { ok: false, bank, msg: "Configura la URL y la clave personal del Worker." };
  }
  if (!bank.accountUid && !bank.useAccountSecret) {
    return { ok: false, bank, msg: "No hay ninguna cuenta bancaria vinculada todavía." };
  }

  const extra = {};
  if (!bank.useAccountSecret && bank.accountUid) {
    extra["X-Bank-Account"] = bank.accountUid;
  }

  try {
    const r = await fetch(`${base}/bank/balance`, {
      method: "GET",
      headers: workerHeaders(extra)
    });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j) {
      if (j && j.expired) {
        bank.expired = true;
        saveBank(bank);
      }
      return { ok: false, bank, expired: Boolean(j && j.expired), msg: (j && j.error) || `Error HTTP ${r.status}` };
    }

    bank.balance = Number(j.balance);
    bank.currency = j.currency || "EUR";
    bank.updatedAt = j.fetchedAt || Date.now();
    bank.expired = false;
    saveBank(bank);
    return { ok: true, bank, msg: "Saldo bancario actualizado." };
  } catch (e) {
    return { ok: false, bank, msg: "No se pudo conectar con tu Worker para consultar el saldo." };
  }
}
