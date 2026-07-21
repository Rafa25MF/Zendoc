const { createOdontogramaService } = require('./services/odontograma.service');
const { createOdontogramaController } = require('./controllers/odontograma.controller');
const { createOdontogramaRouter } = require('./routes/odontograma.routes');

function initOdontogramaModule(options) {
    const service = createOdontogramaService(options);
    const controller = createOdontogramaController({ service });
    const router = createOdontogramaRouter({
        controller,
        validateTenant: options.validateTenant,
        requireRoles: options.requireRoles
    });

    if (options.app) options.app.use('/api/odontograma', router);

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
    initOdontogramaModule
};

