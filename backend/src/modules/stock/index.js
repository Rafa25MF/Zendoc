const { createStockService } = require('./services/stock.service');
const { createStockController } = require('./controllers/stock.controller');
const { createStockRouter } = require('./routes/stock.routes');

function initStockModule(options) {
    const service = createStockService(options);
    const controller = createStockController({ service });
    const router = createStockRouter({
        controller,
        validateTenant: options.validateTenant,
        requireRoles: options.requireRoles
    });

    if (options.app) options.app.use('/api/stock', router);

    return {
        service,
        controller,
        router,
        bootstrapTenant(tenantData) {
            service.ensureCollections(tenantData);
        }
    };
}

module.exports = {
    initStockModule
};
