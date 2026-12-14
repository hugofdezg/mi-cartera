# Mi cartera

Aplicación web progresiva (PWA) ligera, sin dependencias de compilación y 100 % privada (datos locales) para el seguimiento personal de inversiones.

## Funcionalidades

- **Posiciones y rentabilidad real:** compras y ventas con cálculo de coste medio, P&L no realizado, P&L realizado, dividendos (bruto y retención), efectivo disponible y **TIR anualizada (XIRR)** basada en las fechas exactas de cada transferencia.
- **Transferencias:** registro de ingresos y retiradas con saldo neto y resumen anual.
- **Gráficos SVG interactivos:** evolución histórica de lo aportado, invertido y valor de la cartera; reparto por activo, tipo o plataforma; y simulador de proyección a varios escenarios con tooltips táctiles y de ratón.
- **Metas patrimoniales:** seguimiento de objetivo con ritmo neto de aportación y estimación de fecha.
- **Precios en vivo (opcional):** integración con [Alpha Vantage](https://www.alphavantage.co/) (clave guardada solo en el dispositivo) y edición manual de precios sin perder el foco.
- **Sincronización entre dispositivos:** fusión inteligente mediante archivo JSON (ideal con iCloud Drive o Google Drive), resolviendo altas, ediciones y borrados.
- **Exportación completa:** Excel (`.xlsx`) con pestañas `OPERATIONS`, `TRANSFERS`, `DIVIDENDS` y `RESUME` con fórmulas dinámicas, además de exportación a `.csv`.
- **Funciona sin conexión:** instalable en iOS, Android y escritorio mediante Service Worker.

## Estructura del proyecto

```text
mi-cartera/
├── index.html              # Shell HTML y puntos de montaje
├── styles.css              # Diseño oscuro adaptable (móvil y escritorio)
├── manifest.webmanifest    # Metadatos PWA
├── sw.js                   # Service Worker con caché offline
├── js/
│   ├── app.js              # Controlador principal, formularios y eventos
│   ├── calc.js             # Motor financiero (coste medio, XIRR, proyecciones)
│   ├── charts.js           # Gráficos SVG interactivos
│   ├── export.js           # Exportación a Excel (.xlsx) y CSV
│   ├── format.js           # Formateadores locales (EUR, %, fechas)
│   ├── quotes.js           # Precios en vivo (Alpha Vantage) y manuales
│   ├── state.js            # Esquema de datos, normalización y almacenamiento
│   ├── sync.js             # Fusión multi-dispositivo
│   └── ui.js               # Vistas de cada sección
└── tests/
    ├── run.mjs             # Tests unitarios sin dependencias
    └── test.html           # Ejecutor de tests en navegador
```

## Uso y despliegue en GitHub Pages

No requiere `npm install` ni proceso de compilación:

1. Activa **GitHub Pages** en *Settings → Pages* apuntando a la rama `main` (carpeta raíz `/`).
2. Para desarrollo local con módulos ES, sirve la carpeta con cualquier servidor estático:
   ```bash
   python3 -m http.server 8000
   ```
   y abre `http://localhost:8000`.

## Tests

Los tests unitarios cubren compras/ventas, coste medio, P&L realizado y no realizado, retiradas, dividendos, cálculo de XIRR, normalización retrocompatible y fusión de archivos:

- Con Node.js:
  ```bash
  node tests/run.mjs
  ```
- En macOS (sin Node.js, usando JavaScriptCore):
  ```bash
  /System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc -m tests/run.mjs
  ```
- O abriendo `tests/test.html` a través del servidor local.
