const express = require('express');

function createOrcamentosRouter(options) {
    const router = express.Router();
    const controller = options.controller;
    const validateTenant = options.validateTenant;
    const requireRoles = options.requireRoles;

    router.use('/orcamentos', validateTenant);

    router.get('/orcamentos/:pacienteId', requireRoles(['chefe', 'dentista', 'secretaria']), controller.list);
    router.post('/orcamentos', requireRoles(['chefe', 'dentista', 'secretaria']), controller.create);
    router.put('/orcamentos/:id', requireRoles(['chefe', 'dentista', 'secretaria']), controller.update);
    router.delete('/orcamentos/:id', requireRoles(['chefe', 'secretaria']), controller.remove);
    router.post('/orcamentos/:id/aprovar', requireRoles(['chefe', 'dentista', 'secretaria']), controller.aprovar);
    router.post('/orcamentos/:id/reprovar', requireRoles(['chefe', 'dentista', 'secretaria']), controller.reprovar);

    return router;
}

module.exports = {
    createOrcamentosRouter
};
