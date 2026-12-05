-- ==============================================================================
-- NOVA REFRIMOTORS - MIGRACIÓN DE SEGURIDAD RLS (EJECUTAR EN SUPABASE SQL EDITOR)
-- Reemplaza las políticas abiertas por control de acceso estricto por rol (JWT).
-- ==============================================================================

-- 1. Eliminar políticas abiertas heredadas
DROP POLICY IF EXISTS "Permitir todo en productos" ON productos;
DROP POLICY IF EXISTS "Permitir todo en clientes" ON clientes;
DROP POLICY IF EXISTS "Permitir todo en pedidos_mostrador" ON pedidos_mostrador;
DROP POLICY IF EXISTS "Permitir todo en ventas" ON ventas;
DROP POLICY IF EXISTS "Permitir todo en turnos_caja" ON turnos_caja;
DROP POLICY IF EXISTS "Permitir todo en egresos" ON egresos;
DROP POLICY IF EXISTS "Permitir todo en proveedores" ON proveedores;
DROP POLICY IF EXISTS "Permitir todo en compras" ON compras;
DROP POLICY IF EXISTS "Permitir todo en movimientos_stock" ON movimientos_stock;
DROP POLICY IF EXISTS "Permitir todo en configuracion" ON configuracion;

-- 2. Función auxiliar para leer el rol desde app_metadata (no modificable por el cliente)
CREATE OR REPLACE FUNCTION public.nova_jwt_role()
RETURNS TEXT
LANGUAGE sql
STABLE
AS $$
    SELECT COALESCE(auth.jwt() -> 'app_metadata' ->> 'role', '');
$$;

-- 3. Asegurar RLS activo en las 10 tablas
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

-- 4. Limpiar posibles políticas nuevas previas para hacer el script re-ejecutable
DROP POLICY IF EXISTS "anon_select_productos_activos" ON productos;
DROP POLICY IF EXISTS "erp_select_productos" ON productos;
DROP POLICY IF EXISTS "admin_all_productos" ON productos;
DROP POLICY IF EXISTS "anon_select_configuracion" ON configuracion;
DROP POLICY IF EXISTS "erp_select_configuracion" ON configuracion;
DROP POLICY IF EXISTS "admin_all_configuracion" ON configuracion;
DROP POLICY IF EXISTS "anon_select_clientes" ON clientes;
DROP POLICY IF EXISTS "anon_insert_clientes" ON clientes;
DROP POLICY IF EXISTS "anon_update_clientes" ON clientes;
DROP POLICY IF EXISTS "erp_select_clientes" ON clientes;
DROP POLICY IF EXISTS "erp_insert_clientes" ON clientes;
DROP POLICY IF EXISTS "erp_update_clientes" ON clientes;
DROP POLICY IF EXISTS "admin_delete_clientes" ON clientes;
DROP POLICY IF EXISTS "erp_select_pedidos" ON pedidos_mostrador;
DROP POLICY IF EXISTS "erp_insert_pedidos" ON pedidos_mostrador;
DROP POLICY IF EXISTS "erp_update_pedidos" ON pedidos_mostrador;
DROP POLICY IF EXISTS "admin_delete_pedidos" ON pedidos_mostrador;
DROP POLICY IF EXISTS "admin_all_ventas" ON ventas;
DROP POLICY IF EXISTS "admin_all_turnos_caja" ON turnos_caja;
DROP POLICY IF EXISTS "admin_all_egresos" ON egresos;
DROP POLICY IF EXISTS "admin_all_proveedores" ON proveedores;
DROP POLICY IF EXISTS "admin_all_compras" ON compras;
DROP POLICY IF EXISTS "admin_all_movimientos_stock" ON movimientos_stock;

-- 5. Políticas de Web Pública (anon) y ERP (authenticated con app_metadata.role)
CREATE POLICY "anon_select_productos_activos" ON productos
    FOR SELECT TO anon USING (activo = true);
CREATE POLICY "erp_select_productos" ON productos
    FOR SELECT TO authenticated USING (public.nova_jwt_role() IN ('admin', 'seller'));
CREATE POLICY "admin_all_productos" ON productos
    FOR ALL TO authenticated
    USING (public.nova_jwt_role() = 'admin')
    WITH CHECK (public.nova_jwt_role() = 'admin');

CREATE POLICY "anon_select_configuracion" ON configuracion
    FOR SELECT TO anon USING (true);
CREATE POLICY "erp_select_configuracion" ON configuracion
    FOR SELECT TO authenticated USING (public.nova_jwt_role() IN ('admin', 'seller'));
CREATE POLICY "admin_all_configuracion" ON configuracion
    FOR ALL TO authenticated
    USING (public.nova_jwt_role() = 'admin')
    WITH CHECK (public.nova_jwt_role() = 'admin');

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

-- ==============================================================================
-- NOTA: Tras ejecutar este script, crea los usuarios del ERP en:
--   Supabase Dashboard -> Authentication -> Users -> Add user
-- Y asigna su app_metadata (Raw App Meta Data) en SQL o Dashboard:
--   MASTER:   {"role": "admin", "station": "MASTER"}
--   VENTAS01: {"role": "seller", "station": "VENTAS01"}
--   VENTAS02: {"role": "seller", "station": "VENTAS02"}
--   VENTAS03: {"role": "seller", "station": "VENTAS03"}
-- ==============================================================================
