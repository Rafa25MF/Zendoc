const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const { createFinanceService } = require('../services/finance.service');
const { createFinanceController } = require('../controllers/finance.controller');
const { createFinanceRouter } = require('../routes/finance.routes');
const { createTempDir, createUuidFactory, createTenantFixture, requestJson } = require('./test-utils');

function setupApp() {
    const tenant = createTenantFixture();
    const tempDir = createTempDir();
    const users = {
        'owner-1': {
            id: 'owner-1',
            passwordHash: 'hash-owner'
        }
    };
    const service = createFinanceService({
        storageRoot: tempDir,
        saveDB: () => {},
        getTenantData: () => tenant,
        getUsersStore: () => users,
        getAllTenants: () => ({ [tenant.tenantId]: tenant }),
        appendSecurityLog: () => {},
        uuidv4: createUuidFactory(),
        normalizeChatPhone: (phone) => String(phone || '').replace(/\D/g, ''),
        findPatientByAnyId: (tenantData, idOrPhone) => (tenantData.patients || []).find((patient) => String(patient.id || patient.phone) === String(idOrPhone) || String(patient.phone || '').replace(/\D/g, '') === String(idOrPhone || '').replace(/\D/g, '')) || null,
        patientMatchesDentist: () => true,
        appointmentMatchesDentist: () => true,
        getWhatsAppClient: () => null,
        enqueueWASend: async () => {},
        jwtSecret: 'finance-test-secret'
    });
    const controller = createFinanceController({ service });
    const router = createFinanceRouter({
        controller,
        validateTenant(req, res, next) {
            req.tenantId = tenant.tenantId;
            req.tenantData = tenant;
            req.actor = {
                tenantId: tenant.tenantId,
                clinicId: tenant.clinicId,
                role: req.headers['x-user-role'] || 'chefe',
                userId: 'owner-1',
                userName: 'Teste'
            };
            next();
        },
        requireRoles(allowedRoles) {
            return (req, res, next) => {
                if (!allowedRoles.includes(String(req.actor.role || '').trim())) {
                    return res.status(403).json({ error: 'Perfil sem permissao para este recurso financeiro' });
                }
                next();
            };
        }
    });

    const app = express();
    app.use(express.json({ limit: '10mb' }));
    app.use('/api/finance', router);
    const server = app.listen(0);
    return { server, tenant };
}

test('POST /api/finance/tratamento cria conta e parcelas', async (t) => {
    const { server } = setupApp();
    t.after(() => server.close());

    const response = await requestJson(server, 'POST', '/api/finance/tratamento', {
        paciente_id: 'patient-1',
        tratamento_id: 'treatment-1',
        descricao: 'Financeiro de implante',
        valor_total: 500,
        entrada: 100,
        num_parcelas: 4,
        data_primeira_parcela: '2026-03-25',
        forma_pagamento: 'pix'
    });

    assert.equal(response.statusCode, 200);
    assert.equal(response.body.success, true);
    assert.equal(response.body.contaReceber.valor_restante, 400);
    assert.equal(response.body.parcelas.length, 5);
});

test('POST /api/finance/parcela/:id/pagamento registra pagamento critico', async (t) => {
    const { server, tenant } = setupApp();
    t.after(() => server.close());

    const created = await requestJson(server, 'POST', '/api/finance/tratamento', {
        paciente_id: 'patient-1',
        tratamento_id: 'treatment-1',
        descricao: 'Financeiro ortodontia',
        valor_total: 300,
        entrada: 0,
        num_parcelas: 3,
        data_primeira_parcela: '2026-03-25',
        forma_pagamento: 'pix'
    });
    const parcelaId = created.body.parcelas[0].id;

    const response = await requestJson(server, 'POST', `/api/finance/parcela/${parcelaId}/pagamento`, {
        valor: 100,
        forma_pagamento: 'pix'
    });

    assert.equal(response.statusCode, 200);
    assert.equal(response.body.success, true);
    assert.equal(response.body.parcela.status, 'pago');
    assert.equal(response.body.contaReceber.valor_pago >= 100, true);
    assert.equal(String(response.body.payment.user_id || ''), 'owner-1');
    assert.equal(String(response.body.contaReceber.clinica_id || ''), tenant.clinicId);
});
