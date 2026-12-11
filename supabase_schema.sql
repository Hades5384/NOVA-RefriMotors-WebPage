-- ==============================================================================
-- NOVA REFRIMOTORS ERP - ESQUEMA DE BASE DE DATOS SUPABASE (PostgreSQL)
-- Copia y pega todo este código en el SQL Editor de tu proyecto Supabase y presiona RUN.
-- ==============================================================================

-- 1. TABLA: PRODUCTOS Y EXISTENCIAS
CREATE TABLE IF NOT EXISTS productos (
    id TEXT PRIMARY KEY,
    parent_id TEXT,
    nombre TEXT NOT NULL,
    categoria TEXT DEFAULT 'General',
    modelo TEXT,
    descripcion TEXT,
    costo_compra NUMERIC(12,2) DEFAULT 0.00,
    precio_novacliente NUMERIC(12,2) DEFAULT 0.00,
    imagenes JSONB DEFAULT '[]'::jsonb,
    specs JSONB DEFAULT '{}'::jsonb,
    stock INTEGER DEFAULT 0,
    stock_minimo INTEGER DEFAULT 3,
    ubicacion TEXT DEFAULT 'Almacén Central',
    activo BOOLEAN DEFAULT true,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- 2. TABLA: CLIENTES Y TALLERES (CRM)
CREATE TABLE IF NOT EXISTS clientes (
    id TEXT PRIMARY KEY,
    nombre TEXT NOT NULL,
    rif TEXT NOT NULL,
    telefono TEXT,
    direccion TEXT,
    tipo TEXT DEFAULT 'publico', -- 'publico' | 'novacliente'
    notas TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- 3. TABLA: PEDIDOS DE MOSTRADOR EN ESPERA (Comunicación VENTAS01/02/03 -> MASTER)
CREATE TABLE IF NOT EXISTS pedidos_mostrador (
    id TEXT PRIMARY KEY,
    estacion TEXT NOT NULL,      -- 'VENTAS01' | 'VENTAS02' | 'VENTAS03'
    vendedor TEXT NOT NULL,
    cliente JSONB NOT NULL,
    items JSONB NOT NULL,
    tipo_precio TEXT DEFAULT 'publico',
    total_usd NUMERIC(12,2) DEFAULT 0.00,
    total_bs NUMERIC(12,2) DEFAULT 0.00,
    estado TEXT DEFAULT 'pendiente', -- 'pendiente' | 'atendido' | 'descartado'
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 4. TABLA: VENTAS Y COMPROBANTES FISCALES/DESPACHO
CREATE TABLE IF NOT EXISTS ventas (
    id TEXT PRIMARY KEY,
    timestamp BIGINT,
    fecha_str TEXT,
    hora_str TEXT,
    cliente JSONB,
    items JSONB,
    tipo_precio TEXT,
    tipo_documento TEXT,         -- 'factura' | 'nota_entrega' | 'presupuesto'
    numero_fiscal TEXT,
    tasa_bcv NUMERIC(12,2),
    total_usd NUMERIC(12,2),
    total_bs NUMERIC(12,2),
    metodos_pago JSONB,
    monto_pagado_usd NUMERIC(12,2),
    monto_pagado_bs NUMERIC(12,2),
    vuelto_usd NUMERIC(12,2),
    vuelto_bs NUMERIC(12,2),
    vendedor TEXT,               -- Estación que originó el pedido (VENTAS01, etc.)
    cajero TEXT DEFAULT 'MASTER', -- Usuario que cobró y emitió
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 5. TABLA: TURNOS Y CIERRES DE CAJA (ARQUEO X / Z)
CREATE TABLE IF NOT EXISTS turnos_caja (
    id TEXT PRIMARY KEY,
    fecha_apertura TEXT,
    fecha_cierre TEXT,
    monto_inicial_usd NUMERIC(12,2) DEFAULT 0.00,
    monto_inicial_bs NUMERIC(12,2) DEFAULT 0.00,
    estado TEXT DEFAULT 'abierto',
    ventas_ids JSONB DEFAULT '[]'::jsonb,
    egresos_ids JSONB DEFAULT '[]'::jsonb,
    arqueo_fisico JSONB,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 6. TABLA: GASTOS Y EGRESOS DE CAJA
CREATE TABLE IF NOT EXISTS egresos (
    id TEXT PRIMARY KEY,
    timestamp BIGINT,
    fecha_str TEXT,
    concepto TEXT NOT NULL,
    categoria TEXT,
    monto_usd NUMERIC(12,2) DEFAULT 0.00,
    monto_bs NUMERIC(12,2) DEFAULT 0.00,
    metodo_pago TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 7. TABLA: PROVEEDORES
CREATE TABLE IF NOT EXISTS proveedores (
    id TEXT PRIMARY KEY,
    razon_social TEXT NOT NULL,
    rif TEXT NOT NULL,
    telefono TEXT,
    contacto TEXT,
    rubro TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 8. TABLA: COMPRAS A PROVEEDORES
CREATE TABLE IF NOT EXISTS compras (
    id TEXT PRIMARY KEY,
    timestamp BIGINT,
    fecha_str TEXT,
    proveedor_id TEXT,
    proveedor_nombre TEXT,
    factura_numero TEXT,
    items JSONB,
    total_usd NUMERIC(12,2) DEFAULT 0.00,
    notas TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 9. TABLA: AUDITORÍA DE MOVIMIENTOS DE STOCK (Kardex)
CREATE TABLE IF NOT EXISTS movimientos_stock (
    id BIGSERIAL PRIMARY KEY,
    producto_id TEXT NOT NULL,
    new_stock INTEGER NOT NULL,
    reason TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 10. TABLA: CONFIGURACIÓN GENERAL Y TASA OFICIAL BCV
CREATE TABLE IF NOT EXISTS configuracion (
    id TEXT PRIMARY KEY,
    tasa_bcv NUMERIC DEFAULT 915.75,
    tasa_interna NUMERIC DEFAULT 1050,
    porcentaje_utilidad NUMERIC DEFAULT 1.30,
    porcentaje_iva NUMERIC DEFAULT 1.16,
    empresa_nombre TEXT DEFAULT 'NOVA RefriMotors',
    empresa_rif TEXT DEFAULT 'J504401994',
    empresa_telefono TEXT DEFAULT '+58 424-6192394',
    empresa_direccion TEXT DEFAULT 'Galpón al lado del Estacionamiento Centro Clínico, Av. Carabobo, Cabimas 4013, Zulia',
    empresa_lema TEXT DEFAULT 'Tu aliado estratégico en repuestos de refrigeración',
    empresa_email TEXT,
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- ==============================================================================
-- HABILITAR POLÍTICAS RLS ESTRICTAS POR ROL (Supabase Auth + app_metadata)
-- - anon (Web Pública): solo lectura de productos activos y configuracion; CRM clientes
-- - authenticated (app_metadata.role = 'seller'): lectura catálogo/tasas + clientes + pedidos_mostrador
-- - authenticated (app_metadata.role = 'admin'): control total sobre las 10 tablas
-- ==============================================================================
ALTER TABLE productos ENABLE ROW LEVEL SECURITY;
ALTER TABLE clientes ENABLE ROW LEVEL SECURITY;
ALTER TABLE pedidos_mostrador ENABLE ROW LEVEL SECURITY;
ALTER TABLE ventas ENABLE ROW LEVEL SECURITY;
ALTER TABLE turnos_caja ENABLE ROW LEVEL SECURITY;
ALTER TABLE egresos ENABLE ROW LEVEL SECURITY;
ALTER TABLE proveedores ENABLE ROW LEVEL SECURITY;
ALTER TABLE compras ENABLE ROW LEVEL SECURITY;
ALTER TABLE movimientos_stock ENABLE ROW LEVEL SECURITY;
ALTER TABLE configuracion ENABLE ROW LEVEL SECURITY;

-- Función auxiliar SQL (SECURITY INVOKER) para leer el rol inmutable desde app_metadata del JWT
CREATE OR REPLACE FUNCTION public.nova_jwt_role()
RETURNS TEXT
LANGUAGE sql
STABLE
AS $$
    SELECT COALESCE(auth.jwt() -> 'app_metadata' ->> 'role', '');
$$;

-- 1. PRODUCTOS: público lee activos; seller lee todos; admin escribe
CREATE POLICY "anon_select_productos_activos" ON productos
    FOR SELECT TO anon USING (activo = true);
CREATE POLICY "erp_select_productos" ON productos
    FOR SELECT TO authenticated USING (public.nova_jwt_role() IN ('admin', 'seller'));
CREATE POLICY "admin_all_productos" ON productos
    FOR ALL TO authenticated
    USING (public.nova_jwt_role() = 'admin')
    WITH CHECK (public.nova_jwt_role() = 'admin');

-- 2. CONFIGURACION: público y seller leen; admin escribe
CREATE POLICY "anon_select_configuracion" ON configuracion
    FOR SELECT TO anon USING (true);
CREATE POLICY "erp_select_configuracion" ON configuracion
    FOR SELECT TO authenticated USING (public.nova_jwt_role() IN ('admin', 'seller'));
CREATE POLICY "admin_all_configuracion" ON configuracion
    FOR ALL TO authenticated
    USING (public.nova_jwt_role() = 'admin')
    WITH CHECK (public.nova_jwt_role() = 'admin');

-- 3. CLIENTES (CRM): público y seller leen/crean/actualizan; admin control total
CREATE POLICY "anon_select_clientes" ON clientes
    FOR SELECT TO anon USING (true);
CREATE POLICY "anon_insert_clientes" ON clientes
    FOR INSERT TO anon WITH CHECK (true);
CREATE POLICY "anon_update_clientes" ON clientes
    FOR UPDATE TO anon USING (true) WITH CHECK (true);
CREATE POLICY "erp_select_clientes" ON clientes
    FOR SELECT TO authenticated USING (public.nova_jwt_role() IN ('admin', 'seller'));
CREATE POLICY "erp_insert_clientes" ON clientes
    FOR INSERT TO authenticated WITH CHECK (public.nova_jwt_role() IN ('admin', 'seller'));
CREATE POLICY "erp_update_clientes" ON clientes
    FOR UPDATE TO authenticated
    USING (public.nova_jwt_role() IN ('admin', 'seller'))
    WITH CHECK (public.nova_jwt_role() IN ('admin', 'seller'));
CREATE POLICY "admin_delete_clientes" ON clientes
    FOR DELETE TO authenticated USING (public.nova_jwt_role() = 'admin');

-- 4. PEDIDOS_MOSTRADOR: seller y admin leen/crean/actualizan; admin elimina
CREATE POLICY "erp_select_pedidos" ON pedidos_mostrador
    FOR SELECT TO authenticated USING (public.nova_jwt_role() IN ('admin', 'seller'));
CREATE POLICY "erp_insert_pedidos" ON pedidos_mostrador
    FOR INSERT TO authenticated WITH CHECK (public.nova_jwt_role() IN ('admin', 'seller'));
CREATE POLICY "erp_update_pedidos" ON pedidos_mostrador
    FOR UPDATE TO authenticated
    USING (public.nova_jwt_role() IN ('admin', 'seller'))
    WITH CHECK (public.nova_jwt_role() IN ('admin', 'seller'));
CREATE POLICY "admin_delete_pedidos" ON pedidos_mostrador
    FOR DELETE TO authenticated USING (public.nova_jwt_role() = 'admin');

-- 5. TABLAS PRIVADAS DE ADMINISTRACIÓN / CAJA: exclusivamente admin (MASTER)
CREATE POLICY "admin_all_ventas" ON ventas
    FOR ALL TO authenticated USING (public.nova_jwt_role() = 'admin') WITH CHECK (public.nova_jwt_role() = 'admin');
CREATE POLICY "admin_all_turnos_caja" ON turnos_caja
    FOR ALL TO authenticated USING (public.nova_jwt_role() = 'admin') WITH CHECK (public.nova_jwt_role() = 'admin');
CREATE POLICY "admin_all_egresos" ON egresos
    FOR ALL TO authenticated USING (public.nova_jwt_role() = 'admin') WITH CHECK (public.nova_jwt_role() = 'admin');
CREATE POLICY "admin_all_proveedores" ON proveedores
    FOR ALL TO authenticated USING (public.nova_jwt_role() = 'admin') WITH CHECK (public.nova_jwt_role() = 'admin');
CREATE POLICY "admin_all_compras" ON compras
    FOR ALL TO authenticated USING (public.nova_jwt_role() = 'admin') WITH CHECK (public.nova_jwt_role() = 'admin');
CREATE POLICY "admin_all_movimientos_stock" ON movimientos_stock
    FOR ALL TO authenticated USING (public.nova_jwt_role() = 'admin') WITH CHECK (public.nova_jwt_role() = 'admin');

-- Habilitar publicación Realtime para cambios de base de datos en vivo entre PCs
DO $$
DECLARE tbl TEXT;
BEGIN
    FOREACH tbl IN ARRAY ARRAY['productos','clientes','pedidos_mostrador','ventas','turnos_caja','egresos','proveedores','compras','movimientos_stock','configuracion']
    LOOP
        BEGIN
            EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE %I', tbl);
        EXCEPTION WHEN duplicate_object THEN NULL;
        END;
    END LOOP;
END $$;
