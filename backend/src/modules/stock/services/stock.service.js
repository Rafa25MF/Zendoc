
const { createProductModel } = require('../models/Product.model');
const { createLocationModel } = require('../models/Location.model');
const { createStockLotModel } = require('../models/StockLot.model');
const { createStockMovementModel } = require('../models/StockMovement.model');
const { createSupplierModel } = require('../models/Supplier.model');
const { createPurchaseOrderModel } = require('../models/PurchaseOrder.model');
const { createStockAuditModel } = require('../models/StockAudit.model');

function createStockService(options) {
    const uuidv4 = options.uuidv4;
    const auditService = options.auditService;

    const DEFAULT_VALUATION = String(process.env.STOCK_DEFAULT_VALUATION || 'avg').toLowerCase();
    const DEFAULT_LOCATION_NAME = String(process.env.STOCK_DEFAULT_LOCATION || 'Estoque Principal');
    const ALERT_DAYS = Math.max(1, Number(process.env.STOCK_ALERT_DAYS || 30) || 30);
    const LOT_TRACKING_DEFAULT = String(process.env.STOCK_LOT_TRACKING || 'true').toLowerCase() !== 'false';

    function getClinicId(req) {
        return String(req.clinic_id || req.tenantData.clinicId || '').trim();
    }

    function ensureCollections(tenantData) {
        if (!tenantData) return;
        if (!Array.isArray(tenantData.stockProducts)) tenantData.stockProducts = [];
        if (!Array.isArray(tenantData.stockLocations)) tenantData.stockLocations = [];
        if (!Array.isArray(tenantData.stockLots)) tenantData.stockLots = [];
        if (!Array.isArray(tenantData.stockMovements)) tenantData.stockMovements = [];
        if (!Array.isArray(tenantData.stockSuppliers)) tenantData.stockSuppliers = [];
        if (!Array.isArray(tenantData.stockPurchaseOrders)) tenantData.stockPurchaseOrders = [];
        if (!Array.isArray(tenantData.stockAudits)) tenantData.stockAudits = [];
    }

    function getTenantStore(req) {
        ensureCollections(req.tenantData);
        return req.tenantData;
    }

    async function ensureDefaultLocation(req) {
        const clinicId = getClinicId(req);
        const tenantData = getTenantStore(req);
        let loc = tenantData.stockLocations.find((row) => row.is_default && !row.deleted_at) || null;
        if (!loc) {
            loc = createLocationModel({
                id: uuidv4(),
                clinic_id: clinicId,
                name: DEFAULT_LOCATION_NAME,
                type: 'clinic',
                is_default: true,
                created_at: new Date().toISOString()
            });
            tenantData.stockLocations.unshift(loc);
            if (typeof options.saveDB === 'function') options.saveDB();
        }
        return loc;
    }

    function buildCursorFilter(items, cursor) {
        if (!cursor) return items;
        const [cursorDate, cursorId] = String(cursor).split('|');
        const cursorTime = cursorDate ? new Date(cursorDate).getTime() : 0;
        return items.filter((row) => {
            const rowTime = new Date(row.created_at || row.updated_at || 0).getTime();
            if (rowTime < cursorTime) return true;
            if (rowTime === cursorTime && cursorId) {
                return String(row.id || '') < cursorId;
            }
            return false;
        });
    }

    function sortByRecent(a, b) {
        return new Date(b.created_at || b.updated_at || 0) - new Date(a.created_at || a.updated_at || 0);
    }

    function parseNumber(value, fallback = 0) {
        const num = Number(value);
        if (!Number.isFinite(num)) return fallback;
        return num;
    }

    function normalizeProductPayload(payload) {
        return {
            sku: String(payload.sku || '').trim(),
            name: String(payload.name || '').trim(),
            description: String(payload.description || '').trim(),
            category: String(payload.category || 'geral').trim(),
            brand: String(payload.brand || '').trim(),
            unit: String(payload.unit || 'un').trim(),
            cost: parseNumber(payload.cost || 0),
            price: parseNumber(payload.price || 0),
            reorder_point: parseNumber(payload.reorder_point || 0),
            safety_stock: parseNumber(payload.safety_stock || 0),
            barcode: String(payload.barcode || '').trim(),
            qr_code: String(payload.qr_code || '').trim(),
            allow_negative_stock: payload.allow_negative_stock === true,
            valuation_method: String(payload.valuation_method || DEFAULT_VALUATION).toLowerCase(),
            lot_tracking: payload.lot_tracking !== false && LOT_TRACKING_DEFAULT,
            expiry_tracking: payload.expiry_tracking !== false
        };
    }

    async function listProducts(req, query) {
        const limit = Math.max(1, Math.min(200, Number(query.limit || 50) || 50));
        const search = String(query.search || '').trim().toLowerCase();
        const category = String(query.category || '').trim().toLowerCase();
        const belowThreshold = String(query.below_threshold || '').toLowerCase() === 'true';
        const includeTotals = ['true', '1', 'yes'].includes(String(query.include_totals || '').toLowerCase());
        const cursor = String(query.cursor || '').trim();

        const tenantData = getTenantStore(req);
        let rows = tenantData.stockProducts.filter((row) => !row.deleted_at);
        if (search) {
            rows = rows.filter((row) => String(row.name || '').toLowerCase().includes(search) || String(row.sku || '').toLowerCase().includes(search));
        }
        if (category) rows = rows.filter((row) => String(row.category || '').toLowerCase() === category);

        rows = rows.sort(sortByRecent);
        rows = buildCursorFilter(rows, cursor);

        const needsTotals = includeTotals || belowThreshold;
        const totalsByProduct = needsTotals
            ? (tenantData.stockLots || []).reduce((acc, lot) => {
                const key = String(lot.product_id || '');
                acc[key] = (acc[key] || 0) + Number(lot.quantity || 0);
                return acc;
            }, {})
            : null;

        if (belowThreshold) {
            rows = rows.filter((row) => {
                const totalQty = totalsByProduct ? (totalsByProduct[String(row.id)] || 0) : getProductTotalQty(req, row.id);
                return totalQty <= Number(row.reorder_point || 0);
            });
        }

        const sliced = rows.slice(0, limit);
        const next = rows.length > limit ? sliced[sliced.length - 1] : null;
        return {
            data: includeTotals ?
                 sliced.map((row) => ({ ...row, total_qty: totalsByProduct ? (totalsByProduct[String(row.id)] || 0) : 0 }))
                : sliced,
            next_cursor: next ? `${next.created_at}|${next.id}` : null
        };
    }

    async function createProduct(req, payload) {
        const clinicId = getClinicId(req);
        const normalized = normalizeProductPayload(payload);
        if (!normalized.sku || !normalized.name) {
            const err = new Error('SKU e nome sï¿½o obrigatï¿½rios');
            err.status = 400;
            throw err;
        }

        const tenantData = getTenantStore(req);
        if (tenantData.stockProducts.some((row) => row.sku === normalized.sku && !row.deleted_at)) {
            const err = new Error('SKU jï¿½ cadastrado');
            err.status = 409;
            throw err;
        }
        const row = createProductModel({
            id: uuidv4(),
            clinic_id: clinicId,
            ...normalized,
            created_at: new Date().toISOString()
        });
        tenantData.stockProducts.unshift(row);
        if (payload.initial_stock) {
            await createLotForInitialStock(req, row, payload);
        }
        auditService.create?.('stock.product.create', { req, clinic_id: clinicId, target: { type: 'product', id: row.id }, after: row });
        if (typeof options.saveDB === 'function') options.saveDB();
        return row;
    }

    async function updateProduct(req, id, payload) {
        const clinicId = getClinicId(req);
        const tenantData = getTenantStore(req);
        const row = tenantData.stockProducts.find((item) => String(item.id) === String(id) && !item.deleted_at);
        if (!row) {
            const err = new Error('Produto não encontrado');
            err.status = 404;
            throw err;
        }
        const before = { ...row };
        const normalized = normalizeProductPayload({ ...row, ...payload, sku: row.sku });
        Object.assign(row, normalized, { updated_at: new Date().toISOString() });
        auditService.create?.('stock.product.update', { req, clinic_id: clinicId, target: { type: 'product', id }, before, after: row });
        if (typeof options.saveDB === 'function') options.saveDB();
        return row;
    }

    async function listLocations(req) {
        const tenantData = getTenantStore(req);
        return tenantData.stockLocations.filter((row) => !row.deleted_at).sort(sortByRecent);
    }

    async function createLocation(req, payload) {
        const clinicId = getClinicId(req);
        const name = String(payload.name || '').trim();
        if (!name) {
            const err = new Error('Nome do local obrigatï¿½rio');
            err.status = 400;
            throw err;
        }
        const tenantData = getTenantStore(req);
        const row = createLocationModel({
            id: uuidv4(),
            clinic_id: clinicId,
            name,
            address: payload.address || '',
            type: payload.type || 'clinic',
            is_default: payload.is_default === true,
            created_at: new Date().toISOString()
        });
        tenantData.stockLocations.unshift(row);
        auditService.create?.('stock.location.create', { req, clinic_id: clinicId, target: { type: 'location', id: row.id }, after: row });
        if (typeof options.saveDB === 'function') options.saveDB();
        return row;
    }

    async function updateLocation(req, id, payload) {
        const clinicId = getClinicId(req);
        const tenantData = getTenantStore(req);
        const row = tenantData.stockLocations.find((item) => String(item.id) === String(id) && !item.deleted_at);
        if (!row) {
            const err = new Error('Local nï¿½o encontrado');
            err.status = 404;
            throw err;
        }
        const before = { ...row };
        row.name = String(payload.name || row.name).trim();
        row.address = String(payload.address || row.address || '').trim();
        row.type = String(payload.type || row.type || 'clinic').trim();
        row.is_default = payload.is_default === true ? true : row.is_default;
        row.updated_at = new Date().toISOString();
        auditService.create?.('stock.location.update', { req, clinic_id: clinicId, target: { type: 'location', id }, before, after: row });
        if (typeof options.saveDB === 'function') options.saveDB();
        return row;
    }

    function isLotExpired(lot) {
        if (!lot.expiry_date) return false;
        return new Date(lot.expiry_date).getTime() < Date.now();
    }

    async function listLots(req, query) {
        const productId = String(query.product || query.product_id || '').trim();
        const locationId = String(query.location || query.location_id || '').trim();
        const tenantData = getTenantStore(req);
        return tenantData.stockLots.filter((row) => {
            if (productId && String(row.product_id) !== productId) return false;
            if (locationId && String(row.location_id) !== locationId) return false;
            return true;
        }).sort((a, b) => new Date(a.expiry_date || a.created_at || 0) - new Date(b.expiry_date || b.created_at || 0));
    }

    async function listMovements(req, query) {
        const productId = String(query.product || query.product_id || '').trim();
        const tenantData = getTenantStore(req);
        return tenantData.stockMovements.filter((row) => (!productId || String(row.product_id) === productId)).sort(sortByRecent).slice(0, 200);
    }

    async function getProductById(req, id) {
        const tenantData = getTenantStore(req);
        return tenantData.stockProducts.find((row) => String(row.id) === String(id) && !row.deleted_at) || null;
    }

    function getProductTotalQty(req, productId) {
        const tenantData = req.tenantData;
        if (!tenantData) return 0;
        return (tenantData.stockLots || []).filter((lot) => String(lot.product_id) === String(productId)).reduce((sum, lot) => sum + Number(lot.quantity || 0), 0);
    }

    async function getProductStockLevels(req, productId) {
        const tenantData = getTenantStore(req);
        const totals = {};
        (tenantData.stockLots || []).filter((lot) => String(lot.product_id) === String(productId)).forEach((lot) => {
            const key = lot.location_id;
            totals[key] = (totals[key] || 0) + Number(lot.quantity || 0);
        });
        return totals;
    }

    function selectLotsForOut(lots, qty, strategy) {
        const available = lots.filter((lot) => Number(lot.quantity || 0) > 0 && lot.status !== 'blocked' && !isLotExpired(lot));
        const sorted = available.sort((a, b) => {
            if (strategy === 'fefo') {
                const aDate = new Date(a.expiry_date || '2100-01-01').getTime();
                const bDate = new Date(b.expiry_date || '2100-01-01').getTime();
                if (aDate !== bDate) return aDate - bDate;
            }
            return new Date(a.created_at || 0) - new Date(b.created_at || 0);
        });
        const selection = [];
        let remaining = qty;
        sorted.forEach((lot) => {
            if (remaining <= 0) return;
            const take = Math.min(Number(lot.quantity || 0), remaining);
            if (take > 0) {
                selection.push({ lot, qty: take });
                remaining -= take;
            }
        });
        return { selection, remaining };
    }

    async function createLotForInitialStock(req, product, payload) {
        const clinicId = getClinicId(req);
        const locationId = payload.location_id || payload.locationId;
        const qty = parseNumber(payload.initial_stock || 0);
        if (!qty) return null;
        const location = locationId ? { id: locationId } : await ensureDefaultLocation(req);
        const lotPayload = {
            id: uuidv4(),
            clinic_id: clinicId,
            product_id: product.id,
            location_id: location.id,
            lot_number: payload.lot_number || null,
            quantity: qty,
            expiry_date: payload.expiry_date || null,
            manufactured_at: payload.manufactured_at || null,
            status: 'available',
            created_at: new Date().toISOString()
        };
        const tenantData = getTenantStore(req);
        const lot = createStockLotModel(lotPayload);
        tenantData.stockLots.unshift(lot);
        if (typeof options.saveDB === 'function') options.saveDB();
        return lot;
    }

    async function registerMovement(req, payload) {
        const clinicId = getClinicId(req);
        const productId = String(payload.product_id || payload.productId || '').trim();
        const type = String(payload.type || '').trim().toLowerCase();
        const locationId = String(payload.location_id || payload.locationId || payload.location_to || payload.location || '').trim();
        const qty = Math.abs(parseNumber(payload.qty || payload.quantity || 0));
        if (!productId || !qty) {
            const err = new Error('Produto e quantidade sï¿½o obrigatï¿½rios');
            err.status = 400;
            throw err;
        }
        if (!['in', 'out', 'adjust', 'return', 'loss', 'receive'].includes(type)) {
            const err = new Error('Tipo de movimentaï¿½ï¿½o invï¿½lido');
            err.status = 400;
            throw err;
        }

        const product = await getProductById(req, productId);
        if (!product) {
            const err = new Error('Produto nï¿½o encontrado');
            err.status = 404;
            throw err;
        }
        const location = locationId ? { id: locationId } : await ensureDefaultLocation(req);

        const tenantData = getTenantStore(req);
        const lots = tenantData.stockLots.filter((lot) => String(lot.product_id) === String(productId) && String(lot.location_id) === String(location.id));

        if (type === 'in' || type === 'receive' || type === 'return') {
            const lot = createStockLotModel({
                id: uuidv4(),
                clinic_id: clinicId,
                product_id: productId,
                location_id: location.id,
                lot_number: payload.lot_number || null,
                serial_number: payload.serial_number || null,
                quantity: qty,
                expiry_date: payload.expiry_date || null,
                manufactured_at: payload.manufactured_at || null,
                status: 'available',
                created_at: new Date().toISOString()
            });
            tenantData.stockLots.unshift(lot);
            const movement = createStockMovementModel({
                id: uuidv4(),
                clinic_id: clinicId,
                product_id: productId,
                location_to: location.id,
                lot_id: lot.id,
                qty,
                type,
                reference: payload.reference || null,
                reason_code: payload.reason || payload.reason_code || null,
                user_id: req.actor.userId || null,
                before_qty: 0,
                after_qty: lot.quantity
            });
            tenantData.stockMovements.unshift(movement);
            auditService.create?.('stock.movement.create', { req, clinic_id: clinicId, target: { type: 'movement', id: movement.id }, after: movement });
            if (typeof options.saveDB === 'function') options.saveDB();
            return { movement, lot };
        }

        const strategy = String(product.valuation_method || DEFAULT_VALUATION).toLowerCase();
        const { selection, remaining } = selectLotsForOut(lots, qty, strategy === 'fefo' ? 'fefo' : 'fifo');
        if (remaining > 0 && !product.allow_negative_stock) {
            const err = new Error('Estoque insuficiente para saï¿½da');
            err.status = 409;
            throw err;
        }
        const movements = [];
        selection.forEach((pick) => {
            const beforeQty = Number(pick.lot.quantity || 0);
            pick.lot.quantity = Math.max(0, beforeQty - pick.qty);
            pick.lot.updated_at = new Date().toISOString();
            const movement = createStockMovementModel({
                id: uuidv4(),
                clinic_id: clinicId,
                product_id: productId,
                location_from: location.id,
                lot_id: pick.lot.id,
                qty: pick.qty,
                type,
                reference: payload.reference || null,
                reason_code: payload.reason || payload.reason_code || null,
                user_id: req.actor.userId || null,
                before_qty: beforeQty,
                after_qty: pick.lot.quantity
            });
            tenantData.stockMovements.unshift(movement);
            movements.push(movement);
        });
        if (remaining > 0 && product.allow_negative_stock) {
            const movement = createStockMovementModel({
                id: uuidv4(),
                clinic_id: clinicId,
                product_id: productId,
                location_from: location.id,
                qty: remaining,
                type,
                reference: payload.reference || null,
                reason_code: 'negative_stock',
                user_id: req.actor.userId || null,
                before_qty: 0,
                after_qty: -remaining
            });
            tenantData.stockMovements.unshift(movement);
            movements.push(movement);
        }
        auditService.create?.('stock.movement.create', { req, clinic_id: clinicId, target: { type: 'movement', id: movements[0].id }, after: movements[0] });
        if (typeof options.saveDB === 'function') options.saveDB();
        return { movements };
    }

    async function transferStock(req, payload) {
        const clinicId = getClinicId(req);
        const productId = String(payload.product_id || payload.productId || '').trim();
        const fromId = String(payload.location_from || payload.from || '').trim();
        const toId = String(payload.location_to || payload.to || '').trim();
        const qty = Math.abs(parseNumber(payload.qty || payload.quantity || 0));
        if (!productId || !fromId || !toId || !qty) {
            const err = new Error('Produto, origem, destino e quantidade sï¿½o obrigatï¿½rios');
            err.status = 400;
            throw err;
        }
        const product = await getProductById(req, productId);
        if (!product) {
            const err = new Error('Produto nï¿½o encontrado');
            err.status = 404;
            throw err;
        }

        const tenantData = getTenantStore(req);
        const lots = tenantData.stockLots.filter((lot) => String(lot.product_id) === String(productId) && String(lot.location_id) === fromId);
        const strategy = String(product.valuation_method || DEFAULT_VALUATION).toLowerCase();
        const { selection, remaining } = selectLotsForOut(lots, qty, strategy === 'fefo' ? 'fefo' : 'fifo');
        if (remaining > 0 && !product.allow_negative_stock) {
            const err = new Error('Estoque insuficiente para transferï¿½ncia');
            err.status = 409;
            throw err;
        }
        const movements = [];
        selection.forEach((pick) => {
            const beforeQty = Number(pick.lot.quantity || 0);
            pick.lot.quantity = Math.max(0, beforeQty - pick.qty);
            pick.lot.updated_at = new Date().toISOString();
            const destLot = createStockLotModel({
                id: uuidv4(),
                clinic_id: clinicId,
                product_id: productId,
                location_id: toId,
                lot_number: pick.lot.lot_number,
                serial_number: pick.lot.serial_number,
                quantity: pick.qty,
                expiry_date: pick.lot.expiry_date,
                manufactured_at: pick.lot.manufactured_at,
                status: pick.lot.status || 'available',
                created_at: new Date().toISOString()
            });
            tenantData.stockLots.unshift(destLot);
            const movement = createStockMovementModel({
                id: uuidv4(),
                clinic_id: clinicId,
                product_id: productId,
                location_from: fromId,
                location_to: toId,
                lot_id: destLot.id,
                qty: pick.qty,
                type: 'transfer',
                reference: payload.reference || null,
                reason_code: payload.reason || payload.reason_code || null,
                user_id: req.actor.userId || null,
                before_qty: beforeQty,
                after_qty: pick.lot.quantity
            });
            tenantData.stockMovements.unshift(movement);
            movements.push(movement);
        });
        auditService.create?.('stock.transfer.create', { req, clinic_id: clinicId, target: { type: 'movement', id: movements[0].id }, after: movements[0] });
        if (typeof options.saveDB === 'function') options.saveDB();
        return { movements };
    }

    async function createSupplier(req, payload) {
        const clinicId = getClinicId(req);
        const name = String(payload.name || '').trim();
        if (!name) {
            const err = new Error('Nome do fornecedor obrigatï¿½rio');
            err.status = 400;
            throw err;
        }
        const tenantData = getTenantStore(req);
        const row = createSupplierModel({
            id: uuidv4(),
            clinic_id: clinicId,
            name,
            contact: payload.contact || '',
            email: payload.email || '',
            phone: payload.phone || '',
            lead_time_days: parseNumber(payload.lead_time_days || 0),
            default_currency: payload.default_currency || 'BRL',
            notes: payload.notes || '',
            created_at: new Date().toISOString()
        });
        tenantData.stockSuppliers.unshift(row);
        auditService.create?.('stock.supplier.create', { req, clinic_id: clinicId, target: { type: 'supplier', id: row.id }, after: row });
        if (typeof options.saveDB === 'function') options.saveDB();
        return row;
    }

    async function listSuppliers(req) {
        const tenantData = getTenantStore(req);
        return tenantData.stockSuppliers.filter((row) => !row.deleted_at).sort(sortByRecent);
    }

    async function createPurchaseOrder(req, payload) {
        const clinicId = getClinicId(req);
        const items = Array.isArray(payload.items) ? payload.items : [];
        if (!items.length) {
            const err = new Error('Itens do pedido sï¿½o obrigatï¿½rios');
            err.status = 400;
            throw err;
        }
        const normalizedItems = items.map((item) => ({
            product_id: String(item.product_id || item.productId || '').trim(),
            qty: parseNumber(item.qty || item.quantity || 0),
            price: parseNumber(item.price || 0)
        })).filter((item) => item.product_id && item.qty > 0);
        if (!normalizedItems.length) {
            const err = new Error('Itens invï¿½lidos');
            err.status = 400;
            throw err;
        }
        const tenantData = getTenantStore(req);
        const row = createPurchaseOrderModel({
            id: uuidv4(),
            clinic_id: clinicId,
            supplier_id: payload.supplier_id || null,
            items: normalizedItems,
            status: payload.status || 'issued',
            expected_arrival: payload.expected_arrival || null,
            notes: payload.notes || '',
            created_at: new Date().toISOString()
        });
        tenantData.stockPurchaseOrders.unshift(row);
        auditService.create?.('stock.po.create', { req, clinic_id: clinicId, target: { type: 'purchase_order', id: row.id }, after: row });
        if (typeof options.saveDB === 'function') options.saveDB();
        return row;
    }

    async function listPurchaseOrders(req, query) {
        const status = String(query.status || '').trim().toLowerCase();
        const tenantData = getTenantStore(req);
        return tenantData.stockPurchaseOrders.filter((row) => (!status || String(row.status || '').toLowerCase() === status)).sort(sortByRecent);
    }

    async function getPurchaseOrder(req, id) {
        const tenantData = getTenantStore(req);
        return tenantData.stockPurchaseOrders.find((row) => String(row.id) === String(id)) || null;
    }

    async function receivePurchaseOrder(req, poId, payload) {
        const clinicId = getClinicId(req);
        const locationId = payload.location_id || payload.locationId;
        const location = locationId ? { id: locationId } : await ensureDefaultLocation(req);
        const receivedItems = Array.isArray(payload.items) ? payload.items : null;
        const po = await getPurchaseOrder(req, poId);
        if (!po) {
            const err = new Error('Pedido nï¿½o encontrado');
            err.status = 404;
            throw err;
        }
        const baseItems = po.items || [];
        const itemsToReceive = receivedItems || baseItems;

        const movements = [];
        for (const item of itemsToReceive) {
            const qty = parseNumber(item.qty || item.quantity || 0);
            if (!qty) continue;
            const productId = String(item.product_id || item.productId || '').trim();
            if (!productId) continue;
            const movement = await registerMovement(req, {
                product_id: productId,
                location_id: location.id,
                qty,
                type: 'receive',
                lot_number: item.lot_number || payload.lot_number || null,
                expiry_date: item.expiry_date || payload.expiry_date || null,
                manufactured_at: item.manufactured_at || payload.manufactured_at || null,
                reference: `PO:${poId}`
            });
            movements.push(movement);
        }
        po.status = receivedItems && receivedItems.length < baseItems.length ? 'partial' : 'received';
        po.received_at = new Date().toISOString();
        auditService.create?.('stock.po.receive', { req, clinic_id: clinicId, target: { type: 'purchase_order', id: poId }, after: po });
        if (typeof options.saveDB === 'function') options.saveDB();
        return { po, movements };
    }

    async function startAudit(req, payload) {
        const clinicId = getClinicId(req);
        const type = payload.type === 'full' ? 'full' : 'cycle';
        const products = await listProducts(req, {});
        const items = (products.data || []).map((product) => {
            const systemQty = getProductTotalQty(req, product.id);
            return {
                product_id: product.id,
                counted_qty: null,
                system_qty: systemQty,
                difference: 0,
                reason: ''
            };
        });
        const tenantData = getTenantStore(req);
        const audit = createStockAuditModel({
            id: uuidv4(),
            clinic_id: clinicId,
            type,
            status: 'open',
            items,
            user_id: req.actor.userId || null,
            created_at: new Date().toISOString()
        });
        tenantData.stockAudits.unshift(audit);
        if (typeof options.saveDB === 'function') options.saveDB();
        return audit;
    }

    async function closeAudit(req, auditId, payload) {
        const clinicId = getClinicId(req);
        const items = Array.isArray(payload.items) ? payload.items : [];
        const tenantData = getTenantStore(req);
        const audit = tenantData.stockAudits.find((row) => String(row.id) === String(auditId));
        if (!audit) {
            const err = new Error('Auditoria nï¿½o encontrada');
            err.status = 404;
            throw err;
        }
        audit.items = audit.items.map((item) => {
            const match = items.find((row) => String(row.product_id) === String(item.product_id));
            if (!match) return item;
            const counted = parseNumber(match.counted_qty || 0);
            return {
                ...item,
                counted_qty: counted,
                difference: counted - Number(item.system_qty || 0),
                reason: String(match.reason || '').trim()
            };
        });
        audit.status = 'closed';
        audit.closed_at = new Date().toISOString();
        auditService.create?.('stock.audit.close', { req, clinic_id: clinicId, target: { type: 'audit', id: auditId }, after: audit });
        if (typeof options.saveDB === 'function') options.saveDB();
        return audit;
    }

    function parseCsv(content) {
        const rows = [];
        const lines = String(content || '').split(/\r\n/).filter(Boolean);
        let headers = [];
        lines.forEach((line, index) => {
            const values = [];
            let current = '';
            let inQuotes = false;
            for (let i = 0; i < line.length; i++) {
                const ch = line[i];
                if (ch === '"' && line[i + 1] === '"') {
                    current += '"';
                    i += 1;
                    continue;
                }
                if (ch === '"') {
                    inQuotes = !inQuotes;
                    continue;
                }
                if (ch === ',' && !inQuotes) {
                    values.push(current.trim());
                    current = '';
                    continue;
                }
                current += ch;
            }
            values.push(current.trim());
            if (index === 0) {
                headers = values.map((h) => h.toLowerCase());
                return;
            }
            const row = {};
            headers.forEach((h, idx) => {
                row[h] = values[idx];
            });
            rows.push(row);
        });
        return rows;
    }

    async function importCsv(req, csvContent) {
        const clinicId = getClinicId(req);
        const rows = parseCsv(csvContent);
        const created = [];
        const updated = [];
        const conflicts = [];
        for (const row of rows) {
            const sku = String(row.sku || '').trim();
            const name = String(row.name || '').trim();
            if (!sku || !name) {
                conflicts.push({ sku, reason: 'SKU ou nome ausente' });
                continue;
            }
            const payload = {
                sku,
                name,
                category: row.category || 'geral',
                unit: row.unit || 'un',
                cost: parseNumber(row.cost || row.custo || 0),
                price: parseNumber(row.price || row.preco || 0),
                reorder_point: parseNumber(row.reorder_point || row.minimo || 0),
                safety_stock: parseNumber(row.safety_stock || 0),
                barcode: row.barcode || '',
                initial_stock: parseNumber(row.initial_stock || row.estoque_inicial || 0),
                location_id: row.location_id || null
            };
            try {
                const existing = getTenantStore(req).stockProducts.find((item) => item.sku === sku && !item.deleted_at);
                if (existing) {
                    const updatedRow = await updateProduct(req, existing.id, payload);
                    updated.push(updatedRow);
                } else {
                    const createdRow = await createProduct(req, payload);
                    created.push(createdRow);
                }
            } catch (error) {
                conflicts.push({ sku, reason: error.message });
            }
        }
        return { created, updated, conflicts };
    }

    async function reportValue(req) {
        const tenantData = getTenantStore(req);
        const totals = tenantData.stockProducts.filter((p) => !p.deleted_at).map((product) => {
            const qty = tenantData.stockLots.filter((lot) => String(lot.product_id) === String(product.id)).reduce((sum, lot) => sum + Number(lot.quantity || 0), 0);
            return {
                product_id: product.id,
                name: product.name,
                qty,
                value: qty * Number(product.cost || 0)
            };
        });
        const totalValue = totals.reduce((sum, row) => sum + row.value, 0);
        return { totalValue, items: totals };
    }

    async function reportBelowThreshold(req) {
        const result = await listProducts(req, { below_threshold: true, limit: 200 });
        return result.data || [];
    }

    async function reportExpiry(req, query) {
        const days = Math.max(1, Number(query.days || ALERT_DAYS) || ALERT_DAYS);
        const cutoff = new Date(Date.now() + days * 86400000);
        const tenantData = getTenantStore(req);
        return tenantData.stockLots.filter((lot) => lot.expiry_date && new Date(lot.expiry_date) <= cutoff);
    }

    async function reportTurnover(req, query) {
        const period = String(query.period || '30d').trim();
        const days = Number(period.replace(/[^\d]/g, '')) || 30;
        const start = Date.now() - days * 86400000;
        const tenantData = getTenantStore(req);
        const movements = tenantData.stockMovements.filter((mv) => new Date(mv.created_at || 0).getTime() >= start && ['out', 'loss'].includes(mv.type));
        return { total_out: movements.reduce((sum, mv) => sum + Number(mv.qty || 0), 0), movements };
    }

    async function reportReorderSuggestions(req) {
        const products = await listProducts(req, {});
        const suggestions = (products.data || []).map((product) => {
            const qty = getProductTotalQty(req, product.id);
            const reorderPoint = Number(product.reorder_point || 0);
            const safety = Number(product.safety_stock || 0);
            const missing = Math.max(0, reorderPoint + safety - qty);
            return {
                product_id: product.id,
                name: product.name,
                current_qty: qty,
                reorder_point: reorderPoint,
                safety_stock: safety,
                recommended_qty: missing
            };
        }).filter((row) => row.recommended_qty > 0);
        return suggestions;
    }

    async function runExpiryAlerts(req) {
        const lots = await reportExpiry(req, { days: ALERT_DAYS });
        return { total: lots.length, lots };
    }

    async function runLowStockAlerts(req) {
        const items = await reportBelowThreshold(req);
        return { total: items.length, items };
    }

    return {
        ensureCollections,
        listProducts,
        createProduct,
        updateProduct,
        listLocations,
        createLocation,
        updateLocation,
        listLots,
        listMovements,
        getProductStockLevels,
        registerMovement,
        transferStock,
        createSupplier,
        listSuppliers,
        createPurchaseOrder,
        listPurchaseOrders,
        getPurchaseOrder,
        receivePurchaseOrder,
        startAudit,
        closeAudit,
        importCsv,
        reportValue,
        reportBelowThreshold,
        reportExpiry,
        reportTurnover,
        reportReorderSuggestions,
        runExpiryAlerts,
        runLowStockAlerts
    };
}

module.exports = {
    createStockService
};



