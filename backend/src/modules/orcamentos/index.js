const { createOrcamentosService } = require('./services/orcamentos.service');
const { createOrcamentosController } = require('./controllers/orcamentos.controller');
const { createOrcamentosRouter } = require('./routes/orcamentos.routes');

function initOrcamentosModule(options) {
    const service = createOrcamentosService(options);
    const controller = createOrcamentosController({ service });
    const router = createOrcamentosRouter({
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
        }
    };
}

module.exports = {
    initOrcamentosModule
};
