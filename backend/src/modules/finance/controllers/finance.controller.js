const { FinanceValidationError } = require('../validators/finance.validators');

function createFinanceController(options) {
    const service = options.service;

    function getActor(req) {
        return req.actor || {};
    }

    function getContext(req) {
        return {
            tenantId: req.tenantId,
            tenantData: req.tenantData,
            ip: req.headers['x-forwarded-for'] || req.socket.remoteAddress || req.ip || ''
        };
    }

    function handleError(res, error) {
        const status = Number(error.status || 500);
        const payload = {
            error: error.message || 'Erro interno no modulo financeiro'
        };
        if (error.details) payload.details = error.details;
        if (status >= 500) {
            console.error('[finance]', error);
        }
        return res.status(status).json(payload);
    }

    function wrap(handler) {
        return async (req, res) => {
            try {
                const result = await handler(req, res);
                if (!res.headersSent) {
                    res.json(result);
                }
            } catch (error) {
                handleError(res, error);
            }
        };
    }

    function ensureFinanceAccess(req, res, next) {
        try {
            service.ensureFinanceCollections(req.tenantData);
            service.assertClinicAccess(getActor(req), req.tenantData);
            service.assertRoleAllowed(getActor(req), ['chefe', 'secretaria', 'dentista']);
            next();
        } catch (error) {
            handleError(res, error);
        }
    }

    const controller = {
        ensureFinanceAccess,
        createTratamento: wrap(async (req) => {
            return service.createContaReceberFromTratamento(req.body, getActor(req), getContext(req));
        }),
        getPacienteFinanceiro: wrap(async (req) => {
            return service.getPatientFinanceSummary(req.params.pacienteId, getActor(req), getContext(req));
        }),
        registerPayment: wrap(async (req) => {
            return service.registerPayment(req.params.parcelaId, req.body, getActor(req), getContext(req));
        }),
        registerPartialPayment: wrap(async (req) => {
            return service.registerPayment(req.params.parcelaId, req.body, getActor(req), {
                ...getContext(req),
                partialOnly: true
            });
        }),
        refundPayment: wrap(async (req) => {
            return service.refundPayment(req.params.pagamentoId, req.body, getActor(req), getContext(req));
        }),
        notifyParcela: wrap(async (req) => {
            return service.sendWhatsAppCharge(req.params.parcelaId, req.body, getActor(req), getContext(req));
        }),
        getDashboard: wrap(async (req) => {
            return service.getDashboard(req.query.period || '30d', getActor(req), getContext(req));
        }),
        createDespesa: wrap(async (req) => {
            return service.createDespesa(req.body, getActor(req), getContext(req));
        }),
        listDespesas: wrap(async (req) => {
            return service.listDespesas(req.query.period || '30d', getActor(req), getContext(req));
        }),
        reconcile: wrap(async (req) => {
            return service.reconcileTransactions(req.body, getActor(req), getContext(req));
        }),
        exportFinanceCsv: wrap(async (req) => {
            return service.exportFinanceCsv(req.query.period || '30d', getActor(req), getContext(req));
        }),
        listFluxoCaixa: wrap(async (req) => {
            return service.listFluxoCaixa(req.query || {}, getActor(req), getContext(req));
        }),
        createLancamento: wrap(async (req) => {
            return service.createLancamento(req.body || {}, getActor(req), getContext(req));
        }),
        receberLancamento: wrap(async (req) => {
            return service.receberLancamento(req.params.id, getActor(req), getContext(req));
        }),
        calcularComissoes: wrap(async (req) => {
            return { comissoes: service.calcularComissoes(req.query || {}, getActor(req), getContext(req)) };
        }),
        exportLancamentos: wrap(async (req) => {
            return service.exportLancamentos(req.query || {}, getActor(req), getContext(req));
        }),
        downloadFile: async (req, res) => {
            try {
                const resolved = service.resolveSignedFileRequest(req.query);
                return res.sendFile(resolved.absolutePath);
            } catch (error) {
                return handleError(res, error);
            }
        }
    };

    controller.FinanceValidationError = FinanceValidationError;
    return controller;
}

module.exports = {
    createFinanceController
};
