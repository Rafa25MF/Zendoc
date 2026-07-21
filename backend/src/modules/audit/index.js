const { createAuditService } = require('./services/audit.service');
const { createAuditController } = require('./controllers/audit.controller');
const { createAuditRouter } = require('./routes/audit.routes');

function initAuditModule(options) {
    const service = createAuditService(options);
    const controller = createAuditController({ service });
    const router = createAuditRouter({
        controller,
        validateTenant: options.validateTenant,
        validateAdmin: options.validateAdmin,
        validateClinicAndRole: options.validateClinicAndRole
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

module.exports = { initAuditModule };
