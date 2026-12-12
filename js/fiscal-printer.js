/**
 * ============================================================================
 * NOVA ADMIN ERP - SERVICIO DE IMPRESORA FISCAL (PUENTE LOCAL HKA80)
 * Archivo: js/fiscal-printer.js
 * ============================================================================
 * Encapsula la comunicación HTTP local con el puente Node.js en
 * http://localhost:8085/api conectado a The Factory HKA80 (Venezuela).
 * ============================================================================
 */
const impresoraFiscalService = (() => {
    const BASE_URL = 'http://localhost:8085/api';
    const DEFAULT_TIMEOUT_MS = 3500;
    const PRINT_TIMEOUT_MS = 18000;

    let _lastStatus = {
        connected: false,
        lastInvoiceNumber: null,
        checkedAt: 0,
        error: null
    };

    function _sanitizeText(text, maxLen = 40) {
        const clean = String(text || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/[\r\n\t]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        return clean.slice(0, maxLen) || 'PRODUCTO';
    }

    function _sanitizeRif(rif) {
        const clean = String(rif || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
        return clean || 'V00000000';
    }

    /**
     * Extrae el número de factura fiscal real (8 dígitos) de la trama S1 de HKA80.
     * Formato real S1 separado por \n:
     *   [0]=S100, [1]=00000000022885513, [2]=00003201 (última factura), [6]=00000014 (última NC), [14]=Z7C7001725
     */
    function extractFiscalNumberFromS1(rawText) {
        if (!rawText) return null;
        const str = String(rawText);
        const s1Idx = str.indexOf('S1');
        if (s1Idx !== -1) {
            const parts = str.slice(s1Idx).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
            if (parts.length >= 3 && /^\d{8}$/.test(parts[2])) {
                return parts[2];
            }
            if (parts.length >= 2 && /^\d{8}$/.test(parts[1])) {
                return parts[1];
            }
        }
        const s1Match = str.match(/S1\d{2}(\d{8})/);
        if (s1Match && s1Match[1]) return s1Match[1];
        const altMatch = str.match(/S1[^\d]*(\d{8})/);
        if (altMatch && altMatch[1]) return altMatch[1];
        return null;
    }

    function extractCreditNoteNumberFromS1(rawText) {
        if (!rawText) return null;
        const str = String(rawText);
        const s1Idx = str.indexOf('S1');
        if (s1Idx !== -1) {
            const parts = str.slice(s1Idx).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
            if (parts.length >= 7 && /^\d{8}$/.test(parts[6])) {
                return parts[6];
            }
            if (parts.length >= 6 && /^\d{8}$/.test(parts[5])) {
                return parts[5];
            }
        }
        return extractFiscalNumberFromS1(rawText);
    }

    function extractSerialFromS1(rawText) {
        if (!rawText) return 'Z7C7001725';
        const str = String(rawText).toUpperCase();
        const serialMatch = str.match(/([A-Z]\d[A-Z]\d{7})/);
        return (serialMatch && serialMatch[1]) ? serialMatch[1] : 'Z7C7001725';
    }

    function parseS1Full(rawText) {
        if (!rawText) return null;
        const str = String(rawText);
        const s1Idx = str.indexOf('S1');
        const parts = s1Idx !== -1
            ? str.slice(s1Idx).split(/\r?\n/).map(s => s.trim()).filter(Boolean)
            : [];
        const dailyCents = (parts[1] && /^\d+$/.test(parts[1])) ? parseInt(parts[1], 10) : 0;
        return {
            lastInvoiceNumber: extractFiscalNumberFromS1(str),
            invoiceCount: (parts[3] && /^\d+$/.test(parts[3])) ? parseInt(parts[3], 10) : null,
            lastCreditNoteNumber: extractCreditNoteNumberFromS1(str),
            lastZNumber: (parts[9] && /^\d+$/.test(parts[9])) ? parts[9] : null,
            dailyTotalBs: +(dailyCents / 100).toFixed(2),
            rif: (parts[13] && /^[JVGECP]-?\d+/i.test(parts[13])) ? parts[13] : null,
            serialFiscal: extractSerialFromS1(str)
        };
    }

    async function _requestJson(endpoint, options = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
        const controller = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
        try {
            const res = await fetch(`${BASE_URL}${endpoint}`, {
                method: options.method || 'GET',
                headers: {
                    'Content-Type': 'application/json',
                    ...(options.headers || {})
                },
                body: options.body ? JSON.stringify(options.body) : undefined,
                signal: controller ? controller.signal : undefined
            });
            if (timer) clearTimeout(timer);

            let data = null;
            try {
                data = await res.json();
            } catch (_) {
                data = null;
            }

            if (!res.ok || !data || data.ok === false) {
                const defaultMsg = (res.status === 404)
                    ? `Endpoint ${endpoint} no disponible (404). Reinicia "node server.js" en puente-impresora.`
                    : `Error HTTP ${res.status} del puente fiscal`;
                return {
                    ok: false,
                    offline: false,
                    status: res.status,
                    error: (data && data.error) ? data.error : defaultMsg
                };
            }
            return Object.assign({ ok: true, offline: false }, data);
        } catch (err) {
            if (timer) clearTimeout(timer);
            const isTimeout = err && err.name === 'AbortError';
            return {
                ok: false,
                offline: true,
                error: isTimeout
                    ? 'Tiempo de espera agotado al contactar el puente fiscal (localhost:8085).'
                    : 'Puente local de impresora fiscal desconectado o inaccesible (localhost:8085).'
            };
        }
    }

    function _resolveTasaBCV(record) {
        const recRate = record ? parseFloat(record.tasaBCV) : NaN;
        if (!isNaN(recRate) && recRate > 0) return recRate;
        if (typeof NovaDB !== 'undefined' && NovaDB.getSettings) {
            const sRate = parseFloat((NovaDB.getSettings() || {}).tasaBCV);
            if (!isNaN(sRate) && sRate > 0) return sRate;
        }
        return 1;
    }

    function _mapItemsToBs(items, tasaBCV, includeTasa = true, maxDescLen = 40) {
        if (!Array.isArray(items)) return [];
        return items
            .map(it => {
                const qty = Math.max(1, parseInt(it.quantity || it.cantidad, 10) || 1);
                let unitBs = parseFloat(it.priceBs);
                if (isNaN(unitBs) || unitBs <= 0) {
                    const unitUSD = parseFloat(it.priceUSD || it.precioUSD || 0);
                    unitBs = unitUSD * tasaBCV;
                }
                const roundedBs = Math.max(0.01, +unitBs.toFixed(2));
                const ivaVal = (typeof it.iva === 'number' && !isNaN(it.iva)) ? it.iva : 16;
                const mapped = {
                    descripcion: _sanitizeText(it.name || it.descripcion || it.id || 'Repuesto', maxDescLen),
                    precio: roundedBs,
                    cantidad: qty
                };
                if (includeTasa) {
                    mapped.tasa = (ivaVal <= 0) ? 'exento' : 'general';
                }
                return mapped;
            })
            .filter(it => it.precio > 0 && it.cantidad > 0);
    }

    async function consultarEstado() {
        const res = await _requestJson('/estado', { method: 'GET' }, DEFAULT_TIMEOUT_MS);
        const lastInvoiceNumber = res.ok ? extractFiscalNumberFromS1(res.datos || res.detalle || '') : null;
        const serialFiscal = res.ok ? extractSerialFromS1(res.datos || res.detalle || '') : null;
        _lastStatus = {
            connected: !!res.ok,
            lastInvoiceNumber: lastInvoiceNumber || _lastStatus.lastInvoiceNumber,
            serialFiscal: serialFiscal || _lastStatus.serialFiscal || 'Z7C7001725',
            checkedAt: Date.now(),
            error: res.ok ? null : (res.error || 'Desconectada')
        };
        return Object.assign({}, res, {
            connected: !!res.ok,
            lastInvoiceNumber,
            serialFiscal: _lastStatus.serialFiscal
        });
    }

    async function imprimirFactura(saleRecord) {
        if (!saleRecord) return { ok: false, error: 'Registro de venta inválido.' };
        const tasaBCV = _resolveTasaBCV(saleRecord);
        const cust = saleRecord.cliente || {};
        const items = _mapItemsToBs(saleRecord.items, tasaBCV, true);
        if (items.length === 0) {
            return { ok: false, error: 'La factura no contiene ítems válidos para impresión fiscal.' };
        }

        const payload = {
            cliente: _sanitizeText(cust.nombre || 'Cliente Mostrador', 40),
            rif: _sanitizeRif(cust.rif),
            items
        };

        const res = await _requestJson('/factura', { method: 'POST', body: payload }, PRINT_TIMEOUT_MS);
        if (res.ok) {
            const numeroFiscal = extractFiscalNumberFromS1(res.detalle || res.datos || res.mensaje || '');
            const serialFiscal = extractSerialFromS1(res.detalle || res.datos || res.mensaje || '');
            if (numeroFiscal) {
                _lastStatus.lastInvoiceNumber = numeroFiscal;
                _lastStatus.connected = true;
            }
            if (serialFiscal) _lastStatus.serialFiscal = serialFiscal;
            return Object.assign({}, res, { numeroFiscal, serialFiscal });
        }
        return res;
    }

    async function imprimirNotaCredito(saleRecord, motivo = '') {
        if (!saleRecord) return { ok: false, error: 'Factura original no encontrada.' };
        const tasaBCV = _resolveTasaBCV(saleRecord);
        const cust = saleRecord.cliente || {};
        const items = _mapItemsToBs(saleRecord.items, tasaBCV, true);
        if (items.length === 0) {
            return { ok: false, error: 'La factura original no contiene ítems para nota de crédito.' };
        }

        const rawRef = saleRecord.numeroFiscal || String(saleRecord.id || '').replace(/\D/g, '');
        const facturaAfectada = String(rawRef || '00000000').slice(-8).padStart(8, '0');
        const dFac = saleRecord.timestamp ? new Date(saleRecord.timestamp) : new Date();
        const padD = n => String(n).padStart(2, '0');
        const fechaFactura = `${padD(dFac.getDate())}/${padD(dFac.getMonth() + 1)}/${dFac.getFullYear()}`;

        const payload = {
            cliente: _sanitizeText(cust.nombre || 'Cliente Mostrador', 40),
            rif: _sanitizeRif(cust.rif),
            facturaAfectada,
            fechaFactura,
            serialFiscal: saleRecord.serialFiscal || _lastStatus.serialFiscal || 'Z7C7001725',
            items,
            ...(motivo ? { motivo: _sanitizeText(motivo, 40) } : {})
        };

        const res = await _requestJson('/nota-credito', { method: 'POST', body: payload }, PRINT_TIMEOUT_MS);
        if (res.ok) {
            const notaCreditoFiscal = extractCreditNoteNumberFromS1(res.detalle || res.datos || res.mensaje || '');
            const serialFiscal = extractSerialFromS1(res.detalle || res.datos || res.mensaje || '');
            return Object.assign({}, res, { notaCreditoFiscal, facturaAfectada, serialFiscal });
        }
        return res;
    }

    async function imprimirNoFiscal(quoteRecord) {
        if (!quoteRecord) return { ok: false, error: 'Datos de presupuesto inválidos.' };
        const tasaBCV = _resolveTasaBCV(quoteRecord);
        const cust = quoteRecord.cliente || {};
        const items = _mapItemsToBs(quoteRecord.items, tasaBCV, false, 120);
        if (items.length === 0) {
            return { ok: false, error: 'El documento no contiene ítems válidos para imprimir.' };
        }

        const computedTotalBs = items.reduce((acc, it) => acc + (it.precio * it.cantidad), 0);
        const explicitTotalBs = parseFloat(quoteRecord.totalBs);
        const totalBs = (!isNaN(explicitTotalBs) && explicitTotalBs > 0)
            ? +explicitTotalBs.toFixed(2)
            : +computedTotalBs.toFixed(2);

        const docId = quoteRecord.id ? String(quoteRecord.id).replace(/^PRE-/, '') : '0001';
        const prefixTitle = (quoteRecord.tipoDocumento === 'nota_entrega') ? 'NOTA DE DESPACHO' : 'PRESUPUESTO';
        const payload = {
            titulo: _sanitizeText(`${prefixTitle} #${docId}`, 40),
            cliente: _sanitizeText(cust.nombre || 'Cliente Presupuesto', 80),
            rif: _sanitizeRif(cust.rif),
            items,
            total: totalBs
        };

        return await _requestJson('/no-fiscal', { method: 'POST', body: payload }, PRINT_TIMEOUT_MS);
    }

    async function emitirReporteX() {
        return await _requestJson('/reporte-x', { method: 'POST' }, PRINT_TIMEOUT_MS);
    }

    async function emitirReporteZ() {
        const res = await _requestJson('/reporte-z', { method: 'POST' }, PRINT_TIMEOUT_MS);
        if (res && res.ok) {
            const lastNum = extractFiscalNumberFromS1(res.detalle || res.datos || '');
            if (lastNum) _lastStatus.lastInvoiceNumber = lastNum;
        }
        return res;
    }

    async function anularDocumentoAbierto() {
        return await _requestJson('/anular', { method: 'POST' }, PRINT_TIMEOUT_MS);
    }

    function getLastStatus() {
        return Object.assign({}, _lastStatus);
    }

    return {
        BASE_URL,
        consultarEstado,
        imprimirFactura,
        imprimirNotaCredito,
        imprimirNoFiscal,
        emitirReporteX,
        emitirReporteZ,
        anularDocumentoAbierto,
        extractFiscalNumberFromS1,
        extractSerialFromS1,
        parseS1Full,
        getLastStatus
    };
})();

if (typeof window !== 'undefined') {
    window.impresoraFiscalService = impresoraFiscalService;
}
