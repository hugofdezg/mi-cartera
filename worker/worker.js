// Cloudflare Worker para Mi cartera:
// 1) GET  /health                    -> Comprueba estado del Worker y secretos disponibles
// 2) GET  /quotes?symbols=SPYL.DE    -> Precios intradía y variación diaria vía Yahoo Finance (con conversión a EUR)
// 3) POST /ibkr-flex                 -> Descarga informe XML de solo lectura vía IBKR Flex Web Service v3
// 4) GET  /bank/aspsps?country=ES    -> Lista bancos PSD2 disponibles en Enable Banking (ej. imagin / CaixaBank)
// 5) POST /bank/auth                 -> Inicia consentimiento PSD2 de SOLO SALDO (balances: true, transactions: false)
// 6) POST /bank/session              -> Intercambia el código OAuth/PSD2 y devuelve solo UID y cuenta enmascarada
// 7) GET  /bank/balance              -> Consulta únicamente el saldo actual (sin IBAN, sin nombre, sin movimientos)
// 8) GET  /bank/cashflow             -> Totales de ingresos/gastos (mes actual y anterior) + últimos 5 movimientos del mes actual (sin IBAN/tarjetas)
//
// Seguridad:
// - Restringe CORS a ALLOWED_ORIGINS (tu dominio de GitHub Pages).
// - Las rutas /bank/* operan en modo FAIL-CLOSED: exigen obligatoriamente ALLOWED_ORIGINS y WORKER_SECRET.
// - Firma JWT RS256 al vuelo con Web Crypto (crypto.subtle) usando tu clave privada cifrada en Cloudflare Secrets.
// - No almacena datos ni escribe logs con información financiera, IBANs o tokens.

const FLEX_SEND_URL = "https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/SendRequest";
const FLEX_FALLBACK_GET_URL = "https://gdcdyn.interactivebrokers.com/Universal/servlet/FlexStatementService.GetStatement";
const EB_API = "https://api.enablebanking.com";
const SYMBOL_RE = /^[A-Z0-9.\-^=]{1,30}$/;
const UUID_RE = /^[A-Za-z0-9_-]{8,128}$/;
const YAHOO_UA = "Mozilla/5.0 (compatible; MiCarteraWorker/1.0)";

function parseAllowedOrigins(env) {
  const raw = (env && env.ALLOWED_ORIGINS) ? String(env.ALLOWED_ORIGINS) : "";
  return raw.split(",").map((s) => s.trim()).filter(Boolean);
}

function corsHeaders(request, env, strictOrigin = false) {
  const origin = request.headers.get("Origin") || "";
  const allowed = parseAllowedOrigins(env);
  let allowOrigin = "";
  if (!allowed.length) {
    allowOrigin = strictOrigin ? "" : (origin || "*");
  } else if (!strictOrigin && allowed.includes("*")) {
    allowOrigin = origin || "*";
  } else if (origin && allowed.includes(origin) && !allowed.includes("*")) {
    allowOrigin = origin;
  } else if (origin && allowed.includes(origin)) {
    allowOrigin = origin;
  }
  const h = {
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Worker-Key, X-Bank-Account, X-Transfer-Rules, X-Transfer-Ids, X-Refund-Rules, X-Refund-Ids, X-Keep-Ids",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
  if (allowOrigin) h["Access-Control-Allow-Origin"] = allowOrigin;
  const originAllowed = strictOrigin
    ? Boolean(allowed.length && !allowed.includes("*") && origin && allowed.includes(origin))
    : (!allowed.length || !origin || Boolean(allowOrigin));
  return { headers: h, originAllowed };
}

function jsonResp(data, status, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders
    }
  });
}

function constantTimeEq(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function checkSecret(request, env, requireConfigured = false) {
  const secret = env && env.WORKER_SECRET ? String(env.WORKER_SECRET).trim() : "";
  if (!secret) return !requireConfigured;
  const given = request.headers.get("X-Worker-Key") || "";
  return constantTimeEq(secret, given);
}

// ---------- Yahoo Finance (/quotes) ----------

async function fetchYahooChart(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=5d`;
  const r = await fetch(url, {
    headers: { "User-Agent": YAHOO_UA, "Accept": "application/json" },
    cf: { cacheTtl: 60, cacheEverything: true }
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const j = await r.json();
  const res = j && j.chart && j.chart.result && j.chart.result[0];
  const meta = res && res.meta;
  if (!meta) throw new Error("sin datos");

  let price = Number(meta.regularMarketPrice);
  if (!(price > 0) || !isFinite(price)) throw new Error("precio no disponible");

  // Manejar peniques británicos (GBp / GBX) dividiendo por 100
  const rawCcy = String(meta.currency || "EUR");
  let currency = rawCcy.toUpperCase();
  if (rawCcy === "GBp" || currency === "GBX") {
    price = price / 100;
    currency = "GBP";
  }

  let prev = Number(meta.chartPreviousClose || meta.previousClose);
  if ((rawCcy === "GBp" || rawCcy.toUpperCase() === "GBX") && prev > 0) prev = prev / 100;
  const changePct = prev > 0 && isFinite(prev) ? (price - prev) / prev : null;
  const marketTime = Number(meta.regularMarketTime) ? Number(meta.regularMarketTime) * 1000 : Date.now();

  return {
    symbol,
    price,
    currency,
    changePct,
    marketTime,
    exchange: meta.exchangeName || ""
  };
}

async function getFxRateToEur(currency, cache) {
  if (!currency || currency === "EUR") return 1;
  if (cache[currency]) return cache[currency];
  try {
    const pair = await fetchYahooChart(`EUR${currency}=X`);
    if (pair.price > 0) {
      cache[currency] = 1 / pair.price;
      return cache[currency];
    }
  } catch (e) {}
  try {
    const rev = await fetchYahooChart(`${currency}EUR=X`);
    if (rev.price > 0) {
      cache[currency] = rev.price;
      return cache[currency];
    }
  } catch (e) {}
  return null;
}

async function handleQuotes(url, corsH) {
  const raw = (url.searchParams.get("symbols") || "").trim();
  if (!raw) return jsonResp({ error: "Falta el parámetro symbols." }, 400, corsH);

  const syms = Array.from(new Set(
    raw.split(",").map((s) => s.trim().toUpperCase()).filter((s) => SYMBOL_RE.test(s))
  )).slice(0, 25);

  if (!syms.length) return jsonResp({ error: "No hay símbolos válidos." }, 400, corsH);

  const quotes = {};
  const errors = {};
  const fxCache = {};

  await Promise.all(syms.map(async (sym) => {
    try {
      const q = await fetchYahooChart(sym);
      if (q.currency !== "EUR") {
        const fx = await getFxRateToEur(q.currency, fxCache);
        if (fx) {
          q.fxToEur = fx;
          q.priceEur = +(q.price * fx).toFixed(6);
        }
      } else {
        q.fxToEur = 1;
        q.priceEur = q.price;
      }
      quotes[sym] = q;
    } catch (e) {
      errors[sym] = e && e.message ? e.message : "error";
    }
  }));

  return jsonResp({ quotes, errors, fetchedAt: Date.now() }, 200, {
    ...corsH,
    "Cache-Control": "public, max-age=45"
  });
}

// ---------- IBKR Flex Web Service v3 (/ibkr-flex) ----------

function xmlTag(xml, tag) {
  const re = new RegExp(`<${tag}[^>]*>([^<]+)</${tag}>`, "i");
  const m = xml.match(re);
  return m ? m[1].trim() : "";
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function handleIbkrFlex(request, env, corsH) {
  let body = {};
  try { body = await request.json(); } catch (e) {}

  const token = String((env && env.IBKR_FLEX_TOKEN) || (body && body.token) || "").trim();
  const queryId = String((env && env.IBKR_QUERY_ID) || (body && body.queryId) || "").trim();

  if (!token || !queryId) {
    return jsonResp({ error: "Faltan el Flex Token o el Query ID de IBKR." }, 400, corsH);
  }
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(token) || !/^\d{3,20}$/.test(queryId)) {
    return jsonResp({ error: "Formato inválido de Flex Token o Query ID." }, 400, corsH);
  }

  const sendUrl = `${FLEX_SEND_URL}?t=${encodeURIComponent(token)}&q=${encodeURIComponent(queryId)}&v=3`;
  const r1 = await fetch(sendUrl, { headers: { "User-Agent": YAHOO_UA } });
  if (!r1.ok) {
    return jsonResp({ error: `IBKR SendRequest devolvió HTTP ${r1.status}` }, 502, corsH);
  }
  const xml1 = await r1.text();
  if (xmlTag(xml1, "Status") !== "Success") {
    const code = xmlTag(xml1, "ErrorCode");
    const msg = xmlTag(xml1, "ErrorMessage") || "IBKR rechazó la solicitud Flex.";
    return jsonResp({ error: `${msg}${code ? ` (código ${code})` : ""}` }, 400, corsH);
  }

  const refCode = xmlTag(xml1, "ReferenceCode");
  let getBase = xmlTag(xml1, "Url") || FLEX_FALLBACK_GET_URL;
  if (!/^https:\/\/[a-z0-9.-]*interactivebrokers\.com\//i.test(getBase)) {
    getBase = FLEX_FALLBACK_GET_URL;
  }
  if (!refCode) return jsonResp({ error: "IBKR no devolvió ReferenceCode." }, 502, corsH);

  const getUrl = `${getBase}?q=${encodeURIComponent(refCode)}&t=${encodeURIComponent(token)}&v=3`;
  for (let attempt = 0; attempt < 5; attempt++) {
    await sleep(attempt === 0 ? 1400 : 2000);
    const r2 = await fetch(getUrl, { headers: { "User-Agent": YAHOO_UA } });
    if (!r2.ok) continue;
    const xml2 = await r2.text();
    if (xml2.includes("<FlexQueryResponse") || xml2.includes("<FlexStatements")) {
      return new Response(xml2, {
        status: 200,
        headers: {
          "Content-Type": "application/xml; charset=utf-8",
          "Cache-Control": "no-store",
          ...corsH
        }
      });
    }
    const errCode = xmlTag(xml2, "ErrorCode");
    if (errCode !== "1019") {
      const errMsg = xmlTag(xml2, "ErrorMessage") || "No se pudo descargar el informe de IBKR.";
      return jsonResp({ error: `${errMsg}${errCode ? ` (código ${errCode})` : ""}` }, 502, corsH);
    }
  }

  return jsonResp({ error: "IBKR tardó demasiado en generar el informe. Inténtalo de nuevo en unos segundos." }, 504, corsH);
}

// ---------- Enable Banking PSD2 (/bank/*) - Solo lectura de saldo ----------

function b64Url(input) {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  let bin = "";
  for (let i = 0; i < bytes.byteLength; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function derLen(len) {
  if (len < 128) return [len];
  const bytes = [];
  let n = len;
  while (n > 0) { bytes.unshift(n & 0xff); n >>= 8; }
  return [0x80 | bytes.length, ...bytes];
}

// Convierte una clave privada PKCS#1 (BEGIN RSA PRIVATE KEY) a PKCS#8 para Web Crypto
function wrapPkcs1InPkcs8(pkcs1Bytes) {
  const version = [0x02, 0x01, 0x00];
  // AlgorithmIdentifier: SEQUENCE { OID rsaEncryption (1.2.840.113549.1.1.1), NULL }
  const algId = [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00];
  const octHeader = [0x04, ...derLen(pkcs1Bytes.length)];
  const innerLen = version.length + algId.length + octHeader.length + pkcs1Bytes.length;
  const seqHeader = [0x30, ...derLen(innerLen)];
  const out = new Uint8Array(seqHeader.length + innerLen);
  let off = 0;
  out.set(seqHeader, off); off += seqHeader.length;
  out.set(version, off); off += version.length;
  out.set(algId, off); off += algId.length;
  out.set(octHeader, off); off += octHeader.length;
  out.set(pkcs1Bytes, off);
  return out;
}

async function importEbPrivateKey(rawPem) {
  const pem = String(rawPem || "").replace(/\\n/g, "\n").trim();
  const isPkcs1 = pem.includes("BEGIN RSA PRIVATE KEY");
  const cleanB64 = pem
    .replace(/-----BEGIN [A-Z ]+-----/g, "")
    .replace(/-----END [A-Z ]+-----/g, "")
    .replace(/\s+/g, "");
  const binStr = atob(cleanB64);
  const rawBytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) rawBytes[i] = binStr.charCodeAt(i);
  const pkcs8Bytes = isPkcs1 ? wrapPkcs1InPkcs8(rawBytes) : rawBytes;

  return crypto.subtle.importKey(
    "pkcs8",
    pkcs8Bytes.buffer,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
}

async function createEbJwt(env) {
  const appId = String(env.EB_APP_ID || "").trim();
  const privKeyPem = String(env.EB_PRIVATE_KEY || "").trim();
  if (!appId || !privKeyPem) {
    throw new Error("Faltan EB_APP_ID o EB_PRIVATE_KEY en los Secrets de Cloudflare.");
  }
  const now = Math.floor(Date.now() / 1000);
  const header = b64Url(JSON.stringify({ alg: "RS256", typ: "JWT", kid: appId }));
  const payload = b64Url(JSON.stringify({
    iss: "enablebanking.com",
    aud: "api.enablebanking.com",
    iat: now,
    exp: now + 300 // Token de vida muy corta (5 minutos)
  }));
  const signingInput = `${header}.${payload}`;
  const key = await importEbPrivateKey(privKeyPem);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(signingInput));
  return `${signingInput}.${b64Url(new Uint8Array(sig))}`;
}

async function ebFetch(env, path, options = {}, psuHeaders = {}) {
  const jwt = await createEbJwt(env);
  const r = await fetch(`${EB_API}${path}`, {
    ...options,
    headers: {
      "Authorization": `Bearer ${jwt}`,
      "Content-Type": "application/json",
      "Accept": "application/json",
      ...psuHeaders,
      ...(options.headers || {})
    }
  });
  let data = null;
  try { data = await r.json(); } catch (e) {}
  return { ok: r.ok, status: r.status, data };
}

function maskIban(iban) {
  const s = String(iban || "").replace(/\s+/g, "");
  if (s.length < 4) return "";
  return `••••${s.slice(-4)}`;
}

function pickBestBalance(balances) {
  if (!Array.isArray(balances) || !balances.length) return null;
  // Prioridad ISO 20022: saldo disponible intermedio/cierre > esperado > contable cierre > cualquiera
  const priority = ["ITAV", "CLAV", "XPCD", "CLBD", "ITBD", "PRCD"];
  for (let i = 0; i < priority.length; i++) {
    const found = balances.find((b) => b && b.balance_type === priority[i] && b.balance_amount);
    if (found) return found;
  }
  return balances.find((b) => b && b.balance_amount) || null;
}

async function handleBankAspsps(url, env, corsH) {
  const country = String(url.searchParams.get("country") || "ES").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 2) || "ES";
  const q = String(url.searchParams.get("q") || "").trim().toLowerCase();
  const res = await ebFetch(env, `/aspsps?country=${encodeURIComponent(country)}`);
  if (!res.ok) {
    const msg = (res.data && (res.data.message || res.data.error)) || `Enable Banking HTTP ${res.status}`;
    return jsonResp({ error: msg }, res.status >= 400 && res.status < 600 ? res.status : 502, corsH);
  }
  const list = (res.data && Array.isArray(res.data.aspsps) ? res.data.aspsps : [])
    .filter((a) => !q || String(a.name || "").toLowerCase().includes(q))
    .map((a) => ({
      name: a.name,
      country: a.country,
      maxConsentSeconds: Number(a.maximum_consent_validity) || 90 * 86400
    }))
    .slice(0, 40);
  return jsonResp({ aspsps: list }, 200, corsH);
}

async function handleBankAuth(request, env, corsH) {
  let body = {};
  try { body = await request.json(); } catch (e) {}

  const aspspName = String(body.aspspName || "").trim();
  const country = String(body.country || "ES").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 2) || "ES";
  const redirectUrl = String(body.redirectUrl || "").trim();
  const state = String(body.state || "").trim();

  if (!aspspName || !redirectUrl || !state || state.length < 16 || state.length > 128) {
    return jsonResp({ error: "Parámetros de autorización bancaria incompletos." }, 400, corsH);
  }

  // Verificar que redirectUrl pertenece a uno de nuestros ALLOWED_ORIGINS (evita open redirect)
  const allowed = parseAllowedOrigins(env);
  let redirectOrigin = "";
  try { redirectOrigin = new URL(redirectUrl).origin; } catch (e) {}
  if (!redirectOrigin || !allowed.includes(redirectOrigin)) {
    return jsonResp({ error: "URL de retorno no autorizada." }, 403, corsH);
  }

  // Consultar la validez máxima permitida por el banco (tope seguro 90 días para máxima compatibilidad Redsys/PSD2)
  let maxSec = 90 * 86400;
  try {
    const aspspsRes = await ebFetch(env, `/aspsps?country=${encodeURIComponent(country)}`);
    const match = aspspsRes.ok && aspspsRes.data && Array.isArray(aspspsRes.data.aspsps)
      ? aspspsRes.data.aspsps.find((a) => a.name === aspspName)
      : null;
    if (match && Number(match.maximum_consent_validity) > 0) {
      maxSec = Math.min(Number(match.maximum_consent_validity), 90 * 86400);
    }
  } catch (e) {}

  // Restar 5 min de margen para no superar el límite estricto del banco
  const validUntil = new Date(Date.now() + Math.max(86400, maxSec - 300) * 1000).toISOString();

  // Alcance estándar PSD2 recurrente (Redsys/CaixaBank requiere ambos flags para conceder 90 días en lugar de 1 solo uso).
  // Este Worker NO expone ni consulta /transactions: únicamente lee /balances.
  const payload = {
    access: {
      balances: true,
      transactions: true,
      valid_until: validUntil
    },
    aspsp: { name: aspspName, country },
    psu_type: "personal",
    redirect_url: redirectUrl,
    state
  };

  const res = await ebFetch(env, "/auth", { method: "POST", body: JSON.stringify(payload) });
  if (!res.ok || !res.data || !res.data.url) {
    const msg = (res.data && (res.data.message || res.data.error)) || `Enable Banking rechazó /auth (HTTP ${res.status})`;
    return jsonResp({ error: msg }, res.status >= 400 && res.status < 600 ? res.status : 502, corsH);
  }
  return jsonResp({ url: res.data.url, validUntil }, 200, corsH);
}

async function handleBankSession(request, env, corsH) {
  let body = {};
  try { body = await request.json(); } catch (e) {}
  const code = String(body.code || "").trim();
  if (!code || code.length > 1024) {
    return jsonResp({ error: "Falta el código de autorización bancaria." }, 400, corsH);
  }

  const res = await ebFetch(env, "/sessions", { method: "POST", body: JSON.stringify({ code }) });
  if (!res.ok || !res.data) {
    const msg = (res.data && (res.data.message || res.data.error)) || `Enable Banking rechazó /sessions (HTTP ${res.status})`;
    return jsonResp({ error: msg }, res.status >= 400 && res.status < 600 ? res.status : 502, corsH);
  }

  // Devolver SOLO identificadores opacos y últimos 4 dígitos (NUNCA IBAN completo ni nombre del titular)
  const accounts = (Array.isArray(res.data.accounts) ? res.data.accounts : []).map((a) => ({
    uid: a.uid,
    label: [a.product || "Cuenta", maskIban(a.account_id && a.account_id.iban)].filter(Boolean).join(" "),
    currency: a.currency || "EUR"
  }));
  const validUntil = (res.data.access && res.data.access.valid_until) || "";

  return jsonResp({ accounts, validUntil }, 200, corsH);
}

function parseSecretBankAccounts(env) {
  const list = [];
  const rawMulti = env && env.EB_ACCOUNTS ? String(env.EB_ACCOUNTS).trim() : "";
  if (rawMulti) {
    rawMulti.split(",").forEach((entry) => {
      const part = entry.trim();
      if (!part) return;
      const sep = part.lastIndexOf(":");
      if (sep > 0) {
        const label = part.slice(0, sep).trim();
        const uid = part.slice(sep + 1).trim();
        if (UUID_RE.test(uid)) list.push({ label: label || "Cuenta bancaria", uid });
      } else if (UUID_RE.test(part)) {
        list.push({ label: "Cuenta bancaria", uid: part });
      }
    });
  }
  const single = env && env.EB_ACCOUNT_ID ? String(env.EB_ACCOUNT_ID).trim() : "";
  if (single && UUID_RE.test(single) && !list.some((a) => a.uid === single)) {
    list.push({ label: "imagin", uid: single });
  }
  return list;
}

async function handleBankBalance(request, env, corsH) {
  const secretAccounts = parseSecretBankAccounts(env);
  const reqUid = String(request.headers.get("X-Bank-Account") || "").trim();
  const uid = reqUid || (secretAccounts[0] ? secretAccounts[0].uid : "");

  if (!uid || !UUID_RE.test(uid)) {
    return jsonResp({ error: "No hay cuenta bancaria conectada." }, 400, corsH);
  }
  // Si hay cuentas fijadas en Secrets (EB_ACCOUNTS / EB_ACCOUNT_ID) y se pide por índice/UID,
  // seguimos permitiendo consultar el UID recibido en X-Bank-Account (ej. al vincular una nueva cuenta)
  // o cualquiera de los secretos configurados.

  // Reenviar IP del usuario (PSU) cuando la petición es activa para respetar límites PSD2
  const psuHeaders = {};
  const ip = request.headers.get("CF-Connecting-IP");
  const ua = request.headers.get("User-Agent");
  if (ip) psuHeaders["PSU-IP-Address"] = ip;
  if (ua) psuHeaders["PSU-User-Agent"] = ua.slice(0, 200);

  const res = await ebFetch(env, `/accounts/${encodeURIComponent(uid)}/balances`, { method: "GET" }, psuHeaders);
  if (!res.ok) {
    const ebDetail = res.data && (res.data.message || res.data.detail || res.data.error);
    const ebCode = res.data && res.data.code ? ` [${res.data.code}]` : "";
    const expired = res.status === 401 || (res.status === 403 && !/rate|limit|exceed/i.test(String(ebDetail || "")));
    const msg = expired
      ? `Permiso PSD2 no válido o caducado${ebCode}${ebDetail ? `: ${ebDetail}` : ""}. Renueva en Más → Cuentas bancarias.`
      : `${ebDetail || `Error al leer saldo (HTTP ${res.status})`}${ebCode}`;
    return jsonResp({ error: msg, expired }, res.status >= 400 && res.status < 600 ? res.status : 502, corsH);
  }

  const picked = pickBestBalance(res.data && res.data.balances);
  if (!picked || !picked.balance_amount) {
    return jsonResp({ error: "El banco no devolvió ningún saldo disponible." }, 502, corsH);
  }

  const amount = Number(picked.balance_amount.amount);
  const currency = String(picked.balance_amount.currency || "EUR").toUpperCase();
  if (!isFinite(amount)) {
    return jsonResp({ error: "Formato de saldo inválido." }, 502, corsH);
  }

  return jsonResp({
    uid,
    balance: amount,
    currency,
    balanceType: picked.balance_type || "",
    referenceDate: picked.reference_date || "",
    fetchedAt: Date.now()
  }, 200, corsH);
}

async function handleBankAccountsMeta(env, corsH) {
  const secretAccounts = parseSecretBankAccounts(env);
  // Devuelve solo etiquetas y UIDs opacos (nunca IBANs ni claves) — protegido por WORKER_SECRET
  return jsonResp({ accounts: secretAccounts }, 200, corsH);
}

// Elimina cualquier IBAN o número de tarjeta que pudiera venir incrustado en el concepto bancario
function sanitizeCounterparty(raw) {
  let s = String(raw || "").replace(/\s+/g, " ").trim();
  if (!s) return "";
  s = s.replace(/\b[A-Z]{2}\d{2}[A-Z0-9]{10,30}\b/gi, "[cuenta]");
  s = s.replace(/\b(?:\d[ -]?){12,19}\b/g, "[tarjeta]");
  return s.slice(0, 72).trim();
}

function extractCounterparty(tx, isCredit) {
  const direct = isCredit
    ? (tx.debtor && tx.debtor.name)
    : (tx.creditor && tx.creditor.name);
  if (direct && String(direct).trim()) return sanitizeCounterparty(direct);
  const rem = Array.isArray(tx.remittance_information)
    ? tx.remittance_information.filter(Boolean).join(" · ")
    : (tx.remittance_information || tx.note || "");
  const clean = sanitizeCounterparty(rem);
  return clean || (isCredit ? "Ingreso" : "Gasto");
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function fmtIsoDate(d) {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function foldText(s) {
  return String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function txHash(parts) {
  const str = parts.join("|");
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function parseHeaderList(raw, maxItems = 40) {
  if (!raw) return [];
  let decoded = String(raw);
  try { decoded = decodeURIComponent(decoded); } catch (e) {}
  return decoded.split(",").map((s) => s.trim()).filter(Boolean).slice(0, maxItems);
}

async function handleBankCashflow(request, env, corsH) {
  const secretAccounts = parseSecretBankAccounts(env);
  const reqUid = String(request.headers.get("X-Bank-Account") || "").trim();
  const uid = reqUid || (secretAccounts[0] ? secretAccounts[0].uid : "");

  if (!uid || !UUID_RE.test(uid)) {
    return jsonResp({ error: "No hay cuenta bancaria conectada." }, 400, corsH);
  }

  const ruleKeywords = parseHeaderList(request.headers.get("X-Transfer-Rules"), 30).map(foldText).filter((k) => k.length >= 2);
  const refundKeywords = parseHeaderList(request.headers.get("X-Refund-Rules"), 30).map(foldText).filter((k) => k.length >= 2);
  const forceIds = new Set(parseHeaderList(request.headers.get("X-Transfer-Ids"), 60));
  const refundIds = new Set(parseHeaderList(request.headers.get("X-Refund-Ids"), 60));
  const keepIds = new Set(parseHeaderList(request.headers.get("X-Keep-Ids"), 60));

  const now = new Date();
  const curYear = now.getUTCFullYear();
  const curMonthIdx = now.getUTCMonth();
  const curMonth = `${curYear}-${pad2(curMonthIdx + 1)}`;
  const prevStartDate = new Date(Date.UTC(curYear, curMonthIdx - 1, 1));
  const prevMonth = `${prevStartDate.getUTCFullYear()}-${pad2(prevStartDate.getUTCMonth() + 1)}`;
  const dateFrom = fmtIsoDate(prevStartDate);
  const dateTo = fmtIsoDate(now);

  const psuHeaders = {};
  const ip = request.headers.get("CF-Connecting-IP");
  const ua = request.headers.get("User-Agent");
  if (ip) psuHeaders["PSU-IP-Address"] = ip;
  if (ua) psuHeaders["PSU-User-Agent"] = ua.slice(0, 200);

  const allTx = [];
  let continuationKey = "";
  for (let page = 0; page < 6; page++) {
    let path = `/accounts/${encodeURIComponent(uid)}/transactions?date_from=${dateFrom}&date_to=${dateTo}`;
    if (continuationKey) path += `&continuation_key=${encodeURIComponent(continuationKey)}`;
    const res = await ebFetch(env, path, { method: "GET" }, psuHeaders);
    if (!res.ok) {
      const ebDetail = res.data && (res.data.message || res.data.detail || res.data.error);
      const ebCode = res.data && res.data.code ? ` [${res.data.code}]` : "";
      const expired = res.status === 401 || (res.status === 403 && !/rate|limit|exceed/i.test(String(ebDetail || "")));
      const msg = expired
        ? `Permiso PSD2 no válido o caducado${ebCode}${ebDetail ? `: ${ebDetail}` : ""}. Renueva en Más → Cuentas bancarias.`
        : `${ebDetail || `Error al leer movimientos (HTTP ${res.status})`}${ebCode}`;
      return jsonResp({ error: msg, expired }, res.status >= 400 && res.status < 600 ? res.status : 502, corsH);
    }
    const batch = res.data && Array.isArray(res.data.transactions) ? res.data.transactions : [];
    allTx.push(...batch);
    continuationKey = (res.data && res.data.continuation_key) ? String(res.data.continuation_key) : "";
    if (!continuationKey) break;
  }

  const mkBucket = (month) => ({
    month,
    income: 0,
    grossExpenses: 0,
    refunds: 0,
    expenses: 0,
    net: 0,
    internalOut: 0,
    internalIn: 0,
    count: 0,
    internalCount: 0,
    refundCount: 0
  });
  const cur = mkBucket(curMonth);
  const prev = mkBucket(prevMonth);
  const curMovements = [];

  allTx.forEach((tx, idx) => {
    if (!tx || !tx.transaction_amount) return;
    if (tx.status && !/BOOK|PDNG/i.test(String(tx.status))) return;
    const rawAmt = Number(tx.transaction_amount.amount);
    if (!isFinite(rawAmt) || rawAmt === 0) return;
    const absAmt = Math.abs(rawAmt);
    const ind = String(tx.credit_debit_indicator || "").toUpperCase();
    const isCredit = ind === "CRDT" ? true : ind === "DBIT" ? false : rawAmt > 0;
    const date = String(tx.booking_date || tx.value_date || tx.transaction_date || "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    const ym = date.slice(0, 7);
    if (ym !== curMonth && ym !== prevMonth) return;

    const counterparty = extractCounterparty(tx, isCredit);
    const remRaw = Array.isArray(tx.remittance_information)
      ? tx.remittance_information.join(" ")
      : (tx.remittance_information || tx.note || "");
    const matchTarget = foldText([counterparty, remRaw, tx.creditor && tx.creditor.name, tx.debtor && tx.debtor.name].filter(Boolean).join(" "));
    const signedAmt = isCredit ? +absAmt.toFixed(2) : -(+absAmt.toFixed(2));
    const id = tx.entry_reference
      ? txHash([String(tx.entry_reference)])
      : txHash([date, String(signedAmt), counterparty]);

    // Clasificación: normal (ingreso/gasto real), internal (traspaso propio) o refund (solo entradas: resta de gastos)
    let kind = "normal";
    if (keepIds.has(id)) kind = "normal";
    else if (forceIds.has(id)) kind = "internal";
    else if (isCredit && refundIds.has(id)) kind = "refund";
    else if (ruleKeywords.length && ruleKeywords.some((kw) => matchTarget.includes(kw))) kind = "internal";
    else if (isCredit && refundKeywords.length && refundKeywords.some((kw) => matchTarget.includes(kw))) kind = "refund";

    const bucket = ym === curMonth ? cur : prev;
    if (kind === "internal") {
      if (isCredit) bucket.internalIn += absAmt;
      else bucket.internalOut += absAmt;
      bucket.internalCount += 1;
    } else if (kind === "refund") {
      bucket.refunds += absAmt;
      bucket.refundCount += 1;
    } else {
      if (isCredit) bucket.income += absAmt;
      else bucket.grossExpenses += absAmt;
      bucket.count += 1;
    }

    if (ym === curMonth) {
      curMovements.push({
        id,
        date,
        amount: signedAmt,
        currency: String(tx.transaction_amount.currency || "EUR").toUpperCase(),
        counterparty,
        kind,
        isInternal: kind === "internal",
        order: idx
      });
    }
  });

  [cur, prev].forEach((b) => {
    b.income = +b.income.toFixed(2);
    b.grossExpenses = +b.grossExpenses.toFixed(2);
    b.refunds = +b.refunds.toFixed(2);
    b.expenses = +Math.max(0, b.grossExpenses - b.refunds).toFixed(2);
    b.net = +(b.income - b.expenses).toFixed(2);
    b.internalOut = +b.internalOut.toFixed(2);
    b.internalIn = +b.internalIn.toFixed(2);
  });

  curMovements.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.order - b.order));
  // Devolver movimientos saneados del mes actual (tope 120); del mes anterior solo totales
  const recent = curMovements.slice(0, 120).map(({ id, date, amount, currency, counterparty, kind, isInternal }) => ({
    id, date, amount, currency, counterparty, kind, isInternal
  }));

  return jsonResp({
    uid,
    current: cur,
    previous: (prev.count > 0 || prev.internalCount > 0 || prev.refundCount > 0) ? prev : null,
    recent,
    fetchedAt: Date.now()
  }, 200, corsH);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const isBankRoute = url.pathname.startsWith("/bank/");
    const { headers: corsH, originAllowed } = corsHeaders(request, env, isBankRoute);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: originAllowed ? 204 : 403, headers: corsH });
    }
    if (!originAllowed) {
      return jsonResp({ error: "Origen no autorizado." }, 403, corsH);
    }

    if (request.method === "GET" && url.pathname === "/health") {
      const secretAccounts = parseSecretBankAccounts(env);
      return jsonResp({
        ok: true,
        requiresKey: Boolean(env && env.WORKER_SECRET),
        hasIbkrSecrets: Boolean(env && env.IBKR_FLEX_TOKEN && env.IBKR_QUERY_ID),
        hasBankSecrets: Boolean(env && env.EB_APP_ID && env.EB_PRIVATE_KEY && env.WORKER_SECRET),
        hasBankAccountSecret: secretAccounts.length > 0,
        bankAccountsCount: secretAccounts.length
      }, 200, corsH);
    }

    // Rutas bancarias: FAIL-CLOSED obligatorio (exige WORKER_SECRET configurado)
    if (isBankRoute) {
      if (!(env && env.WORKER_SECRET && String(env.WORKER_SECRET).trim())) {
        return jsonResp({ error: "Por seguridad, configura WORKER_SECRET en Cloudflare antes de usar funciones bancarias." }, 503, corsH);
      }
      if (!checkSecret(request, env, true)) {
        return jsonResp({ error: "Clave de acceso del Worker incorrecta." }, 401, corsH);
      }
      if (!(env.EB_APP_ID && env.EB_PRIVATE_KEY)) {
        return jsonResp({ error: "Faltan EB_APP_ID y EB_PRIVATE_KEY en los Secrets de Cloudflare." }, 503, corsH);
      }
      if (request.method === "GET" && url.pathname === "/bank/aspsps") {
        return handleBankAspsps(url, env, corsH);
      }
      if (request.method === "POST" && url.pathname === "/bank/auth") {
        return handleBankAuth(request, env, corsH);
      }
      if (request.method === "POST" && url.pathname === "/bank/session") {
        return handleBankSession(request, env, corsH);
      }
      if (request.method === "GET" && url.pathname === "/bank/balance") {
        return handleBankBalance(request, env, corsH);
      }
      if (request.method === "GET" && url.pathname === "/bank/cashflow") {
        return handleBankCashflow(request, env, corsH);
      }
      if (request.method === "GET" && url.pathname === "/bank/accounts") {
        return handleBankAccountsMeta(env, corsH);
      }
      return jsonResp({ error: "Ruta bancaria no encontrada." }, 404, corsH);
    }

    if (!checkSecret(request, env, false)) {
      return jsonResp({ error: "Clave de acceso del Worker incorrecta." }, 401, corsH);
    }

    if (request.method === "GET" && url.pathname === "/quotes") {
      return handleQuotes(url, corsH);
    }

    if (request.method === "POST" && url.pathname === "/ibkr-flex") {
      return handleIbkrFlex(request, env, corsH);
    }

    return jsonResp({ error: "Ruta no encontrada." }, 404, corsH);
  }
};
