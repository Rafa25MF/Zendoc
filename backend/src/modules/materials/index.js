const { createMaterialsService } = require('./services/materials.service');
const { createMaterialsController } = require('./controllers/materials.controller');
const { createMaterialsRouter } = require('./routes/materials.routes');

function initMaterialsModule(options) {
    const service = createMaterialsService(options);
    const controller = createMaterialsController({ service });
    const router = createMaterialsRouter({
        controller,
        validateTenant: options.validateTenant,
        requireRoles: options.requireRoles
    });

    if (options.app) options.app.use('/api/materials', router);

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
    initMaterialsModule
};

