const express = require('express');

function createStockRouter(options) {
    const router = express.Router();
    const controller = options.controller;

    const viewRoles = ['chefe', 'admin', 'estoquista', 'dentista', 'secretaria'];
    const manageRoles = ['chefe', 'admin', 'estoquista'];

    router.use(options.validateTenant);

    router.get('/products', options.requireRoles(viewRoles), controller.listProducts);
    router.post('/products', options.requireRoles(manageRoles), controller.createProduct);
    router.put('/products/:id', options.requireRoles(manageRoles), controller.updateProduct);
    router.get('/products/:id/stock-levels', options.requireRoles(viewRoles), controller.getStockLevels);

    router.get('/locations', options.requireRoles(viewRoles), controller.listLocations);
    router.post('/locations', options.requireRoles(manageRoles), controller.createLocation);
    router.put('/locations/:id', options.requireRoles(manageRoles), controller.updateLocation);

    router.get('/lots', options.requireRoles(viewRoles), controller.listLots);
    router.get('/movements', options.requireRoles(viewRoles), controller.listMovements);
    router.post('/movements', options.requireRoles(manageRoles), controller.registerMovement);
    router.post('/transfer', options.requireRoles(manageRoles), controller.transfer);

    router.get('/suppliers', options.requireRoles(viewRoles), controller.listSuppliers);
    router.post('/suppliers', options.requireRoles(manageRoles), controller.createSupplier);

    router.get('/purchase-orders', options.requireRoles(viewRoles), controller.listPurchaseOrders);
    router.post('/purchase-orders', options.requireRoles(manageRoles), controller.createPurchaseOrder);
    router.get('/purchase-orders/:id', options.requireRoles(viewRoles), controller.getPurchaseOrder);
    router.post('/receive-po/:poId', options.requireRoles(manageRoles), controller.receivePurchaseOrder);

    router.post('/audit/start', options.requireRoles(manageRoles), controller.startAudit);
    router.post('/audit/:id/close', options.requireRoles(manageRoles), controller.closeAudit);

    router.post('/import-csv', options.requireRoles(manageRoles), controller.importCsv);

    router.get('/reports/value', options.requireRoles(viewRoles), controller.reportValue);
    router.get('/reports/below-threshold', options.requireRoles(viewRoles), controller.reportBelowThreshold);
    router.get('/reports/expiry', options.requireRoles(viewRoles), controller.reportExpiry);
    router.get('/reports/turnover', options.requireRoles(viewRoles), controller.reportTurnover);
    router.get('/reports/reorder-suggestions', options.requireRoles(viewRoles), controller.reportReorder);

    return router;
}

module.exports = {
    createStockRouter
};
