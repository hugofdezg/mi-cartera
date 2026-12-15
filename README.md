# Mi cartera

Aplicación web progresiva (PWA) ligera, sin dependencias de compilación y 100 % privada para el seguimiento personal de inversiones.

## Funcionalidades

- **Posiciones y rentabilidad real:** compras y ventas con cálculo de coste medio, P&L no realizado, P&L realizado, dividendos (bruto y retención), efectivo disponible y **TIR anualizada (XIRR)** basada en las fechas exactas de cada transferencia.
- **Conexión automática (Precios en vivo + IBKR):** mediante tu propio Cloudflare Worker gratuito, actualiza automáticamente precios intradía (Yahoo Finance, compatible con ETFs europeos `.DE`, `.AS`, `.MI` y EE. UU.) y sincroniza compras, ventas, transferencias y dividendos desde **Interactive Brokers (Flex Web Service de solo lectura)** al abrir la app o con un botón.
- **Cuenta bancaria (imagin / CaixaBank vía PSD2):** conexión oficial de solo lectura de saldo mediante [Enable Banking](https://enablebanking.com/) (gratis para uso personal en *Restricted Mode*). Nunca pide contraseñas bancarias ni permisos de movimientos o pagos, oculta tu IBAN y muestra el **Patrimonio total (Cartera + Banco)** sin alterar la rentabilidad de tus inversiones.
- **Transferencias:** registro de ingresos y retiradas con saldo neto y resumen anual.
- **Gráficos SVG interactivos:** evolución histórica de lo aportado, invertido y valor de la cartera; reparto por activo, tipo o plataforma; y simulador de proyección a varios escenarios con tooltips táctiles y de ratón.
- **Metas patrimoniales:** seguimiento de objetivo con ritmo neto de aportación y estimación de fecha.
- **Sincronización entre dispositivos:** fusión inteligente mediante archivo JSON (ideal con iCloud Drive), resolviendo altas, ediciones y borrados.
- **Exportación completa:** Excel (`.xlsx`) con pestañas `OPERATIONS`, `TRANSFERS`, `DIVIDENDS` y `RESUME` con fórmulas dinámicas, además de `.csv`.
- **Funciona sin conexión:** instalable en iOS, Android y escritorio mediante Service Worker.

## Estructura del proyecto

```text
mi-cartera/
├── index.html              # Shell HTML y puntos de montaje
├── styles.css              # Diseño oscuro adaptable (móvil y escritorio)
├── manifest.webmanifest    # Metadatos PWA
├── sw.js                   # Service Worker con caché offline
├── js/
│   ├── app.js              # Controlador principal, formularios, eventos y auto-refresco
│   ├── bank.js             # Cliente bancario PSD2 (Enable Banking solo saldo, CSRF)
│   ├── calc.js             # Motor financiero (coste medio, XIRR, proyecciones)
│   ├── charts.js           # Gráficos SVG interactivos
│   ├── export.js           # Exportación a Excel (.xlsx) y CSV
│   ├── format.js           # Formateadores locales (EUR, %, fechas)
│   ├── ibkr.js             # Parser XML de IBKR Flex v3 y sincronización inteligente
│   ├── quotes.js           # Precios en vivo (Cloudflare Worker / Yahoo o Alpha Vantage)
│   ├── state.js            # Esquema de datos, normalización y almacenamiento
│   ├── sync.js             # Fusión multi-dispositivo por archivo JSON
│   └── ui.js               # Vistas de cada sección
├── worker/
│   ├── worker.js           # Cloudflare Worker gratuito (/quotes y /ibkr-flex)
│   └── wrangler.toml       # Plantilla de configuración de Cloudflare
└── tests/
    ├── run.mjs             # Tests unitarios sin dependencias
    └── test.html           # Ejecutor de tests en navegador
```

## Configuración de precios automáticos + IBKR (5 minutos)

### 1. Crear el Cloudflare Worker gratuito
1. Crea una cuenta gratuita en [Cloudflare](https://dash.cloudflare.com/) y entra en **Workers & Pages → Create Worker**.
2. Pega el contenido de `worker/worker.js` y pulsa **Deploy**.
3. En **Settings → Variables and Secrets** del Worker, añade:
   - **Variable** `ALLOWED_ORIGINS`: tu URL de GitHub Pages (ejemplo: `https://tu-usuario.github.io`).
   - **Secret** `WORKER_SECRET` *(recomendado)*: una contraseña personal inventada por ti para que solo tu app pueda llamar al Worker.
   - **Secrets** `IBKR_FLEX_TOKEN` e `IBKR_QUERY_ID` *(recomendado)*: así tus credenciales de IBKR quedan cifradas en Cloudflare y ni siquiera se guardan en el navegador.

### 2. Crear la consulta Flex (solo lectura) en IBKR
1. Entra en **IBKR Client Portal → Rendimiento e informes → Consultas Flex**.
2. En **Actividad - Consultas Flex**, pulsa **+ (Crear)**:
   - Nombre: `Mi cartera`
   - Formato: **XML** · Periodo: **Últimos 365 días** (o el rango que prefieras).
   - Marca estas secciones:
     - **Operaciones (Trades)** → nivel `Ejecución` (incluye símbolo, descripción, categoría, bolsa, fecha, compra/venta, cantidad, precio, comisión, divisa, `fxRateToBase`, `tradeID`).
     - **Transacciones de efectivo (Cash Transactions)** → nivel `Detalle` (depósitos/retiradas, dividendos, retenciones, fecha, importe, divisa, `fxRateToBase`, `transactionID`).
     - **Posiciones abiertas (Open Positions)** *(opcional)* → para precio de referencia inicial.
   - *Consejo de privacidad:* no marques secciones con datos personales (dirección, NIF, cuentas bancarias).
   - Guarda la consulta y apunta su **Query ID** (número).
3. En la misma pantalla de **Consultas Flex**, ve a **Configuración del servicio web Flex**, actívalo y genera tu **Token actual** (solo lectura; puedes revocarlo cuando quieras).

### 3. Conectar en `mi-cartera`
1. Abre tu app y ve a **Más → Conexión automática (Precios e IBKR)**.
2. Pega la **URL de tu Worker** y tu `WORKER_SECRET` (si la definiste).
3. Pulsa **Probar conexión**. Si guardaste los secretos en Cloudflare, marcará automáticamente la casilla de secretos; si no, introduce ahí tu Flex Token y Query ID.
4. Deja marcada **Actualizar precios e IBKR automáticamente al abrir la app**. A partir de entonces, al abrir la app o pulsar **Actualizar IBKR y precios**, se traerán tus nuevas operaciones y cotizaciones automáticamente sin duplicar nada.

## Conexión bancaria PSD2 (imagin / CaixaBank — solo saldo)

1. Crea una cuenta gratuita en [Enable Banking Control Panel](https://enablebanking.com/sign-in/).
2. Crea una **API Application** en modo producción:
   - **Redirect URL:** `https://hugofdezg.github.io/mi-cartera/`
   - Genera o descarga tu clave privada RSA (`.pem`) y copia el **Application ID**.
   - Pulsa **Activate by linking accounts** (*Restricted Mode*, gratuito para tus propias cuentas personales) y vincula tu cuenta de **imagin / CaixaBank**.
3. En tu Cloudflare Worker (`mi-cartera-api` → **Settings → Variables and Secrets**), asegúrate de tener `ALLOWED_ORIGINS` (sin `*`) y `WORKER_SECRET`, y añade como **Secrets**:
   - `EB_APP_ID`: el Application ID de Enable Banking.
   - `EB_PRIVATE_KEY`: el contenido completo de tu archivo `.pem`.
4. En `mi-cartera` → **Más → Cuenta bancaria (imagin / PSD2 solo saldo)**:
   - Pulsa **Buscar banco en Enable Banking**, elige **imagin** (o **CaixaBank**) y autoriza en la app oficial del banco (solo lectura de saldo, sin movimientos ni pagos).

## Despliegue en GitHub Pages

1. Activa **GitHub Pages** en *Settings → Pages* apuntando a la rama `main` (carpeta raíz `/`).
2. Para probar en local:
   ```bash
   python3 -m http.server 8000
   ```
   y abre `http://localhost:8000`.

## Tests

- Con Node.js:
  ```bash
  node tests/run.mjs
  ```
- En macOS (sin Node.js, con JavaScriptCore):
  ```bash
  /System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc -m tests/run.mjs
  ```
- O abriendo `tests/test.html` desde el servidor local.
