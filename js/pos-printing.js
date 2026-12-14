// ==========================================================================
// MOTOR DE IMPRESIÓN TÉRMICA 58MM (JALTECH) Y COMPROBANTES CANVAS
// Archivo: js/pos-printing.js (extraído de admin-app.js para modularidad)
// ==========================================================================

// ==========================================
// GENERACIÓN DE DOCUMENTOS (CANVAS TÉRMICO / NOTA DE DESPACHO)
// ==========================================
function loadTicketImage(src) {
    return new Promise((resolve) => {
        const targetSrc = (typeof NOVA_FACTURA_BASE64 !== 'undefined' && NOVA_FACTURA_BASE64) ? NOVA_FACTURA_BASE64 : src;
        const img = new Image();
        let settled = false;
        const done = (res) => {
            if (!settled) {
                settled = true;
                resolve(res);
            }
        };
        img.onload = () => done(img);
        img.onerror = () => done(null);
        img.src = targetSrc;
        if (img.complete && img.naturalWidth > 0) {
            done(img);
        }
        setTimeout(() => {
            if (img.complete && img.naturalWidth > 0) done(img);
            else done(null);
        }, 600);
    });
}

async function generateInvoiceDocument(sale) {
    window._lastGeneratedSale = sale;
    const modal = document.getElementById('invoiceDocModal');
    const titleEl = document.getElementById('docModalBadge');

    try {
        let docHeaderTitle = "NOTA DE DESPACHO";
        if (sale.tipoDocumento === 'factura') docHeaderTitle = "FACTURA";
        else if (sale.tipoDocumento === 'presupuesto') docHeaderTitle = "PRESUPUESTO";
        else if (sale.tipoDocumento === 'nota_entrega') docHeaderTitle = "NOTA DE DESPACHO";

        if (titleEl) {
            titleEl.innerText = docHeaderTitle;
        }

        const settings = (typeof NovaDB !== 'undefined' && NovaDB.getSettings) ? NovaDB.getSettings() : { tasaBCV: 914.02, tasaInterna: 1050 };

        const isPresupuesto = (sale.tipoDocumento === 'presupuesto');
        const isFactura = (sale.tipoDocumento === 'factura');

        // Determinar método de pago principal y moneda de forma unificada
        const { primaryMethod, isUSD, refNum, methodLabel } = getSalePaymentInfo(sale);
        const tasa = Number(sale.tasaBCV) || Number(settings.tasaBCV) || 915.75;

        const totalProductosVendidos = (sale.items || []).reduce((acc, it) => acc + (parseInt(it.quantity) || 1), 0);
        const ivaData = isFactura ? _computeInvoiceIvaBreakdown(sale, settings, isUSD, tasa) : null;

        // Cargar logotipo oficial para encabezado (prioriza Data URI Base64 seguro)
        let headerImg = null;
        try {
            headerImg = await loadTicketImage('assets/nova-factura.png');
        } catch (imgErr) {
            console.warn("Aviso al cargar headerImg:", imgErr);
        }

        // Canvas de Alta Definición Térmica
        const canvas = document.createElement('canvas');
        const SCALE = 2;
        const WIDTH = 380 * SCALE;
        const PAD = 16 * SCALE;
        const FONT_MONO = "'Courier New', Consolas, 'Lucida Console', Monaco, monospace";

        // Estimación dinámica de altura (ajusta espacio extra para IVA, Mayorista y Tasa BCV)
        const extraFacturaH = isFactura ? (ivaData && ivaData.exento > 0.005 ? 54 : 38) : (isPresupuesto ? -18 : 0);
        const extraTasaH = (!isUSD) ? 22 : 0;
        const extraMayorH = sale.modoMayor ? 18 : 0;
        const estimatedH = Math.ceil((415 + extraFacturaH + extraTasaH + extraMayorH + ((sale.items ? sale.items.length : 0) * 38) + (PAD * 2)) * SCALE);
        canvas.width = WIDTH;
        canvas.height = estimatedH;

        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, WIDTH, estimatedH);
        ctx.fillStyle = '#000000';
        ctx.textBaseline = 'top';

        let curY = PAD;

        // Helper línea discontinua
        function drawDashedLine(y) {
            ctx.strokeStyle = '#000000';
            ctx.lineWidth = 1.2 * SCALE;
            ctx.setLineDash([5 * SCALE, 4 * SCALE]);
            ctx.beginPath();
            ctx.moveTo(PAD, y);
            ctx.lineTo(WIDTH - PAD, y);
            ctx.stroke();
            ctx.setLineDash([]);
        }

        // 1. ENCABEZADO: Imagen de cabecera centrada y título de documento
        if (headerImg && headerImg.naturalWidth > 0) {
            const imgW = 280 * SCALE;
            const imgH = Math.round(imgW * (headerImg.naturalHeight / headerImg.naturalWidth));
            const imgX = (WIDTH - imgW) / 2;
            ctx.drawImage(headerImg, imgX, curY, imgW, imgH);
            curY += imgH + (12 * SCALE);
        }

        ctx.font = `bold ${17 * SCALE}px ${FONT_MONO}`;
        ctx.textAlign = 'center';
        ctx.fillText(docHeaderTitle, WIDTH / 2, curY);
        curY += 24 * SCALE;

        // 2. DATOS DEL CLIENTE
        const custNombre = (sale.cliente && sale.cliente.nombre ? sale.cliente.nombre : 'CLIENTE MOSTRADOR').toUpperCase();
        const custRif = (sale.cliente && sale.cliente.rif ? sale.cliente.rif : 'V-00000000').toUpperCase();
        const custDir = (sale.cliente && sale.cliente.direccion ? sale.cliente.direccion : 'CABIMAS, EDO. ZULIA').toUpperCase();
        const custPhone = (sale.cliente && sale.cliente.telefono ? sale.cliente.telefono : '').toUpperCase();

        const colValX = PAD + (100 * SCALE);
        ctx.textAlign = 'left';

        ctx.font = `bold ${11.5 * SCALE}px ${FONT_MONO}`;
        ctx.fillText("NOMBRE:", PAD, curY);
        ctx.fillText(custNombre.length > 25 ? custNombre.substring(0, 24) + '..' : custNombre, colValX, curY);
        curY += 16 * SCALE;

        ctx.fillText("RIF:", PAD, curY);
        ctx.fillText(custRif, colValX, curY);
        curY += 16 * SCALE;

        if (custPhone) {
            ctx.fillText("TELEFONO:", PAD, curY);
            ctx.fillText(custPhone, colValX, curY);
            curY += 16 * SCALE;
        }
        curY += 6 * SCALE;

        // 3. LÍNEA DISCONTINUA & DATOS DEL COMPROBANTE
        drawDashedLine(curY);
        curY += 12 * SCALE;

        const docNumStr = String(sale.id || '1').replace(/\D/g, '').padStart(8, '0');
        ctx.font = `bold ${12 * SCALE}px ${FONT_MONO}`;
        ctx.textAlign = 'left';
        ctx.fillText(`${docHeaderTitle}:`, PAD, curY);
        ctx.textAlign = 'right';
        ctx.fillText(docNumStr, WIDTH - PAD, curY);
        curY += 16 * SCALE;

        ctx.font = `bold ${11.5 * SCALE}px ${FONT_MONO}`;
        ctx.textAlign = 'left';
        ctx.fillText(`FECHA: ${sale.fechaStr || ''}`, PAD, curY);
        ctx.textAlign = 'right';
        ctx.fillText(`HORA: ${sale.horaStr || ''}`, WIDTH - PAD, curY);
        curY += 16 * SCALE;

        if (!isUSD) {
            ctx.font = `bold ${11 * SCALE}px ${FONT_MONO}`;
            ctx.textAlign = 'left';
            ctx.fillText(`TASA BCV: Bs. ${tasa.toFixed(2)}`, PAD, curY);
            curY += 16 * SCALE;
        }
        if (sale.modoMayor) {
            ctx.font = `bold ${10.5 * SCALE}px ${FONT_MONO}`;
            ctx.textAlign = 'left';
            ctx.fillText("MODALIDAD: VENTA AL MAYOR (5%)", PAD, curY);
            curY += 15 * SCALE;
        }
        curY += 2 * SCALE;

        // 4. LÍNEA DISCONTINUA & LISTA DE PRODUCTOS (MONEDA SEGÚN PAGO)
        drawDashedLine(curY);
        curY += 12 * SCALE;

        ctx.font = `bold ${12 * SCALE}px ${FONT_MONO}`;
        ctx.textAlign = 'left';
        ctx.fillText("DESCRIPCION", PAD, curY);
        curY += 16 * SCALE;

        if (Array.isArray(sale.items)) {
            sale.items.forEach(it => {
                const hp = _resolveHistoricalItemPrices(it, sale, settings, isUSD, tasa);

                // Renglón 1: Descripción en mayúsculas
                ctx.font = `bold ${11 * SCALE}px ${FONT_MONO}`;
                ctx.textAlign = 'left';
                const itName = (it.name || it.id || '').toUpperCase();
                ctx.fillText(itName.length > 34 ? itName.substring(0, 32) + '..' : itName, PAD, curY);
                curY += 14 * SCALE;

                // Renglón 2: Código   Cant x PrecioUnit (sin duplicar total cuando cant = 1)
                ctx.font = `bold ${11 * SCALE}px ${FONT_MONO}`;
                ctx.textAlign = 'left';

                if (isUSD) {
                    ctx.fillText(`${it.id}    ${hp.qty} x $${hp.unitPriceUSD.toFixed(2)}`, PAD, curY);
                    if (hp.qty > 1) {
                        ctx.textAlign = 'right';
                        ctx.fillText(`$${hp.lineTotalUSD.toFixed(2)}`, WIDTH - PAD, curY);
                    }
                } else {
                    ctx.fillText(`${it.id}    ${hp.qty} x Bs. ${hp.unitPriceBs.toFixed(2)}`, PAD, curY);
                    if (hp.qty > 1) {
                        ctx.textAlign = 'right';
                        ctx.fillText(`Bs. ${hp.lineTotalBs.toFixed(2)}`, WIDTH - PAD, curY);
                    }
                }
                if (it.serial) {
                    curY += 13 * SCALE;
                    ctx.textAlign = 'left';
                    ctx.font = `bold ${9.5 * SCALE}px ${FONT_MONO}`;
                    ctx.fillText(`S/N: ${String(it.serial).toUpperCase().substring(0, 28)}`, PAD, curY);
                }
                curY += 18 * SCALE;
            });
        }
        curY += 4 * SCALE;

        // 5. LÍNEA DISCONTINUA & DESGLOSE IVA (SOLO FACTURA) + TOTAL Y FORMA DE PAGO
        drawDashedLine(curY);
        curY += 12 * SCALE;

        // DESGLOSE DE IVA INCLUIDO ÚNICAMENTE PARA FACTURA
        if (isFactura && ivaData) {
            const fmtVal = (v) => isUSD ? `$${v.toFixed(2)}` : `Bs. ${v.toFixed(2)}`;
            ctx.font = `bold ${11 * SCALE}px ${FONT_MONO}`;

            ctx.textAlign = 'left';
            ctx.fillText("BASE IMPONIBLE:", PAD, curY);
            ctx.textAlign = 'right';
            ctx.fillText(fmtVal(ivaData.baseImponible), WIDTH - PAD, curY);
            curY += 16 * SCALE;

            if (ivaData.exento > 0.005) {
                ctx.textAlign = 'left';
                ctx.fillText("EXENTO:", PAD, curY);
                ctx.textAlign = 'right';
                ctx.fillText(fmtVal(ivaData.exento), WIDTH - PAD, curY);
                curY += 16 * SCALE;
            }

            ctx.textAlign = 'left';
            ctx.fillText(`IVA (${ivaData.ivaPctLabel}%):`, PAD, curY);
            ctx.textAlign = 'right';
            ctx.fillText(fmtVal(ivaData.ivaTotal), WIDTH - PAD, curY);
            curY += 18 * SCALE;
        }

        // TOTAL EN LA MONEDA DE PAGO
        ctx.font = `bold ${13 * SCALE}px ${FONT_MONO}`;
        ctx.textAlign = 'left';
        ctx.fillText("TOTAL", PAD, curY);
        ctx.textAlign = 'right';
        if (isUSD) {
            ctx.fillText(`$${sale.totalUSD.toFixed(2)}`, WIDTH - PAD, curY);
        } else {
            ctx.fillText(`Bs. ${sale.totalBs.toFixed(2)}`, WIDTH - PAD, curY);
        }
        curY += 18 * SCALE;

        // TOTAL PRODUCTOS
        ctx.font = `bold ${12 * SCALE}px ${FONT_MONO}`;
        ctx.textAlign = 'left';
        ctx.fillText(isPresupuesto ? "TOTAL PRODUCTOS COTIZADOS:" : "TOTAL PRODUCTOS VENDIDOS:", PAD, curY);
        ctx.textAlign = 'right';
        ctx.fillText(String(totalProductosVendidos), WIDTH - PAD, curY);
        curY += 18 * SCALE;

        // 6. LÍNEA DISCONTINUA & AVISO LEGAL INFERIOR (CENTRALIZADO)
        drawDashedLine(curY);
        curY += 14 * SCALE;
        ctx.font = `bold ${9.5 * SCALE}px ${FONT_MONO}`;
        ctx.textAlign = 'center';
        ctx.fillText("*** CONSERVE SU RECIBO PARA CUALQUIER RECLAMO ***", WIDTH / 2, curY);
        curY += 14 * SCALE;
        ctx.fillText("**** LAS PIEZAS ELECTRICAS NO TIENEN GARANTIA ****", WIDTH / 2, curY);
        curY += 16 * SCALE;

        // Asignar imagen a la vista previa del modal con fallback de seguridad
        const imgEl = document.getElementById('invoiceDocImg');
        let dataUrl = '';
        try {
            dataUrl = canvas.toDataURL('image/png');
            if (imgEl) {
                imgEl.src = dataUrl;
                imgEl.style.display = 'block';
            }
            window._lastGeneratedDocUrl = dataUrl;
        } catch (exportErr) {
            console.warn("Aviso toDataURL:", exportErr);
            if (imgEl && imgEl.parentNode) {
                imgEl.style.display = 'none';
                let fbCanvas = document.getElementById('invoiceDocCanvasFallback');
                if (!fbCanvas) {
                    fbCanvas = document.createElement('canvas');
                    fbCanvas.id = 'invoiceDocCanvasFallback';
                    imgEl.parentNode.appendChild(fbCanvas);
                }
                fbCanvas.width = canvas.width;
                fbCanvas.height = canvas.height;
                fbCanvas.style.maxWidth = '100%';
                fbCanvas.style.boxShadow = 'var(--shadow-md)';
                fbCanvas.style.borderRadius = '4px';
                fbCanvas.style.background = '#ffffff';
                fbCanvas.style.display = 'block';
                const fbCtx = fbCanvas.getContext('2d');
                fbCtx.drawImage(canvas, 0, 0);
            }
        }

        window._lastGeneratedDocName = `${docHeaderTitle.replace(/\s+/g, '_')}-${docNumStr}.png`;

        if (modal) modal.classList.add('active');
    } catch (fatalErr) {
        console.error("Error al generar comprobante:", fatalErr);
        if (modal) modal.classList.add('active');
        showNovaAlert({
            title: "Comprobante Registrado",
            message: `La venta #${sale.id || ''} se registró correctamente con éxito en el sistema.`,
            type: "success"
        });
    }
}

function _escThermal(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/**
 * Genera el HTML vectorial de alta nitidez para impresora térmica POS-58
 * Calibrado para Jaltech 40021 / OCPP-586-U — Papel 58(48) x 210 mm a 203 DPI
 */
function buildThermal58mmHTML(sale) {
    const settings = (typeof NovaDB !== 'undefined' && NovaDB.getSettings)
        ? NovaDB.getSettings()
        : { tasaBCV: 915.75, tasaInterna: 1050, empresa: {} };
    const emp = settings.empresa || {};

    const isPresupuesto = (sale.tipoDocumento === 'presupuesto');
    const isFactura = (sale.tipoDocumento === 'factura');

    let docHeaderTitle = "NOTA DE DESPACHO";
    if (isFactura) docHeaderTitle = "FACTURA";
    else if (isPresupuesto) docHeaderTitle = "PRESUPUESTO";
    else if (sale.tipoDocumento === 'nota_entrega') docHeaderTitle = "NOTA DE DESPACHO";

    // Determinar método de pago principal y moneda de forma unificada
    const { primaryMethod, isUSD, refNum, methodLabel } = getSalePaymentInfo(sale);
    const tasa = Number(sale.tasaBCV) || Number(settings.tasaBCV) || 915.75;

    const ivaData = isFactura ? _computeInvoiceIvaBreakdown(sale, settings, isUSD, tasa) : null;
    const fmtThermalVal = (v) => isUSD ? `$${v.toFixed(2)}` : `Bs.${v.toFixed(2)}`;
    const ivaBlockHtml = (isFactura && ivaData)
        ? `
        <div class="row">
            <span>BASE IMPONIBLE:</span>
            <span class="nowrap">${fmtThermalVal(ivaData.baseImponible)}</span>
        </div>
        ${ivaData.exento > 0.005 ? `<div class="row"><span>EXENTO:</span><span class="nowrap">${fmtThermalVal(ivaData.exento)}</span></div>` : ''}
        <div class="row">
            <span>IVA (${ivaData.ivaPctLabel}%):</span>
            <span class="nowrap">${fmtThermalVal(ivaData.ivaTotal)}</span>
        </div>
        `
        : '';

    const docNumStr = String(sale.id || '1').replace(/\D/g, '').padStart(8, '0');
    const custNombre = (sale.cliente && sale.cliente.nombre ? sale.cliente.nombre : 'CLIENTE MOSTRADOR').toUpperCase();
    const custRif = (sale.cliente && sale.cliente.rif ? sale.cliente.rif : 'V-00000000').toUpperCase();
    const custDir = (sale.cliente && sale.cliente.direccion ? sale.cliente.direccion : 'CABIMAS, EDO. ZULIA').toUpperCase();
    const custPhone = (sale.cliente && sale.cliente.telefono ? sale.cliente.telefono : '').toUpperCase();
    const totalProductosVendidos = (sale.items || []).reduce((acc, it) => acc + (parseInt(it.quantity) || 1), 0);

    const empRif = (emp.rif || 'J-50440199-4').toUpperCase();
    const empTel = emp.telefono || '+58 424-6192394';
    const empDir = emp.direccion || 'Av. Carabobo, Cabimas, Zulia';

    const logoSrc = (typeof NOVA_FACTURA_BASE64 !== 'undefined' && NOVA_FACTURA_BASE64)
        ? NOVA_FACTURA_BASE64
        : 'assets/nova-factura.png';

    let itemsHtml = '';
    if (Array.isArray(sale.items)) {
        sale.items.forEach(it => {
            const hp = _resolveHistoricalItemPrices(it, sale, settings, isUSD, tasa);

            let leftCalc = '';
            let rightTotal = '';
            if (isUSD) {
                leftCalc = hp.qty > 1
                    ? `${_escThermal(it.id)} &nbsp; ${hp.qty}x$${hp.unitPriceUSD.toFixed(2)}`
                    : `${_escThermal(it.id)} &nbsp; ${hp.qty} und.`;
                rightTotal = `$${hp.lineTotalUSD.toFixed(2)}`;
            } else {
                leftCalc = `${_escThermal(it.id)} &nbsp; ${hp.qty} und.`;
                rightTotal = `Bs.${hp.lineTotalBs.toFixed(2)}`;
            }

            itemsHtml += `
                <div class="item-block">
                    <div class="item-name">${_escThermal((it.name || it.id || '').toUpperCase())}</div>
                    ${it.serial ? `<div class="row-wrap" style="font-size:7pt; margin-bottom:0.4mm;">S/N: ${_escThermal(String(it.serial).toUpperCase())}</div>` : ''}
                    <div class="item-calc">
                        <span class="nowrap">${leftCalc}</span>
                        <span class="nowrap">${rightTotal}</span>
                    </div>
                </div>
            `;
        });
    }

    const totalFormatted = isUSD
        ? `$${(Number(sale.totalUSD) || 0).toFixed(2)}`
        : `Bs.${(Number(sale.totalBs) || 0).toFixed(2)}`;

    return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<title>${_escThermal(docHeaderTitle)} ${docNumStr}</title>
<style>
    @page {
        size: 58mm auto;
        margin: 0mm;
    }
    * {
        box-sizing: border-box;
        -webkit-print-color-adjust: exact !important;
        print-color-adjust: exact !important;
    }
    html, body {
        margin: 0;
        padding: 0;
        width: 47mm;
        max-width: 47mm;
        background: #ffffff;
        color: #000000;
        font-family: Arial, Helvetica, "Segoe UI", sans-serif;
        font-size: 8.5pt;
        line-height: 1.24;
        font-weight: 600;
    }
    .ticket-58 {
        width: 47mm;
        padding: 1mm 1.2mm 10mm 1.2mm;
    }
    .logo {
        display: block;
        width: 34mm;
        max-width: 100%;
        height: auto;
        margin: 0 auto 1.2mm auto;
        filter: grayscale(100%) contrast(400%);
    }
    .company-meta {
        font-size: 7.4pt;
        font-weight: 700;
        line-height: 1.22;
        text-align: center;
        color: #000000;
        margin-bottom: 1.5mm;
    }
    .doc-title {
        font-size: 10.5pt;
        font-weight: 800;
        text-align: center;
        letter-spacing: 0.4px;
        margin: 1.5mm 0;
        padding: 1mm 0;
        border-top: 1.5px solid #000000;
        border-bottom: 1.5px solid #000000;
    }
    .divider {
        border: none;
        border-top: 1.2px dashed #000000;
        margin: 1.8mm 0;
    }
    .divider-solid {
        border: none;
        border-top: 1.5px solid #000000;
        margin: 1.8mm 0;
    }
    .row {
        display: flex;
        justify-content: space-between;
        align-items: baseline;
        gap: 1.5mm;
        font-size: 8pt;
        font-weight: 700;
        margin-bottom: 0.6mm;
    }
    .row-wrap {
        font-size: 7.8pt;
        font-weight: 700;
        margin-bottom: 0.6mm;
        word-wrap: break-word;
        overflow-wrap: break-word;
    }
    .nowrap {
        white-space: nowrap;
    }
    .section-head {
        display: flex;
        justify-content: space-between;
        font-size: 7.8pt;
        font-weight: 800;
        margin-bottom: 1.2mm;
        padding-bottom: 0.6mm;
        border-bottom: 1px solid #000000;
    }
    .item-block {
        margin-bottom: 1.6mm;
        padding-bottom: 1mm;
        border-bottom: 1px dotted #000000;
    }
    .item-block:last-child {
        border-bottom: none;
        margin-bottom: 0;
        padding-bottom: 0;
    }
    .item-name {
        font-size: 7.8pt;
        font-weight: 700;
        line-height: 1.18;
        word-wrap: break-word;
        overflow-wrap: break-word;
        margin-bottom: 0.5mm;
    }
    .item-calc {
        display: flex;
        justify-content: space-between;
        align-items: baseline;
        gap: 1mm;
        font-size: 7.8pt;
        font-weight: 700;
    }
    .total-row {
        display: flex;
        justify-content: space-between;
        align-items: baseline;
        font-size: 11pt;
        font-weight: 800;
        margin: 1.5mm 0 1mm 0;
    }
    .footer-note {
        font-size: 7.2pt;
        font-weight: 700;
        text-align: center;
        line-height: 1.28;
        margin-top: 2mm;
    }
</style>
</head>
<body>
    <div class="ticket-58">
        <img class="logo" src="${logoSrc}" alt="NOVA REFRIMOTORS">
        <div class="company-meta">
            RIF: ${_escThermal(empRif)}<br>
            ${_escThermal(empDir)}<br>
            TELF: ${_escThermal(empTel)}
        </div>

        <div class="doc-title">${_escThermal(docHeaderTitle)}</div>

        <div class="row">
            <span>NRO:</span>
            <span class="nowrap">${docNumStr}</span>
        </div>
        <div class="row">
            <span>FECHA: ${_escThermal(sale.fechaStr || '')}</span>
            <span class="nowrap">${_escThermal(sale.horaStr || '')}</span>
        </div>
        ${!isUSD ? `<div class="row"><span>TASA BCV:</span><span class="nowrap">Bs. ${tasa.toFixed(2)}</span></div>` : ''}
        ${sale.modoMayor ? `<div class="row"><span>MODALIDAD:</span><span class="nowrap">VENTA AL MAYOR (5%)</span></div>` : ''}

        <hr class="divider">

        <div class="row-wrap"><b>CLIENTE:</b> ${_escThermal(custNombre)}</div>
        <div class="row-wrap"><b>RIF/CI:</b> ${_escThermal(custRif)}</div>
        ${custPhone ? `<div class="row-wrap"><b>TELF:</b> ${_escThermal(custPhone)}</div>` : ''}

        <hr class="divider">

        <div class="section-head">
            <span>DESCRIPCION / CANT</span>
            <span>TOTAL</span>
        </div>

        ${itemsHtml}

        <hr class="divider-solid">

        ${ivaBlockHtml}

        <div class="total-row">
            <span>TOTAL:</span>
            <span class="nowrap">${totalFormatted}</span>
        </div>

        <div class="row">
            <span>${isPresupuesto ? 'PRODUCTOS COTIZADOS:' : 'PRODUCTOS VENDIDOS:'}</span>
            <span>${totalProductosVendidos}</span>
        </div>

        <hr class="divider">

        <div class="footer-note">
            CONSERVE SU RECIBO PARA RECLAMOS<br>
            PIEZAS ELECTRICAS SIN GARANTIA<br>
            *** GRACIAS POR SU COMPRA ***
        </div>
    </div>
</body>
</html>`;
}

function printThermalReceipt(sale) {
    if (!sale) return;
    const html = buildThermal58mmHTML(sale);

    let iframe = document.getElementById('thermalPrintIframe');
    if (iframe) iframe.remove();

    iframe = document.createElement('iframe');
    iframe.id = 'thermalPrintIframe';
    iframe.style.position = 'fixed';
    iframe.style.top = '-9999px';
    iframe.style.left = '-9999px';
    iframe.style.width = '58mm';
    iframe.style.height = '1px';
    iframe.style.border = 'none';
    document.body.appendChild(iframe);

    const doc = iframe.contentWindow.document;
    doc.open();
    doc.write(html);
    doc.close();

    const triggerPrint = () => {
        try {
            iframe.contentWindow.focus();
            iframe.contentWindow.print();
        } catch (e) {
            console.warn("Error al invocar impresión térmica:", e);
        }
    };

    const logoEl = doc.querySelector('img.logo');
    if (logoEl && !logoEl.complete) {
        let printed = false;
        const safePrint = () => {
            if (!printed) {
                printed = true;
                setTimeout(triggerPrint, 120);
            }
        };
        logoEl.onload = safePrint;
        logoEl.onerror = safePrint;
        setTimeout(safePrint, 600);
    } else {
        setTimeout(triggerPrint, 150);
    }
}

function _getFallbackDocumentDataUrl() {
    let docUrl = window._lastGeneratedDocUrl;
    if (!docUrl) {
        const fbCanvas = document.getElementById('invoiceDocCanvasFallback');
        if (fbCanvas) {
            try { docUrl = fbCanvas.toDataURL('image/png'); } catch (e) { console.warn('[_getFallbackDocumentDataUrl]', e); }
        }
    }
    return docUrl || '';
}

function printCurrentDocument() {
    // Priorizar impresión vectorial nativa 58mm (alta nitidez en impresora térmica Jaltech POS-58)
    if (window._lastGeneratedSale) {
        printThermalReceipt(window._lastGeneratedSale);
        return;
    }

    // Fallback a imagen solo si no existe el objeto de venta
    const docUrl = _getFallbackDocumentDataUrl();
    if (!docUrl) {
        window.print();
        return;
    }
    const w = window.open('', '_blank');
    if (!w) {
        window.print();
        return;
    }
    w.document.write(`<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <title>Imprimir Comprobante</title>
    <style>
        @page { margin: 0; size: 58mm auto; }
        body { margin: 0; padding: 0; width: 47mm; background: #ffffff; }
        img { width: 47mm; height: auto; filter: grayscale(100%) contrast(300%); }
    </style>
</head>
<body>
    <img src="${docUrl}" onload="setTimeout(()=>{ window.print(); window.close(); }, 250);">
</body>
</html>`);
    w.document.close();
}

function printTestReceipt58mm() {
    const settings = (typeof NovaDB !== 'undefined' && NovaDB.getSettings) ? NovaDB.getSettings() : { tasaBCV: 915.75 };
    const now = new Date();
    const testSale = {
        id: 'PRUEBA-0001',
        fechaStr: now.toLocaleDateString('es-VE'),
        horaStr: now.toLocaleTimeString('es-VE', { hour: '2-digit', minute: '2-digit', hour12: true }),
        tipoDocumento: 'factura',
        tasaBCV: settings.tasaBCV || 915.75,
        cliente: {
            nombre: 'CLIENTE DE PRUEBA POS-58',
            rif: 'V-12345678',
            direccion: 'CABIMAS, EDO. ZULIA',
            telefono: '0424-0000000'
        },
        items: [
            { id: 'GAS002', name: 'Recarga de Gas Refrigerante R134a (Por Kilo)', quantity: 1, costoCompra: 13.26, porcentajeUtilidad: 30, iva: 16 },
            { id: 'CAP001', name: 'Capacitor 45uF 440V Maxwell', quantity: 2, costoCompra: 4.31, porcentajeUtilidad: 30, iva: 16 }
        ],
        totalUSD: 33.00,
        totalBs: +(33.00 * (settings.tasaBCV || 915.75)).toFixed(2),
        metodosPago: [{ metodo: 'Punto de Venta' }],
        vendedor: 'MASTER'
    };
    printThermalReceipt(testSale);
}

function downloadCurrentDocument() {
    const docUrl = _getFallbackDocumentDataUrl();
    if (!docUrl) return;
    const a = document.createElement('a');
    a.href = docUrl;
    a.download = window._lastGeneratedDocName || 'Nota_de_Despacho.png';
    a.click();
}

// ==========================================================================
// GENERADOR DE ETIQUETAS Y HABLADORES PARA ESTANTES (CODE 39 SVG PURO)
// ==========================================================================
const _CODE39_TABLE = {
    '0': 'nnnwwnwnn', '1': 'wnnwnnnnw', '2': 'nnwwnnnnw', '3': 'wnwwnnnnn',
    '4': 'nnnwwnnnw', '5': 'wnnwwnnnn', '6': 'nnwwwnnnn', '7': 'nnnwnnwnw',
    '8': 'wnnwnnwnn', '9': 'nnwwnnwnn', 'A': 'wnnnnwnnw', 'B': 'nnwnnwnnw',
    'C': 'wnwnnwnnn', 'D': 'nnnnwwnnw', 'E': 'wnnnwwnnn', 'F': 'nnwnwwnnn',
    'G': 'nnnnnwwnw', 'H': 'wnnnnwwnn', 'I': 'nnwnnwwnn', 'J': 'nnnnwwwnn',
    'K': 'wnnnnnnww', 'L': 'nnwnnnnww', 'M': 'wnwnnnnwn', 'N': 'nnnnwnnww',
    'O': 'wnnnwnnwn', 'P': 'nnwnwnnwn', 'Q': 'nnnnnnwww', 'R': 'wnnnnnwwn',
    'S': 'nnwnnnwwn', 'T': 'nnnnwnwwn', 'U': 'wwnnnnnnw', 'V': 'nwwnnnnnw',
    'W': 'wwwnnnnnn', 'X': 'nwnnwnnnw', 'Y': 'wwnnwnnnn', 'Z': 'nwwnwnnnn',
    '-': 'nwnnnnwnw', '.': 'wwnnnnwnn', ' ': 'nwwnnnwnn', '*': 'nwnnwnwnn'
};

function buildCode39Svg(rawText, height = 34) {
    const clean = '*' + String(rawText || '').toUpperCase().replace(/[^0-9A-Z\-. ]/g, '') + '*';
    let x = 2;
    const narrow = 1.4;
    const wide = 3.2;
    const rects = [];
    for (let i = 0; i < clean.length; i++) {
        const pattern = _CODE39_TABLE[clean[i]] || _CODE39_TABLE[' '];
        for (let j = 0; j < 9; j++) {
            const w = (pattern[j] === 'w') ? wide : narrow;
            if (j % 2 === 0) {
                rects.push(`<rect x="${x.toFixed(1)}" y="0" width="${w.toFixed(1)}" height="${height}" fill="#0f172a"/>`);
            }
            x += w;
        }
        x += narrow;
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${Math.ceil(x + 2)} ${height}" style="max-width:100%; height:${height}px; display:block; margin:4px auto;">${rects.join('')}</svg>`;
}

let _selectedLabelSkus = new Set();

function _ensureShelfLabelsModal() {
    if (document.getElementById('shelfLabelsModal')) return;
    const html = `
        <div class="erp-modal-overlay" id="shelfLabelsModal">
            <div class="erp-modal-card" style="max-width: 720px; width: 95%;">
                <div class="erp-modal-header">
                    <span class="erp-modal-title">Imprimir Etiquetas y Habladores para Estantes</span>
                    <button class="erp-modal-close" onclick="closeModal('shelfLabelsModal')">✕</button>
                </div>
                <div class="erp-modal-body" style="display:flex; flex-direction:column; gap:12px;">
                    <div style="display:flex; gap:10px; flex-wrap:wrap; align-items:center;">
                        <input type="text" id="shelfLabelSearchInput" class="form-input" style="flex:1; min-width:200px;"
                            placeholder="Buscar SKU o nombre de repuesto..." oninput="filterShelfLabelProducts(this.value)">
                        <label style="display:inline-flex; align-items:center; gap:6px; font-size:12px; font-weight:700;">
                            <input type="checkbox" id="shelfLabelShowPrice" checked> Incluir Precio Divisas ($)
                        </label>
                        <label style="display:inline-flex; align-items:center; gap:6px; font-size:12px; font-weight:700;">
                            Copias c/u:
                            <input type="number" id="shelfLabelCopiesInput" class="form-input" value="1" min="1" max="20" style="width:65px; padding:5px 8px;">
                        </label>
                    </div>
                    <div id="shelfLabelProdList" style="max-height:280px; overflow-y:auto; border:1px solid var(--border-color); border-radius:8px;"></div>
                    <div style="font-size:12px; color:#475569; font-weight:700;">
                        Seleccionados: <span id="shelfLabelSelectedCount">0</span> repuesto(s)
                    </div>
                </div>
                <div class="erp-modal-footer" style="display:flex; justify-content:flex-end; gap:10px; padding:12px 20px; border-top:1px solid #e2e8f0;">
                    <button type="button" class="header-action-btn btn-secondary-action" onclick="closeModal('shelfLabelsModal')">Cerrar</button>
                    <button type="button" class="header-action-btn btn-primary-action" onclick="printShelfLabels()">Imprimir Etiquetas</button>
                </div>
            </div>
        </div>
    `;
    document.body.insertAdjacentHTML('beforeend', html);
}

function openShelfLabelsModal() {
    _ensureShelfLabelsModal();
    _selectedLabelSkus = new Set();
    const inp = document.getElementById('shelfLabelSearchInput');
    if (inp) inp.value = '';
    filterShelfLabelProducts('');
    if (typeof openModal === 'function') openModal('shelfLabelsModal');
}

function filterShelfLabelProducts(q) {
    const listEl = document.getElementById('shelfLabelProdList');
    const countEl = document.getElementById('shelfLabelSelectedCount');
    if (!listEl) return;
    const inv = (typeof NovaDB !== 'undefined' && NovaDB.getInventory) ? NovaDB.getInventory() : {};
    const query = String(q || '').trim().toLowerCase();
    const items = Object.values(inv)
        .filter(it => it && !it.inhabilitado && it.activo !== false)
        .filter(it => !query || (it.id && it.id.toLowerCase().includes(query)) || (it.barcode && String(it.barcode).toLowerCase().includes(query)) || (it.name && it.name.toLowerCase().includes(query)))
        .slice(0, 60);

    listEl.innerHTML = items.map(it => {
        const checked = _selectedLabelSkus.has(it.id) ? 'checked' : '';
        const bCode = String(it.barcode || it.id).toUpperCase();
        return `
            <label style="display:flex; align-items:center; justify-content:space-between; gap:10px; padding:8px 12px; border-bottom:1px solid #f1f5f9; cursor:pointer; font-size:12.5px;">
                <span style="display:flex; align-items:center; gap:8px;">
                    <input type="checkbox" ${checked} onchange="toggleShelfLabelProduct('${_escThermal(it.id)}', this.checked)">
                    <b>${_escThermal(it.id)}</b> — ${_escThermal(it.name)}
                </span>
                <span style="color:#64748b; font-size:11px;">Cód: ${_escThermal(bCode)} · Stock: ${it.stock ?? 0}</span>
            </label>
        `;
    }).join('') || '<div style="padding:16px; text-align:center; color:#94a3b8;">Sin coincidencias.</div>';
    if (countEl) countEl.textContent = String(_selectedLabelSkus.size);
}

function toggleShelfLabelProduct(sku, isChecked) {
    if (isChecked) _selectedLabelSkus.add(sku);
    else _selectedLabelSkus.delete(sku);
    const countEl = document.getElementById('shelfLabelSelectedCount');
    if (countEl) countEl.textContent = String(_selectedLabelSkus.size);
}

function printShelfLabels() {
    if (_selectedLabelSkus.size === 0) {
        if (typeof showNovaAlert === 'function') showNovaAlert({ title: 'Sin Selección', message: 'Marca al menos un repuesto para imprimir su etiqueta.', type: 'warning' });
        return;
    }
    const inv = (typeof NovaDB !== 'undefined' && NovaDB.getInventory) ? NovaDB.getInventory() : {};
    const settings = (typeof NovaDB !== 'undefined' && NovaDB.getSettings) ? NovaDB.getSettings() : {};
    const showPrice = !!document.getElementById('shelfLabelShowPrice')?.checked;
    const copies = Math.max(1, Math.min(20, parseInt(document.getElementById('shelfLabelCopiesInput')?.value, 10) || 1));

    const cards = [];
    _selectedLabelSkus.forEach(sku => {
        const item = inv[sku];
        if (!item) return;
        const p = (typeof calcularPreciosSegunAjustes === 'function')
            ? calcularPreciosSegunAjustes(item.costoCompra || 0, settings, item.porcentajeUtilidad, item.iva)
            : { novaClientesUSD: 0, publicoUSD: 0 };
        const priceDivisas = Number(p.novaClientesUSD || p.publicoUSD || 0);
        const barcodeVal = String(item.barcode || item.id).toUpperCase();
        const cardHtml = `
            <div class="lbl-card">
                <div class="lbl-top">
                    <span class="lbl-sku">${_escThermal(item.id)}</span>
                    ${showPrice ? `<span class="lbl-price">$${priceDivisas.toFixed(2)}</span>` : ''}
                </div>
                <div class="lbl-name">${_escThermal(item.name)}</div>
                ${buildCode39Svg(barcodeVal, 30)}
                <div style="font-family:monospace; font-size:9.5px; font-weight:700; color:#475569; letter-spacing:1px;">${_escThermal(barcodeVal)}</div>
            </div>
        `;
        for (let c = 0; c < copies; c++) cards.push(cardHtml);
    });

    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Etiquetas NOVA</title><style>
        body { font-family: Arial, sans-serif; margin: 8px; }
        .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 8px; }
        .lbl-card { border: 1px dashed #64748b; border-radius: 6px; padding: 8px; text-align: center; page-break-inside: avoid; }
        .lbl-top { display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px; }
        .lbl-sku { font-weight: 900; font-size: 13px; color: #00458a; }
        .lbl-price { font-weight: 900; font-size: 13px; color: #0f172a; }
        .lbl-name { font-size: 10.5px; font-weight: 700; color: #334155; height: 26px; overflow: hidden; margin-bottom: 2px; }
    </style></head><body><div class="grid">${cards.join('')}</div></body></html>`;

    const win = window.open('', '_blank', 'width=820,height=600');
    if (win) {
        win.document.open();
        win.document.write(html);
        win.document.close();
        setTimeout(() => { try { win.focus(); win.print(); } catch (_) {} }, 250);
    }
}


