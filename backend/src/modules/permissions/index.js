const { createPermissionsService } = require('./services/permissions.service');
const { createPermissionsController } = require('./controllers/permissions.controller');
const { createPermissionsRouter } = require('./routes/permissions.routes');

function initPermissionsModule(options) {
    const service = createPermissionsService(options);
    const controller = createPermissionsController({ service });
    const router = createPermissionsRouter({
        controller,
        validateTenant: options.validateTenant,
        requireRoles: options.requireRoles
    });

    if (options.app) options.app.use('/api', router);

    return {
        service,
        controller,
        router
    };
}

module.exports = {
    initPermissionsModule
};
