# AGENTS.md — NOVA-RefriMotors WebPage (ERP / POS)

Este archivo define las reglas operativas obligatorias para cualquier agente de IA que trabaje en este repositorio. El objetivo principal es **maximizar la precisión con el mínimo consumo de tokens**.

---

## 1. Mapa del Proyecto (Contexto Base)

- `ARCHITECTURE.md`: **Fuente de verdad estructural.** Léelo primero para entender módulos, orden de carga de scripts, flujo `NovaDB → NovaSupabase` y reglas invariantes.
- `index.html` (~301 KB, ~4,167 líneas): Marcado HTML de la SPA (vistas, tablas y modales). **PROHIBIDO leerlo completo.**
- `js/admin-app.js` (~430 KB, ~9,300 líneas): Controlador principal de UI (POS, inventario, caja, compras, impresión térmica). **Archivo más pesado. PROHIBIDO leerlo completo.**
- `js/productos.js` (~376 KB, ~5,846 líneas): Catálogo estático semilla (`var products = [...]`). **PROHIBIDO leerlo completo** (lee solo líneas puntuales vía búsqueda).
- `js/admin-db.js`, `js/admin-supabase.js`, `js/admin-users.js`, `js/admin-reports.js`, `js/nova-invoice-logo.js`: Motor local, sincronización Supabase/Realtime, auth por estación, 28 reportes y logo base64.
- `css/admin-theme.css`, `css/alertas.css`: Hojas de estilo del ERP.
- `supabase_schema.sql` (~7.2 KB): Esquema PostgreSQL (10 tablas), políticas RLS y publicación `supabase_realtime`.
- `productos/` (~700 archivos `.webp`): Imágenes por SKU. **PROHIBIDO listar o escanear este directorio.**

---

## 2. Reglas Críticas de Optimización de Tokens

1. **Cero lecturas completas de archivos grandes (`index.html`, `js/admin-app.js`, `js/productos.js`, `js/admin-reports.js`):**
   - Nunca cargues estos archivos completos en contexto.
   - Usa búsqueda dirigida (`Select-String` en PowerShell o la herramienta de búsqueda) para localizar la función, ID, clase o SKU exacto.
   - Lee únicamente un rango acotado alrededor de la coincidencia (máximo ±50 líneas).
2. **Exclusión estricta de `productos/`:**
   - No ejecutes `ls`, `Get-ChildItem`, `find`, `tree` ni búsquedas globales sobre `productos/`.
   - Si necesitas verificar una imagen, hazlo únicamente por ruta exacta (ej. `productos/SKU.webp`).
3. **Jerarquía de lectura:**
   - Paso 1: Consulta `ARCHITECTURE.md`.
   - Paso 2: Si hay cambios de datos o sincronización, consulta `supabase_schema.sql` y `js/admin-supabase.js`.
   - Paso 3: Haz búsqueda dirigida en `index.html` / `js/*.js` y lee solo el bloque afectado.
4. **Ediciones quirúrgicas:**
   - Aplica cambios mediante reemplazos parciales/diffs exactos.
   - Nunca reescribas bloques grandes ni regeneres archivos completos si solo cambia una función o regla CSS.

---

## 3. Protocolo por Tipo de Modelo y Nivel de Razonamiento

### A. Modelos Rápidos / Razonamiento Bajo (Flash, Mini, Haiku)
- **Uso ideal:** Cambios de estilos CSS, textos, ajustes de UI, correcciones puntuales de HTML/JS.
- **Directiva:** Ir directo al grano. Buscar el selector/función, aplicar el diff mínimo y reportar en 1-3 líneas qué cambió.

### B. Modelos Estándar / Razonamiento Medio (Pro, Sonnet)
- **Uso ideal:** Nuevas funcionalidades, refactorización de funciones JS, integración con Supabase, debugging moderado.
- **Directiva:** Verificar primero `ARCHITECTURE.md` y `supabase_schema.sql`. Presentar un plan breve (máx. 4 viñetas) solo si el cambio toca más de 2 módulos; de lo contrario, ejecutar directamente.

### C. Modelos de Alto Razonamiento (Thinking / Opus / o-series)
- **Uso ideal:** Bugs complejos de estado/asincronía, seguridad RLS en Supabase, optimización de rendimiento o decisiones de arquitectura.
- **Directiva:** Analizar causa raíz antes de editar. Mantener la salida final concisa: diagnóstico en 2-3 líneas + cambio quirúrgico + verificación de efectos secundarios.

---

## 4. Reglas de Código y Mantenimiento

- **Arquitectura global sin bundler:** Mantén la carga secuencial de `<script>` en `index.html` y la compatibilidad con handlers inline (`onclick`, `oninput`), salvo que el usuario solicite modularizar con bundler.
- **Base de datos:** Cualquier cambio en tablas, columnas o políticas debe reflejarse en `supabase_schema.sql` y en `js/admin-supabase.js`.
- **Sincronización con Catálogo Web:** Si cambias la estructura de `products` o `variants` en `js/productos.js`, mantén sincronizado `NOVA-RefriMotors-WebPage-System/js/productos.js`.
- **UI del ERP:** Usa únicamente iconos SVG en línea (sin emojis) y escapa todo HTML dinámico (`_escHtml`, `_escAttr`).
- **Actualización de mapa:** Si agregas una sección nueva importante, un flujo de datos o cambias la arquitectura, actualiza `ARCHITECTURE.md`.
- **Sin dependencias ocultas:** No agregues librerías externas ni CDNs sin aprobación explícita.

---

## 5. Formato de Respuesta Obligatorio

- Responde siempre en **español**, de forma directa y técnica.
- No repitas código que no haya cambiado.
- Al finalizar una tarea, resume en máximo 3 líneas:
  1. Qué se modificó (archivo y sección/líneas).
  2. Cómo verificarlo rápidamente.
  3. Riesgos o pasos pendientes (solo si existen).
