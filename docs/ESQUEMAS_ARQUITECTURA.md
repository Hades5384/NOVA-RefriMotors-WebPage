# Esquemas Didácticos de Arquitectura — Ecosistema NOVA RefriMotors

Guía visual anotada de cómo funcionan y se relacionan todos los archivos de **NOVA RefriMotors** entre sus dos proyectos: el **ERP / POS Administrativo** (`NOVA-RefriMotors-WebPage`) y la **Web Pública / Catálogo** (`NOVA-RefriMotors-WebPage-System`).

---

## 1. Mapa General del Ecosistema (Los Dos Proyectos y la Nube)

Este diagrama muestra cómo se comunican ambos repositorios sin acoplarse directamente en código, usando **Supabase** como puente central y manteniendo `js/productos.js` como catálogo semilla espejo.

```mermaid
flowchart LR
    subgraph ERP["NOVA-RefriMotors-WebPage (ERP / POS Interno)"]
        ERP_UI["index.html + admin-app.js\n(Interfaz POS, Inventario, Caja, Compras)"]
        ERP_DB["admin-db.js (NovaDB)\nMotor Local-First en localStorage"]
        ERP_SYNC["admin-supabase.js (NovaSupabase)\nHooks, Cola Offline y Realtime"]
        ERP_PROD["js/productos.js\nCatalogo Semilla (5,846 lineas)"]
        ERP_UI -->|"Muta datos"| ERP_DB
        ERP_DB -->|"Interceptado por"| ERP_SYNC
        ERP_PROD -.->|"Siembra inicial"| ERP_DB
    end

    subgraph CLOUD["Supabase Cloud (PostgreSQL + Realtime)"]
        TBL_CFG[("configuracion\nTasas BCV / Interna, IVA, Utilidad")]
        TBL_PROD[("productos\nStock, Costos, Ofertas, Activo/Inhabilitado")]
        TBL_CLI[("clientes\nCRM V- / J- y Telefonos")]
        TBL_OPS[("ventas, pedidos_mostrador, turnos_caja,\negrasos, compras, proveedores, movimientos_stock")]
    end

    subgraph WEB["NOVA-RefriMotors-WebPage-System (Web Publica)"]
        WEB_IDX["index.html + logica-carrusel.js\nLanding de Marcas"]
        WEB_CAT["catalog.html + logica-index.js\nCatalogo Publico y Carrito WhatsApp"]
        WEB_PROD["js/productos.js\nCopia Espejo del Catalogo"]
        WEB_PROD -.->|"Carga base"| WEB_CAT
    end

    ERP_SYNC <-->|"Lee y Escribe (Sync + Realtime)"| TBL_CFG
    ERP_SYNC <-->|"Lee y Escribe (Sync + Realtime)"| TBL_PROD
    ERP_SYNC <-->|"Lee y Escribe (Sync + Realtime)"| TBL_CLI
    ERP_SYNC <-->|"Lee y Escribe (Sync + Realtime)"| TBL_OPS

    TBL_CFG -->|"Lee tasas y %"| WEB_CAT
    TBL_PROD -->|"Lee overrides e inhabilitados"| WEB_CAT
    TBL_CLI <-->|"Lookup por RIF y Registro"| WEB_CAT
```

> [!NOTE]
> **Lectura rápida:** La Web Pública **nunca** toca las tablas operativas internas (`ventas`, `turnos_caja`, `compras`, `egresos`, `pedidos_mostrador`). Solo consulta tasas y productos activos para mostrar precios correctos, y sincroniza fichas de clientes en `clientes`.

---

## 2. Orden de Carga de Scripts y Ámbito Global (`<script>`)

Como ninguno de los dos proyectos usa bundler ni `import`/`export`, el navegador ejecuta los archivos secuencialmente compartiendo variables en `window`. **Alterar este orden rompe la inicialización.**

```mermaid
flowchart TD
    subgraph ERP_LOAD["Orden en NOVA-RefriMotors-WebPage/index.html"]
        E1["1. CDN @supabase/supabase-js@2\nExpone: window.supabase"]
        E2["2. js/productos.js\nExpone: var products (catalogo base)"]
        E3["3. js/nova-invoice-logo.js\nExpone: const NOVA_FACTURA_BASE64"]
        E4["4. js/admin-db.js\nExpone: NovaDB (lee products al iniciar)"]
        E5["5. js/admin-supabase.js\nExpone: NovaSupabase (envuelve metodos de NovaDB)"]
        E6["6. js/admin-users.js\nExpone: NovaUsers (usa NovaDB.logSecurityEvent)"]
        E7["7. js/admin-reports.js\nExpone: NovaReports (28 reportes desde NovaDB)"]
        E8["8. js/admin-app.js\nControlador UI y handlers onclick/oninput del HTML"]

        E1 --> E2 --> E3 --> E4 --> E5 --> E6 --> E7 --> E8
    end

    subgraph WEB_LOAD["Orden en NOVA-RefriMotors-WebPage-System"]
        W_L1["index.html -> js/logica-carrusel.js\n(Solo carrusel de marcas, sin Supabase)"]
        W_C1["catalog.html 1: CDN @supabase/supabase-js@2"]
        W_C2["catalog.html 2: js/productos.js (var products)"]
        W_C3["catalog.html 3: js/logica-index.js\n(_getCRMClient, syncCloudSettings, carrito)"]

        W_C1 --> W_C2 --> W_C3
    end
```

> [!IMPORTANT]
> **Regla crítica:** `admin-supabase.js` hace *monkey-patch* sobre los métodos de `window.NovaDB` (por ejemplo `registerSale`, `closeActiveShift`, `setStock`). Por eso `admin-db.js` debe cargarse antes que `admin-supabase.js`, y ambos antes que `admin-app.js`.

---

## 3. Arquitectura Híbrida Local-First y Sincronización en Tiempo Real

El ERP funciona al 100% incluso si falla internet en tienda: primero guarda en `localStorage` para respuesta instantánea en mostrador, y en paralelo sincroniza con otras PCs vía Supabase y con otras pestañas locales vía `BroadcastChannel`.

```mermaid
sequenceDiagram
    participant UI as "admin-app.js (UI Caja / POS)"
    participant DB as "admin-db.js (NovaDB)"
    participant LS as "localStorage (nova_erp_*)"
    participant SUPA as "admin-supabase.js (NovaSupabase)"
    participant CLOUD as "Supabase Cloud + Realtime"
    participant PC2 as "Otra PC / Pestana"

    UI->>DB: "Llama mutacion (ej. registerSale / setStock)"
    DB->>LS: "Guarda al instante en localStorage"
    DB-->>UI: "Respuesta inmediata (0 ms de espera)"
    Note over DB,SUPA: "El hook de NovaSupabase intercepta la llamada"
    SUPA->>LS: "Encola en nova_supabase_offline_queue"

    alt Hay conexion a Internet
        SUPA->>CLOUD: "Upsert en PostgreSQL"
        CLOUD-->>SUPA: "Confirmacion OK (limpia cola)"
        CLOUD-->>PC2: "Evento postgres_changes (Realtime)"
        SUPA->>PC2: "BroadcastChannel (si es otra pestana local) y .close()"
        PC2->>PC2: "Actualiza cache local y re-renderiza vista"
    else Sin Internet (Modo Local)
        SUPA->>UI: "Indicador: Modo Local (N pendientes)"
        Note over SUPA,CLOUD: "Al volver la red o cada 3-8 s reintenta la cola"
    end
```

---

## 4. Flujo Operativo en Tienda: Mostrador → Caja → Cortes Z → Reportes

Así viaja una operación real desde que el asesor atiende en mostrador hasta que se cierra el turno y se generan los reportes fiscales y administrativos.

```mermaid
flowchart LR
    subgraph MOSTRADOR["Estaciones VENTAS01 / 02 / 03"]
        M1["Buscar o Escanear SKU\n(Enter en posSearchInput)"]
        M2["Agregar S/N opcional y\nEvaluar Mayor (5% solo repuestos)"]
        M3["Enviar a Caja\n(sendOrderToMaster)"]
        M1 --> M2 --> M3
    end

    subgraph PUENTE["Cola Compartida"]
        PED[("pedidos_mostrador\n(PED-V01-XXXX)")]
    end

    subgraph CAJA["Estacion MASTER (Caja Principal)"]
        C1["Recibir Pedido o Venta Directa"]
        C2["Cobrar (Divisas / Bs / Pago Movil / Zelle)\nRegistrar Referencia"]
        C3["Emitir Factura / Nota / Presupuesto\nImprimir Ticket 58mm (con S/N)"]
        C4["Arqueo y Cierre de Turno (Corte Z)\nConciliacion de Referencias + resumenCierre"]
        C1 --> C2 --> C3 --> C4
    end

    subgraph REPORTES["admin-reports.js (NovaReports)"]
        R1["28 Reportes en 6 Areas\n(Libro Ventas/Compras SENIAT, Kardex,\nMermas excluyendo ajuste_cero, Auditoria)"]
        R2["Exportacion Excel (.xls) y PDF"]
        R1 --> R2
    end

    M3 -->|"Sube pedido"| PED
    PED -->|"Pull Realtime"| C1
    C3 -->|"Descuenta stock y guarda venta"| R1
    C4 -->|"Guarda historial permanente"| R1
```

---

## 5. Modelo de Datos en Supabase (`supabase_schema.sql`)

Las **10 tablas** viven en el esquema `public` y están publicadas en `supabase_realtime`. Los comprobantes (facturas, compras, cierres) se guardan como datos JSON ligeros para reconstruirse bajo demanda sin almacenar PDFs ni imágenes pesadas.

```mermaid
erDiagram
    productos {
        text id PK
        text parent_id
        text nombre
        text categoria
        numeric costo_compra
        numeric precio_novacliente
        jsonb specs
        int stock
        boolean activo
    }
    movimientos_stock {
        bigint id PK
        text producto_id
        int new_stock
        text reason
    }
    clientes {
        text id PK
        text nombre
        text rif
        text telefono
        text tipo
    }
    pedidos_mostrador {
        text id PK
        text estacion
        jsonb cliente
        jsonb items
        text estado
    }
    ventas {
        text id PK
        bigint timestamp
        jsonb cliente
        jsonb items
        text tipo_documento
        numeric tasa_bcv
        numeric total_usd
        jsonb metodos_pago
        text cajero
    }
    turnos_caja {
        text id PK
        text fecha_apertura
        text fecha_cierre
        text estado
        jsonb ventas_ids
        jsonb egresos_ids
        jsonb arqueo_fisico
    }
    egresos {
        text id PK
        text concepto
        numeric monto_usd
        numeric monto_bs
    }
    proveedores {
        text id PK
        text razon_social
        text rif
    }
    compras {
        text id PK
        text proveedor_id
        text factura_numero
        jsonb items
        numeric total_usd
    }
    configuracion {
        text id PK
        numeric tasa_bcv
        numeric tasa_interna
        numeric porcentaje_utilidad
        numeric porcentaje_iva
    }

    productos ||--o{ movimientos_stock : "registra Kardex"
    clientes ||--o{ pedidos_mostrador : "solicita"
    clientes ||--o{ ventas : "compra"
    proveedores ||--o{ compras : "abastece"
    turnos_caja ||--o{ ventas : "agrupa ventas_ids"
    turnos_caja ||--o{ egresos : "agrupa egresos_ids"
```

---

## 6. Frontera de Autenticación, Roles y Seguridad

Este esquema resume qué puede hacer cada usuario en la aplicación y dónde reside realmente el control de acceso hoy.

```mermaid
flowchart TD
    USER["Usuario / Visitante"] --> CHOICE{"Proyecto"}

    CHOICE -->|"Web Publica (catalog.html)"| PUB["Sin login administrativo\nSolo sesion ligera de cliente en localStorage"]
    PUB --> PUB_PERM["Puede:\n- Ver catalogo activo y precios BCV/Divisas\n- Auto-hidratar datos por RIF\n- Armar carrito y enviar pedido por WhatsApp"]

    CHOICE -->|"ERP / POS (index.html)"| GATE["NovaUsers (admin-users.js)\nAuth cliente en sessionStorage + PIN"]
    GATE -->|"MASTER (Admin)"| ADM["Permisos Totales:\nCobrar, Anular, Inventario, Ajuste Existencias,\nCompras, Caja/Cierre Z, 28 Reportes, Tasas"]
    GATE -->|"VENTAS01 / 02 / 03"| VEN["Permisos Restringidos:\nPOS, Presupuestos, Enviar Pedido a MASTER, CRM\n(Bloqueado en Cobro, Inventario, Caja y Compras)"]

    ADM --> RLS["Supabase RLS (supabase_schema.sql)\nActual: Politicas abiertas FOR ALL (true)\nFuturo recomendado: Supabase Auth + RLS por JWT"]
    VEN --> RLS
    PUB_PERM --> RLS
```

> [!WARNING]
> **Nota de arquitectura:** Actualmente la separación entre `MASTER`, `VENTAS` y la Web Pública se hace en el código del frontend (`NovaUsers` en el ERP y consultas acotadas en `logica-index.js`). En la base de datos Supabase las políticas RLS siguen abiertas para la clave `publishable` del navegador.
