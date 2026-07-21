const path = require('path');

const { createFinanceService } = require('./services/finance.service');
const { createFinanceController } = require('./controllers/finance.controller');
const { createFinanceRouter } = require('./routes/finance.routes');

function initFinanceModule(options) {
    const storageRoot = options.storageRoot || path.join(process.cwd(), 'storage', 'finance');
    const service = createFinanceService({
        ...options,
        storageRoot
    });
    const controller = createFinanceController({ service });
    const router = createFinanceRouter({
        controller,
        validateTenant: options.validateTenant,
        requireRoles: options.requireRoles
    });

    if (options.app) {
        options.app.use('/api/finance', router);
        options.app.use('/api/financeiro', router);
    }

    return {
        router,
        service,
        controller,
        bootstrapTenant(tenantData) {
            service.ensureFinanceCollections(tenantData);
        },
        async runScheduledJobs(now) {
            return service.runScheduledJobs(now);
        }
    };
}

module.exports = {
    initFinanceModule
};
