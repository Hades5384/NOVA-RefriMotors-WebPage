/**
 * ============================================================================
 * NOVA ADMIN ERP - MÓDULO DEDICADO DE FACTURACIÓN FISCAL (HKA80)
 * Archivo: js/fiscal-ui.js
 * ============================================================================
 * Interfaz exclusiva para operar la impresora fiscal The Factory HKA80
 * vía puente local (http://localhost:8085/api), separada del POS Jaltech 58mm.
 * ============================================================================
 */
const NovaFiscalUI = (() => {
    const HOLDS_KEY = 'nova_erp_fiscal_holds';

    let _items = [];
    let _selectedIdx = -1;
    let _customer = { nombre: 'CLIENTE CONTADO', rif: 'V-00000000', telefono: '', direccion: 'CABIMAS, EDO. ZULIA' };
    let _lastFiscalNumber = '00000000';
    let _isPrinting = false;
    let _initialized = false;

    function _esc(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function _fmtBs(num) {
        return 'Bs. ' + (Number(num) || 0).toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }

    function _fmtUSD(num) {
        return '$' + (Number(num) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }

    function _getSettings() {
        return (typeof NovaDB !== 'undefined' && NovaDB.getSettings)
            ? NovaDB.getSettings()
            : { tasaBCV: 915.75, tasaInterna: 1050, porcentajeUtilidad: 1.4, porcentajeIva: 1.16 };
    }

    function _getCatalogItems() {
        const inv = (typeof NovaDB !== 'undefined' && NovaDB.getInventory) ? NovaDB.getInventory() : {};
        return Object.values(inv).filter(it => it && !it.inhabilitado && it.activo !== false);
    }

    function _computeTotals() {
        const settings = _getSettings();
        const tasaBCV = parseFloat(settings.tasaBCV) || 915.75;
        const defaultIvaPct = (typeof settings.porcentajeIva === 'number')
            ? (settings.porcentajeIva >= 1 ? Math.round((settings.porcentajeIva - 1) * 1000) / 10 : Math.round(settings.porcentajeIva * 1000) / 10)
            : 16;

        let totalBs = 0;
        let totalUSD = 0;
        let baseBs = 0;
        let ivaBs = 0;
        let totalUnits = 0;

        _items.forEach(it => {
            const qty = Math.max(1, parseInt(it.quantity, 10) || 1);
            const unitBs = Number(it.priceBs) || 0;
            const unitUSD = Number(it.priceUSD) || (unitBs / tasaBCV);
            const lineBs = +(unitBs * qty).toFixed(2);
            const lineUSD = +(unitUSD * qty).toFixed(2);
            const ivaPct = (typeof it.iva === 'number' && !isNaN(it.iva)) ? it.iva : defaultIvaPct;

            totalBs += lineBs;
            totalUSD += lineUSD;
            totalUnits += qty;
            if (ivaPct > 0) {
                const b = lineBs / (1 + ivaPct / 100);
                baseBs += b;
                ivaBs += (lineBs - b);
            } else {
                baseBs += lineBs;
            }
        });

        return {
            totalBs: +totalBs.toFixed(2),
            totalUSD: +totalUSD.toFixed(2),
            baseBs: +baseBs.toFixed(2),
            ivaBs: +ivaBs.toFixed(2),
            totalLines: _items.length,
            totalUnits
        };
    }

    function _ensureModalsExist() {
        if (document.getElementById('fiscalPayModal')) return;
        const modalsHtml = `
            <!-- Modal Pago F10 Totalizar -->
            <div class="erp-modal-overlay" id="fiscalPayModal">
                <div class="erp-modal-card" style="max-width: 480px; width: 94%;">
                    <div class="erp-modal-header">
                        <span class="erp-modal-title">Totalizar Factura Fiscal (HKA80)</span>
                        <button class="erp-modal-close" onclick="closeModal('fiscalPayModal')">✕</button>
                    </div>
                    <div class="erp-modal-body" style="display:flex; flex-direction:column; gap:14px;">
                        <div style="background:#0f172a; color:#fff; border-radius:12px; padding:14px 16px; display:flex; justify-content:space-between; align-items:center;">
                            <div>
                                <div style="font-size:11px; color:#94a3b8; font-weight:700;">TOTAL A FACTURAR</div>
                                <div id="fiscalPayModalTotalBs" style="font-size:24px; font-weight:900;">Bs. 0,00</div>
                            </div>
                            <div style="text-align:right;">
                                <div style="font-size:11px; color:#94a3b8; font-weight:700;">REF. USD</div>
                                <div id="fiscalPayModalTotalUSD" style="font-size:18px; font-weight:800; color:#38bdf8;">$0.00</div>
                            </div>
                        </div>
                        <div style="font-size:12.5px; color:#475569; background:#f8fafc; padding:10px 12px; border-radius:8px; border:1px solid #e2e8f0;">
                            <b>Cliente:</b> <span id="fiscalPayModalClient"></span><br>
                            <b>RIF/C.I.:</b> <span id="fiscalPayModalRif"></span>
                        </div>
                        <div>
                            <label style="display:block; font-size:12px; font-weight:700; margin-bottom:6px;">Método de Pago</label>
                            <select id="fiscalPayMethodSelect" class="fiscal-client-input" style="width:100%;">
                                <option value="Efectivo Bs">Efectivo Bs.</option>
                                <option value="Punto de Venta">Punto de Venta (Tarjeta Débito/Crédito)</option>
                                <option value="Pago Móvil">Pago Móvil</option>
                                <option value="Biopago">Biopago BDV</option>
                                <option value="Efectivo USD">Efectivo Divisas ($)</option>
                                <option value="Zelle">Zelle ($)</option>
                                <option value="Crédito">Crédito</option>
                            </select>
                        </div>
                        <div>
                            <label style="display:block; font-size:12px; font-weight:700; margin-bottom:6px;">Referencia / Nota (opcional)</label>
                            <input type="text" id="fiscalPayRefInput" class="fiscal-client-input" style="width:100%;" placeholder="N° de referencia o lote...">
                        </div>
                        <div style="border-top:1px dashed #cbd5e1; padding-top:10px;">
                            <label style="display:inline-flex; align-items:center; gap:8px; font-size:12.5px; font-weight:700; cursor:pointer; color:#0f172a;">
                                <input type="checkbox" id="fiscalMixedPayCheck" onchange="NovaFiscalUI.toggleMixedPayUI()">
                                Pago Mixto (dividir en 2 métodos de pago)
                            </label>
                            <div id="fiscalMixedPayBox" style="display:none; margin-top:10px; padding:10px 12px; background:#f8fafc; border:1px solid #cbd5e1; border-radius:9px; flex-direction:column; gap:10px;">
                                <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
                                    <div>
                                        <label style="display:block; font-size:11.5px; font-weight:700; margin-bottom:4px;">Monto 1er Método (Bs.)</label>
                                        <input type="number" step="0.01" min="0.01" id="fiscalPayAmount1Bs" class="fiscal-client-input" style="width:100%;" oninput="NovaFiscalUI.recalcMixedPay()">
                                    </div>
                                    <div>
                                        <label style="display:block; font-size:11.5px; font-weight:700; margin-bottom:4px;">Restante 2do Método</label>
                                        <div id="fiscalPayAmount2Readout" style="padding:7px 10px; background:#e2e8f0; border-radius:8px; font-size:12.5px; font-weight:800; color:#0f172a;">Bs. 0,00</div>
                                    </div>
                                </div>
                                <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
                                    <div>
                                        <label style="display:block; font-size:11.5px; font-weight:700; margin-bottom:4px;">2do Método</label>
                                        <select id="fiscalPayMethod2Select" class="fiscal-client-input" style="width:100%;">
                                            <option value="Pago Móvil">Pago Móvil</option>
                                            <option value="Punto de Venta">Punto de Venta</option>
                                            <option value="Efectivo Bs">Efectivo Bs.</option>
                                            <option value="Biopago">Biopago BDV</option>
                                            <option value="Efectivo USD">Efectivo Divisas ($)</option>
                                            <option value="Zelle">Zelle ($)</option>
                                        </select>
                                    </div>
                                    <div>
                                        <label style="display:block; font-size:11.5px; font-weight:700; margin-bottom:4px;">Ref. 2do Método</label>
                                        <input type="text" id="fiscalPayRef2Input" class="fiscal-client-input" style="width:100%;" placeholder="Opcional">
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                    <div class="erp-modal-footer" style="display:flex; gap:10px; justify-content:flex-end; padding:14px 20px; border-top:1px solid #e2e8f0;">
                        <button type="button" class="header-action-btn btn-secondary-action" onclick="closeModal('fiscalPayModal')">Cancelar</button>
                        <button type="button" id="fiscalConfirmPayBtn" class="header-action-btn btn-primary-action" onclick="NovaFiscalUI.confirmTotalizar()">
                            Imprimir Factura Fiscal [Enter]
                        </button>
                    </div>
                </div>
            </div>

            <!-- Modal Devolución / Nota de Crédito F2 -->
            <div class="erp-modal-overlay" id="fiscalCreditNoteModal">
                <div class="erp-modal-card" style="max-width: 520px; width: 94%;">
                    <div class="erp-modal-header">
                        <span class="erp-modal-title">F2 — Emitir Nota de Crédito Fiscal (HKA80)</span>
                        <button class="erp-modal-close" onclick="closeModal('fiscalCreditNoteModal')">✕</button>
                    </div>
                    <div class="erp-modal-body" style="display:flex; flex-direction:column; gap:12px;">
                        <div>
                            <label style="display:block; font-size:12px; font-weight:700; margin-bottom:6px;">Seleccionar Factura Fiscal Emitida</label>
                            <select id="fiscalNcSaleSelect" class="fiscal-client-input" style="width:100%;"></select>
                        </div>
                        <div>
                            <label style="display:block; font-size:12px; font-weight:700; margin-bottom:6px;">Motivo de Devolución / Nota de Crédito</label>
                            <input type="text" id="fiscalNcReasonInput" class="fiscal-client-input" style="width:100%;" placeholder="Ej: Devolución de mercancía / Garantía">
                        </div>
                    </div>
                    <div class="erp-modal-footer" style="display:flex; gap:10px; justify-content:flex-end; padding:14px 20px; border-top:1px solid #e2e8f0;">
                        <button type="button" class="header-action-btn btn-secondary-action" onclick="closeModal('fiscalCreditNoteModal')">Cancelar</button>
                        <button type="button" class="header-action-btn btn-primary-action" onclick="NovaFiscalUI.confirmNotaCredito()">Emitir Nota de Crédito</button>
                    </div>
                </div>
            </div>

            <!-- Modal Cliente Alt+F1 -->
            <div class="erp-modal-overlay" id="fiscalClientModal">
                <div class="erp-modal-card" style="max-width: 500px; width: 94%;">
                    <div class="erp-modal-header">
                        <span class="erp-modal-title">Alt+F1 — Cliente para Factura Fiscal</span>
                        <button class="erp-modal-close" onclick="closeModal('fiscalClientModal')">✕</button>
                    </div>
                    <div class="erp-modal-body" style="display:flex; flex-direction:column; gap:12px;">
                        <div>
                            <label style="display:block; font-size:12px; font-weight:700; margin-bottom:6px;">Buscar Cliente Registrado (CRM)</label>
                            <input type="text" id="fiscalClientSearchInput" class="fiscal-client-input" style="width:100%;" placeholder="Buscar por nombre o RIF..." oninput="NovaFiscalUI.filterClientSuggestions(this.value)">
                            <div id="fiscalClientSuggestions" style="max-height:150px; overflow-y:auto; margin-top:6px; border:1px solid #e2e8f0; border-radius:8px; display:none;"></div>
                        </div>
                        <div>
                            <label style="display:block; font-size:12px; font-weight:700; margin-bottom:6px;">Razón Social / Nombre (máx 40 chars)</label>
                            <input type="text" id="fiscalClientNameInput" class="fiscal-client-input" style="width:100%;" maxlength="40">
                        </div>
                        <div>
                            <label style="display:block; font-size:12px; font-weight:700; margin-bottom:6px;">RIF / Cédula</label>
                            <input type="text" id="fiscalClientRifInput" class="fiscal-client-input" style="width:100%;" placeholder="Ej: V-12345678 o J-412154354">
                        </div>
                    </div>
                    <div class="erp-modal-footer" style="display:flex; gap:10px; justify-content:flex-end; padding:14px 20px; border-top:1px solid #e2e8f0;">
                        <button type="button" class="header-action-btn btn-secondary-action" onclick="closeModal('fiscalClientModal')">Cancelar</button>
                        <button type="button" class="header-action-btn btn-primary-action" onclick="NovaFiscalUI.saveClientModal()">Aplicar Cliente</button>
                    </div>
                </div>
            </div>

            <!-- Modal Confirmación Reporte Z (Cierre Fiscal Diario) -->
            <div class="erp-modal-overlay" id="fiscalReporteZModal">
                <div class="erp-modal-card" style="max-width: 440px; width: 94%;">
                    <div class="erp-modal-header">
                        <span class="erp-modal-title">Emitir Reporte Z — Cierre Fiscal</span>
                        <button class="erp-modal-close" onclick="closeModal('fiscalReporteZModal')">✕</button>
                    </div>
                    <div class="erp-modal-body" style="font-size:13px; color:#334155; line-height:1.5;">
                        <p style="margin:0 0 10px;">El <b>Reporte Z</b> cierra la jornada fiscal del día en la memoria de la impresora <b>HKA80</b> y reinicia los acumuladores diarios ante el SENIAT.</p>
                        <p style="margin:0; color:#b45309; font-weight:700;">¿Deseas emitir el Reporte Z ahora?</p>
                    </div>
                    <div class="erp-modal-footer" style="display:flex; gap:10px; justify-content:flex-end; padding:14px 20px; border-top:1px solid #e2e8f0;">
                        <button type="button" class="header-action-btn btn-secondary-action" onclick="closeModal('fiscalReporteZModal')">Cancelar</button>
                        <button type="button" id="fiscalConfirmZBtn" class="header-action-btn btn-primary-action" style="background:#b91c1c; border-color:#b91c1c;" onclick="NovaFiscalUI.confirmReporteZ()">Sí, Emitir Reporte Z</button>
                    </div>
                </div>
            </div>
            <!-- Modal Historial Digital de Cortes X y Reportes Z -->
            <div class="erp-modal-overlay" id="fiscalXZHistoryModal">
                <div class="erp-modal-card" style="max-width: 680px; width: 95%;">
                    <div class="erp-modal-header">
                        <span class="erp-modal-title">Historial Digital de Cortes X y Reportes Z (HKA80)</span>
                        <button class="erp-modal-close" onclick="closeModal('fiscalXZHistoryModal')">✕</button>
                    </div>
                    <div class="erp-modal-body" id="fiscalXZHistoryBody" style="max-height:60vh; overflow-y:auto;"></div>
                    <div class="erp-modal-footer" style="display:flex; justify-content:flex-end; padding:12px 20px; border-top:1px solid #e2e8f0;">
                        <button type="button" class="header-action-btn btn-secondary-action" onclick="closeModal('fiscalXZHistoryModal')">Cerrar</button>
                    </div>
                </div>
            </div>
        `;
        document.body.insertAdjacentHTML('beforeend', modalsHtml);
    }

    function render() {
        const root = document.getElementById('fiscalModuleRoot');
        if (!root) return;
        _ensureModalsExist();

        const totals = _computeTotals();
        const stationName = (typeof NovaUsers !== 'undefined' && NovaUsers.getCurrentUser)
            ? (NovaUsers.getCurrentUser().name || 'Principal')
            : 'Principal';

        root.innerHTML = `
            <div class="fiscal-top-strip">
                <div class="fiscal-top-left-card">
                    <div class="fiscal-util-row">
                        <button type="button" class="fiscal-util-btn" onclick="NovaFiscalUI.focusSearch()" title="Buscar productos [Ctrl+F2]">
                            <span class="fiscal-util-key">Ctrl+F2</span>
                            <span>Consulta</span>
                        </button>
                        <button type="button" class="fiscal-util-btn" onclick="NovaFiscalUI.lockStation()" title="Bloquear terminal [Ctrl+F3]">
                            <span class="fiscal-util-key">Ctrl+F3</span>
                            <span>Bloqueo</span>
                        </button>
                        <button type="button" class="fiscal-util-btn" onclick="NovaFiscalUI.checkPrinterState(true)" title="Verificar estado HKA80 [Ctrl+F4]">
                            <span class="fiscal-util-key">Ctrl+F4</span>
                            <span>Manejo</span>
                        </button>
                        <button type="button" class="fiscal-util-btn" onclick="NovaFiscalUI.emitCorteX()" title="Emitir Corte X en impresora fiscal [Ctrl+F6]">
                            <span class="fiscal-util-key">Ctrl+F6</span>
                            <span>Corte-X</span>
                        </button>
                        <button type="button" class="fiscal-util-btn" onclick="NovaFiscalUI.openReporteZModal()" title="Emitir Reporte Z (cierre fiscal diario) [Ctrl+F7]">
                            <span class="fiscal-util-key">Ctrl+F7</span>
                            <span>Reporte-Z</span>
                        </button>
                        <button type="button" class="fiscal-util-btn" onclick="navigateTo('dashboard')" title="Salir del módulo fiscal [Ctrl+F10]">
                            <span class="fiscal-util-key">Ctrl+F10</span>
                            <span>Salir</span>
                        </button>
                    </div>
                    <div class="fiscal-client-bar">
                        <button type="button" class="fiscal-client-btn" onclick="NovaFiscalUI.openClientModal()">
                            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path><circle cx="12" cy="7" r="4"></circle></svg>
                            Clientes (Alt+F1)
                        </button>
                        <input type="text" class="fiscal-client-input" id="fiscalActiveClientReadout" readonly
                            value="${_esc(_customer.nombre)} — ${_esc(_customer.rif)}"
                            onclick="NovaFiscalUI.openClientModal()">
                        <span class="fiscal-station-badge" title="Estación activa">
                            <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"></rect><line x1="8" y1="21" x2="16" y2="21"></line><line x1="12" y1="17" x2="12" y2="21"></line></svg>
                            ${_esc(stationName)}
                        </span>
                    </div>
                </div>

                <div class="fiscal-totals-card">
                    <div class="fiscal-totals-iva-row">
                        <span>I.V.A. (16%)</span>
                        <span id="fiscalTotalIvaVal">${_fmtBs(totals.ivaBs)}</span>
                    </div>
                    <div class="fiscal-totals-main-row">
                        <span class="fiscal-total-usd" id="fiscalTotalUsdVal">${_fmtUSD(totals.totalUSD)}</span>
                        <div style="display:flex; align-items:baseline; gap:12px;">
                            <span style="font-size:15px; font-weight:800; color:#94a3b8;">TOTAL</span>
                            <span class="fiscal-total-bs" id="fiscalTotalBsVal">${_fmtBs(totals.totalBs)}</span>
                        </div>
                    </div>
                </div>
            </div>

            <div class="fiscal-workspace">
                <div class="fiscal-actions-panel">
                    <button type="button" class="fiscal-fn-btn" onclick="NovaFiscalUI.openCreditNoteModal()">
                        <span class="fiscal-fn-kbd">F2</span>
                        <span>Devolución (NC)</span>
                    </button>
                    <button type="button" class="fiscal-fn-btn is-danger" onclick="NovaFiscalUI.clearOrVoidCurrent()">
                        <span class="fiscal-fn-kbd">F3</span>
                        <span>Anular</span>
                    </button>
                    <button type="button" class="fiscal-fn-btn is-danger" onclick="NovaFiscalUI.deleteSelectedLine()">
                        <span class="fiscal-fn-kbd">F4</span>
                        <span>Eliminar</span>
                    </button>
                    <button type="button" class="fiscal-fn-btn" onclick="NovaFiscalUI.editSelectedQty()">
                        <span class="fiscal-fn-kbd">F5</span>
                        <span>Cantidad</span>
                    </button>
                    <button type="button" class="fiscal-fn-btn" onclick="NovaFiscalUI.loadHeldInvoice()">
                        <span class="fiscal-fn-kbd">F6</span>
                        <span>Cargar</span>
                    </button>
                    <button type="button" class="fiscal-fn-btn" onclick="NovaFiscalUI.saveHoldInvoice()">
                        <span class="fiscal-fn-kbd">F7</span>
                        <span>Guardar</span>
                    </button>
                    <button type="button" class="fiscal-fn-btn" onclick="NovaFiscalUI.printPreliminar()">
                        <span class="fiscal-fn-kbd">F8</span>
                        <span>Preliminar</span>
                    </button>
                    <button type="button" class="fiscal-fn-btn" onclick="NovaFiscalUI.openFiscalHistoryModal()">
                        <span class="fiscal-fn-kbd">F9</span>
                        <span>Reimprimir</span>
                    </button>
                    <button type="button" class="fiscal-fn-btn" onclick="NovaFiscalUI.toggleSelectedPriceMode()">
                        <span class="fiscal-fn-kbd">F11</span>
                        <span>Precios</span>
                    </button>
                    <button type="button" class="fiscal-fn-btn" onclick="NovaFiscalUI.editSelectedDetail()">
                        <span class="fiscal-fn-kbd">F12</span>
                        <span>Detalle</span>
                    </button>
                    <button type="button" class="fiscal-fn-btn is-primary" id="fiscalBtnTotalizar" onclick="NovaFiscalUI.openTotalizarModal()">
                        <span>Totalizar y Facturar</span>
                        <span class="fiscal-fn-kbd">F10</span>
                    </button>
                </div>

                <div class="fiscal-grid-card">
                    <div class="fiscal-search-bar">
                        <input type="text" id="fiscalProductSearchInput" class="fiscal-search-input"
                            placeholder="Buscar repuesto por código SKU, nombre o modelo para agregar a la factura fiscal..."
                            oninput="NovaFiscalUI.onSearchInput(this.value)"
                            onkeydown="NovaFiscalUI.onSearchKeyDown(event)">
                        <div class="fiscal-search-results" id="fiscalSearchResults"></div>
                    </div>

                    <div class="fiscal-table-wrap">
                        <table class="fiscal-items-table">
                            <thead>
                                <tr>
                                    <th>Descripción</th>
                                    <th style="text-align:center; width:90px;">Cantidad</th>
                                    <th style="text-align:right; width:130px;">Total Bs.</th>
                                    <th style="text-align:right; width:115px;">$ Totales</th>
                                </tr>
                            </thead>
                            <tbody id="fiscalItemsTbody"></tbody>
                        </table>
                    </div>
                </div>
            </div>

            <div class="fiscal-footer-strip">
                <div class="fiscal-footer-counters">
                    <span>Total Líneas: <strong id="fiscalLinesCount">${totals.totalLines}</strong></span>
                    <span>Total Ítems: <strong id="fiscalUnitsCount">${totals.totalUnits.toFixed(2)}</strong></span>
                    <span id="fiscalStatusBanner" style="font-weight:600; color:#64748b;">HKA80 lista</span>
                </div>
                <div style="display:flex; align-items:center; gap:10px;">
                    <button type="button" class="header-action-btn btn-secondary-action" onclick="NovaFiscalUI.openXZHistoryModal()" style="padding:5px 10px; font-size:11.5px;">
                        Bitácora X/Z
                    </button>
                    <div class="fiscal-correlative-badge" id="fiscalCorrelativeReadout" title="Último número real reportado por la impresora fiscal HKA80">
                        FAC No. ${_esc(_lastFiscalNumber)}
                    </div>
                </div>
            </div>
            <!-- Modal Historial Digital de Cortes X y Reportes Z -->
            <div class="erp-modal-overlay" id="fiscalXZHistoryModal">
                <div class="erp-modal-card" style="max-width: 680px; width: 95%;">
                    <div class="erp-modal-header">
                        <span class="erp-modal-title">Historial Digital de Cortes X y Reportes Z (HKA80)</span>
                        <button class="erp-modal-close" onclick="closeModal('fiscalXZHistoryModal')">✕</button>
                    </div>
                    <div class="erp-modal-body" id="fiscalXZHistoryBody" style="max-height:60vh; overflow-y:auto;"></div>
                    <div class="erp-modal-footer" style="display:flex; justify-content:flex-end; padding:12px 20px; border-top:1px solid #e2e8f0;">
                        <button type="button" class="header-action-btn btn-secondary-action" onclick="closeModal('fiscalXZHistoryModal')">Cerrar</button>
                    </div>
                </div>
            </div>
        `;

        _renderRowsAndTotals();
    }

    function _renderRowsAndTotals() {
        const tbody = document.getElementById('fiscalItemsTbody');
        if (tbody) {
            if (_items.length === 0) {
                tbody.innerHTML = `
                    <tr>
                        <td colspan="4" style="text-align:center; padding:48px 16px; color:#94a3b8; font-weight:600;">
                            Factura fiscal vacía. Usa el buscador superior para agregar repuestos.
                        </td>
                    </tr>
                    <!-- Modal Historial Digital de Cortes X y Reportes Z -->
            <div class="erp-modal-overlay" id="fiscalXZHistoryModal">
                <div class="erp-modal-card" style="max-width: 680px; width: 95%;">
                    <div class="erp-modal-header">
                        <span class="erp-modal-title">Historial Digital de Cortes X y Reportes Z (HKA80)</span>
                        <button class="erp-modal-close" onclick="closeModal('fiscalXZHistoryModal')">✕</button>
                    </div>
                    <div class="erp-modal-body" id="fiscalXZHistoryBody" style="max-height:60vh; overflow-y:auto;"></div>
                    <div class="erp-modal-footer" style="display:flex; justify-content:flex-end; padding:12px 20px; border-top:1px solid #e2e8f0;">
                        <button type="button" class="header-action-btn btn-secondary-action" onclick="closeModal('fiscalXZHistoryModal')">Cerrar</button>
                    </div>
                </div>
            </div>
        `;
            } else {
                tbody.innerHTML = _items.map((it, idx) => {
                    const qty = Math.max(1, parseInt(it.quantity, 10) || 1);
                    const lineBs = (Number(it.priceBs) || 0) * qty;
                    const lineUSD = (Number(it.priceUSD) || 0) * qty;
                    const tag = (it.iva <= 0) ? ' (E)' : ' (G)';
                    const selClass = (idx === _selectedIdx) ? 'is-selected' : '';
                    return `
                        <tr class="${selClass}" onclick="NovaFiscalUI.selectRow(${idx})">
                            <td>
                                <div style="font-weight:700; color:#0f172a;">${_esc(it.name)}${tag}</div>
                                <div style="font-size:11px; color:#64748b;">SKU: ${_esc(it.id)} · Unit: ${_fmtBs(it.priceBs)} (${_fmtUSD(it.priceUSD)})</div>
                            </td>
                            <td style="text-align:center; font-weight:800;">${qty}</td>
                            <td style="text-align:right; font-weight:800;">${_fmtBs(lineBs)}</td>
                            <td style="text-align:right; font-weight:700; color:#0369a1;">${_fmtUSD(lineUSD)}</td>
                        </tr>
                        <!-- Modal Historial Digital de Cortes X y Reportes Z -->
            <div class="erp-modal-overlay" id="fiscalXZHistoryModal">
                <div class="erp-modal-card" style="max-width: 680px; width: 95%;">
                    <div class="erp-modal-header">
                        <span class="erp-modal-title">Historial Digital de Cortes X y Reportes Z (HKA80)</span>
                        <button class="erp-modal-close" onclick="closeModal('fiscalXZHistoryModal')">✕</button>
                    </div>
                    <div class="erp-modal-body" id="fiscalXZHistoryBody" style="max-height:60vh; overflow-y:auto;"></div>
                    <div class="erp-modal-footer" style="display:flex; justify-content:flex-end; padding:12px 20px; border-top:1px solid #e2e8f0;">
                        <button type="button" class="header-action-btn btn-secondary-action" onclick="closeModal('fiscalXZHistoryModal')">Cerrar</button>
                    </div>
                </div>
            </div>
        `;
                }).join('');
            }
        }

        const totals = _computeTotals();
        const elIva = document.getElementById('fiscalTotalIvaVal');
        const elUsd = document.getElementById('fiscalTotalUsdVal');
        const elBs = document.getElementById('fiscalTotalBsVal');
        const elLines = document.getElementById('fiscalLinesCount');
        const elUnits = document.getElementById('fiscalUnitsCount');
        const elCli = document.getElementById('fiscalActiveClientReadout');
        const elFacNo = document.getElementById('fiscalCorrelativeReadout');

        if (elIva) elIva.textContent = _fmtBs(totals.ivaBs);
        if (elUsd) elUsd.textContent = _fmtUSD(totals.totalUSD);
        if (elBs) elBs.textContent = _fmtBs(totals.totalBs);
        if (elLines) elLines.textContent = String(totals.totalLines);
        if (elUnits) elUnits.textContent = totals.totalUnits.toFixed(2);
        if (elCli) elCli.value = `${_customer.nombre} — ${_customer.rif}`;
        if (elFacNo) elFacNo.textContent = `FAC No. ${_lastFiscalNumber}`;
    }

    function selectRow(idx) {
        _selectedIdx = idx;
        _renderRowsAndTotals();
    }

    function addProduct(prod, qty = 1) {
        if (!prod || !prod.id) return;
        const settings = _getSettings();
        const calc = (typeof calcularPreciosSegunAjustes === 'function')
            ? calcularPreciosSegunAjustes(prod.costoCompra || 0, settings, prod.porcentajeUtilidad, prod.iva)
            : { publicoUSD: Number(prod.precioPublicoUSD) || 0, publicoBs: (Number(prod.precioPublicoUSD) || 0) * (settings.tasaBCV || 915.75), novaClientesUSD: Number(prod.precioNovaClienteUSD) || 0 };

        const defaultIvaPct = (typeof settings.porcentajeIva === 'number')
            ? (settings.porcentajeIva >= 1 ? Math.round((settings.porcentajeIva - 1) * 1000) / 10 : Math.round(settings.porcentajeIva * 1000) / 10)
            : 16;
        const itemIva = (typeof prod.iva === 'number' && !isNaN(prod.iva)) ? prod.iva : defaultIvaPct;

        const existingIdx = _items.findIndex(x => x.id === prod.id);
        if (existingIdx !== -1) {
            _items[existingIdx].quantity += qty;
            _selectedIdx = existingIdx;
        } else {
            _items.push({
                id: prod.id,
                name: prod.name || prod.id,
                quantity: qty,
                costoCompra: Number(prod.costoCompra) || 0,
                porcentajeUtilidad: prod.porcentajeUtilidad,
                iva: itemIva,
                priceMode: 'publico',
                priceUSD: +calc.publicoUSD.toFixed(2),
                priceBs: +calc.publicoBs.toFixed(2),
                publicoUSD: +calc.publicoUSD.toFixed(2),
                publicoBs: +calc.publicoBs.toFixed(2),
                divisasUSD: +calc.novaClientesUSD.toFixed(2),
                divisasBs: +(calc.novaClientesUSD * (settings.tasaBCV || 915.75)).toFixed(2)
            });
            _selectedIdx = _items.length - 1;
        }
        const results = document.getElementById('fiscalSearchResults');
        const input = document.getElementById('fiscalProductSearchInput');
        if (results) results.style.display = 'none';
        if (input) input.value = '';
        _renderRowsAndTotals();
    }

    function onSearchInput(query) {
        const results = document.getElementById('fiscalSearchResults');
        if (!results) return;
        const q = String(query || '').trim().toLowerCase();
        if (!q) {
            results.style.display = 'none';
            results.innerHTML = '';
            return;
        }
        const settings = _getSettings();
        const matches = _getCatalogItems()
            .filter(p => (p.id && p.id.toLowerCase().includes(q)) || (p.barcode && String(p.barcode).toLowerCase().includes(q)) || (p.name && p.name.toLowerCase().includes(q)) || (p.model && p.model.toLowerCase().includes(q)))
            .slice(0, 12);

        if (matches.length === 0) {
            results.innerHTML = '<div style="padding:10px 14px; color:#94a3b8; font-size:12.5px;">Sin coincidencias en inventario.</div>';
            results.style.display = 'block';
            return;
        }
        results.innerHTML = matches.map(p => {
            const c = (typeof calcularPreciosSegunAjustes === 'function')
                ? calcularPreciosSegunAjustes(p.costoCompra || 0, settings, p.porcentajeUtilidad, p.iva)
                : { publicoUSD: 0, publicoBs: 0 };
            return `
                <div class="fiscal-search-item" onclick="NovaFiscalUI.selectSearchSku('${_esc(p.id)}')">
                    <div>
                        <strong style="color:#0f172a;">${_esc(p.name)}</strong>
                        <div style="font-size:11px; color:#64748b;">SKU: ${_esc(p.id)} · Stock: ${p.stock ?? 0}</div>
                    </div>
                    <div style="text-align:right; font-weight:800; color:#00458a;">
                        ${_fmtBs(c.publicoBs)}<div style="font-size:11px; color:#64748b;">${_fmtUSD(c.publicoUSD)}</div>
                    </div>
                </div>
                <!-- Modal Historial Digital de Cortes X y Reportes Z -->
            <div class="erp-modal-overlay" id="fiscalXZHistoryModal">
                <div class="erp-modal-card" style="max-width: 680px; width: 95%;">
                    <div class="erp-modal-header">
                        <span class="erp-modal-title">Historial Digital de Cortes X y Reportes Z (HKA80)</span>
                        <button class="erp-modal-close" onclick="closeModal('fiscalXZHistoryModal')">✕</button>
                    </div>
                    <div class="erp-modal-body" id="fiscalXZHistoryBody" style="max-height:60vh; overflow-y:auto;"></div>
                    <div class="erp-modal-footer" style="display:flex; justify-content:flex-end; padding:12px 20px; border-top:1px solid #e2e8f0;">
                        <button type="button" class="header-action-btn btn-secondary-action" onclick="closeModal('fiscalXZHistoryModal')">Cerrar</button>
                    </div>
                </div>
            </div>
        `;
        }).join('');
        results.style.display = 'block';
    }

    function onSearchKeyDown(e) {
        if (e.key === 'Enter') {
            const first = document.querySelector('#fiscalSearchResults .fiscal-search-item');
            if (first) {
                e.preventDefault();
                first.click();
            }
        } else if (e.key === 'Escape') {
            const results = document.getElementById('fiscalSearchResults');
            if (results) results.style.display = 'none';
        }
    }

    function selectSearchSku(sku) {
        const inv = (typeof NovaDB !== 'undefined' && NovaDB.getInventory) ? NovaDB.getInventory() : {};
        if (inv[sku]) addProduct(inv[sku], 1);
    }

    function importFromPOSCart(posCartArr, customerObj) {
        if (customerObj && (customerObj.nombre || customerObj.rif)) {
            _customer = {
                nombre: String(customerObj.nombre || 'CLIENTE CONTADO').toUpperCase(),
                rif: String(customerObj.rif || 'V-00000000').toUpperCase(),
                telefono: customerObj.telefono || '',
                direccion: customerObj.direccion || 'CABIMAS, EDO. ZULIA'
            };
        }
        if (Array.isArray(posCartArr) && posCartArr.length > 0) {
            _items = [];
            posCartArr.forEach(item => addProduct(item, item.quantity || 1));
        }
        if (document.getElementById('fiscalModuleRoot')) render();
    }

    function focusSearch() {
        const el = document.getElementById('fiscalProductSearchInput');
        if (el) { el.focus(); el.select(); }
    }

    function lockStation() {
        if (typeof lockTerminal === 'function') lockTerminal();
        else if (typeof showNovaAlert === 'function') showNovaAlert({ title: 'Terminal Bloqueada', message: 'Usa el botón de bloqueo lateral para cambiar de estación.', type: 'info' });
    }

    async function checkPrinterState(showAlert = false) {
        if (typeof impresoraFiscalService === 'undefined') return null;
        const banner = document.getElementById('fiscalStatusBanner');
        if (banner) banner.textContent = 'Consultando HKA80...';
        const res = await impresoraFiscalService.consultarEstado();
        if (res && res.connected) {
            if (res.lastInvoiceNumber) _lastFiscalNumber = res.lastInvoiceNumber;
            if (banner) {
                banner.textContent = `HKA80 Conectada · Última factura: ${_lastFiscalNumber}`;
                banner.style.color = '#15803d';
            }
        } else if (banner) {
            banner.textContent = 'HKA80 Desconectada (localhost:8085)';
            banner.style.color = '#b91c1c';
        }
        _renderRowsAndTotals();
        if (typeof refreshFiscalPrinterStatus === 'function') refreshFiscalPrinterStatus(showAlert);
        return res;
    }

    async function emitCorteX() {
        if (typeof impresoraFiscalService === 'undefined') return;
        const banner = document.getElementById('fiscalStatusBanner');
        if (banner) banner.textContent = 'Emitiendo Corte X en HKA80...';
        const res = await impresoraFiscalService.emitirReporteX();
        if (res && res.ok && typeof NovaDB !== 'undefined' && NovaDB.logFiscalReport) {
            const st = impresoraFiscalService.getLastStatus();
            const user = (typeof NovaUsers !== 'undefined') ? NovaUsers.getCurrentUser() : { name: 'MASTER' };
            NovaDB.logFiscalReport({
                tipo: 'X',
                ultimaFactura: st.lastInvoiceNumber || _lastFiscalNumber,
                serialFiscal: st.serialFiscal || 'Z7C7001725',
                usuario: user.name
            });
        }
        if (banner) {
            banner.textContent = res.ok ? 'Corte X emitido correctamente' : (res.error || 'Error al emitir Corte X');
            banner.style.color = res.ok ? '#15803d' : '#b91c1c';
        }
        if (typeof showNovaAlert === 'function') {
            showNovaAlert({
                title: res.ok ? 'Corte X Emitido' : 'Error en Corte X',
                message: res.ok ? 'El Reporte X fue enviado correctamente a la impresora fiscal HKA80.' : (res.error || 'No se pudo comunicar con la impresora fiscal.'),
                type: res.ok ? 'success' : 'error'
            });
        }
    }

    function openReporteZModal() {
        _ensureModalsExist();
        if (typeof openModal === 'function') openModal('fiscalReporteZModal');
    }

    async function confirmReporteZ() {
        if (typeof impresoraFiscalService === 'undefined') return;
        const btn = document.getElementById('fiscalConfirmZBtn');
        const banner = document.getElementById('fiscalStatusBanner');
        if (btn) { btn.disabled = true; btn.textContent = 'Emitiendo Z...'; }
        if (banner) { banner.textContent = 'Emitiendo Reporte Z en HKA80...'; banner.style.color = '#0369a1'; }

        try {
            const res = await impresoraFiscalService.emitirReporteZ();
            if (typeof closeModal === 'function') closeModal('fiscalReporteZModal');
            if (res && res.ok) {
                const st = impresoraFiscalService.getLastStatus();
                const parsedS1 = (typeof impresoraFiscalService.parseS1Full === 'function')
                    ? impresoraFiscalService.parseS1Full(res.detalle || '')
                    : null;
                if (st && st.lastInvoiceNumber) _lastFiscalNumber = st.lastInvoiceNumber;
                if (typeof NovaDB !== 'undefined' && NovaDB.logFiscalReport) {
                    const user = (typeof NovaUsers !== 'undefined') ? NovaUsers.getCurrentUser() : { name: 'MASTER' };
                    NovaDB.logFiscalReport({
                        tipo: 'Z',
                        numeroZ: parsedS1 && parsedS1.lastZNumber ? parsedS1.lastZNumber : '',
                        ultimaFactura: (parsedS1 && parsedS1.lastInvoiceNumber) || _lastFiscalNumber,
                        totalDiarioBs: parsedS1 ? parsedS1.dailyTotalBs : 0,
                        serialFiscal: (parsedS1 && parsedS1.serialFiscal) || st.serialFiscal || 'Z7C7001725',
                        usuario: user.name
                    });
                }
                _renderRowsAndTotals();
            }
            if (banner) {
                banner.textContent = res.ok ? 'Reporte Z (Cierre Fiscal) emitido' : (res.error || 'Error al emitir Reporte Z');
                banner.style.color = res.ok ? '#15803d' : '#b91c1c';
            }
            if (typeof showNovaAlert === 'function') {
                showNovaAlert({
                    title: res.ok ? 'Reporte Z Emitido' : 'Error en Reporte Z',
                    message: res.ok ? 'El Reporte Z (cierre fiscal diario) fue impreso correctamente en la HKA80.' : (res.error || 'No se pudo comunicar con la impresora fiscal.'),
                    type: res.ok ? 'success' : 'error'
                });
            }
        } finally {
            if (btn) { btn.disabled = false; btn.textContent = 'Sí, Emitir Reporte Z'; }
        }
    }

    function deleteSelectedLine() {
        if (_selectedIdx < 0 || _selectedIdx >= _items.length) return;
        _items.splice(_selectedIdx, 1);
        _selectedIdx = Math.min(_selectedIdx, _items.length - 1);
        _renderRowsAndTotals();
    }

    function editSelectedQty() {
        if (_selectedIdx < 0 || _selectedIdx >= _items.length) return;
        const cur = _items[_selectedIdx];
        const val = prompt(`Nueva cantidad para "${cur.name}":`, String(cur.quantity));
        if (val === null) return;
        const parsed = parseInt(val, 10);
        if (!isNaN(parsed) && parsed > 0) {
            cur.quantity = parsed;
            _renderRowsAndTotals();
        }
    }

    function toggleSelectedPriceMode() {
        if (_selectedIdx < 0 || _selectedIdx >= _items.length) return;
        const cur = _items[_selectedIdx];
        if (cur.priceMode === 'publico') {
            cur.priceMode = 'divisas';
            cur.priceBs = cur.divisasBs;
            cur.priceUSD = cur.divisasUSD;
        } else {
            cur.priceMode = 'publico';
            cur.priceBs = cur.publicoBs;
            cur.priceUSD = cur.publicoUSD;
        }
        _renderRowsAndTotals();
    }

    function editSelectedDetail() {
        if (_selectedIdx < 0 || _selectedIdx >= _items.length) return;
        const cur = _items[_selectedIdx];
        const desc = prompt('Descripción fiscal (máx 40 caracteres):', cur.name);
        if (desc !== null && desc.trim()) {
            cur.name = desc.trim().slice(0, 40);
            _renderRowsAndTotals();
        }
    }

    async function clearOrVoidCurrent() {
        if (_items.length > 0) {
            _items = [];
            _selectedIdx = -1;
            _renderRowsAndTotals();
            return;
        }
        if (typeof impresoraFiscalService !== 'undefined') {
            await impresoraFiscalService.anularDocumentoAbierto();
        }
    }

    function saveHoldInvoice() {
        if (_items.length === 0) return;
        let holds = [];
        try { holds = JSON.parse(localStorage.getItem(HOLDS_KEY) || '[]'); } catch (_) {}
        holds.unshift({ id: 'FH-' + Date.now().toString().slice(-4), fecha: new Date().toLocaleTimeString('es-VE'), customer: _customer, items: _items });
        localStorage.setItem(HOLDS_KEY, JSON.stringify(holds.slice(0, 10)));
        _items = [];
        _selectedIdx = -1;
        _renderRowsAndTotals();
        if (typeof showNovaAlert === 'function') showNovaAlert({ title: 'Factura Guardada (F7)', message: 'Se guardó en espera para recuperarla con F6.', type: 'success' });
    }

    function loadHeldInvoice() {
        let holds = [];
        try { holds = JSON.parse(localStorage.getItem(HOLDS_KEY) || '[]'); } catch (_) {}
        if (holds.length === 0) {
            if (typeof showNovaAlert === 'function') showNovaAlert({ title: 'Sin Facturas Guardadas', message: 'No hay facturas fiscales guardadas en espera.', type: 'info' });
            return;
        }
        const h = holds.shift();
        localStorage.setItem(HOLDS_KEY, JSON.stringify(holds));
        _customer = h.customer || _customer;
        _items = Array.isArray(h.items) ? h.items : [];
        _selectedIdx = _items.length > 0 ? 0 : -1;
        _renderRowsAndTotals();
    }

    async function printPreliminar() {
        if (_items.length === 0 || typeof impresoraFiscalService === 'undefined') return;
        const totals = _computeTotals();
        const banner = document.getElementById('fiscalStatusBanner');
        if (banner) banner.textContent = 'Imprimiendo Preliminar en HKA80...';
        const res = await impresoraFiscalService.imprimirNoFiscal({
            id: 'PRELIMINAR',
            tipoDocumento: 'presupuesto',
            cliente: _customer,
            tasaBCV: _getSettings().tasaBCV,
            totalBs: totals.totalBs,
            items: _items
        });
        if (banner) {
            banner.textContent = res.ok ? 'Preliminar impreso en HKA80' : (res.error || 'Error en Preliminar');
            banner.style.color = res.ok ? '#15803d' : '#b91c1c';
        }
    }

    function openClientModal() {
        _ensureModalsExist();
        const n = document.getElementById('fiscalClientNameInput');
        const r = document.getElementById('fiscalClientRifInput');
        const s = document.getElementById('fiscalClientSearchInput');
        const sug = document.getElementById('fiscalClientSuggestions');
        if (n) n.value = _customer.nombre || '';
        if (r) r.value = _customer.rif || '';
        if (s) s.value = '';
        if (sug) sug.style.display = 'none';
        if (typeof openModal === 'function') openModal('fiscalClientModal');
    }

    function filterClientSuggestions(q) {
        const sug = document.getElementById('fiscalClientSuggestions');
        if (!sug) return;
        const txt = String(q || '').trim().toLowerCase();
        if (!txt) { sug.style.display = 'none'; return; }
        const custs = (typeof NovaDB !== 'undefined' && NovaDB.getCustomers) ? NovaDB.getCustomers() : [];
        const matches = custs.filter(c => (c.nombre && c.nombre.toLowerCase().includes(txt)) || (c.rif && c.rif.toLowerCase().includes(txt))).slice(0, 8);
        if (matches.length === 0) { sug.style.display = 'none'; return; }
        sug.innerHTML = matches.map(c => `
            <div class="fiscal-search-item" onclick="NovaFiscalUI.pickClient('${_esc(c.nombre)}','${_esc(c.rif)}')">
                <span><b>${_esc(c.nombre)}</b></span>
                <span style="color:#64748b;">${_esc(c.rif)}</span>
            </div>
        `).join('');
        sug.style.display = 'block';
    }

    function pickClient(nombre, rif) {
        const n = document.getElementById('fiscalClientNameInput');
        const r = document.getElementById('fiscalClientRifInput');
        const sug = document.getElementById('fiscalClientSuggestions');
        if (n) n.value = String(nombre || '').toUpperCase().slice(0, 40);
        if (r) r.value = String(rif || '').toUpperCase();
        if (sug) sug.style.display = 'none';
    }

    function saveClientModal() {
        const n = document.getElementById('fiscalClientNameInput')?.value.trim();
        const r = document.getElementById('fiscalClientRifInput')?.value.trim();
        _customer = {
            nombre: (n || 'CLIENTE CONTADO').toUpperCase().slice(0, 40),
            rif: (r || 'V-00000000').toUpperCase(),
            telefono: _customer.telefono || '',
            direccion: _customer.direccion || 'CABIMAS, EDO. ZULIA'
        };
        if (typeof closeModal === 'function') closeModal('fiscalClientModal');
        _renderRowsAndTotals();
    }

    function openTotalizarModal() {
        if (_items.length === 0) {
            if (typeof showNovaAlert === 'function') showNovaAlert({ title: 'Factura Vacía', message: 'Agrega al menos un repuesto antes de totalizar.', type: 'warning' });
            return;
        }
        _ensureModalsExist();
        const totals = _computeTotals();
        document.getElementById('fiscalPayModalTotalBs').textContent = _fmtBs(totals.totalBs);
        document.getElementById('fiscalPayModalTotalUSD').textContent = _fmtUSD(totals.totalUSD);
        document.getElementById('fiscalPayModalClient').textContent = _customer.nombre;
        document.getElementById('fiscalPayModalRif').textContent = _customer.rif;
        const chk = document.getElementById('fiscalMixedPayCheck');
        const box = document.getElementById('fiscalMixedPayBox');
        const amt1 = document.getElementById('fiscalPayAmount1Bs');
        if (chk) chk.checked = false;
        if (box) box.style.display = 'none';
        if (amt1) amt1.value = (totals.totalBs / 2).toFixed(2);
        recalcMixedPay();
        if (typeof openModal === 'function') openModal('fiscalPayModal');
    }

    function toggleMixedPayUI() {
        const chk = document.getElementById('fiscalMixedPayCheck');
        const box = document.getElementById('fiscalMixedPayBox');
        if (box) box.style.display = (chk && chk.checked) ? 'flex' : 'none';
        recalcMixedPay();
    }

    function recalcMixedPay() {
        const totals = _computeTotals();
        const amt1 = parseFloat(document.getElementById('fiscalPayAmount1Bs')?.value) || 0;
        const rest = Math.max(0, +(totals.totalBs - amt1).toFixed(2));
        const readout = document.getElementById('fiscalPayAmount2Readout');
        if (readout) readout.textContent = _fmtBs(rest);
    }

    async function confirmTotalizar() {
        if (_isPrinting || _items.length === 0) return;
        _isPrinting = true;
        const btn = document.getElementById('fiscalConfirmPayBtn');
        const banner = document.getElementById('fiscalStatusBanner');
        if (btn) { btn.disabled = true; btn.textContent = 'Enviando a HKA80...'; }
        if (banner) { banner.textContent = 'Enviando factura a HKA80...'; banner.style.color = '#0369a1'; }

        try {
            const payMethod = document.getElementById('fiscalPayMethodSelect')?.value || 'Efectivo Bs';
            const refNum = document.getElementById('fiscalPayRefInput')?.value.trim() || '';
            const isMixed = !!document.getElementById('fiscalMixedPayCheck')?.checked;
            const settings = _getSettings();
            const totals = _computeTotals();
            const tasaBCV = parseFloat(settings.tasaBCV) || 915.75;
            const activeUser = (typeof NovaUsers !== 'undefined') ? NovaUsers.getCurrentUser() : { name: 'MASTER' };
            const isCredit = !isMixed && payMethod === 'Crédito';
            const isUSD = !isMixed && (payMethod === 'Efectivo USD' || payMethod === 'Zelle');

            let metodosPagoArr = [{
                metodo: payMethod,
                montoUSD: totals.totalUSD,
                montoBs: isCredit ? 0 : totals.totalBs,
                referencia: refNum
            }];
            if (isMixed) {
                const rawM1 = parseFloat(document.getElementById('fiscalPayAmount1Bs')?.value) || 0;
                const m1Bs = Math.min(Math.max(0.01, +rawM1.toFixed(2)), Math.max(0.01, +(totals.totalBs - 0.01).toFixed(2)));
                const m2Bs = Math.max(0, +(totals.totalBs - m1Bs).toFixed(2));
                const m2Method = document.getElementById('fiscalPayMethod2Select')?.value || 'Pago Móvil';
                const m2Ref = document.getElementById('fiscalPayRef2Input')?.value.trim() || '';
                metodosPagoArr = [
                    { metodo: payMethod, montoUSD: +(m1Bs / tasaBCV).toFixed(2), montoBs: m1Bs, referencia: refNum },
                    { metodo: m2Method, montoUSD: +(m2Bs / tasaBCV).toFixed(2), montoBs: m2Bs, referencia: m2Ref }
                ];
            }

            const frozenItems = _items.map(it => {
                const qty = Math.max(1, parseInt(it.quantity, 10) || 1);
                return {
                    id: it.id,
                    name: it.name,
                    quantity: qty,
                    costoCompra: Number(it.costoCompra) || 0,
                    porcentajeUtilidad: it.porcentajeUtilidad,
                    iva: it.iva,
                    priceUSD: it.priceUSD,
                    priceBs: it.priceBs,
                    subtotalUSD: +(it.priceUSD * qty).toFixed(2),
                    subtotalBs: +(it.priceBs * qty).toFixed(2)
                };
            });

            const saved = NovaDB.registerSale({
                cliente: _customer,
                items: frozenItems,
                tipoPrecio: isUSD ? 'divisas' : 'publico',
                descuentoDivisas: isUSD,
                tipoDocumento: 'factura',
                tasaBCV: settings.tasaBCV,
                totalUSD: totals.totalUSD,
                totalBs: totals.totalBs,
                esCredito: isCredit,
                pagadoCredito: false,
                estadoPago: isCredit ? 'pendiente' : 'pagado',
                metodosPago: metodosPagoArr,
                vendedor: activeUser.name,
                cajero: activeUser.name
            });

            if (typeof closeModal === 'function') closeModal('fiscalPayModal');

            let fiscalRes = { ok: false, error: 'Servicio fiscal no cargado.' };
            if (typeof impresoraFiscalService !== 'undefined') {
                fiscalRes = await impresoraFiscalService.imprimirFactura(saved);
            }

            if (fiscalRes && fiscalRes.ok) {
                const numFiscal = fiscalRes.numeroFiscal || '';
                const nowF = new Date();
                const padF = n => String(n).padStart(2, '0');
                const fechaFiscalStr = `${padF(nowF.getDate())}-${padF(nowF.getMonth() + 1)}-${nowF.getFullYear()}`;
                const horaFiscal = `${padF(nowF.getHours())}:${padF(nowF.getMinutes())}`;
                if (typeof NovaDB.updateSaleFiscalData === 'function') {
                    NovaDB.updateSaleFiscalData(saved.id, {
                        numeroFiscal: numFiscal,
                        serialFiscal: fiscalRes.serialFiscal || 'Z7C7001725',
                        fechaFiscalStr,
                        horaFiscal,
                        fiscalDetalle: fiscalRes.detalle || fiscalRes.mensaje || '',
                        fiscalImpresaAt: nowF.toISOString()
                    });
                }
                if (numFiscal) _lastFiscalNumber = numFiscal;
                if (banner) {
                    banner.textContent = `Factura Fiscal #${_lastFiscalNumber} impresa`;
                    banner.style.color = '#15803d';
                }
            } else {
                if (banner) {
                    banner.textContent = fiscalRes.error || 'Venta guardada (HKA80 desconectada)';
                    banner.style.color = '#b45309';
                }
                if (typeof showNovaAlert === 'function') {
                    showNovaAlert({
                        title: 'Guardada en BD — HKA80 Desconectada',
                        message: `La factura <b>${saved.id}</b> quedó guardada en la base de datos, pero no respondió la impresora fiscal:<br><small>${fiscalRes.error || ''}</small>`,
                        type: 'warning'
                    });
                }
            }

            _items = [];
            _selectedIdx = -1;
            _renderRowsAndTotals();
            const pillLabel = document.getElementById('fiscalPrinterLabel');
            if (pillLabel && _lastFiscalNumber && _lastFiscalNumber !== '00000000') {
                pillLabel.textContent = `Fiscal #${_lastFiscalNumber}`;
            }
        } finally {
            _isPrinting = false;
            if (btn) { btn.disabled = false; btn.textContent = 'Imprimir Factura Fiscal [Enter]'; }
        }
    }

    function openCreditNoteModal() {
        _ensureModalsExist();
        const select = document.getElementById('fiscalNcSaleSelect');
        if (select) {
            const sales = (typeof NovaDB !== 'undefined' && NovaDB.getSales) ? NovaDB.getSales() : [];
            const fiscalSales = sales.filter(s => s && s.tipoDocumento === 'factura' && !s.anulada);
            select.innerHTML = fiscalSales.length > 0
                ? fiscalSales.slice(0, 50).map(s => `<option value="${_esc(s.id)}">${s.numeroFiscal ? `FAC #${_esc(s.numeroFiscal)}` : _esc(s.id)} — ${_esc(s.cliente?.nombre || 'Cliente')} (${_fmtBs(s.totalBs)})</option>`).join('')
                : '<option value="">No hay facturas fiscales activas</option>';
        }
        const reasonEl = document.getElementById('fiscalNcReasonInput');
        if (reasonEl) reasonEl.value = '';
        if (typeof openModal === 'function') openModal('fiscalCreditNoteModal');
    }

    async function confirmNotaCredito() {
        const saleId = document.getElementById('fiscalNcSaleSelect')?.value;
        const reason = document.getElementById('fiscalNcReasonInput')?.value.trim() || 'Devolución en mostrador';
        if (!saleId) return;

        const activeUser = (typeof NovaUsers !== 'undefined') ? NovaUsers.getCurrentUser() : { name: 'MASTER' };
        const res = NovaDB.voidSale(saleId, reason, activeUser.name);
        if (!res || !res.success) {
            if (typeof showNovaAlert === 'function') showNovaAlert({ title: 'Error', message: (res && res.message) || 'No se pudo anular.', type: 'error' });
            return;
        }
        if (typeof closeModal === 'function') closeModal('fiscalCreditNoteModal');

        if (typeof impresoraFiscalService !== 'undefined' && res.sale) {
            const ncRes = await impresoraFiscalService.imprimirNotaCredito(res.sale, reason);
            if (ncRes && ncRes.ok && typeof NovaDB.updateSaleFiscalData === 'function') {
                NovaDB.updateSaleFiscalData(saleId, {
                    notaCreditoFiscal: ncRes.notaCreditoFiscal || '',
                    serialFiscal: ncRes.serialFiscal || res.sale.serialFiscal || 'Z7C7001725',
                    notaCreditoDetalle: ncRes.detalle || ncRes.mensaje || '',
                    facturaAfectada: ncRes.facturaAfectada || res.sale.numeroFiscal || ''
                });
            }
            if (typeof showNovaAlert === 'function') {
                showNovaAlert({
                    title: ncRes.ok ? 'Nota de Crédito Fiscal Emitida' : 'Anulada en BD — HKA80 Pendiente',
                    message: ncRes.ok
                        ? `Nota de Crédito${ncRes.notaCreditoFiscal ? ` #${ncRes.notaCreditoFiscal}` : ''} impresa para factura ${ncRes.facturaAfectada || ''}.`
                        : `Se anuló en base de datos, pero la HKA80 no respondió: ${ncRes.error || ''}`,
                    type: ncRes.ok ? 'success' : 'warning'
                });
            }
        }
    }

    function openFiscalHistoryModal() {
        if (typeof openReprintModal === 'function') openReprintModal();
    }

    function openXZHistoryModal() {
        _ensureModalsExist();
        const body = document.getElementById('fiscalXZHistoryBody');
        const logs = (typeof NovaDB !== 'undefined' && NovaDB.getFiscalReportsLog) ? NovaDB.getFiscalReportsLog() : [];
        if (body) {
            if (logs.length === 0) {
                body.innerHTML = '<p style="text-align:center; color:#94a3b8; padding:24px;">Aún no se han registrado Cortes X ni Reportes Z desde esta terminal.</p>';
            } else {
                body.innerHTML = `
                    <table class="fiscal-items-table">
                        <thead>
                            <tr>
                                <th>Tipo</th>
                                <th>Fecha / Hora</th>
                                <th>Últ. Factura</th>
                                <th>N° Z / Serial</th>
                                <th>Operador</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${logs.map(l => `
                                <tr>
                                    <td><span style="font-weight:800; padding:2px 8px; border-radius:6px; background:${l.tipo === 'Z' ? '#fee2e2; color:#991b1b' : '#dbeafe; color:#1e40af'};">Reporte ${l.tipo}</span></td>
                                    <td>${_esc(l.fechaStr)} ${_esc(l.horaStr)}</td>
                                    <td><b>${_esc(l.ultimaFactura || '-')}</b></td>
                                    <td>${l.numeroZ ? `Z #${_esc(l.numeroZ)} · ` : ''}${_esc(l.serialFiscal || 'Z7C7001725')}</td>
                                    <td>${_esc(l.usuario || 'MASTER')}</td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>
                `;
            }
        }
        if (typeof openModal === 'function') openModal('fiscalXZHistoryModal');
    }

    function _handleKeyDown(e) {
        if (typeof currentView === 'undefined' || currentView !== 'fiscal') return;
        if (e.ctrlKey && e.key === 'F2') { e.preventDefault(); focusSearch(); }
        else if (e.ctrlKey && e.key === 'F3') { e.preventDefault(); lockStation(); }
        else if (e.ctrlKey && e.key === 'F4') { e.preventDefault(); checkPrinterState(true); }
        else if (e.ctrlKey && e.key === 'F6') { e.preventDefault(); emitCorteX(); }
        else if (e.ctrlKey && e.key === 'F7') { e.preventDefault(); openReporteZModal(); }
        else if (e.ctrlKey && e.key === 'F10') { e.preventDefault(); if (typeof navigateTo === 'function') navigateTo('dashboard'); }
        else if (e.altKey && e.key === 'F1') { e.preventDefault(); openClientModal(); }
        else if (!e.ctrlKey && !e.altKey) {
            if (e.key === 'F2') { e.preventDefault(); openCreditNoteModal(); }
            else if (e.key === 'F3') { e.preventDefault(); clearOrVoidCurrent(); }
            else if (e.key === 'F4') { e.preventDefault(); deleteSelectedLine(); }
            else if (e.key === 'F5') { e.preventDefault(); editSelectedQty(); }
            else if (e.key === 'F6') { e.preventDefault(); loadHeldInvoice(); }
            else if (e.key === 'F7') { e.preventDefault(); saveHoldInvoice(); }
            else if (e.key === 'F8') { e.preventDefault(); printPreliminar(); }
            else if (e.key === 'F9') { e.preventDefault(); openFiscalHistoryModal(); }
            else if (e.key === 'F10') { e.preventDefault(); openTotalizarModal(); }
            else if (e.key === 'F11') { e.preventDefault(); toggleSelectedPriceMode(); }
            else if (e.key === 'F12') { e.preventDefault(); editSelectedDetail(); }
        }
    }

    function onEnterView() {
        if (!_initialized) {
            _initialized = true;
            document.addEventListener('keydown', _handleKeyDown);
        }
        render();
        checkPrinterState(false);
    }

    return {
        render,
        onEnterView,
        importFromPOSCart,
        selectRow,
        addProduct,
        onSearchInput,
        onSearchKeyDown,
        selectSearchSku,
        focusSearch,
        lockStation,
        checkPrinterState,
        emitCorteX,
        openReporteZModal,
        confirmReporteZ,
        deleteSelectedLine,
        editSelectedQty,
        toggleSelectedPriceMode,
        editSelectedDetail,
        clearOrVoidCurrent,
        saveHoldInvoice,
        loadHeldInvoice,
        printPreliminar,
        openClientModal,
        filterClientSuggestions,
        pickClient,
        saveClientModal,
        openTotalizarModal,
        toggleMixedPayUI,
        recalcMixedPay,
        confirmTotalizar,
        openCreditNoteModal,
        confirmNotaCredito,
        openFiscalHistoryModal,
        openXZHistoryModal
    };
})();

if (typeof window !== 'undefined') {
    window.NovaFiscalUI = NovaFiscalUI;
}
