const { createProfessionalsService } = require('./services/professionals.service');
const { createProfessionalsController } = require('./controllers/professionals.controller');
const { createProfessionalsRouter } = require('./routes/professionals.routes');

function initProfessionalsModule(options) {
    const service = createProfessionalsService(options);
    const controller = createProfessionalsController({ service });
    const router = createProfessionalsRouter({
        controller,
        validateTenant: options.validateTenant,
        requireRoles: options.requireRoles
    });

    if (options.app) options.app.use('/api/professionals', router);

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
    initProfessionalsModule
};

