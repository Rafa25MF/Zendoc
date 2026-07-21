const express = require('express');

function createMaterialsRouter(options) {
    const router = express.Router();
    const controller = options.controller;

    router.use(options.validateTenant);

    router.get('/', options.requireRoles(['chefe', 'secretaria']), controller.list);
    router.post('/', options.requireRoles(['chefe']), controller.create);
    router.put('/:id/adjust', options.requireRoles(['chefe', 'secretaria']), controller.adjust);
    router.post('/:id/movement', options.requireRoles(['chefe', 'secretaria']), controller.movement);
    router.get('/report', options.requireRoles(['chefe', 'secretaria']), controller.report);

    return router;
}

module.exports = {
    createMaterialsRouter
};

