# ARCHITECTURE.md — NOVA-RefriMotors WebPage (ERP / POS)

Referencia técnica estructural para agentes de IA sobre el **ERP / POS Administrativo** (`NOVA-RefriMotors-WebPage`) y su integración con el catálogo público hermano (`NOVA-RefriMotors-WebPage-System`).

---

## 1. Workspace Overview & Tech Stack

- **Rol de los proyectos:**
  - `NOVA-RefriMotors-WebPage/` (**este repo**): ERP / POS SPA para estaciones de mostrador (`VENTAS01`–`VENTAS03`) y caja principal (`MASTER`). Gestiona POS, escáner de códigos, inventario, compras, proveedores, CRM, turnos/Corte Z, 28 reportes SENIAT/financieros e impresión térmica (58 mm / Canvas).
  - `NOVA-RefriMotors-WebPage-System/` (**repo hermano**): Web pública para clientes (landing con carrusel, catálogo interactivo con carrito WhatsApp y estudio promocional).
- **Stack real:**
  - HTML5 + CSS3 + **Vanilla JavaScript (ES2020)** sin bundler ni transpilador (`"module": "none"` en `jsconfig.json`).
  - Única dependencia externa vía CDN: `@supabase/supabase-js@2`.
  - Persistencia **Local-First**: `localStorage` + `sessionStorage` + `BroadcastChannel` + Supabase PostgreSQL & Realtime.
- **Relación entre proyectos:**
  - Comparten la instancia Supabase (`https://krsahhdkxfeehyernwmf.supabase.co`) y mantienen copia espejo de `js/productos.js`.
  - El ERP escribe tasas/márgenes (`configuracion`), estado/precios/inhabilitación (`productos`) y CRM (`clientes`); la web pública lee `configuracion`/`productos` y lee/escribe `clientes`.

---

## 2. Directory Map

- `index.html` (~301 KB) — Marcado HTML de la SPA (vistas Dashboard, POS, Inventario, Caja, Compras, Clientes, Reportes, Configuración y modales).
- `supabase_schema.sql` (~7.2 KB) — DDL de 10 tablas PostgreSQL, RLS y publicación `supabase_realtime`.
- `jsconfig.json` — Configuración JS (`ES2020`, `module: none`, `checkJs: false`).
- `css/admin-theme.css`, `css/alertas.css` — Estilos del ERP y sistema de alertas.
- `js/productos.js` (~376 KB) — Catálogo base semilla (`var products = [...]`).
- `js/nova-invoice-logo.js` — Constante global `NOVA_FACTURA_BASE64` para recibos térmicos y facturas.
- `js/admin-db.js` — Motor `NovaDB` (`localStorage` bajo prefijo `nova_erp_`, Kardex, ventas, turnos, compras, CRM).
- `js/admin-supabase.js` — Conector `NovaSupabase` (hooks sobre `NovaDB`, cola offline, sync cada 3–8 s, Realtime y `BroadcastChannel`).
- `js/admin-users.js` — Módulo `NovaUsers` (autenticación cliente por estación/PIN, permisos y bitácora de acceso).
- `js/admin-reports.js` — Módulo `NovaReports` (28 reportes contables, fiscales SENIAT, inventario, caja y auditoría; Excel/PDF).
- `js/fiscal-printer.js` — Servicio `impresoraFiscalService` para puente local Node.js HKA80 (`http://localhost:8085/api`).
- `js/fiscal-ui.js` — Módulo `NovaFiscalUI`: interfaz dedicada de Facturación Fiscal HKA80 (F2–F12, Corte X, Reporte Z, Devoluciones, Preliminares y Pago).
- `js/pos-printing.js` — Motor de impresión térmica 58 mm (Jaltech) y generación de comprobantes Canvas.
- `js/admin-app.js` (~395 KB) — Controlador UI global (navegación, POS, carrito, seriales, inventario, caja, compras).
- `design/DESIGN.md`, `docs/*.md` — Guías de diseño y notas internas.
- `assets/`, `productos/` — Recursos gráficos e imágenes `.webp` por SKU (excluidos de escaneo).

---

## 3. Script Loading & Global Scope

Orden obligatorio de carga en `index.html`:
1. `<head>`: `@supabase/supabase-js@2` → expone `window.supabase`.
2. `js/productos.js` → declara global `var products`.
3. `js/nova-invoice-logo.js` → declara global `const NOVA_FACTURA_BASE64`.
4. `js/admin-db.js` → declara IIFE `const NovaDB` (siembra inventario inicial desde `products`).
5. `js/admin-supabase.js` → declara IIFE `const NovaSupabase` (**envuelve métodos de `window.NovaDB`**; requiere `NovaDB` cargado previamente).
6. `js/admin-users.js` → declara IIFE `const NovaUsers` (registra eventos vía `NovaDB.logSecurityEvent`).
7. `js/admin-reports.js` → declara IIFE `const NovaReports` y `window.NovaReports` (lee `NovaDB`).
8. `js/fiscal-printer.js` → declara IIFE `const impresoraFiscalService` y `window.impresoraFiscalService` (puente HKA80 en `localhost:8085`).
9. `js/fiscal-ui.js` → declara IIFE `const NovaFiscalUI` y `window.NovaFiscalUI` (controlador del apartado dedicado Facturación Fiscal).
10. `js/pos-printing.js` → funciones globales de impresión térmica 58 mm (`generateInvoiceDocument`, `buildThermal58mmHTML`, `printThermalReceipt`).
11. `js/admin-app.js` → funciones globales invocadas por atributos inline (`onclick`, `oninput`, `onkeydown`) en `index.html`.

---

## 4. Data Architecture & Supabase

### Catálogo Estático (`js/productos.js`) vs. Dinámico (Supabase)
- **Estático (`productos.js`):** Array `var products` con ítems simples (`id`, `name`, `category`, `model`, `desc`, `costoCompra`, `images: ["productos/SKU.webp"]`, `specs`) y agrupados con `variants: [{ id, name, costoCompra }, ...]` donde cada variante tiene su SKU único.
- **Dinámico (`localStorage` + Supabase):** Stock real, costos actualizados, utilidades, ofertas temporales, códigos inhabilitados (`inhabilitado: true` / `activo: false`), tasas cambiarias, ventas, compras, turnos y Kardex.

### Esquema Supabase (`supabase_schema.sql` — 10 tablas en `public`, todas en `supabase_realtime`)
- `productos` (`id PK`, `parent_id`, `nombre`, `categoria`, `modelo`, `descripcion`, `costo_compra`, `precio_novacliente`, `imagenes JSONB`, `specs JSONB`, `stock`, `stock_minimo`, `ubicacion`, `activo`).
- `clientes` (`id PK`, `nombre`, `rif`, `telefono`, `direccion`, `tipo`, `notas`).
- `pedidos_mostrador` (`id PK`, `estacion`, `vendedor`, `cliente JSONB`, `items JSONB`, `tipo_precio`, `total_usd`, `total_bs`, `estado`).
- `ventas` (`id PK`, `timestamp`, `fecha_str`, `hora_str`, `cliente JSONB`, `items JSONB`, `tipo_precio`, `tipo_documento`, `tasa_bcv`, `total_usd`, `total_bs`, `metodos_pago JSONB`, `monto_pagado_*`, `vuelto_*`, `vendedor`, `cajero`).
- `turnos_caja` (`id PK`, `fecha_apertura`, `fecha_cierre`, `monto_inicial_*`, `estado`, `ventas_ids JSONB`, `egresos_ids JSONB`, `arqueo_fisico JSONB` con `resumenCierre` embebido).
- `egresos` (`id PK`, `timestamp`, `fecha_str`, `concepto`, `categoria`, `monto_usd`, `monto_bs`, `metodo_pago`).
- `proveedores` (`id PK`, `razon_social`, `rif`, `telefono`, `contacto`, `rubro`).
- `compras` (`id PK`, `timestamp`, `fecha_str`, `proveedor_id`, `proveedor_nombre`, `factura_numero`, `items JSONB`, `total_usd`, `notas`).
- `movimientos_stock` (`id BIGSERIAL PK`, `producto_id`, `new_stock`, `reason`, `created_at`).
- `configuracion` (`id PK`, `tasa_bcv`, `tasa_interna`, `porcentaje_utilidad`, `porcentaje_iva`, `empresa_*`).

### Flujo de Datos y Reglas de Negocio
- **Mutación única:** `admin-app.js` muta vía `NovaDB` (claves `nova_erp_*` en `localStorage`); `NovaSupabase` intercepta escrituras, encola en `nova_supabase_offline_queue`, sincroniza con Supabase y emite `BroadcastChannel` (cerrando el canal tras publicar).
- **Precios duales USD/Bs:** `Tasa Interna` calcula precio en Bs; `Tasa BCV` convierte a `Público BCV (USD)` y rige facturas en moneda nacional. `NovaClientes USD` aplica sobre pagos en divisas.
- **Venta al Mayor (5%):** Aplica solo a repuestos elegibles; `isProductExcludedFromWholesale()` bloquea equipos completos por prefijo SKU (`AIR`, `NEV`, `LVT`, `LAV`, `CAV`, `SEC`, `COC`), nombre o categoría de electrodomésticos.
- **Identidad CRM:** RIF/Cédula con selector `V-`/`J-`/`E-`/`G-` (mínimo 5 dígitos) y teléfonos con guion automático (`04XX-XXXXXXX`).

---

## 5. Auth & Admin Boundaries

- **Estaciones en `js/admin-users.js`:**
  - `MASTER` (`role: 'admin'`) y `VENTAS01`–`VENTAS03` (`role: 'seller'`): autentican mediante **Supabase Auth** (`signInWithPassword` con JWT y `app_metadata.role`, sin contraseñas ni PINs hardcodeados en el código).
  - Sesión en `sessionStorage` (`nova_auth_session`) y estación en `localStorage` (`nova_active_station`).
- **Frontera en Supabase (RLS estricta por rol en `supabase_schema.sql`):**
  - Función `public.nova_jwt_role()` lee `app_metadata.role` del JWT.
  - `anon` (Web Pública): lectura de `productos` activos y `configuracion`; lectura/creación/actualización controlada en `clientes`.
  - `seller` (`VENTAS01`–`03`): lectura de `productos`/`configuracion` + operación en `clientes` y `pedidos_mostrador`.
  - `admin` (`MASTER`): acceso total a las 10 tablas (incluyendo `ventas`, `turnos_caja`, `egresos`, `proveedores`, `compras`, `movimientos_stock`).

---

## 6. Architectural Invariants (Do / Don't)

### DO
- **Respetar el orden de `<script>`** en `index.html` (`supabase-js` → `productos.js` → `nova-invoice-logo.js` → `admin-db.js` → `admin-supabase.js` → `admin-users.js` → `admin-reports.js` → `admin-app.js`).
- **Mutar estado exclusivamente mediante `NovaDB`** para preservar la cola offline y los hooks de `NovaSupabase`.
- **Validar SKUs en mayúsculas** (`/^[A-Z]{3}-?\d{3}$/`) sin sobrescribir códigos existentes, y sincronizar cualquier cambio de `variants` con `NOVA-RefriMotors-WebPage-System/js/productos.js`.
- **Excluir productos inhabilitados** (`inhabilitado || activo === false`) en POS, búsqueda, KPIs, valoración de inventario y reportes.
- **Usar iconos SVG en línea** en toda la UI y escapar HTML dinámico (`_escHtml`, `_escAttr`).
- **Aislar pruebas E2E** bloqueando el host de Supabase (`--host-resolver-rules`) para no escribir datos de prueba en producción.

### DON'T
- **NO usar `import`/`export` ES modules** ni romper funciones globales usadas por atributos inline en `index.html`.
- **NO guardar binarios** (PDF, Excel, imágenes base64 de comprobantes) en Supabase; reconstruir desde JSON estructurado.
- **NO contabilizar ajustes directos a 0 (`tipo: 'ajuste_cero'`)** como pérdidas en `generateMermasAjustes()`.
- **NO leer archivos masivos completos** (`index.html`, `admin-app.js`, `productos.js`) ni escanear `productos/`.
