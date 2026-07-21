const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID: uuidv4 } = require('crypto');
const { createStockService } = require('../services/stock.service');

function createReq() {
    return {
        clinic_id: 'clinic-1',
        tenantData: { clinicId: 'clinic-1' },
        actor: { userId: 'user-1' }
    };
}

test('create product -> purchase order -> receive -> creates lot', async () => {
    const service = createStockService({ uuidv4, saveDB: () => {} });
    const req = createReq();
    service.ensureCollections(req.tenantData);

    const product = await service.createProduct(req, { sku: 'SKU-1', name: 'Anestesia', initial_stock: 10 });
    assert.equal(product.sku, 'SKU-1');

    const po = await service.createPurchaseOrder(req, { items: [{ product_id: product.id, qty: 5 }] });
    assert.ok(po.id);

    const receive = await service.receivePurchaseOrder(req, po.id, { items: [{ product_id: product.id, qty: 5 }] });
    assert.equal(receive.po.status, 'received');

    const lots = await service.listLots(req, { product: product.id });
    const totalQty = lots.reduce((sum, lot) => sum + Number(lot.quantity || 0), 0);
    assert.equal(totalQty, 15);
});

test('transfer moves stock between locations', async () => {
    const service = createStockService({ uuidv4, saveDB: () => {} });
    const req = createReq();
    service.ensureCollections(req.tenantData);

    const locA = await service.createLocation(req, { name: 'Central' });
    const locB = await service.createLocation(req, { name: 'Clinica 2' });
    const product = await service.createProduct(req, { sku: 'SKU-2', name: 'Luvas', initial_stock: 10, location_id: locA.id });

    await service.transferStock(req, { product_id: product.id, location_from: locA.id, location_to: locB.id, qty: 4 });

    const levels = await service.getProductStockLevels(req, product.id);
    assert.equal(levels[locA.id], 6);
    assert.equal(levels[locB.id], 4);
});
