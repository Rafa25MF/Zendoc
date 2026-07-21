const express = require('express');

function createProfessionalsRouter(options) {
    const router = express.Router();
    const controller = options.controller;

    router.use(options.validateTenant);
    router.get('/', options.requireRoles(['chefe', 'secretaria', 'dentista']), controller.list);
    router.get('/:id', options.requireRoles(['chefe', 'secretaria', 'dentista']), controller.getById);
    router.post('/', options.requireRoles(['chefe']), controller.create);
    router.put('/:id', options.requireRoles(['chefe']), controller.update);
    router.delete('/:id', options.requireRoles(['chefe']), controller.remove);

    return router;
}

module.exports = {
    createProfessionalsRouter
};

