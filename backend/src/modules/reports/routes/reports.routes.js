const express = require('express');

function createReportsRouter(options) {
    const router = express.Router();
    const controller = options.controller;

    router.use(options.validateTenant);
    router.get('/summary', options.requireRoles(['chefe', 'secretaria', 'dentista']), controller.summary);
    router.get('/procedures', options.requireRoles(['chefe', 'secretaria', 'dentista']), controller.procedures);
    router.get('/dentists', options.requireRoles(['chefe', 'secretaria', 'dentista']), controller.dentists);
    router.get('/top-patients', options.requireRoles(['chefe']), controller.topPatients);

    router.get('/vendas/profissionais', options.requireRoles(['chefe', 'secretaria', 'dentista']), controller.vendasProfissionais);
    router.get('/vendas/planos', options.requireRoles(['chefe', 'secretaria', 'dentista']), controller.vendasPlanos);
    router.get('/vendas/tratamentos', options.requireRoles(['chefe', 'secretaria', 'dentista']), controller.vendasTratamentos);
    router.get('/vendas/tratamentos/:nome/detalhe', options.requireRoles(['chefe', 'secretaria', 'dentista']), controller.vendasTratamentosDetalhe);
    router.get('/vendas/especialidades', options.requireRoles(['chefe', 'secretaria', 'dentista']), controller.vendasEspecialidades);
    router.get('/financeiro/resumo', options.requireRoles(['chefe', 'secretaria']), controller.financeiroResumo);
    router.get('/pacientes/resumo', options.requireRoles(['chefe', 'secretaria', 'dentista']), controller.pacientesResumo);

    return router;
}

module.exports = {
    createReportsRouter
};

