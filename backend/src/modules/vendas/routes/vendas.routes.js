const express = require('express');

function createVendasRouter(options) {
    const router = express.Router();
    const controller = options.controller;
    const validateTenant = options.validateTenant;
    const requireRoles = options.requireRoles;

    router.use('/vendas', validateTenant);

    router.get('/vendas/oportunidades', requireRoles(['chefe', 'secretaria', 'dentista']), controller.listOportunidades);
    router.post('/vendas/oportunidades', requireRoles(['chefe', 'secretaria', 'dentista']), controller.createOportunidade);
    router.put('/vendas/oportunidades/:id/etapa', requireRoles(['chefe', 'secretaria', 'dentista']), controller.moveOportunidade);

    router.get('/vendas/etapas', requireRoles(['chefe', 'secretaria', 'dentista']), controller.listEtapas);
    router.post('/vendas/etapas', requireRoles(['chefe']), controller.createEtapa);
    router.put('/vendas/etapas/:id', requireRoles(['chefe']), controller.updateEtapa);
    router.delete('/vendas/etapas/:id', requireRoles(['chefe']), controller.removeEtapa);

    return router;
}

module.exports = {
    createVendasRouter
};
