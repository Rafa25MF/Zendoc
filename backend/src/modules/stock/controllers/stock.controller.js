function createStockController({ service }) {
    const handle = (res, promise) => {
        Promise.resolve(promise)
            .then((data) => res.json(data))
            .catch((error) => {
                const status = error.status || 500;
                res.status(status).json({ error: error.message || 'Erro interno' });
            });
    };

    return {
        listProducts(req, res) {
            handle(res, service.listProducts(req, req.query));
        },
        createProduct(req, res) {
            handle(res, service.createProduct(req, req.body || {}));
        },
        updateProduct(req, res) {
            handle(res, service.updateProduct(req, req.params.id, req.body || {}));
        },
        getStockLevels(req, res) {
            handle(res, service.getProductStockLevels(req, req.params.id));
        },
        listLocations(req, res) {
            handle(res, service.listLocations(req));
        },
        createLocation(req, res) {
            handle(res, service.createLocation(req, req.body || {}));
        },
        updateLocation(req, res) {
            handle(res, service.updateLocation(req, req.params.id, req.body || {}));
        },
        listLots(req, res) {
            handle(res, service.listLots(req, req.query));
        },
        listMovements(req, res) {
            handle(res, service.listMovements(req, req.query));
        },
        registerMovement(req, res) {
            handle(res, service.registerMovement(req, req.body || {}));
        },
        transfer(req, res) {
            handle(res, service.transferStock(req, req.body || {}));
        },
        createSupplier(req, res) {
            handle(res, service.createSupplier(req, req.body || {}));
        },
        listSuppliers(req, res) {
            handle(res, service.listSuppliers(req));
        },
        createPurchaseOrder(req, res) {
            handle(res, service.createPurchaseOrder(req, req.body || {}));
        },
        listPurchaseOrders(req, res) {
            handle(res, service.listPurchaseOrders(req, req.query));
        },
        getPurchaseOrder(req, res) {
            handle(res, service.getPurchaseOrder(req, req.params.id));
        },
        receivePurchaseOrder(req, res) {
            handle(res, service.receivePurchaseOrder(req, req.params.poId, req.body || {}));
        },
        startAudit(req, res) {
            handle(res, service.startAudit(req, req.body || {}));
        },
        closeAudit(req, res) {
            handle(res, service.closeAudit(req, req.params.id, req.body || {}));
        },
        importCsv(req, res) {
            const csv = req.body.csv || '';
            handle(res, service.importCsv(req, csv));
        },
        reportValue(req, res) {
            handle(res, service.reportValue(req));
        },
        reportBelowThreshold(req, res) {
            handle(res, service.reportBelowThreshold(req));
        },
        reportExpiry(req, res) {
            handle(res, service.reportExpiry(req, req.query));
        },
        reportTurnover(req, res) {
            handle(res, service.reportTurnover(req, req.query));
        },
        reportReorder(req, res) {
            handle(res, service.reportReorderSuggestions(req));
        }
    };
}

module.exports = {
    createStockController
};
