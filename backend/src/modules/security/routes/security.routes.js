const express = require('express');

function createSecurityRouter(options) {
    const router = express.Router();
    const controller = options.controller;
    const validateTenant = options.validateTenant;
    const middlewares = options.middlewares;

    router.post('/auth/refresh', middlewares.rejectDangerousPayload, controller.refresh);
    router.post('/auth/logout', middlewares.rejectDangerousPayload, controller.logout);

    router.use(['/auth/revoke-all', '/security'], validateTenant, middlewares.applyGlobalRateLimit, middlewares.rejectDangerousPayload);

    router.post('/auth/revoke-all', middlewares.authorize(['chefe']), controller.revokeAll);

    router.get('/security/settings', middlewares.authorize(['chefe']), controller.getSettings);
    router.put('/security/settings', middlewares.authorize(['chefe']), controller.updateSettings);
    router.get('/security/sessions', middlewares.authorize(['chefe']), controller.getSessions);
    router.post('/security/sessions/:sessionId/revoke', middlewares.authorize(['chefe']), controller.revokeSession);
    router.get('/security/alerts', middlewares.authorize(['chefe']), controller.getAlerts);
    router.get('/security/locked-users', middlewares.authorize(['chefe']), controller.getLockedUsers);
    router.post('/security/users/:userId/unlock', middlewares.authorize(['chefe']), controller.unlockUser);
    router.get('/security/audit', middlewares.authorize(['chefe']), middlewares.requireReauth, controller.getAudit);

    return router;
}

module.exports = {
    createSecurityRouter
};
