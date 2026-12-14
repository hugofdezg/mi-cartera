// Cloudflare Worker para Mi cartera:
// 1) GET  /health                   -> Comprueba estado del Worker y configuración
// 2) GET  /quotes?symbols=SPYL.DE   -> Precios intradía y variación diaria vía Yahoo Finance (con conversión a EUR)
// 3) POST /ibkr-flex                -> Descarga informe XML de solo lectura vía IBKR Flex Web Service v3
//
// Seguridad:
// - Restringe CORS a ALLOWED_ORIGINS (tu dominio de GitHub Pages).
// - Opcionalmente exige cabecera X-Worker-Key si defines el secreto WORKER_SECRET.
// - Soporta guardar IBKR_FLEX_TOKEN e IBKR_QUERY_ID como Secrets cifrados en Cloudflare
//   para que tus credenciales ni siquiera tengan que vivir en el navegador.
// - No almacena datos ni escribe logs con información financiera o tokens.

const FLEX_SEND_URL = "https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/SendRequest";
const FLEX_FALLBACK_GET_URL = "https://gdcdyn.interactivebrokers.com/Universal/servlet/FlexStatementService.GetStatement";
const SYMBOL_RE = /^[A-Z0-9.\-^=]{1,30}$/;
const YAHOO_UA = "Mozilla/5.0 (compatible; MiCarteraWorker/1.0)";

function parseAllowedOrigins(env) {
  const raw = (env && env.ALLOWED_ORIGINS) ? String(env.ALLOWED_ORIGINS) : "";
  return raw.split(",").map((s) => s.trim()).filter(Boolean);
}

function corsHeaders(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = parseAllowedOrigins(env);
  let allowOrigin = "";
  if (!allowed.length) {
    // Si aún no se configuró ALLOWED_ORIGINS, permitir temporalmente el origen que llama
    allowOrigin = origin || "*";
  } else if (allowed.includes("*") || (origin && allowed.includes(origin))) {
    allowOrigin = origin || "*";
  }
  const h = {
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Worker-Key",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
  if (allowOrigin) h["Access-Control-Allow-Origin"] = allowOrigin;
  return { headers: h, originAllowed: !allowed.length || !origin || Boolean(allowOrigin) };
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

function checkSecret(request, env) {
  const secret = env && env.WORKER_SECRET ? String(env.WORKER_SECRET).trim() : "";
  if (!secret) return true;
  const given = request.headers.get("X-Worker-Key") || "";
  if (given.length !== secret.length) return false;
  let diff = 0;
  for (let i = 0; i < secret.length; i++) {
    diff |= secret.charCodeAt(i) ^ given.charCodeAt(i);
  }
  return diff === 0;
}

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

  const price = Number(meta.regularMarketPrice);
  if (!(price > 0) || !isFinite(price)) throw new Error("precio no disponible");

  const prev = Number(meta.chartPreviousClose || meta.previousClose);
  const changePct = prev > 0 && isFinite(prev) ? (price - prev) / prev : null;
  const marketTime = Number(meta.regularMarketTime) ? Number(meta.regularMarketTime) * 1000 : Date.now();
  const currency = String(meta.currency || "EUR").toUpperCase();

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
    // Yahoo cotiza EURUSD=X como USD por 1 EUR -> 1 USD en EUR es 1 / rate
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
  try {
    body = await request.json();
  } catch (e) {}

  const token = String((env && env.IBKR_FLEX_TOKEN) || (body && body.token) || "").trim();
  const queryId = String((env && env.IBKR_QUERY_ID) || (body && body.queryId) || "").trim();

  if (!token || !queryId) {
    return jsonResp({ error: "Faltan el Flex Token o el Query ID de IBKR." }, 400, corsH);
  }
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(token) || !/^\d{3,20}$/.test(queryId)) {
    return jsonResp({ error: "Formato inválido de Flex Token o Query ID." }, 400, corsH);
  }

  // Paso 1: Solicitar generación del informe Flex v3
  const sendUrl = `${FLEX_SEND_URL}?t=${encodeURIComponent(token)}&q=${encodeURIComponent(queryId)}&v=3`;
  const r1 = await fetch(sendUrl, { headers: { "User-Agent": YAHOO_UA } });
  if (!r1.ok) {
    return jsonResp({ error: `IBKR SendRequest devolvió HTTP ${r1.status}` }, 502, corsH);
  }
  const xml1 = await r1.text();
  const status1 = xmlTag(xml1, "Status");
  if (status1 !== "Success") {
    const code = xmlTag(xml1, "ErrorCode");
    const msg = xmlTag(xml1, "ErrorMessage") || "IBKR rechazó la solicitud Flex.";
    return jsonResp({ error: `${msg}${code ? ` (código ${code})` : ""}` }, 400, corsH);
  }

  const refCode = xmlTag(xml1, "ReferenceCode");
  let getBase = xmlTag(xml1, "Url") || FLEX_FALLBACK_GET_URL;
  // Seguridad SSRF: aceptar únicamente dominios oficiales de Interactive Brokers
  if (!/^https:\/\/[a-z0-9.-]*interactivebrokers\.com\//i.test(getBase)) {
    getBase = FLEX_FALLBACK_GET_URL;
  }
  if (!refCode) {
    return jsonResp({ error: "IBKR no devolvió ReferenceCode." }, 502, corsH);
  }

  // Paso 2: Descargar el XML generado (con reintentos breves si IBKR sigue preparándolo)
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
    // 1019 = Statement generation in progress -> reintentar
    if (errCode !== "1019") {
      const errMsg = xmlTag(xml2, "ErrorMessage") || "No se pudo descargar el informe de IBKR.";
      return jsonResp({ error: `${errMsg}${errCode ? ` (código ${errCode})` : ""}` }, 502, corsH);
    }
  }

  return jsonResp({ error: "IBKR tardó demasiado en generar el informe. Inténtalo de nuevo en unos segundos." }, 504, corsH);
}

export default {
  async fetch(request, env) {
    const { headers: corsH, originAllowed } = corsHeaders(request, env);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: originAllowed ? 204 : 403, headers: corsH });
    }
    if (!originAllowed) {
      return jsonResp({ error: "Origen no autorizado." }, 403, corsH);
    }

    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return jsonResp({
        ok: true,
        requiresKey: Boolean(env && env.WORKER_SECRET),
        hasIbkrSecrets: Boolean(env && env.IBKR_FLEX_TOKEN && env.IBKR_QUERY_ID)
      }, 200, corsH);
    }

    if (!checkSecret(request, env)) {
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
