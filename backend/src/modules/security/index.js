const path = require('path');

const { createSecurityService } = require('./services/security.service');
const { createSecurityController } = require('./controllers/security.controller');
const { createSecurityMiddlewares } = require('./middlewares/security.middlewares');
const { createSecurityRouter } = require('./routes/security.routes');

function initSecurityModule(options) {
    const storageRoot = options.storageRoot || path.join(process.cwd(), 'storage', 'security');
    const service = createSecurityService({
        ...options,
        storageRoot
    });
    const middlewares = createSecurityMiddlewares({ service });
    const controller = createSecurityController({ service });
    const router = createSecurityRouter({
        controller,
        validateTenant: options.validateTenant,
        middlewares
    });

    if (options.app) {
        options.app.use('/api', router);
    }

    return {
        router,
        service,
        controller,
        middlewares,
        bootstrapTenant(tenantData) {
            service.ensureTenantSecurity(tenantData);
        }
    };
}

module.exports = {
    initSecurityModule
};
