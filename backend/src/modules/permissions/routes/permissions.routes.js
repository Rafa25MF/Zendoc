const express = require('express');

function createPermissionsRouter(options) {
    const router = express.Router();
    const controller = options.controller;

    router.use('/permissions', options.validateTenant);
    router.post('/permissions/files/ai-access', options.requireRoles(['chefe']), controller.bulkAllowAiFiles);

    return router;
}

module.exports = {
    createPermissionsRouter
};
