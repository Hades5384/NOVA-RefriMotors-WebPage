/**
 * ==============================================================================
 * NOVA REFRIMOTORS - CONECTOR Y SINCRONIZADOR SUPABASE (admin-supabase.js)
 * ==============================================================================
 * Capa de integración Híbrida:
 * - Local-First garantizado (Persistencia instantánea en localStorage)
 * - Sincronización en la nube con Supabase (PostgreSQL)
 * - Cola de contingencia para trabajar sin internet y sincronizar al reconectar
 * - Carga masiva inicial del catálogo de 460 productos y variantes
 * - Widget visual de estado en tiempo real (Nube Conectada / Modo Local)
 * ==============================================================================
 */

const NovaSupabase = (function () {
    const DEFAULT_CONFIG = {
        url: "https://krsahhdkxfeehyernwmf.supabase.co",
        key: "sb_publishable_4dLnKHj89ri1Z9qV0JE3mw_nRGLhxbE",
        autoSync: true,
        syncIntervalSeconds: 5
    };

    let _client = null;
    let _syncTimer = null;
    let _isSyncing = false;
    let _isOnline = navigator.onLine;
    let _broadcastChannel = null;
    let _broadcastReady = false;

    // Claves de almacenamiento local para estado de sincronización
    const STORAGE_KEY_CONFIG = 'nova_supabase_config';
    const STORAGE_KEY_QUEUE = 'nova_supabase_offline_queue';

    function _getConfig() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY_CONFIG);
            const cfg = raw ? Object.assign({}, DEFAULT_CONFIG, JSON.parse(raw)) : Object.assign({}, DEFAULT_CONFIG);
            cfg.syncIntervalSeconds = Math.min(Math.max(3, parseInt(cfg.syncIntervalSeconds) || 5), 8);
            return cfg;
        } catch (e) {
            return Object.assign({}, DEFAULT_CONFIG);
        }
    }

    function _saveConfig(cfg) {
        localStorage.setItem(STORAGE_KEY_CONFIG, JSON.stringify(cfg));
    }

    function _getQueue() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY_QUEUE);
            return raw ? JSON.parse(raw) : [];
        } catch (e) {
            return [];
        }
    }

    function _saveQueue(q) {
        localStorage.setItem(STORAGE_KEY_QUEUE, JSON.stringify(q));
        _updateUIStatus();
    }

    function _enqueue(action, table, data) {
        const queue = _getQueue();
        queue.push({
            id: 'Q-' + Date.now() + '-' + Math.random().toString(36).substr(2, 5),
            action, // 'insert' | 'update' | 'upsert'
            table,
            data,
            timestamp: Date.now()
        });
        _saveQueue(queue);
        // Intentar procesar de inmediato si hay conexión
        if (_isOnline && !_isSyncing) {
            processQueue();
        }
    }

    // ==========================================
    // 1. INICIALIZACIÓN DEL CLIENTE
    // ==========================================
    function init() {
        const cfg = _getConfig();

        if (typeof window.supabase !== 'undefined' && cfg.url && cfg.key) {
            try {
                _client = window.supabase.createClient(cfg.url, cfg.key, {
                    auth: {
                        persistSession: true,
                        autoRefreshToken: true,
                        storage: window.sessionStorage
                    }
                });
                console.log("[NovaSupabase] Cliente inicializado con sesión Auth.");
            } catch (err) {
                console.warn("[NovaSupabase] Error al inicializar cliente:", err);
                _client = null;
            }
        } else {
            console.warn("[NovaSupabase] Librería supabase-js no disponible o faltan credenciales.");
        }

        // Monitorear conectividad de red
        window.addEventListener('online', async () => {
            _isOnline = true;
            console.log("[NovaSupabase] Conexión a internet restaurada. Procesando sincronización...");
            _updateUIStatus();
            await processQueue();
            await checkAndSeedCatalog();
            await pullCloudUpdates();
        });

        window.addEventListener('offline', () => {
            _isOnline = false;
            console.warn("[NovaSupabase] Sin conexión a internet. Activando Modo Local de contingencia.");
            _updateUIStatus();
        });

        // Intervalo periódico de sincronización bidireccional (Push + Pull)
        if (cfg.autoSync) {
            if (_syncTimer) clearInterval(_syncTimer);
            _syncTimer = setInterval(async () => {
                if (_isOnline && !_isSyncing) {
                    await processQueue();
                    await pullCloudUpdates();
                }
            }, (cfg.syncIntervalSeconds || 10) * 1000);
        }

        // Sincronizar inmediatamente al volver a enfocar la ventana o cambiar de pestaña
        if (typeof window !== 'undefined') {
            window.addEventListener('focus', () => {
                if (_isOnline && !_isSyncing) pullCloudUpdates();
            });
            document.addEventListener('visibilitychange', () => {
                if (document.visibilityState === 'visible' && _isOnline && !_isSyncing) {
                    pullCloudUpdates();
                }
            });
        }

        // Monitoreo periódico de pedidos de mostrador para el usuario MASTER
        setInterval(async () => {
            if (_client && _isOnline && !_isSyncing) {
                if (typeof NovaUsers !== 'undefined' && NovaUsers.isAdmin()) {
                    const remoteOrders = await fetchPendingCounterOrders();
                    if (remoteOrders && remoteOrders.length > 0 && typeof window.NovaDB !== 'undefined') {
                        const hasChanges = window.NovaDB.mergeIncomingHeldSales(remoteOrders);
                        if (hasChanges) {
                            if (typeof renderHeldSalesList === 'function') renderHeldSalesList();
                            if (typeof renderHeldSalesModalContent === 'function') {
                                const modal = document.getElementById('heldSalesModal');
                                if (modal && modal.classList.contains('active')) {
                                    renderHeldSalesModalContent();
                                }
                            }
                        }
                    }
                }
            }
        }, 7000);

        // Interceptar métodos de NovaDB para sincronización transparente
        _hookNovaDB();

        // Actualizar interfaz inicial
        _updateUIStatus();

        // Sincronizar inmediatamente la tasa BCV y datos de la empresa desde la nube
        _pullInitialConfig();

        // Descargar INMEDIATAMENTE cambios de ventas, caja, inventario, etc. sin esperar
        // Primero respaldamos hacia la nube cualquier reporte/operación local que aún no exista en Supabase
        _backfillLocalReportsToCloud()
            .catch(err => console.warn('[NovaSupabase] Aviso en respaldo inicial de reportes:', err))
            .finally(() => {
                pullCloudUpdates().then(() => {
                    _subscribeRealtime();
                }).catch(err => {
                    console.warn('[NovaSupabase] Error en pullCloudUpdates inicial:', err);
                    _subscribeRealtime();
                });
            });

        // Verificación asíncrona de catálogo en segundo plano sin bloquear al usuario
        setTimeout(() => {
            checkAndSeedCatalog().catch(err => console.warn('[NovaSupabase] Error en checkAndSeedCatalog:', err));
        }, 3000);
    }

    async function _pullInitialConfig() {
        if (!_client || !_isOnline) return;
        try {
            const { data, error } = await _client.from('configuracion').select('*').eq('id', 'default').maybeSingle();
            if (!error && data) {
                const local = (typeof window.NovaDB !== 'undefined' && window.NovaDB.getSettings) ? window.NovaDB.getSettings() : null;
                if (!local) return;
                let changed = false;

                const remoteBCV = parseFloat(data.tasa_bcv);
                if (!isNaN(remoteBCV) && remoteBCV > 0 && Math.abs(remoteBCV - (local.tasaBCV || 0)) > 0.001) {
                    local.tasaBCV = remoteBCV;
                    changed = true;
                }

                const remoteInt = parseFloat(data.tasa_interna);
                if (!isNaN(remoteInt) && remoteInt > 0 && Math.abs(remoteInt - (local.tasaInterna || 0)) > 0.001) {
                    local.tasaInterna = remoteInt;
                    changed = true;
                }

                if (data.empresa_nombre) {
                    if (!local.empresa) local.empresa = {};
                    if (local.empresa.nombre !== data.empresa_nombre) {
                        local.empresa.nombre = data.empresa_nombre;
                        changed = true;
                    }
                    if (data.empresa_rif && local.empresa.rif !== data.empresa_rif) {
                        local.empresa.rif = data.empresa_rif;
                        changed = true;
                    }
                    if (data.empresa_telefono && local.empresa.telefono !== data.empresa_telefono) {
                        local.empresa.telefono = data.empresa_telefono;
                        changed = true;
                    }
                    if (data.empresa_direccion && local.empresa.direccion !== data.empresa_direccion) {
                        local.empresa.direccion = data.empresa_direccion;
                        changed = true;
                    }
                }

                if (changed) {
                    localStorage.setItem('nova_erp_settings', JSON.stringify(local));
                    if (typeof updateBCVDisplay === 'function') updateBCVDisplay();
                    if (typeof renderPOSCart === 'function') renderPOSCart();
                    if (typeof renderPOSCatalog === 'function') renderPOSCatalog();
                    console.log(`[NovaSupabase] Tasa BCV sincronizada desde la nube: Bs. ${local.tasaBCV.toFixed(2)}`);
                }
            }
        } catch (e) {
            console.warn('[NovaSupabase] Aviso obteniendo configuración inicial:', e);
        }
    }

    // ==========================================
    // 2. INTERCEPTOR TRANSPARENTE DE NovaDB
    // ==========================================
    function _buildShiftCloudRow(t) {
        const baseArqueo = (t.arqueoFisico && typeof t.arqueoFisico === 'object') ? t.arqueoFisico : {};
        const hasSummary = (typeof t.totalVentasUSD === 'number') || t.totalesPorMetodo || t.totalesPorBanco || t.usuario;
        const arqueoPayload = (hasSummary || Object.keys(baseArqueo).length > 0)
            ? Object.assign({}, baseArqueo, hasSummary ? {
                resumenCierre: {
                    totalVentasUSD: parseFloat(t.totalVentasUSD) || 0,
                    totalVentasBs: parseFloat(t.totalVentasBs) || 0,
                    totalesPorMetodo: t.totalesPorMetodo || null,
                    totalesPorBanco: t.totalesPorBanco || null,
                    usuario: t.usuario || 'MASTER',
                    tasaBCV: parseFloat(t.tasaBCV) || 0
                }
            } : {})
            : null;
        return {
            id: t.id,
            fecha_apertura: t.fechaApertura || '',
            fecha_cierre: t.fechaCierre || null,
            monto_inicial_usd: t.montoInicialUSD || 0,
            monto_inicial_bs: t.montoInicialBs || 0,
            estado: t.estado || 'cerrada',
            ventas_ids: t.ventasIds || [],
            egresos_ids: t.egresosIds || [],
            arqueo_fisico: arqueoPayload
        };
    }

    function _syncActiveShiftToCloud() {
        if (!_client || !_isOnline) return;
        try {
            const active = (typeof window.NovaDB !== 'undefined' && window.NovaDB.getActiveShift) ? window.NovaDB.getActiveShift() : null;
            if (!active) return;
            _client.from('turnos_caja').upsert([_buildShiftCloudRow(active)], { onConflict: 'id' }).then(({ error }) => {
                if (error) console.warn('[NovaSupabase] Error sincronizando turno activo:', error);
            }).catch(e => {
                console.warn('[NovaSupabase] Error sincronizando turno activo:', e);
            });
        } catch (e) { }
    }

    function _hookNovaDB() {
        if (typeof window.NovaDB === 'undefined') return;

        // Hook de Ventas
        const origRegisterSale = window.NovaDB.registerSale;
        window.NovaDB.registerSale = function (saleData) {
            const record = origRegisterSale.apply(this, arguments);
            if (record) {
                const mp = Array.isArray(record.metodosPago) ? record.metodosPago.map(m => Object.assign({}, m)) : [];
                if (record.modoMayor) {
                    if (mp.length === 0) mp.push({ metodo: record.tipoDocumento === 'presupuesto' ? 'Presupuesto' : 'Contado', montoUSD: record.totalUSD || 0, montoBs: record.totalBs || 0 });
                    mp[0].modoMayor = true;
                }
                _enqueue('insert', 'ventas', {
                    id: record.id,
                    timestamp: record.timestamp,
                    fecha_str: record.fechaStr,
                    hora_str: record.horaStr,
                    cliente: record.cliente,
                    items: record.items,
                    tipo_precio: record.tipoPrecio,
                    tipo_documento: record.tipoDocumento,
                    tasa_bcv: record.tasaBCV,
                    total_usd: record.totalUSD,
                    total_bs: record.totalBs,
                    metodos_pago: mp,
                    monto_pagado_usd: record.montoPagadoUSD,
                    monto_pagado_bs: record.montoPagadoBs,
                    vuelto_usd: record.vueltoUSD,
                    vuelto_bs: record.vueltoBs,
                    vendedor: record.vendedor
                });

                // Si se descontó stock de ítems, sincronizar existencias
                if (record.tipoDocumento !== 'presupuesto' && Array.isArray(record.items)) {
                    record.items.forEach(it => {
                        const newStock = window.NovaDB.getStock(it.id);
                        _enqueue('update_stock', 'productos', {
                            id: it.id,
                            stock: newStock,
                            reason: `Venta ${record.id}`
                        });
                    });
                    _syncActiveShiftToCloud();
                }
            }
            return record;
        };

        // Hook de Liquidación de Crédito (Cuentas por Cobrar)
        const origMarkCreditPaid = window.NovaDB.markSaleCreditPaid;
        if (origMarkCreditPaid) {
            window.NovaDB.markSaleCreditPaid = function (saleId) {
                const res = origMarkCreditPaid.apply(this, arguments);
                if (res && _client) {
                    const sales = window.NovaDB.getSales();
                    const s = sales.find(x => x && x.id === saleId);
                    if (s) {
                        _client.from('ventas').update({ metodos_pago: s.metodosPago }).eq('id', saleId).then(({ error }) => {
                            if (error) console.warn('[NovaSupabase] Error actualizando pago crédito en nube:', error.message);
                            else _notifyOtherPCs('ventas');
                        });
                    }
                }
                return res;
            };
        }

        // Hook de Anulación de Venta (refleja anulación en ventas y bitácora cloud)
        const origVoidSale = window.NovaDB.voidSale;
        if (origVoidSale) {
            window.NovaDB.voidSale = function (saleId) {
                const res = origVoidSale.apply(this, arguments);
                if (res && res.success && res.sale) {
                    const s = res.sale;
                    const mp = Array.isArray(s.metodosPago) ? JSON.parse(JSON.stringify(s.metodosPago)) : [];
                    if (mp.length === 0) mp.push({ metodo: 'Contado', montoUSD: s.totalUSD || 0, montoBs: s.totalBs || 0 });
                    mp[0].anulada = true;
                    mp[0].motivoAnulacion = s.motivoAnulacion || '';
                    mp[0].fechaAnulacionStr = s.fechaAnulacionStr || '';
                    mp[0].responsableAnulacion = s.responsableAnulacion || '';
                    _enqueue('update', 'ventas', { id: s.id, metodos_pago: mp });
                    _scheduleAuditLedgerSync();
                }
                return res;
            };
        }

        // Hook de Datos Fiscales HKA80 (Número Fiscal y Nota de Crédito)
        const origUpdateSaleFiscalData = window.NovaDB.updateSaleFiscalData;
        if (origUpdateSaleFiscalData) {
            window.NovaDB.updateSaleFiscalData = function (saleId, fiscalData) {
                const updated = origUpdateSaleFiscalData.apply(this, arguments);
                if (updated) {
                    const mp = Array.isArray(updated.metodosPago) ? JSON.parse(JSON.stringify(updated.metodosPago)) : [];
                    if (mp.length === 0) {
                        mp.push({
                            metodo: updated.tipoDocumento === 'presupuesto' ? 'Presupuesto' : 'Contado',
                            montoUSD: updated.totalUSD || 0,
                            montoBs: updated.totalBs || 0
                        });
                    }
                    if (updated.numeroFiscal) mp[0].numeroFiscal = updated.numeroFiscal;
                    if (updated.serialFiscal) mp[0].serialFiscal = updated.serialFiscal;
                    if (updated.fechaFiscalStr) mp[0].fechaFiscalStr = updated.fechaFiscalStr;
                    if (updated.horaFiscal) mp[0].horaFiscal = updated.horaFiscal;
                    if (updated.fiscalDetalle) mp[0].fiscalDetalle = updated.fiscalDetalle;
                    if (updated.fiscalImpresaAt) mp[0].fiscalImpresaAt = updated.fiscalImpresaAt;
                    if (updated.notaCreditoFiscal) mp[0].notaCreditoFiscal = updated.notaCreditoFiscal;
                    if (updated.notaCreditoDetalle) mp[0].notaCreditoDetalle = updated.notaCreditoDetalle;
                    if (updated.facturaAfectada) mp[0].facturaAfectada = updated.facturaAfectada;
                    _enqueue('update', 'ventas', { id: updated.id, metodos_pago: mp });
                }
                return updated;
            };
        }

        // Hook de Cambio de Mercancía
        const origRegisterExchange = window.NovaDB.registerProductExchange;
        if (origRegisterExchange) {
            window.NovaDB.registerProductExchange = function () {
                const res = origRegisterExchange.apply(this, arguments);
                if (res && res.success) {
                    _scheduleAuditLedgerSync();
                }
                return res;
            };
        }

        // Hook de Historial de Ajustes de Precio / Costo
        const origLogPriceChange = window.NovaDB.logPriceChange;
        if (origLogPriceChange) {
            window.NovaDB.logPriceChange = function () {
                const res = origLogPriceChange.apply(this, arguments);
                if (res) _scheduleAuditLedgerSync();
                return res;
            };
        }

        // Hook de Deducción Directa de Stock (incluye Mermas con metadata compacta)
        const origDeductStock = window.NovaDB.deductStock;
        if (origDeductStock) {
            window.NovaDB.deductStock = function (productId, qtyToDeduct, reason) {
                const prevStock = window.NovaDB.getStock(productId);
                const res = origDeductStock.apply(this, arguments);
                if (res) {
                    const newStock = window.NovaDB.getStock(productId);
                    const delta = newStock - prevStock;
                    const user = (typeof NovaUsers !== 'undefined' && NovaUsers.getCurrentUser) ? NovaUsers.getCurrentUser().name : 'Sistema';
                    _enqueue('update_stock', 'productos', {
                        id: productId,
                        stock: newStock,
                        reason: `${reason || 'Deducción de existencias'} [[SL:${prevStock},${delta},${user}]]`
                    });
                }
                return res;
            };
        }

        // Hook de Entrada de Stock
        const origAddStock = window.NovaDB.addStock;
        if (origAddStock) {
            window.NovaDB.addStock = function (productId, qtyToAdd, reason, responsable) {
                const prevStock = window.NovaDB.getStock(productId);
                const res = origAddStock.apply(this, arguments);
                if (res) {
                    const newStock = window.NovaDB.getStock(productId);
                    const delta = newStock - prevStock;
                    const user = responsable || ((typeof NovaUsers !== 'undefined' && NovaUsers.getCurrentUser) ? NovaUsers.getCurrentUser().name : 'Sistema');
                    const baseReason = responsable ? `${reason || 'Entrada de existencias'} (Resp: ${responsable})` : (reason || 'Entrada de existencias');
                    _enqueue('update_stock', 'productos', {
                        id: productId,
                        stock: newStock,
                        reason: `${baseReason} [[SL:${prevStock},${delta},${user}]]`
                    });
                }
                return res;
            };
        }

        // Hook de Ajuste Directo de Stock (setStock)
        const origSetStock = window.NovaDB.setStock;
        if (origSetStock) {
            window.NovaDB.setStock = function (productId, newQty, reason) {
                const prevStock = window.NovaDB.getStock(productId);
                const res = origSetStock.apply(this, arguments);
                if (res) {
                    const newStock = window.NovaDB.getStock(productId);
                    const delta = newStock - prevStock;
                    const user = (typeof NovaUsers !== 'undefined' && NovaUsers.getCurrentUser) ? NovaUsers.getCurrentUser().name : 'Sistema';
                    _enqueue('update_stock', 'productos', {
                        id: productId,
                        stock: newStock,
                        reason: `${reason || 'Ajuste manual de almacén'} [[SL:${prevStock},${delta},${user}]]`
                    });
                }
                return res;
            };
        }

        // Hook de Egresos
        const origAddExpense = window.NovaDB.addExpense;
        window.NovaDB.addExpense = function (expenseData) {
            const record = origAddExpense.apply(this, arguments);
            if (record) {
                _enqueue('insert', 'egresos', {
                    id: record.id,
                    timestamp: record.timestamp,
                    fecha_str: record.fechaStr,
                    concepto: record.concepto,
                    categoria: record.categoria,
                    monto_usd: record.montoUSD,
                    monto_bs: record.montoBs,
                    metodo_pago: record.metodoPago
                });
                _syncActiveShiftToCloud();
            }
            return record;
        };

        // Hook de Clientes (CRM)
        const origSaveCustomer = window.NovaDB.saveCustomer;
        window.NovaDB.saveCustomer = function (customer) {
            const res = origSaveCustomer.apply(this, arguments);
            if (res) {
                _enqueue('upsert', 'clientes', {
                    id: res.id,
                    nombre: res.nombre,
                    rif: res.rif,
                    telefono: res.telefono,
                    direccion: res.direccion || '',
                    tipo: res.tipo,
                    notas: res.notas
                });
            }
            return res;
        };

        const origDeleteCustomer = window.NovaDB.deleteCustomer;
        if (origDeleteCustomer) {
            window.NovaDB.deleteCustomer = function (customerId) {
                const res = origDeleteCustomer.apply(this, arguments);
                if (res) {
                    _enqueue('delete', 'clientes', { id: customerId });
                }
                return res;
            };
        }

        // Hook de Ventas en Espera / Pedidos de Mostrador
        const origHoldCurrentSale = window.NovaDB.holdCurrentSale;
        window.NovaDB.holdCurrentSale = function (cartItems, customerData, title, extraData) {
            const record = origHoldCurrentSale.apply(this, arguments);
            if (record && record.estacion && record.estacion !== 'MOSTRADOR') {
                _enqueue('insert', 'pedidos_mostrador', {
                    id: record.id,
                    estacion: record.estacion,
                    vendedor: record.vendedor || record.estacion,
                    cliente: record.customer || {},
                    items: record.cart || [],
                    tipo_precio: record.modoMayor ? 'mayor' : (record.tipoPrecio || 'publico'),
                    total_usd: record.totalUSD || 0,
                    total_bs: record.totalBs || 0,
                    estado: 'pendiente'
                });
            }
            return record;
        };

        // Hook de Proveedores
        const origSaveSupplier = window.NovaDB.saveSupplier;
        window.NovaDB.saveSupplier = function (supplier) {
            const res = origSaveSupplier.apply(this, arguments);
            if (res) {
                _enqueue('upsert', 'proveedores', {
                    id: res.id,
                    razon_social: res.razonSocial,
                    rif: res.rif,
                    telefono: res.telefono,
                    contacto: res.contacto,
                    rubro: res.rubro
                });
            }
            return res;
        };

        function _packPurchaseNotas(record) {
            const cleanNotes = String(record.notas || '').replace(/\s*\[\[CXP:.*?\]\]/, '').trim();
            if (!record.esCredito && !record.pagadoCredito) return cleanNotes;
            const meta = JSON.stringify({
                c: !!record.esCredito,
                p: !!record.pagadoCredito,
                t: record.terminoComercial || '30 Días (Crédito)',
                v: record.fechaVencimiento || ''
            });
            return cleanNotes ? `${cleanNotes} [[CXP:${meta}]]` : `[[CXP:${meta}]]`;
        }

        function _unpackPurchaseNotas(rawNotas) {
            const str = String(rawNotas || '');
            const m = str.match(/\[\[CXP:(.*?)\]\]/);
            const clean = str.replace(/\s*\[\[CXP:.*?\]\]/, '').trim();
            if (!m) return { notas: clean, esCredito: false, pagadoCredito: false, terminoComercial: 'Contado', fechaVencimiento: '' };
            try {
                const parsed = JSON.parse(m[1]);
                return {
                    notas: clean,
                    esCredito: !!parsed.c,
                    pagadoCredito: !!parsed.p,
                    terminoComercial: parsed.t || '30 Días (Crédito)',
                    fechaVencimiento: parsed.v || ''
                };
            } catch (e) {
                return { notas: clean, esCredito: false, pagadoCredito: false, terminoComercial: 'Contado', fechaVencimiento: '' };
            }
        }

        // Hook de Compras
        const origRegisterPurchase = window.NovaDB.registerPurchase;
        window.NovaDB.registerPurchase = function (purchaseData) {
            const record = origRegisterPurchase.apply(this, arguments);
            if (record) {
                _enqueue('insert', 'compras', {
                    id: record.id,
                    timestamp: record.timestamp,
                    fecha_str: record.fechaStr,
                    proveedor_id: record.proveedorId,
                    proveedor_nombre: record.proveedorNombre,
                    factura_numero: record.facturaNumero,
                    items: record.items,
                    total_usd: record.totalUSD,
                    notas: _packPurchaseNotas(record)
                });

                // Sincronizar nuevo stock y precio actualizado de ítems comprados
                if (Array.isArray(record.items)) {
                    const inv = window.NovaDB.getInventory ? window.NovaDB.getInventory() : {};
                    record.items.forEach(it => {
                        const newStock = window.NovaDB.getStock(it.id);
                        const invItem = inv[it.id] || {};
                        _enqueue('update_stock', 'productos', {
                            id: it.id,
                            stock: newStock,
                            costo_compra: it.costoCompra || 0,
                            precio_novacliente: typeof invItem.precioFinalUSD === 'number' ? +invItem.precioFinalUSD.toFixed(2) : undefined,
                            reason: `Compra ${record.id}`
                        });
                    });
                }
            }
            return record;
        };

        // Hook de Liquidación de Cuentas por Pagar (Proveedores)
        const origMarkPurchaseCreditPaid = window.NovaDB.markPurchaseCreditPaid;
        if (origMarkPurchaseCreditPaid) {
            window.NovaDB.markPurchaseCreditPaid = function (purchaseId) {
                const res = origMarkPurchaseCreditPaid.apply(this, arguments);
                if (res && _client) {
                    const list = window.NovaDB.getPurchases();
                    const p = list.find(x => x && x.id === purchaseId);
                    if (p) {
                        _client.from('compras').update({ notas: _packPurchaseNotas(p) }).eq('id', purchaseId).then(({ error }) => {
                            if (error) console.warn('[NovaSupabase] Error actualizando pago a proveedor en nube:', error.message);
                            else _notifyOtherPCs('compras');
                        });
                    }
                }
                return res;
            };
        }

        // Hook de Cierre de Caja
        const origCloseShift = window.NovaDB.closeActiveShift;
        window.NovaDB.closeActiveShift = function (reconciliation) {
            const closedShift = origCloseShift.apply(this, arguments);
            if (closedShift) {
                _enqueue('upsert', 'turnos_caja', _buildShiftCloudRow(closedShift));
                _syncActiveShiftToCloud();
            }
            return closedShift;
        };

        function _buildProductCloudRow(item) {
            const isDisabled = !!(item.inhabilitado || item.activo === false);
            const util = isDisabled ? 0 : (typeof item.porcentajeUtilidad === 'number' ? item.porcentajeUtilidad : 30);
            const ivaVal = typeof item.iva === 'number' ? item.iva : 16;
            const cost = isDisabled ? 0 : (parseFloat(item.costoCompra) || 0);
            const finalPrice = isDisabled ? 0 : (
                typeof item.precioFinalUSD === 'number'
                    ? item.precioFinalUSD
                    : +(cost * (1 + util / 100) * (1 + ivaVal / 100)).toFixed(2)
            );
            const rawImgs = Array.isArray(item.images) ? item.images.filter(u => typeof u === 'string' && !u.startsWith('data:')) : [];
            const imgs = rawImgs.length > 0 ? rawImgs : [`productos/${item.id}.webp`];
            return {
                id: item.id,
                parent_id: item.parentId || null,
                nombre: isDisabled ? '' : item.name,
                categoria: item.category || 'General',
                modelo: item.model || null,
                descripcion: isDisabled ? null : (item.descripcionDetallada || item.description || null),
                imagenes: isDisabled ? [] : imgs,
                costo_compra: cost,
                precio_novacliente: +finalPrice.toFixed(2),
                specs: {
                    porcentaje_utilidad: util,
                    iva: ivaVal,
                    oferta: isDisabled ? null : (item.oferta || null),
                    inhabilitado: isDisabled,
                    barcode: item.barcode ? String(item.barcode).toUpperCase() : item.id,
                    dynamic_type: item.dynamicType || null,
                    rollup_items: Array.isArray(item.rollupItems) ? item.rollupItems : null
                },
                stock: isDisabled ? 0 : (parseInt(item.stock) || 0),
                stock_minimo: parseInt(item.stockMinimo) || 3,
                ubicacion: item.ubicacion || 'Almacén Central',
                activo: !isDisabled,
                updated_at: new Date().toISOString()
            };
        }

        // Hook de Alta de Nuevo Producto en Inventario
        const origAddNewProduct = window.NovaDB.addNewProduct;
        if (origAddNewProduct) {
            window.NovaDB.addNewProduct = function (prodData) {
                const res = origAddNewProduct.apply(this, arguments);
                if (res) _enqueue('upsert', 'productos', _buildProductCloudRow(res));
                return res;
            };
        }

        // Hook de Modificación Completa de Producto (Nombre, Descripción Larga, Costo, Utilidad, IVA, Precio Final)
        const origUpdateProduct = window.NovaDB.updateProduct;
        if (origUpdateProduct) {
            window.NovaDB.updateProduct = function (productId, updates) {
                const res = origUpdateProduct.apply(this, arguments);
                if (res) {
                    const inv = window.NovaDB.getInventory();
                    const item = inv[productId];
                    if (item) _enqueue('upsert', 'productos', _buildProductCloudRow(item));
                }
                return res;
            };
        }

        // Hook de Renombrado Seguro de SKU / Código de Barras
        const origRenameProductSku = window.NovaDB.renameProductSku;
        if (origRenameProductSku) {
            window.NovaDB.renameProductSku = function () {
                const res = origRenameProductSku.apply(this, arguments);
                if (res && res.success && res.item) {
                    _enqueue('upsert', 'productos', _buildProductCloudRow(res.item));
                    if (res.skuChanged && res.oldSku) {
                        _enqueue('delete', 'productos', { id: res.oldSku });
                    }
                }
                return res;
            };
        }

        // Hook de Actualización Rápida de Costo
        const origUpdateProductCost = window.NovaDB.updateProductCost;
        if (origUpdateProductCost) {
            window.NovaDB.updateProductCost = function (productId, newCost) {
                const res = origUpdateProductCost.apply(this, arguments);
                if (res) {
                    _enqueue('update', 'productos', {
                        id: productId,
                        costo_compra: parseFloat(newCost) || 0,
                        updated_at: new Date().toISOString()
                    });
                }
                return res;
            };
        }

        // Hook de Eliminación de Producto
        const origDeleteProduct = window.NovaDB.deleteProduct;
        if (origDeleteProduct) {
            window.NovaDB.deleteProduct = function (productId) {
                const res = origDeleteProduct.apply(this, arguments);
                if (res) {
                    _enqueue('delete', 'productos', { id: productId });
                }
                return res;
            };
        }

        // Hook de Tasa Oficial BCV
        const origSetTasaBCV = window.NovaDB.setTasaBCV;
        if (origSetTasaBCV) {
            window.NovaDB.setTasaBCV = function (newRate) {
                const res = origSetTasaBCV.apply(this, arguments);
                if (res) {
                    const r = parseFloat(newRate);
                    const payload = {
                        id: 'default',
                        tasa_bcv: r,
                        updated_at: new Date().toISOString()
                    };
                    _enqueue('upsert', 'configuracion', payload);
                    if (_client && _isOnline) {
                        _client.from('configuracion').upsert([payload], { onConflict: 'id' }).then(({ error }) => {
                            if (error) console.warn('[NovaSupabase] Error directo guardando tasa_bcv:', error);
                            else console.log('[NovaSupabase] Tasa BCV guardada inmediatamente en Supabase:', r);
                        });
                    }
                }
                return res;
            };
        }

        // Hook de Tasa Interna del Sistema
        const origSetTasaInterna = window.NovaDB.setTasaInterna;
        if (origSetTasaInterna) {
            window.NovaDB.setTasaInterna = function (newRate) {
                const res = origSetTasaInterna.apply(this, arguments);
                if (res) {
                    const r = parseFloat(newRate);
                    const payload = {
                        id: 'default',
                        tasa_interna: r,
                        updated_at: new Date().toISOString()
                    };
                    _enqueue('upsert', 'configuracion', payload);
                    if (_client && _isOnline) {
                        _client.from('configuracion').upsert([payload], { onConflict: 'id' }).then(({ error }) => {
                            if (error) console.warn('[NovaSupabase] Error directo guardando tasa_interna:', error);
                            else console.log('[NovaSupabase] Tasa interna guardada inmediatamente en Supabase:', r);
                        });
                    }
                }
                return res;
            };
        }

        // Hook de Configuración General de Empresa y Márgenes
        const origUpdateSettings = window.NovaDB.updateSettings;
        if (origUpdateSettings) {
            window.NovaDB.updateSettings = function (newSettings) {
                const res = origUpdateSettings.apply(this, arguments);
                if (res) {
                    const payload = {
                        id: 'default',
                        updated_at: new Date().toISOString()
                    };
                    if (typeof res.tasaBCV === 'number') payload.tasa_bcv = res.tasaBCV;
                    if (typeof res.tasaInterna === 'number') payload.tasa_interna = res.tasaInterna;
                    if (typeof res.porcentajeUtilidad === 'number') payload.porcentaje_utilidad = res.porcentajeUtilidad;
                    if (typeof res.porcentajeIva === 'number') payload.porcentaje_iva = res.porcentajeIva;
                    if (res.empresa) {
                        if (res.empresa.nombre) payload.empresa_nombre = res.empresa.nombre;
                        if (res.empresa.rif) payload.empresa_rif = res.empresa.rif;
                        if (res.empresa.telefono) payload.empresa_telefono = res.empresa.telefono;
                        if (res.empresa.direccion) payload.empresa_direccion = res.empresa.direccion;
                        if (res.empresa.lema !== undefined) payload.empresa_lema = res.empresa.lema;
                        if (res.empresa.email !== undefined) payload.empresa_email = res.empresa.email;
                    }
                    _enqueue('upsert', 'configuracion', payload);
                    if (_client && _isOnline) {
                        _client.from('configuracion').upsert([payload], { onConflict: 'id' }).then(({ error }) => {
                            if (error) console.warn('[NovaSupabase] Error directo guardando configuración:', error);
                        });
                    }
                }
                return res;
            };
        }

        // Hook de Plantillas de Venta POS (solo MASTER escribe, todos en mostrador leen)
        const _syncPosTemplatesToCloud = () => {
            if (!window.NovaDB || !window.NovaDB.getPosTemplates) return;
            const payload = {
                id: 'pos_templates',
                empresa_lema: JSON.stringify(window.NovaDB.getPosTemplates()),
                updated_at: new Date().toISOString()
            };
            _enqueue('upsert', 'configuracion', payload);
            if (_client && _isOnline) {
                _client.from('configuracion').upsert([payload], { onConflict: 'id' }).then(({ error }) => {
                    if (error) console.warn('[NovaSupabase] Error guardando plantillas POS:', error);
                    else _notifyOtherPCs('configuracion');
                });
            }
        };
        const origSavePosTemplate = window.NovaDB.savePosTemplate;
        if (origSavePosTemplate) {
            window.NovaDB.savePosTemplate = function () {
                const res = origSavePosTemplate.apply(this, arguments);
                if (res) _syncPosTemplatesToCloud();
                return res;
            };
        }
        const origDeletePosTemplate = window.NovaDB.deletePosTemplate;
        if (origDeletePosTemplate) {
            window.NovaDB.deletePosTemplate = function () {
                const res = origDeletePosTemplate.apply(this, arguments);
                if (res) _syncPosTemplatesToCloud();
                return res;
            };
        }
    }

    // ==========================================
    // 3. PROCESAMIENTO DE COLA DE SINCRONIZACIÓN
    // ==========================================
    let _lastSyncError = null;

    async function _hasAuthenticatedSession() {
        if (!_client || !_client.auth || typeof _client.auth.getSession !== 'function') return false;
        try {
            const { data } = await _client.auth.getSession();
            return !!(data && data.session && data.session.access_token);
        } catch (e) {
            return false;
        }
    }

    async function processQueue() {
        if (!_client || !_isOnline || _isSyncing) return;
        if (!(await _hasAuthenticatedSession())) return;
        const initialQueue = _getQueue();
        if (initialQueue.length === 0) {
            _lastSyncError = null;
            _updateUIStatus();
            return;
        }

        _isSyncing = true;
        _updateUIStatus(true); // Sincronizando...

        const processedIds = new Set();
        const failedItemsMap = new Map();
        let successCount = 0;

        for (let i = 0; i < initialQueue.length; i++) {
            const item = initialQueue[i];
            try {
                let err = null;
                // En tablas relacionales con primary key 'id', usamos upsert
                // para garantizar idempotencia total y evitar bloqueos por clave duplicada (23505).
                if (item.action === 'insert' || item.action === 'upsert') {
                    let { error } = await _client.from(item.table).upsert([item.data], { onConflict: 'id' });
                    // Tolerancia si la columna 'direccion' aún no ha sido agregada en la tabla clientes de Supabase
                    if (error && item.table === 'clientes' && item.data && item.data.direccion && (error.code === 'PGRST204' || (error.message && error.message.includes('direccion')))) {
                        const sanitized = Object.assign({}, item.data);
                        delete sanitized.direccion;
                        const retryRes = await _client.from(item.table).upsert([sanitized], { onConflict: 'id' });
                        error = retryRes.error;
                    }
                    err = error;
                } else if (item.action === 'update') {
                    let { error } = await _client.from(item.table).update(item.data).eq('id', item.data.id);
                    if (error && item.table === 'clientes' && item.data && item.data.direccion && (error.code === 'PGRST204' || (error.message && error.message.includes('direccion')))) {
                        const sanitized = Object.assign({}, item.data);
                        delete sanitized.direccion;
                        const retryRes = await _client.from(item.table).update(sanitized).eq('id', item.data.id);
                        error = retryRes.error;
                    }
                    err = error;
                } else if (item.action === 'delete') {
                    const { error } = await _client.from(item.table).delete().eq('id', item.data.id);
                    err = error;
                    // Si el registro ya no existía en la nube, se considera exitoso
                    if (err && (err.code === 'PGRST116' || (err.message && err.message.toLowerCase().includes('not found')))) {
                        err = null;
                    }
                } else if (item.action === 'update_stock') {
                    const updatePayload = { stock: item.data.stock, updated_at: new Date().toISOString() };
                    if (item.data.costo_compra) updatePayload.costo_compra = item.data.costo_compra;
                    if (typeof item.data.precio_novacliente === 'number') updatePayload.precio_novacliente = item.data.precio_novacliente;

                    const { error } = await _client.from('productos').update(updatePayload).eq('id', item.data.id);
                    err = error;

                    // Registrar en log de auditoría kardex si fue exitoso (tolerante a si no existe la tabla)
                    if (!err) {
                        try {
                            await _client.from('movimientos_stock').insert([{
                                producto_id: item.data.id,
                                new_stock: item.data.stock,
                                reason: item.data.reason || 'Sincronización'
                            }]);
                        } catch (kardexErr) {
                            console.warn("[NovaSupabase] Kardex opcional:", kardexErr);
                        }
                    }
                }

                // Si el error es por clave duplicada (código 23505), el registro ya está en Supabase
                if (err && (err.code === '23505' || (err.message && err.message.toLowerCase().includes('duplicate key')))) {
                    err = null;
                }

                if (err) {
                    item.retries = (item.retries || 0) + 1;
                    item.lastError = err.message || err.details || JSON.stringify(err);
                    _lastSyncError = `[${item.table}] ${item.lastError}`;
                    console.warn(`[NovaSupabase] Error sincronizando item ${item.id} en ${item.table} (intento ${item.retries}):`, err);

                    // Si falla más de 3 veces consecutivas por error de tabla, esquema o RLS,
                    // se purga de la cola para no dejar el sistema congelado permanentemente
                    if (item.retries >= 3) {
                        console.error(`[NovaSupabase] Registro atascado ${item.id} en ${item.table} descartado tras ${item.retries} intentos:`, item.lastError);
                        processedIds.add(item.id);
                    } else {
                        failedItemsMap.set(item.id, item);
                    }
                } else {
                    successCount++;
                    processedIds.add(item.id);
                }
            } catch (e) {
                console.error(`Fallo en conexión al procesar ${item.id}:`, e);
                item.retries = (item.retries || 0) + 1;
                item.lastError = e.message || String(e);
                _lastSyncError = item.lastError;
                if ((item.retries || 0) >= 3) {
                    processedIds.add(item.id);
                } else {
                    failedItemsMap.set(item.id, item);
                }
            }
        }

        // Actualizar la cola en localStorage preservando ítems encolados concurrentemente
        const latestQueue = _getQueue();
        const updatedQueue = [];
        latestQueue.forEach(it => {
            if (processedIds.has(it.id)) return; // Completado con éxito o descartado
            if (failedItemsMap.has(it.id)) {
                updatedQueue.push(failedItemsMap.get(it.id)); // Con reintentos incrementados
            } else {
                updatedQueue.push(it); // Ítem nuevo encolado durante el await asíncrono
            }
        });

        _saveQueue(updatedQueue);
        _isSyncing = false;
        _updateUIStatus();

        if (successCount > 0) {
            console.log(`[NovaSupabase] ${successCount} registros sincronizados con la nube.`);
            _notifyOtherPCs('queue');
        }

        // Si entraron nuevos ítems a la cola durante el ciclo, procesarlos inmediatamente
        if (updatedQueue.length > 0 && updatedQueue.some(it => !it.retries || it.retries < 3)) {
            setTimeout(processQueue, 250);
        }
    }

    function clearQueue() {
        _saveQueue([]);
        _lastSyncError = null;
        _updateUIStatus();
        return true;
    }

    // ==========================================
    // 4. MIGRACIÓN Y CARGA INICIAL DE 460 PRODUCTOS
    // ==========================================
    function _isValidErpSku(sku) {
        const s = String(sku || '').trim();
        if (typeof window !== 'undefined' && window.NovaDB && typeof window.NovaDB.isValidSku === 'function') {
            return window.NovaDB.isValidSku(s);
        }
        return /^[A-Z]{3}-?\d{3}$/.test(s) || s === 'CAP-S75' || s === 'QMC013-RBV' || s === 'QMC006-RBV';
    }

    function _buildSeedProductRow({ id, parentId = null, p = null, v = null, localItem = null }) {
        const isDisabled = !!(localItem && (localItem.inhabilitado || localItem.activo === false));
        const costo = isDisabled ? 0 : (
            (localItem && typeof localItem.costoCompra === 'number' && localItem.costoCompra > 0)
                ? localItem.costoCompra
                : (v ? (v.costoCompra || 0) : (p ? (p.costoCompra || 0) : 0))
        );
        const util = isDisabled ? 0 : ((localItem && typeof localItem.porcentajeUtilidad === 'number') ? localItem.porcentajeUtilidad : 30);
        const ivaVal = (localItem && typeof localItem.iva === 'number') ? localItem.iva : 16;
        const oferta = (!isDisabled && localItem && localItem.oferta && typeof localItem.oferta === 'object') ? localItem.oferta : null;
        const precioNova = isDisabled ? 0 : (
            (localItem && typeof localItem.precioFinalUSD === 'number')
                ? +localItem.precioFinalUSD.toFixed(2)
                : +(costo * (1 + util / 100) * (1 + ivaVal / 100)).toFixed(2)
        );
        const baseSpecs = (p && p.specs && typeof p.specs === 'object') ? p.specs : {};
        const rowSpecs = Object.assign({}, baseSpecs, {
            porcentaje_utilidad: util,
            iva: ivaVal,
            oferta,
            inhabilitado: isDisabled
        });

        return {
            id,
            parent_id: parentId,
            nombre: isDisabled ? '' : ((localItem && localItem.name) ? localItem.name : (v ? v.name : (p ? p.name : id))),
            categoria: (localItem && localItem.category) ? localItem.category : ((p && p.category) || "General"),
            modelo: (p && p.model) || null,
            descripcion: isDisabled ? null : ((localItem && (localItem.descripcionDetallada || localItem.description)) || (p && p.desc) || null),
            costo_compra: costo,
            precio_novacliente: precioNova,
            imagenes: (p && p.images) ? p.images : ['assets/products/default.png'],
            specs: rowSpecs,
            stock: isDisabled ? 0 : (localItem ? (parseInt(localItem.stock) || 0) : (v ? 12 : 15)),
            stock_minimo: localItem ? (parseInt(localItem.stockMinimo) || 3) : (v ? 3 : 4),
            ubicacion: (localItem && localItem.ubicacion) || "Almacén Central",
            activo: !isDisabled
        };
    }

    async function checkAndSeedCatalog(force = false) {
        if (!_client || !_isOnline) return;

        try {
            if (!force) {
                const { count, error } = await _client.from('productos').select('*', { count: 'exact', head: true });
                if (error) return;

                if (count && count > 0) {
                    const prods = (typeof products !== 'undefined' && Array.isArray(products)) ? products : [];
                    const catalogIds = new Map();
                    prods.forEach(p => {
                        if (p.variants && Array.isArray(p.variants) && p.variants.length > 0) {
                            p.variants.forEach(v => {
                                if (_isValidErpSku(v.id)) catalogIds.set(v.id, { p, v });
                            });
                        } else if (_isValidErpSku(p.id)) {
                            catalogIds.set(p.id, { p, v: null });
                        }
                    });

                    let deletedIds = [];
                    try { deletedIds = JSON.parse(localStorage.getItem('nova_erp_deleted_products') || '[]'); } catch (e) { }
                    const deletedSet = new Set(deletedIds);

                    if (count < catalogIds.size - deletedSet.size) {
                        const existingRes = await _fetchAllPaginated('productos', 'id');
                        if (!existingRes.error && Array.isArray(existingRes.data)) {
                            const existingSet = new Set(existingRes.data.map(r => r.id));
                            const inv = (typeof NovaDB !== 'undefined') ? NovaDB.getInventory() : {};
                            const missingRows = [];

                            catalogIds.forEach(({ p, v }, skuId) => {
                                if (existingSet.has(skuId) || deletedSet.has(skuId)) return;
                                missingRows.push(_buildSeedProductRow({
                                    id: skuId,
                                    parentId: v ? p.id : null,
                                    p,
                                    v,
                                    localItem: inv[skuId] || null
                                }));
                            });

                            if (missingRows.length > 0) {
                                console.log(`[NovaSupabase] Completando ${missingRows.length} repuestos faltantes en Supabase sin sobrescribir los existentes...`);
                                const batchSize = 50;
                                for (let i = 0; i < missingRows.length; i += batchSize) {
                                    const batch = missingRows.slice(i, i + batchSize);
                                    await _client.from('productos').upsert(batch, { onConflict: 'id', ignoreDuplicates: true });
                                }
                                console.log(`[NovaSupabase] Catálogo completado (${count + missingRows.length} repuestos en la nube).`);
                            }
                        }
                    } else {
                        console.log(`[NovaSupabase] Base de datos ya cuenta con ${count} repuestos cargados.`);
                    }
                    return;
                }
            }

            console.log("[NovaSupabase] Iniciando carga masiva de repuestos a Supabase...");
            await seedFullCatalog();
        } catch (e) {
            console.warn("No se pudo verificar catálogo en Supabase:", e);
        }
    }

    async function seedFullCatalog(onProgress) {
        if (!_client) return { success: false, message: "Cliente Supabase no configurado" };

        const prods = (typeof products !== 'undefined' && Array.isArray(products)) ? products : [];
        if (prods.length === 0) {
            return { success: false, message: "No se encontró el arreglo 'products' de productos.js" };
        }

        const inv = (typeof NovaDB !== 'undefined') ? NovaDB.getInventory() : {};
        const rowsMap = new Map();

        prods.forEach(p => {
            if (p.variants && Array.isArray(p.variants) && p.variants.length > 0) {
                p.variants.forEach(v => {
                    if (!_isValidErpSku(v.id)) return;
                    rowsMap.set(v.id, _buildSeedProductRow({
                        id: v.id,
                        parentId: p.id,
                        p,
                        v,
                        localItem: inv[v.id] || null
                    }));
                });
            } else if (_isValidErpSku(p.id)) {
                rowsMap.set(p.id, _buildSeedProductRow({
                    id: p.id,
                    parentId: null,
                    p,
                    v: null,
                    localItem: inv[p.id] || null
                }));
            }
        });

        Object.values(inv).forEach(localItem => {
            if (localItem && localItem.id && _isValidErpSku(localItem.id) && !rowsMap.has(localItem.id)) {
                rowsMap.set(localItem.id, _buildSeedProductRow({
                    id: localItem.id,
                    parentId: localItem.parentId || null,
                    p: null,
                    v: null,
                    localItem
                }));
            }
        });

        const rowsToInsert = Array.from(rowsMap.values());

        console.log(`[NovaSupabase] Preparados ${rowsToInsert.length} repuestos para subir en lotes...`);

        // Subir en lotes de 50 para evitar exceder límites de request
        const batchSize = 50;
        let inserted = 0;

        for (let i = 0; i < rowsToInsert.length; i += batchSize) {
            const batch = rowsToInsert.slice(i, i + batchSize);
            const { error } = await _client.from('productos').upsert(batch, { onConflict: 'id' });
            if (error) {
                console.error(`Error subiendo lote ${i} - ${i + batchSize}:`, error);
                throw error;
            }
            inserted += batch.length;
            if (typeof onProgress === 'function') {
                onProgress(inserted, rowsToInsert.length);
            }
        }

        // Subir también clientes por defecto
        if (typeof NovaDB !== 'undefined') {
            const customers = NovaDB.getCustomers();
            if (customers && customers.length > 0) {
                const custRows = customers.map(c => ({
                    id: c.id,
                    nombre: c.nombre,
                    rif: c.rif,
                    telefono: c.telefono,
                    direccion: c.direccion || '',
                    tipo: c.tipo || 'cliente',
                    notas: c.notas
                }));
                const { error: custUpErr } = await _client.from('clientes').upsert(custRows, { onConflict: 'id' });
                if (custUpErr && (custUpErr.code === 'PGRST204' || (custUpErr.message && custUpErr.message.includes('direccion')))) {
                    custRows.forEach(r => delete r.direccion);
                    await _client.from('clientes').upsert(custRows, { onConflict: 'id' });
                }
            }

            const suppliers = NovaDB.getSuppliers();
            if (suppliers && suppliers.length > 0) {
                await _client.from('proveedores').upsert(suppliers.map(s => ({
                    id: s.id,
                    razon_social: s.razonSocial,
                    rif: s.rif,
                    telefono: s.telefono,
                    contacto: s.contacto,
                    rubro: s.rubro
                })), { onConflict: 'id' });
            }
        }

        console.log(`[NovaSupabase] Catálogo cargado con éxito en Supabase (${inserted} productos).`);
        return { success: true, count: inserted };
    }

    // ==========================================
    // 5. ACTUALIZAR INTERFAZ Y ESTADO VISUAL
    // ==========================================
    function _updateUIStatus(isSyncing = false) {
        const dot = document.getElementById('cloudSyncDot');
        const label = document.getElementById('cloudSyncLabel');
        const pill = document.getElementById('cloudSyncPill');
        const queue = _getQueue();

        if (!dot || !label) return;

        if (isSyncing || _isSyncing) {
            dot.className = 'cloud-sync-dot syncing';
            label.innerText = 'Sincronizando...';
            if (pill) pill.title = 'Subiendo datos a la nube...';
        } else if (!_isOnline) {
            dot.className = 'cloud-sync-dot offline';
            label.innerText = queue.length > 0 ? `Modo Local (${queue.length} pend.)` : 'Modo Local (Sin red)';
            if (pill) pill.title = 'Operando 100% en local. Los datos se sincronizarán al volver internet.';
        } else if (queue.length > 0) {
            dot.className = 'cloud-sync-dot pending';
            label.innerText = `${queue.length} pendientes`;
            if (pill) pill.title = `${queue.length} registros en cola por enviar a la nube.`;
        } else {
            dot.className = 'cloud-sync-dot online';
            label.innerText = 'Nube Conectada';
            if (pill) pill.title = 'Conectado a Supabase en la nube. Todo al día.';
        }
    }

    async function fetchPendingCounterOrders() {
        if (!_client || !_isOnline) return [];
        try {
            const { data, error } = await _client
                .from('pedidos_mostrador')
                .select('*')
                .eq('estado', 'pendiente')
                .order('created_at', { ascending: false });
            if (error) return [];
            return (data || []).map(p => ({
                id: p.id,
                timestamp: p.created_at ? new Date(p.created_at).getTime() : Date.now(),
                fechaStr: p.created_at ? new Date(p.created_at).toLocaleDateString('es-VE') : '',
                horaStr: p.created_at ? new Date(p.created_at).toLocaleTimeString('es-VE', { hour: '2-digit', minute: '2-digit', hour12: true }) : '',
                title: (p.cliente && p.cliente.nombre) ? p.cliente.nombre : `Pedido ${p.id}`,
                customer: p.cliente,
                cart: p.items,
                estacion: p.estacion,
                vendedor: p.vendedor,
                tipoPrecio: p.tipo_precio,
                modoMayor: p.tipo_precio === 'mayor',
                totalUSD: parseFloat(p.total_usd) || 0,
                totalBs: parseFloat(p.total_bs) || 0,
                estado: p.estado
            }));
        } catch (e) {
            return [];
        }
    }

    async function markCounterOrderServed(orderId) {
        if (!_client || !_isOnline) {
            _enqueue('update', 'pedidos_mostrador', { id: orderId, estado: 'atendido' });
            return;
        }
        try {
            await _client.from('pedidos_mostrador').update({ estado: 'atendido' }).eq('id', orderId);
        } catch (e) {
            _enqueue('update', 'pedidos_mostrador', { id: orderId, estado: 'atendido' });
        }
    }

    // ==========================================
    // 5.1 SINCRONIZACIÓN BIDIRECCIONAL COMPLETA Y REALTIME (FUENTE ÚNICA DE VERDAD)
    // ==========================================
    let _realtimeChannel = null;
    let _isPulling = false;
    let _realtimePullTimer = null;

    function _scheduleRealtimePull() {
        clearTimeout(_realtimePullTimer);
        _realtimePullTimer = setTimeout(() => {
            if (_isOnline && !_isSyncing) {
                pullCloudUpdates();
            }
        }, 200);
    }

    function _mapRemoteProductToInv(r, prevItem) {
        const specs = (r.specs && typeof r.specs === 'object') ? r.specs : {};
        const isDisabled = (r.activo === false || specs.inhabilitado === true);
        if (isDisabled) {
            return Object.assign({}, prevItem || {}, {
                id: r.id,
                parentId: r.parent_id || (prevItem ? prevItem.parentId : null),
                name: '',
                descripcionDetallada: '',
                description: '',
                category: r.categoria || (prevItem ? prevItem.category : 'General'),
                costoCompra: 0,
                porcentajeUtilidad: 0,
                iva: (typeof specs.iva === 'number') ? specs.iva : (prevItem?.iva ?? 16),
                oferta: null,
                precioFinalUSD: 0,
                stock: 0,
                stockMinimo: parseInt(r.stock_minimo) || (prevItem ? prevItem.stockMinimo : 3),
                ubicacion: r.ubicacion || (prevItem ? prevItem.ubicacion : 'Almacén Central'),
                inhabilitado: true,
                activo: false
            });
        }
        const cost = parseFloat(r.costo_compra) || 0;
        const util = (typeof specs.porcentaje_utilidad === 'number') ? specs.porcentaje_utilidad : (prevItem?.porcentajeUtilidad ?? 30);
        const ivaVal = (typeof specs.iva === 'number') ? specs.iva : (prevItem?.iva ?? 16);
        const precioFinal = parseFloat(r.precio_novacliente) || +(cost * (1 + util / 100) * (1 + ivaVal / 100)).toFixed(2);
        const detailedDesc = r.descripcion || '';
        const catalogCleanName = _findCleanCatalogName(r.id);

        const remoteName = (r.nombre !== undefined && r.nombre !== null) ? String(r.nombre).trim() : '';

        return Object.assign({}, prevItem || {}, {
            id: r.id,
            parentId: r.parent_id || (prevItem ? prevItem.parentId : null),
            name: remoteName || catalogCleanName || (prevItem ? prevItem.name : r.id),
            descripcionDetallada: detailedDesc,
            description: detailedDesc,
            category: r.categoria || (prevItem ? prevItem.category : 'General'),
            costoCompra: cost,
            porcentajeUtilidad: util,
            iva: ivaVal,
            oferta: specs.oferta || (prevItem ? prevItem.oferta : null),
            precioFinalUSD: precioFinal,
            stock: parseInt(r.stock) || 0,
            stockMinimo: parseInt(r.stock_minimo) || (prevItem ? prevItem.stockMinimo : 3),
            ubicacion: r.ubicacion || (prevItem ? prevItem.ubicacion : 'Almacén Central'),
            inhabilitado: false,
            activo: true
        });
    }

    function _findCleanCatalogName(id) {
        if (typeof window.products === 'undefined' || !Array.isArray(window.products)) return null;
        for (let i = 0; i < window.products.length; i++) {
            const p = window.products[i];
            if (p.variants && Array.isArray(p.variants)) {
                const v = p.variants.find(x => x && x.id === id);
                if (v && v.name) return v.name;
            } else if (p.id === id && p.name) {
                return p.name;
            }
        }
        return null;
    }

    function _syncMemoryProductsFromInv(inv, remoteRowsById) {
        if (typeof window.products === 'undefined' || !Array.isArray(window.products)) return;

        const existingIds = new Set();
        const updatedProducts = [];

        window.products.forEach(p => {
            if (p.variants && Array.isArray(p.variants) && p.variants.length > 0) {
                const keptVariants = [];
                p.variants.forEach(v => {
                    if (inv[v.id]) {
                        const item = inv[v.id];
                        if (item.name !== undefined) v.name = item.name;
                        v.inhabilitado = !!item.inhabilitado;
                        v.activo = item.activo !== false;
                        v.descripcionDetallada = item.descripcionDetallada || '';
                        v.description = item.descripcionDetallada || '';
                        v.costoCompra = item.costoCompra;
                        v.porcentajeUtilidad = item.porcentajeUtilidad;
                        v.iva = item.iva;
                        v.price = item.precioFinalUSD;
                        v.precioVentaUSD = item.precioFinalUSD;
                        v.stock = typeof item.stock === 'number' ? item.stock : 0;
                        v.stockMinimo = typeof item.stockMinimo === 'number' ? item.stockMinimo : 3;
                        keptVariants.push(v);
                        existingIds.add(v.id);
                    }
                });
                if (keptVariants.length > 0) {
                    p.variants = keptVariants;
                    p.stock = keptVariants.reduce((sum, cv) => sum + (cv.stock || 0), 0);
                    updatedProducts.push(p);
                }
            } else if (inv[p.id]) {
                const item = inv[p.id];
                p.name = item.name;
                p.category = item.category;
                p.descripcionDetallada = item.descripcionDetallada || '';
                p.description = item.descripcionDetallada || '';
                p.costoCompra = item.costoCompra;
                p.porcentajeUtilidad = item.porcentajeUtilidad;
                p.iva = item.iva;
                p.price = item.precioFinalUSD;
                p.precioVentaUSD = item.precioFinalUSD;
                p.stock = typeof item.stock === 'number' ? item.stock : 0;
                p.stockMinimo = typeof item.stockMinimo === 'number' ? item.stockMinimo : 3;
                updatedProducts.push(p);
                existingIds.add(p.id);
            }
        });

        // Agregar productos creados desde otra computadora que no existan aún en window.products
        Object.keys(inv).forEach(id => {
            if (!existingIds.has(id)) {
                const item = inv[id];
                const rawRow = remoteRowsById ? remoteRowsById[id] : null;
                updatedProducts.push({
                    id: item.id,
                    name: item.name,
                    descripcionDetallada: item.descripcionDetallada || '',
                    description: item.descripcionDetallada || '',
                    category: item.category || 'General',
                    costoCompra: item.costoCompra || 0,
                    porcentajeUtilidad: item.porcentajeUtilidad ?? 30,
                    iva: item.iva ?? 16,
                    price: item.precioFinalUSD || 0,
                    precioVentaUSD: item.precioFinalUSD || 0,
                    images: (rawRow && Array.isArray(rawRow.imagenes) && rawRow.imagenes.length > 0) ? rawRow.imagenes : ['assets/products/default.png'],
                    specs: (rawRow && rawRow.specs) ? rawRow.specs : {}
                });
            }
        });

        window.products = updatedProducts;
    }

    let _auditLedgerTimer = null;

    function _packAuditLedger() {
        const voids = (window.NovaDB.getVoidSales ? window.NovaDB.getVoidSales() : []).slice(0, 120).map(v => ({
            id: v.id, s: v.saleId, ts: v.timestamp, f: v.fechaStr || '', h: v.horaStr || '',
            c: (v.cliente && v.cliente.nombre) ? v.cliente.nombre : (typeof v.cliente === 'string' ? v.cliente : ''),
            u: +(Number(v.totalUSD) || 0).toFixed(2), b: +(Number(v.totalBs) || 0).toFixed(2),
            m: v.motivo || '', r: v.responsable || ''
        }));
        const exch = (window.NovaDB.getProductExchanges ? window.NovaDB.getProductExchanges() : []).slice(0, 120).map(e => ({
            id: e.id, s: e.saleId || '', ts: e.timestamp, f: e.fechaStr || '', h: e.horaStr || '',
            ri: e.returnedItem?.id || '', rn: e.returnedItem?.name || '', rq: e.returnedQty || 1,
            ni: e.newItem?.id || '', nn: e.newItem?.name || '', nq: e.newQty || 1,
            d: +(Number(e.diferenciaUSD) || 0).toFixed(2), m: e.motivo || '', r: e.responsable || ''
        }));
        const prices = (window.NovaDB.getPriceChangeLogs ? window.NovaDB.getPriceChangeLogs() : []).slice(0, 150).map(p => ({
            id: p.id, ts: p.timestamp, f: p.fechaStr || '', h: p.horaStr || '',
            k: p.sku || '', n: p.name || '',
            c0: +(Number(p.costoAnterior) || 0).toFixed(2), c1: +(Number(p.costoNuevo) || 0).toFixed(2),
            p0: +(Number(p.precioAnterior) || 0).toFixed(2), p1: +(Number(p.precioNuevo) || 0).toFixed(2),
            u0: +(Number(p.utilidadAnterior) || 0).toFixed(1), u1: +(Number(p.utilidadNueva) || 0).toFixed(1),
            r: p.usuario || '', m: p.motivo || ''
        }));
        return JSON.stringify({ v: voids, x: exch, p: prices });
    }

    function _applyRemoteAuditLedger(rawJson) {
        if (!rawJson) return false;
        let parsed = null;
        try { parsed = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson; } catch (e) { return false; }
        if (!parsed || typeof parsed !== 'object') return false;

        let changed = false;
        const mergeById = (storageKey, mappedRemote) => {
            if (!Array.isArray(mappedRemote)) return;
            let local = [];
            try { local = JSON.parse(localStorage.getItem(storageKey) || '[]'); } catch (e) { local = []; }
            const map = new Map();
            mappedRemote.forEach(item => { if (item && item.id) map.set(item.id, item); });
            local.forEach(item => { if (item && item.id && !map.has(item.id)) map.set(item.id, item); });
            const merged = Array.from(map.values()).sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0)).slice(0, 300);
            const nextStr = JSON.stringify(merged);
            if (nextStr !== localStorage.getItem(storageKey)) {
                localStorage.setItem(storageKey, nextStr);
                changed = true;
            }
        };

        if (Array.isArray(parsed.v)) {
            mergeById('nova_erp_sale_voids', parsed.v.map(v => ({
                id: v.id, saleId: v.s, timestamp: v.ts, fechaStr: v.f || '', horaStr: v.h || '',
                cliente: { nombre: v.c || 'Cliente' }, totalUSD: v.u || 0, totalBs: v.b || 0,
                motivo: v.m || '', responsable: v.r || ''
            })));
        }
        if (Array.isArray(parsed.x)) {
            mergeById('nova_erp_product_exchanges', parsed.x.map(e => ({
                id: e.id, saleId: e.s || 'S/F', timestamp: e.ts, fechaStr: e.f || '', horaStr: e.h || '',
                returnedItem: { id: e.ri || '', name: e.rn || '' }, returnedQty: e.rq || 1,
                newItem: { id: e.ni || '', name: e.nn || '' }, newQty: e.nq || 1,
                diferenciaUSD: e.d || 0, motivo: e.m || '', responsable: e.r || ''
            })));
        }
        if (Array.isArray(parsed.p)) {
            mergeById('nova_erp_price_change_log', parsed.p.map(p => ({
                id: p.id, timestamp: p.ts, fechaStr: p.f || '', horaStr: p.h || '',
                sku: p.k || '', name: p.n || '',
                costoAnterior: p.c0 || 0, costoNuevo: p.c1 || 0,
                precioAnterior: p.p0 || 0, precioNuevo: p.p1 || 0,
                utilidadAnterior: p.u0 || 0, utilidadNueva: p.u1 || 0,
                usuario: p.r || '', motivo: p.m || ''
            })));
        }
        return changed;
    }

    function _scheduleAuditLedgerSync() {
        if (typeof window.NovaDB === 'undefined') return;
        if (_auditLedgerTimer) clearTimeout(_auditLedgerTimer);
        _auditLedgerTimer = setTimeout(() => {
            _enqueue('upsert', 'configuracion', {
                id: 'audit_ledger',
                empresa_lema: _packAuditLedger(),
                updated_at: new Date().toISOString()
            });
        }, 600);
    }

    function _refreshActiveViewsAfterSync() {
        if (typeof currentView !== 'undefined' && currentView === 'dashboard' && typeof renderDashboardView === 'function') {
            renderDashboardView();
        }
        if (typeof currentView !== 'undefined' && currentView === 'reports' && typeof NovaReports !== 'undefined' && typeof NovaReports.renderReportsView === 'function') {
            NovaReports.renderReportsView();
        }
        const repModal = document.getElementById('reportViewerModal');
        if (repModal && repModal.classList.contains('active') && typeof NovaReports !== 'undefined' && typeof NovaReports.setDateRangeInModal === 'function') {
            const sel = document.getElementById('reportModalPeriodSelect');
            if (sel) NovaReports.setDateRangeInModal(sel.value);
        }
    }

    async function _uploadMissingRows(table, localRows, mapFn) {
        if (!Array.isArray(localRows) || localRows.length === 0) return 0;
        const existingRes = await _fetchAllPaginated(table, 'id');
        if (existingRes.error) return 0;
        const existingIds = new Set((existingRes.data || []).map(r => r.id));
        const missing = localRows.filter(r => r && r.id && !existingIds.has(r.id)).map(mapFn);
        if (missing.length === 0) return 0;
        for (let i = 0; i < missing.length; i += 50) {
            await _client.from(table).upsert(missing.slice(i, i + 50), { onConflict: 'id', ignoreDuplicates: true });
        }
        return missing.length;
    }

    async function _backfillLocalReportsToCloud() {
        if (!_client || !_isOnline || typeof window.NovaDB === 'undefined') return false;
        let uploaded = 0;

        try {
            const sales = window.NovaDB.getSales ? window.NovaDB.getSales() : [];
            uploaded += await _uploadMissingRows('ventas', sales, s => {
                const mp = Array.isArray(s.metodosPago) ? s.metodosPago.map(m => Object.assign({}, m)) : [];
                if (s.modoMayor) {
                    if (mp.length === 0) mp.push({ metodo: s.tipoDocumento === 'presupuesto' ? 'Presupuesto' : 'Contado', montoUSD: s.totalUSD || 0, montoBs: s.totalBs || 0 });
                    mp[0].modoMayor = true;
                }
                if (s.anulada) {
                    if (mp.length === 0) mp.push({ metodo: 'Anulada', montoUSD: 0, montoBs: 0 });
                    mp[0].anulada = true;
                    mp[0].motivoAnulacion = s.motivoAnulacion || '';
                    mp[0].fechaAnulacionStr = s.fechaAnulacionStr || '';
                    mp[0].responsableAnulacion = s.responsableAnulacion || '';
                }
                return {
                    id: s.id,
                    timestamp: s.timestamp,
                    fecha_str: s.fechaStr || '',
                    hora_str: s.horaStr || '',
                    cliente: s.cliente || {},
                    items: s.items || [],
                    tipo_precio: s.tipoPrecio || 'publico',
                    tipo_documento: s.tipoDocumento || 'factura',
                    tasa_bcv: s.tasaBCV || 0,
                    total_usd: s.totalUSD || 0,
                    total_bs: s.totalBs || 0,
                    metodos_pago: mp,
                    monto_pagado_usd: s.montoPagadoUSD || 0,
                    monto_pagado_bs: s.montoPagadoBs || 0,
                    vuelto_usd: s.vueltoUSD || 0,
                    vuelto_bs: s.vueltoBs || 0,
                    vendedor: s.vendedor || 'Caja Principal'
                };
            });

            const expenses = window.NovaDB.getExpenses ? window.NovaDB.getExpenses() : [];
            uploaded += await _uploadMissingRows('egresos', expenses, e => ({
                id: e.id,
                timestamp: e.timestamp,
                fecha_str: e.fechaStr || '',
                concepto: e.concepto || '',
                categoria: e.categoria || 'General',
                monto_usd: e.montoUSD || 0,
                monto_bs: e.montoBs || 0,
                metodo_pago: e.metodoPago || 'Efectivo USD'
            }));

            const purchases = window.NovaDB.getPurchases ? window.NovaDB.getPurchases() : [];
            uploaded += await _uploadMissingRows('compras', purchases, c => {
                const cleanNotes = String(c.notas || '').replace(/\s*\[\[CXP:.*?\]\]/, '').trim();
                let notas = cleanNotes;
                if (c.esCredito || c.pagadoCredito) {
                    const meta = JSON.stringify({
                        c: !!c.esCredito,
                        p: !!c.pagadoCredito,
                        t: c.terminoComercial || '30 Días (Crédito)',
                        v: c.fechaVencimiento || ''
                    });
                    notas = cleanNotes ? `${cleanNotes} [[CXP:${meta}]]` : `[[CXP:${meta}]]`;
                }
                return {
                    id: c.id,
                    timestamp: c.timestamp,
                    fecha_str: c.fechaStr || '',
                    proveedor_id: c.proveedorId || '',
                    proveedor_nombre: c.proveedorNombre || '',
                    factura_numero: c.facturaNumero || '',
                    items: c.items || [],
                    total_usd: c.totalUSD || 0,
                    notas
                };
            });

            const shifts = window.NovaDB.getCashShifts ? window.NovaDB.getCashShifts() : [];
            uploaded += await _uploadMissingRows('turnos_caja', shifts, _buildShiftCloudRow);

            const customers = window.NovaDB.getCustomers ? window.NovaDB.getCustomers() : [];
            uploaded += await _uploadMissingRows('clientes', customers, c => ({
                id: c.id,
                nombre: c.nombre || '',
                rif: c.rif || '',
                telefono: c.telefono || '',
                direccion: c.direccion || '',
                tipo: c.tipo || 'cliente',
                notas: c.notas || ''
            }));

            const suppliers = window.NovaDB.getSuppliers ? window.NovaDB.getSuppliers() : [];
            uploaded += await _uploadMissingRows('proveedores', suppliers, s => ({
                id: s.id,
                razon_social: s.razonSocial || '',
                rif: s.rif || '',
                telefono: s.telefono || '',
                contacto: s.contacto || '',
                rubro: s.rubro || ''
            }));

            // Backfill bitácora compacta (anulaciones, cambios de mercancía, ajustes de precio)
            const localVoids = window.NovaDB.getVoidSales ? window.NovaDB.getVoidSales() : [];
            const localExch = window.NovaDB.getProductExchanges ? window.NovaDB.getProductExchanges() : [];
            const localPrices = window.NovaDB.getPriceChangeLogs ? window.NovaDB.getPriceChangeLogs() : [];
            if (localVoids.length > 0 || localExch.length > 0 || localPrices.length > 0) {
                const { data: ledgerRow } = await _client
                    .from('configuracion')
                    .select('empresa_lema')
                    .eq('id', 'audit_ledger')
                    .maybeSingle();
                if (ledgerRow && ledgerRow.empresa_lema) {
                    _applyRemoteAuditLedger(ledgerRow.empresa_lema);
                }
                const packed = _packAuditLedger();
                if (!ledgerRow || ledgerRow.empresa_lema !== packed) {
                    await _client.from('configuracion').upsert([{
                        id: 'audit_ledger',
                        empresa_lema: packed,
                        updated_at: new Date().toISOString()
                    }], { onConflict: 'id' });
                    uploaded++;
                }
            }

            // Backfill Kardex/Mermas solo si movimientos_stock está vacío en la nube
            const localLogs = window.NovaDB.getStockLogs ? window.NovaDB.getStockLogs() : [];
            if (localLogs.length > 0) {
                const { count } = await _client.from('movimientos_stock').select('*', { count: 'exact', head: true });
                if (count === 0) {
                    const batch = localLogs.slice(0, 150).reverse().map(l => ({
                        producto_id: l.productId,
                        new_stock: parseInt(l.newStock) || 0,
                        reason: `${l.reason || 'Movimiento'} [[SL:${parseInt(l.oldStock) || 0},${parseInt(l.diff) || 0},${l.user || 'Sistema'}]]`
                    }));
                    for (let i = 0; i < batch.length; i += 50) {
                        await _client.from('movimientos_stock').insert(batch.slice(i, i + 50));
                    }
                    uploaded += batch.length;
                }
            }

            if (uploaded > 0) {
                console.log(`[NovaSupabase] Respaldo inicial completado: ${uploaded} registros de reportes subidos a la nube.`);
                if (typeof _notifyOtherPCs === 'function') _notifyOtherPCs('reportes_backfill');
            }
            return uploaded > 0;
        } catch (e) {
            console.warn('[NovaSupabase] Aviso en respaldo inicial de reportes:', e);
            return false;
        }
    }

    async function _fetchAllPaginated(table, selectCols, orderCol) {
        const allRows = [];
        const pageSize = 1000;
        let from = 0;
        let hasMore = true;

        while (hasMore) {
            let query = _client.from(table).select(selectCols);
            if (orderCol) query = query.order(orderCol, { ascending: false });
            const { data, error } = await query.range(from, from + pageSize - 1);
            if (error) return { data: null, error };
            if (!data || data.length === 0) {
                hasMore = false;
            } else {
                allRows.push(...data);
                if (data.length < pageSize) hasMore = false;
                else from += pageSize;
            }
        }
        return { data: allRows, error: null };
    }

    async function pullCloudUpdates() {
        if (!_client || !_isOnline || _isSyncing || _isPulling || _getQueue().length > 0) return false;
        if (typeof window.NovaDB === 'undefined') return false;
        if (!(await _hasAuthenticatedSession())) return false;

        _isPulling = true;
        try {
            let anyChanged = false;
            let productsChanged = false;
            let customersChanged = false;
            let cashOrSalesChanged = false;
            let purchasesChanged = false;

            // 0. CONFIGURACIÓN, TASA BCV Y BITÁCORA COMPACTA DE AUDITORÍA DESDE LA NUBE
            try {
                const { data: cfgRows, error: cfgErr } = await _client
                    .from('configuracion')
                    .select('*')
                    .in('id', ['default', 'audit_ledger']);

                const remoteCfg = (!cfgErr && Array.isArray(cfgRows)) ? cfgRows.find(r => r.id === 'default') : null;
                const remoteAudit = (!cfgErr && Array.isArray(cfgRows)) ? cfgRows.find(r => r.id === 'audit_ledger') : null;

                if (remoteAudit && remoteAudit.empresa_lema) {
                    if (_applyRemoteAuditLedger(remoteAudit.empresa_lema)) anyChanged = true;
                }

                if (!cfgErr && remoteCfg) {
                    const localSettings = window.NovaDB.getSettings();
                    let cfgChanged = false;

                    const remoteTasaBCV = parseFloat(remoteCfg.tasa_bcv);
                    if (!isNaN(remoteTasaBCV) && remoteTasaBCV > 0 && Math.abs(remoteTasaBCV - (localSettings.tasaBCV || 0)) > 0.001) {
                        localSettings.tasaBCV = remoteTasaBCV;
                        cfgChanged = true;
                    }

                    const remoteTasaInt = parseFloat(remoteCfg.tasa_interna);
                    if (!isNaN(remoteTasaInt) && remoteTasaInt > 0 && Math.abs(remoteTasaInt - (localSettings.tasaInterna || 0)) > 0.001) {
                        localSettings.tasaInterna = remoteTasaInt;
                        cfgChanged = true;
                    }

                    const remoteUtil = parseFloat(remoteCfg.porcentaje_utilidad);
                    if (!isNaN(remoteUtil) && remoteUtil > 0 && Math.abs(remoteUtil - (localSettings.porcentajeUtilidad || 0)) > 0.0001) {
                        localSettings.porcentajeUtilidad = remoteUtil;
                        cfgChanged = true;
                    }

                    const remoteIva = parseFloat(remoteCfg.porcentaje_iva);
                    if (!isNaN(remoteIva) && remoteIva >= 1 && Math.abs(remoteIva - (localSettings.porcentajeIva || 0)) > 0.0001) {
                        localSettings.porcentajeIva = remoteIva;
                        cfgChanged = true;
                    }

                    if (!localSettings.empresa) localSettings.empresa = {};
                    if (remoteCfg.empresa_nombre && localSettings.empresa.nombre !== remoteCfg.empresa_nombre) {
                        localSettings.empresa.nombre = remoteCfg.empresa_nombre;
                        cfgChanged = true;
                    }
                    if (remoteCfg.empresa_rif && localSettings.empresa.rif !== remoteCfg.empresa_rif) {
                        localSettings.empresa.rif = remoteCfg.empresa_rif;
                        cfgChanged = true;
                    }
                    if (remoteCfg.empresa_telefono && localSettings.empresa.telefono !== remoteCfg.empresa_telefono) {
                        localSettings.empresa.telefono = remoteCfg.empresa_telefono;
                        cfgChanged = true;
                    }
                    if (remoteCfg.empresa_direccion && localSettings.empresa.direccion !== remoteCfg.empresa_direccion) {
                        localSettings.empresa.direccion = remoteCfg.empresa_direccion;
                        cfgChanged = true;
                    }
                    if (remoteCfg.empresa_lema && localSettings.empresa.lema !== remoteCfg.empresa_lema) {
                        localSettings.empresa.lema = remoteCfg.empresa_lema;
                        cfgChanged = true;
                    }
                    if (remoteCfg.empresa_email && localSettings.empresa.email !== remoteCfg.empresa_email) {
                        localSettings.empresa.email = remoteCfg.empresa_email;
                        cfgChanged = true;
                    }

                    if (cfgChanged) {
                        localStorage.setItem('nova_erp_settings', JSON.stringify(localSettings));
                        anyChanged = true;
                        if (typeof updateBCVDisplay === 'function') updateBCVDisplay();
                        if (typeof renderPOSCart === 'function') renderPOSCart();
                        if (typeof renderPOSCatalog === 'function') renderPOSCatalog();
                    }
                }

                // Sincronizar Plantillas POS desde configuracion.pos_templates
                const { data: tplRow } = await _client.from('configuracion').select('empresa_lema').eq('id', 'pos_templates').maybeSingle();
                if (tplRow && typeof tplRow.empresa_lema === 'string' && tplRow.empresa_lema.startsWith('[')) {
                    const prevTpl = localStorage.getItem('nova_erp_pos_templates');
                    if (prevTpl !== tplRow.empresa_lema) {
                        localStorage.setItem('nova_erp_pos_templates', tplRow.empresa_lema);
                        anyChanged = true;
                    }
                }
            } catch (cfgEx) {
                console.warn('[NovaSupabase] Error sincronizando configuración:', cfgEx);
            }

            // 1. PRODUCTOS E INVENTARIO (Fuente única de verdad)
            const prodRes = await _fetchAllPaginated(
                'productos',
                'id, parent_id, nombre, categoria, descripcion, costo_compra, precio_novacliente, specs, stock, stock_minimo, ubicacion, imagenes, activo'
            );
            if (!prodRes.error && Array.isArray(prodRes.data) && prodRes.data.length > 0) {
                const prevInv = window.NovaDB.getInventory();
                const prevInvJson = JSON.stringify(prevInv);
                const freshInv = Object.assign({}, prevInv);
                const rowsById = {};
                const invalidRemoteIds = [];

                prodRes.data.forEach(r => {
                    const sku = String(r.id || '').trim();
                    if (!_isValidErpSku(sku)) {
                        invalidRemoteIds.push(r.id);
                        delete freshInv[r.id];
                        return;
                    }
                    rowsById[r.id] = r;
                    freshInv[r.id] = _mapRemoteProductToInv(r, prevInv[r.id]);
                });

                Object.keys(freshInv).forEach(k => {
                    if (!_isValidErpSku(k)) {
                        delete freshInv[k];
                    }
                });

                if (invalidRemoteIds.length > 0) {
                    console.log(`[NovaSupabase] Eliminando ${invalidRemoteIds.length} SKUs no estándar de Supabase:`, invalidRemoteIds);
                    _client.from('productos').delete().in('id', invalidRemoteIds).then(({ error }) => {
                        if (error) console.warn('[NovaSupabase] No se pudieron eliminar SKUs no estándar en nube:', error.message);
                    });
                }

                const newInvJson = JSON.stringify(freshInv);
                localStorage.setItem('nova_erp_cloud_synced', '1');
                if (newInvJson !== prevInvJson) {
                    localStorage.setItem('nova_erp_inventory', newInvJson);
                    productsChanged = true;
                    anyChanged = true;
                }
                _syncMemoryProductsFromInv(freshInv, rowsById);
            }

            // 2. CLIENTES (CRM)
            const { data: remoteCust, error: custErr } = await _client
                .from('clientes')
                .select('*')
                .order('id', { ascending: true });

            if (!custErr && Array.isArray(remoteCust)) {
                let mappedCust = remoteCust.map(rc => ({
                    id: rc.id,
                    nombre: rc.nombre,
                    rif: rc.rif,
                    telefono: rc.telefono || '',
                    direccion: rc.direccion || '',
                    tipo: rc.tipo || 'cliente',
                    notas: rc.notas || ''
                }));
                if (!mappedCust.some(c => c.id === 'CLI-001')) {
                    mappedCust.unshift({ id: "CLI-001", nombre: "Cliente Mostrador (Contado)", rif: "V-00000000", telefono: "0424-0000000", direccion: "Cabimas, Edo. Zulia", tipo: "cliente", notas: "Cliente general" });
                }
                if (!mappedCust.some(c => c.id === 'CLI-TALLER')) {
                    mappedCust.push({ id: "CLI-TALLER", nombre: "Taller Nova", rif: "J-504401994", telefono: "+58 424-6192394", direccion: "Galpón NOVA RefriMotors, Av. Carabobo, Cabimas, Edo. Zulia", tipo: "taller", notas: "Taller interno NOVA (Protegido)" });
                }
                // Garantizar que CLI-001 y CLI-TALLER queden primero
                mappedCust.sort((a, b) => {
                    if (a.id === 'CLI-001') return -1;
                    if (b.id === 'CLI-001') return 1;
                    if (a.id === 'CLI-TALLER') return -1;
                    if (b.id === 'CLI-TALLER') return 1;
                    return a.id.localeCompare(b.id);
                });
                const newCustJson = JSON.stringify(mappedCust);
                if (newCustJson !== localStorage.getItem('nova_erp_customers')) {
                    localStorage.setItem('nova_erp_customers', newCustJson);
                    customersChanged = true;
                    anyChanged = true;
                }
            }

            // 3. VENTAS Y FACTURACIÓN
            const salesRes = await _fetchAllPaginated('ventas', '*', 'timestamp');
            if (!salesRes.error && Array.isArray(salesRes.data) && salesRes.data.length > 0) {
                const mappedSales = salesRes.data.map(s => {
                    const mp = Array.isArray(s.metodos_pago) ? s.metodos_pago : [];
                    const isCredit = mp.some(m => m && /cr[eé]dito/i.test(String(m.metodo || '')));
                    const isPaidCredit = mp.some(m => m && m.pagadoCredito === true);
                    const voidMeta = mp.find(m => m && m.anulada === true) || null;
                    const fiscalMeta = mp.find(m => m && (m.numeroFiscal || m.notaCreditoFiscal)) || {};
                    const isWholesale = mp.some(m => m && m.modoMayor === true);
                    return {
                        id: s.id,
                        timestamp: Number(s.timestamp) || (s.created_at ? new Date(s.created_at).getTime() : Date.now()),
                        fechaStr: s.fecha_str || '',
                        horaStr: s.hora_str || '',
                        cliente: s.cliente || { nombre: 'Cliente Mostrador', rif: 'V-00000000' },
                        items: Array.isArray(s.items) ? s.items : [],
                        tipoPrecio: s.tipo_precio || 'publico',
                        modoMayor: isWholesale,
                        tipoDocumento: s.tipo_documento || 'factura',
                        numeroFiscal: s.numero_fiscal || fiscalMeta.numeroFiscal || '',
                        serialFiscal: fiscalMeta.serialFiscal || '',
                        fechaFiscalStr: fiscalMeta.fechaFiscalStr || '',
                        horaFiscal: fiscalMeta.horaFiscal || '',
                        fiscalDetalle: fiscalMeta.fiscalDetalle || '',
                        fiscalImpresaAt: fiscalMeta.fiscalImpresaAt || '',
                        notaCreditoFiscal: fiscalMeta.notaCreditoFiscal || '',
                        notaCreditoDetalle: fiscalMeta.notaCreditoDetalle || '',
                        facturaAfectada: fiscalMeta.facturaAfectada || '',
                        tasaBCV: parseFloat(s.tasa_bcv) || 0,
                        totalUSD: parseFloat(s.total_usd) || 0,
                        totalBs: parseFloat(s.total_bs) || 0,
                        metodosPago: mp,
                        esCredito: isCredit,
                        pagadoCredito: isPaidCredit,
                        estadoPago: isCredit ? (isPaidCredit ? 'pagado' : 'pendiente') : 'pagado',
                        anulada: !!voidMeta,
                        motivoAnulacion: voidMeta ? (voidMeta.motivoAnulacion || '') : '',
                        fechaAnulacionStr: voidMeta ? (voidMeta.fechaAnulacionStr || '') : '',
                        responsableAnulacion: voidMeta ? (voidMeta.responsableAnulacion || '') : '',
                        montoPagadoUSD: parseFloat(s.monto_pagado_usd) || 0,
                        montoPagadoBs: parseFloat(s.monto_pagado_bs) || 0,
                        vueltoUSD: parseFloat(s.vuelto_usd) || 0,
                        vueltoBs: parseFloat(s.vuelto_bs) || 0,
                        vendedor: s.vendedor || 'Caja Principal',
                        cajero: s.cajero || 'MASTER'
                    };
                });
                const newSalesJson = JSON.stringify(mappedSales);
                if (newSalesJson !== localStorage.getItem('nova_erp_sales')) {
                    localStorage.setItem('nova_erp_sales', newSalesJson);
                    cashOrSalesChanged = true;
                    anyChanged = true;
                }
                if (window.NovaDB && window.NovaDB.reconcileActiveShiftSales) {
                    window.NovaDB.reconcileActiveShiftSales();
                }
            }

            // 4. EGRESOS DE CAJA
            const { data: remoteExp, error: expErr } = await _client
                .from('egresos')
                .select('*')
                .order('timestamp', { ascending: false });

            if (!expErr && Array.isArray(remoteExp) && remoteExp.length > 0) {
                const mappedExp = remoteExp.map(e => ({
                    id: e.id,
                    timestamp: Number(e.timestamp) || (e.created_at ? new Date(e.created_at).getTime() : Date.now()),
                    fechaStr: e.fecha_str || '',
                    concepto: e.concepto || '',
                    categoria: e.categoria || 'General',
                    montoUSD: parseFloat(e.monto_usd) || 0,
                    montoBs: parseFloat(e.monto_bs) || 0,
                    metodoPago: e.metodo_pago || 'Efectivo USD'
                }));
                const newExpJson = JSON.stringify(mappedExp);
                if (newExpJson !== localStorage.getItem('nova_erp_expenses')) {
                    localStorage.setItem('nova_erp_expenses', newExpJson);
                    cashOrSalesChanged = true;
                    anyChanged = true;
                }
            }

            // 5. PROVEEDORES
            const { data: remoteSupp, error: suppErr } = await _client
                .from('proveedores')
                .select('*')
                .order('id', { ascending: true });

            if (!suppErr && Array.isArray(remoteSupp)) {
                const mappedSupp = remoteSupp.map(s => ({
                    id: s.id,
                    razonSocial: s.razon_social || '',
                    rif: s.rif || '',
                    telefono: s.telefono || '',
                    contacto: s.contacto || '',
                    rubro: s.rubro || ''
                }));
                const newSuppJson = JSON.stringify(mappedSupp);
                if (newSuppJson !== localStorage.getItem('nova_erp_suppliers')) {
                    localStorage.setItem('nova_erp_suppliers', newSuppJson);
                    purchasesChanged = true;
                    anyChanged = true;
                }
            }

            // 6. COMPRAS A PROVEEDORES
            const { data: remotePurch, error: purchErr } = await _client
                .from('compras')
                .select('*')
                .order('timestamp', { ascending: false });

            if (!purchErr && Array.isArray(remotePurch) && remotePurch.length > 0) {
                const mappedPurch = remotePurch.map(c => {
                    const str = String(c.notas || '');
                    const m = str.match(/\[\[CXP:(.*?)\]\]/);
                    const cleanNotas = str.replace(/\s*\[\[CXP:.*?\]\]/, '').trim();
                    let cxp = { c: false, p: false, t: 'Contado', v: '' };
                    if (m) {
                        try { cxp = Object.assign(cxp, JSON.parse(m[1])); } catch (e) { }
                    }
                    return {
                        id: c.id,
                        timestamp: Number(c.timestamp) || (c.created_at ? new Date(c.created_at).getTime() : Date.now()),
                        fechaStr: c.fecha_str || '',
                        proveedorId: c.proveedor_id || '',
                        proveedorNombre: c.proveedor_nombre || '',
                        facturaNumero: c.factura_numero || '',
                        items: Array.isArray(c.items) ? c.items : [],
                        totalUSD: parseFloat(c.total_usd) || 0,
                        notas: cleanNotas,
                        esCredito: !!cxp.c,
                        pagadoCredito: !!cxp.p,
                        condicionPago: cxp.c ? 'credito' : 'contado',
                        terminoComercial: cxp.t || (cxp.c ? '30 Días (Crédito)' : 'Contado'),
                        fechaVencimiento: cxp.v || ''
                    };
                });
                const newPurchJson = JSON.stringify(mappedPurch);
                if (newPurchJson !== localStorage.getItem('nova_erp_purchases')) {
                    localStorage.setItem('nova_erp_purchases', newPurchJson);
                    purchasesChanged = true;
                    anyChanged = true;
                }
            }

            // 7. TURNOS Y CIERRES DE CAJA
            const { data: remoteShifts, error: shiftErr } = await _client
                .from('turnos_caja')
                .select('*')
                .order('created_at', { ascending: false });

            if (!shiftErr && Array.isArray(remoteShifts) && remoteShifts.length > 0) {
                const mappedShifts = remoteShifts.map(t => {
                    const rc = (t.arqueo_fisico && t.arqueo_fisico.resumenCierre) ? t.arqueo_fisico.resumenCierre : null;
                    return {
                        id: t.id,
                        fechaApertura: t.fecha_apertura || '',
                        fechaCierre: t.fecha_cierre || null,
                        montoInicialUSD: parseFloat(t.monto_inicial_usd) || 0,
                        montoInicialBs: parseFloat(t.monto_inicial_bs) || 0,
                        estado: t.estado || 'cerrada',
                        ventasIds: Array.isArray(t.ventas_ids) ? t.ventas_ids : [],
                        egresosIds: Array.isArray(t.egresos_ids) ? t.egresos_ids : [],
                        arqueoFisico: t.arqueo_fisico || null,
                        ...(rc ? {
                            totalVentasUSD: parseFloat(rc.totalVentasUSD) || 0,
                            totalVentasBs: parseFloat(rc.totalVentasBs) || 0,
                            totalesPorMetodo: rc.totalesPorMetodo || null,
                            totalesPorBanco: rc.totalesPorBanco || null,
                            usuario: rc.usuario || 'MASTER',
                            tasaBCV: parseFloat(rc.tasaBCV) || 0
                        } : {})
                    };
                });
                // Mantener un turno abierto si todos los remotos están cerrados, o adoptar el remoto abierto
                const localShifts = window.NovaDB.getCashShifts ? window.NovaDB.getCashShifts() : [];
                const localOpen = localShifts.find(s => s.estado === 'abierta' || s.estado === 'abierto');
                const remoteOpen = mappedShifts.find(s => s.estado === 'abierta' || s.estado === 'abierto');

                if (remoteOpen) {
                    // Si ambos tienen turno abierto pero con distinto ID, unificar ventas e IDs
                    if (localOpen && localOpen.id !== remoteOpen.id) {
                        (localOpen.ventasIds || []).forEach(vid => {
                            if (!remoteOpen.ventasIds.includes(vid)) remoteOpen.ventasIds.push(vid);
                        });
                        (localOpen.egresosIds || []).forEach(eid => {
                            if (!remoteOpen.egresosIds.includes(eid)) remoteOpen.egresosIds.push(eid);
                        });
                    }
                } else if (localOpen) {
                    mappedShifts.unshift(localOpen);
                }

                const newShiftJson = JSON.stringify(mappedShifts);
                if (newShiftJson !== localStorage.getItem('nova_erp_cash_shifts')) {
                    localStorage.setItem('nova_erp_cash_shifts', newShiftJson);
                    cashOrSalesChanged = true;
                    anyChanged = true;
                }
                if (window.NovaDB && window.NovaDB.reconcileActiveShiftSales) {
                    window.NovaDB.reconcileActiveShiftSales();
                }
            }

            // 8. MOVIMIENTOS DE STOCK (KARDEX Y MERMAS) - Últimos 300 registros ligeros
            try {
                const { data: remoteMovs, error: movErr } = await _client
                    .from('movimientos_stock')
                    .select('id, producto_id, new_stock, reason, created_at')
                    .order('id', { ascending: false })
                    .limit(300);

                if (!movErr && Array.isArray(remoteMovs) && remoteMovs.length > 0) {
                    const mappedLogs = remoteMovs.map(m => {
                        const rawReason = String(m.reason || '');
                        const slMatch = rawReason.match(/\[\[SL:(-?\d+),(-?\d+),(.*?)\]\]/);
                        const cleanReason = rawReason.replace(/\s*\[\[SL:.*?\]\]/, '').trim();
                        const dt = m.created_at ? new Date(m.created_at) : new Date();
                        const oldSt = slMatch ? (parseInt(slMatch[1]) || 0) : (parseInt(m.new_stock) || 0);
                        const diffSt = slMatch ? (parseInt(slMatch[2]) || 0) : 0;
                        return {
                            productId: m.producto_id,
                            oldStock: oldSt,
                            newStock: parseInt(m.new_stock) || 0,
                            diff: diffSt,
                            reason: cleanReason || 'Sincronización',
                            user: slMatch ? (slMatch[3] || 'Sistema') : 'Sistema',
                            timestamp: dt.getTime(),
                            fechaStr: dt.toLocaleDateString('es-VE'),
                            horaStr: dt.toLocaleTimeString('es-VE', { hour: '2-digit', minute: '2-digit', hour12: true })
                        };
                    });
                    const newLogsJson = JSON.stringify(mappedLogs);
                    if (newLogsJson !== localStorage.getItem('nova_erp_stock_logs')) {
                        localStorage.setItem('nova_erp_stock_logs', newLogsJson);
                        anyChanged = true;
                    }
                }
            } catch (movEx) {
                console.warn('[NovaSupabase] Error sincronizando Kardex/Mermas:', movEx);
            }

            // Refrescar únicamente las vistas afectadas
            if (productsChanged) {
                if (typeof renderInventoryView === 'function') renderInventoryView();
                if (typeof renderPOSCatalog === 'function') renderPOSCatalog();
            }
            if (customersChanged) {
                if (typeof renderCustomersView === 'function') renderCustomersView();
                if (typeof renderPOSCustomerSelect === 'function') renderPOSCustomerSelect();
            }
            if (cashOrSalesChanged) {
                if (typeof renderCashView === 'function') renderCashView();
            }
            if (purchasesChanged) {
                if (typeof renderPurchasesView === 'function') renderPurchasesView();
            }
            if (anyChanged) {
                _refreshActiveViewsAfterSync();
            }

            return anyChanged;
        } catch (e) {
            console.warn('[NovaSupabase] Aviso al descargar actualizaciones de la nube:', e);
            return false;
        } finally {
            _isPulling = false;
        }
    }

    function _notifyOtherPCs(reason = 'sync') {
        if (!_broadcastChannel || !_broadcastReady) return;
        try {
            _broadcastChannel.send({
                type: 'broadcast',
                event: 'erp-sync',
                payload: { ts: Date.now(), reason }
            }).catch(() => { });
        } catch (e) { }
    }

    function _subscribeRealtime() {
        if (!_client) return;
        try {
            // Bus Broadcast en Tiempo Real (funciona sin requerir publicación Postgres en Supabase)
            if (!_broadcastChannel) {
                _broadcastChannel = _client
                    .channel('nova-erp-sync-bus', { config: { broadcast: { self: false } } })
                    .on('broadcast', { event: 'erp-sync' }, () => {
                        _scheduleRealtimePull();
                    })
                    .subscribe((status) => {
                        _broadcastReady = (status === 'SUBSCRIBED');
                    });
            }

            if (_realtimeChannel) return;
            _realtimeChannel = _client
                .channel('nova-erp-realtime')
                .on('postgres_changes', { event: '*', schema: 'public', table: 'productos' }, (payload) => {
                    if (typeof window.NovaDB === 'undefined') return;
                    const inv = window.NovaDB.getInventory();
                    if (payload.eventType === 'DELETE' && payload.old && payload.old.id) {
                        delete inv[payload.old.id];
                        localStorage.setItem('nova_erp_inventory', JSON.stringify(inv));
                        _syncMemoryProductsFromInv(inv, null);
                    } else if (payload.new) {
                        inv[payload.new.id] = _mapRemoteProductToInv(payload.new, inv[payload.new.id]);
                        localStorage.setItem('nova_erp_inventory', JSON.stringify(inv));
                        _syncMemoryProductsFromInv(inv, { [payload.new.id]: payload.new });
                    }
                    if (typeof renderInventoryView === 'function') renderInventoryView();
                    if (typeof renderPOSCatalog === 'function') renderPOSCatalog();
                })
                .on('postgres_changes', { event: '*', schema: 'public', table: 'clientes' }, (payload) => {
                    if (typeof window.NovaDB === 'undefined') return;
                    let list = window.NovaDB.getCustomers();
                    if (payload.eventType === 'DELETE' && payload.old && payload.old.id) {
                        list = list.filter(c => c.id !== payload.old.id);
                    } else if (payload.new) {
                        const rc = payload.new;
                        const idx = list.findIndex(c => c.id === rc.id);
                        const mapped = {
                            id: rc.id,
                            nombre: rc.nombre,
                            rif: rc.rif,
                            telefono: rc.telefono || '',
                            direccion: rc.direccion || '',
                            tipo: rc.tipo || 'cliente',
                            notas: rc.notas || ''
                        };
                        if (idx !== -1) list[idx] = mapped;
                        else list.push(mapped);
                    }
                    localStorage.setItem('nova_erp_customers', JSON.stringify(list));
                    if (typeof renderCustomersView === 'function') renderCustomersView();
                    if (typeof renderPOSCustomerSelect === 'function') renderPOSCustomerSelect();
                    _refreshActiveViewsAfterSync();
                })
                .on('postgres_changes', { event: '*', schema: 'public', table: 'ventas' }, () => _scheduleRealtimePull())
                .on('postgres_changes', { event: '*', schema: 'public', table: 'egresos' }, () => _scheduleRealtimePull())
                .on('postgres_changes', { event: '*', schema: 'public', table: 'compras' }, () => _scheduleRealtimePull())
                .on('postgres_changes', { event: '*', schema: 'public', table: 'proveedores' }, () => _scheduleRealtimePull())
                .on('postgres_changes', { event: '*', schema: 'public', table: 'turnos_caja' }, () => _scheduleRealtimePull())
                .on('postgres_changes', { event: '*', schema: 'public', table: 'movimientos_stock' }, () => _scheduleRealtimePull())
                .on('postgres_changes', { event: '*', schema: 'public', table: 'configuracion' }, (payload) => {
                    if (typeof window.NovaDB === 'undefined') return;
                    const newRow = payload.new;
                    if (!newRow) return;

                    if (newRow.id === 'audit_ledger') {
                        if (_applyRemoteAuditLedger(newRow.empresa_lema)) {
                            _refreshActiveViewsAfterSync();
                        }
                        return;
                    }

                    const local = window.NovaDB.getSettings();
                    let changed = false;

                    const remoteBCV = parseFloat(newRow.tasa_bcv);
                    if (!isNaN(remoteBCV) && remoteBCV > 0 && Math.abs(remoteBCV - (local.tasaBCV || 0)) > 0.001) {
                        local.tasaBCV = remoteBCV;
                        changed = true;
                    }

                    const remoteInt = parseFloat(newRow.tasa_interna);
                    if (!isNaN(remoteInt) && remoteInt > 0 && Math.abs(remoteInt - (local.tasaInterna || 0)) > 0.001) {
                        local.tasaInterna = remoteInt;
                        changed = true;
                    }

                    if (newRow.empresa_nombre) {
                        if (!local.empresa) local.empresa = {};
                        if (local.empresa.nombre !== newRow.empresa_nombre) {
                            local.empresa.nombre = newRow.empresa_nombre;
                            changed = true;
                        }
                        if (newRow.empresa_rif && local.empresa.rif !== newRow.empresa_rif) {
                            local.empresa.rif = newRow.empresa_rif;
                            changed = true;
                        }
                        if (newRow.empresa_telefono && local.empresa.telefono !== newRow.empresa_telefono) {
                            local.empresa.telefono = newRow.empresa_telefono;
                            changed = true;
                        }
                        if (newRow.empresa_direccion && local.empresa.direccion !== newRow.empresa_direccion) {
                            local.empresa.direccion = newRow.empresa_direccion;
                            changed = true;
                        }
                    }

                    if (changed) {
                        localStorage.setItem('nova_erp_settings', JSON.stringify(local));
                        if (typeof updateBCVDisplay === 'function') updateBCVDisplay();
                        if (typeof renderPOSCart === 'function') renderPOSCart();
                        if (typeof renderPOSCatalog === 'function') renderPOSCatalog();
                        if (typeof renderInventoryTable === 'function' && typeof currentView !== 'undefined' && currentView === 'inventory') {
                            renderInventoryTable();
                        }
                        _refreshActiveViewsAfterSync();
                    }
                })
                .on('postgres_changes', { event: '*', schema: 'public', table: 'pedidos_mostrador' }, async () => {
                    if (typeof NovaUsers !== 'undefined' && NovaUsers.isAdmin() && typeof window.NovaDB !== 'undefined') {
                        const remoteOrders = await fetchPendingCounterOrders();
                        if (remoteOrders && remoteOrders.length > 0) {
                            window.NovaDB.mergeIncomingHeldSales(remoteOrders);
                            if (typeof renderHeldSalesList === 'function') renderHeldSalesList();
                        }
                    }
                })
                .subscribe();
        } catch (e) {
            console.warn('[NovaSupabase] Suscripción Realtime opcional no disponible:', e);
        }
    }

    // ==========================================
    // 5.2 PURGA Y LIMPIEZA TOTAL DE DATOS DE PRUEBA EN LA NUBE
    // ==========================================
    async function purgeCloudTestData() {
        if (!_client || !_isOnline) return false;
        try {
            console.log("[NovaSupabase] Iniciando purga segura de datos de prueba en la nube...");
            await _client.from('ventas').delete().neq('id', '___NONE___');
            await _client.from('pedidos_mostrador').delete().neq('id', '___NONE___');
            await _client.from('egresos').delete().neq('id', '___NONE___');
            await _client.from('compras').delete().neq('id', '___NONE___');
            await _client.from('proveedores').delete().neq('id', '___NONE___');
            await _client.from('turnos_caja').delete().neq('id', '___NONE___');
            await _client.from('movimientos_stock').delete().neq('id', 0);
            await _client.from('configuracion').upsert([{
                id: 'audit_ledger',
                empresa_lema: JSON.stringify({ v: [], x: [], p: [] }),
                updated_at: new Date().toISOString()
            }], { onConflict: 'id' });
            await _client.from('clientes').delete().not('id', 'in', '("CLI-001","CLI-TALLER")');

            const defCustRow = {
                id: "CLI-001",
                nombre: "Cliente Mostrador (Contado)",
                rif: "V-00000000",
                telefono: "0424-0000000",
                tipo: "cliente",
                notas: "Cliente general"
            };
            const { error: purgeCustErr } = await _client.from('clientes').upsert([Object.assign({ direccion: "Cabimas, Edo. Zulia" }, defCustRow)], { onConflict: 'id' });
            if (purgeCustErr && (purgeCustErr.code === 'PGRST204' || (purgeCustErr.message && purgeCustErr.message.includes('direccion')))) {
                await _client.from('clientes').upsert([defCustRow], { onConflict: 'id' });
            }

            clearQueue();
            console.log("[NovaSupabase] Purga en la nube finalizada con éxito.");
            return true;
        } catch (e) {
            console.error("[NovaSupabase] Error en purgeCloudTestData:", e);
            throw e;
        }
    }

    // ==========================================
    // 6. MÉTODOS PÚBLICOS
    // ==========================================
    return {
        init,
        getClient: () => _client,
        getConfig: _getConfig,
        saveConfig: _saveConfig,
        getQueue: _getQueue,
        clearQueue,
        getLastError: () => _lastSyncError,
        processQueue,
        pullCloudUpdates,
        syncNow: async () => { await processQueue(); return await pullCloudUpdates(); },
        hasSession: _hasAuthenticatedSession,
        fetchPendingCounterOrders,
        markCounterOrderServed,
        seedFullCatalog,
        checkAndSeedCatalog,
        purgeCloudTestData,
        isOnline: () => _isOnline,
        updateUIStatus: _updateUIStatus
    };
})();

// Auto-inicializar al cargar el DOM
if (typeof window !== 'undefined') {
    window.NovaSupabase = NovaSupabase;
    document.addEventListener('DOMContentLoaded', () => {
        NovaSupabase.init();
    });
}
