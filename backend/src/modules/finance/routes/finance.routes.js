const express = require('express');

function createFinanceRouter(options) {
    const router = express.Router();
    const controller = options.controller;
    const validateTenant = options.validateTenant;
    const requireRoles = options.requireRoles;

    router.get('/files/download', controller.downloadFile);
    router.use(validateTenant, controller.ensureFinanceAccess);

    router.post('/tratamento', requireRoles(['chefe', 'secretaria']), controller.createTratamento);
    router.get('/paciente/:pacienteId', requireRoles(['chefe', 'secretaria', 'dentista']), controller.getPacienteFinanceiro);
    router.post('/parcela/:parcelaId/pagamento', requireRoles(['chefe', 'secretaria']), controller.registerPayment);
    router.post('/parcela/:parcelaId/partial', requireRoles(['chefe', 'secretaria']), controller.registerPartialPayment);
    router.post('/parcela/:parcelaId/notify', requireRoles(['chefe', 'secretaria']), controller.notifyParcela);
    router.post('/pagamento/:pagamentoId/estornar', requireRoles(['chefe']), controller.refundPayment);
    router.get('/dashboard', requireRoles(['chefe', 'secretaria']), controller.getDashboard);
    router.post('/despesa', requireRoles(['chefe', 'secretaria']), controller.createDespesa);
    router.get('/despesas', requireRoles(['chefe', 'secretaria']), controller.listDespesas);
    router.post('/conciliar', requireRoles(['chefe', 'secretaria']), controller.reconcile);
    router.get('/export', requireRoles(['chefe']), controller.exportFinanceCsv);

    router.get('/fluxo-caixa', requireRoles(['chefe', 'secretaria', 'dentista']), controller.listFluxoCaixa);
    router.post('/lancamentos', requireRoles(['chefe', 'secretaria']), controller.createLancamento);
    router.put('/lancamentos/:id/receber', requireRoles(['chefe', 'secretaria']), controller.receberLancamento);
    router.get('/comissoes', requireRoles(['chefe', 'secretaria']), controller.calcularComissoes);
    router.get('/exportar', requireRoles(['chefe']), controller.exportLancamentos);

    return router;
}

module.exports = {
    createFinanceRouter
};
