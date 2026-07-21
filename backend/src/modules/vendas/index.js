const { createVendasService } = require('./services/vendas.service');
const { createVendasController } = require('./controllers/vendas.controller');
const { createVendasRouter } = require('./routes/vendas.routes');

function initVendasModule(options) {
    const service = createVendasService(options);
    const controller = createVendasController({
        service,
        findPatientByAnyId: options.findPatientByAnyId
    });
    const router = createVendasRouter({
        controller,
        validateTenant: options.validateTenant,
        requireRoles: options.requireRoles
    });

    if (options.app) options.app.use('/api', router);

    return {
        service,
        controller,
        router,
        bootstrapTenant(tenantData) {
            service.ensureCollections(tenantData);
            service.ensureDefaultStages(tenantData);
        }
    };
}

module.exports = {
    initVendasModule
};
