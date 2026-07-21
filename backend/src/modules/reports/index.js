const { createReportsService } = require('./services/reports.service');
const { createReportsController } = require('./controllers/reports.controller');
const { createReportsRouter } = require('./routes/reports.routes');

function initReportsModule(options) {
    const service = createReportsService(options);
    const controller = createReportsController({ service });
    const router = createReportsRouter({
        controller,
        validateTenant: options.validateTenant,
        requireRoles: options.requireRoles
    });

    if (options.app) {
        options.app.use('/api/reports', router);
        options.app.use('/api/relatorios', router);
    }

    return {
        service,
        controller,
        router,
        bootstrapTenant() {}
    };
}

module.exports = {
    initReportsModule
};

