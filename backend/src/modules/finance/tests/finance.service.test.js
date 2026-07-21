const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { createFinanceService } = require('../services/finance.service');
const { createTempDir, createUuidFactory, createTenantFixture } = require('./test-utils');

function setupService() {
    const tempDir = createTempDir();
    const tenant = createTenantFixture();
    const users = {
        'owner-1': {
            id: 'owner-1',
            passwordHash: 'hash-owner'
        }
    };
    const uuid = createUuidFactory();
    const service = createFinanceService({
        storageRoot: tempDir,
        saveDB: () => {},
        getTenantData: () => tenant,
        getUsersStore: () => users,
        getAllTenants: () => ({ [tenant.tenantId]: tenant }),
        appendSecurityLog: () => {},
        uuidv4: uuid,
        normalizeChatPhone: (phone) => String(phone || '').replace(/\D/g, ''),
        findPatientByAnyId: (tenantData, idOrPhone) => (tenantData.patients || []).find((patient) => String(patient.id || patient.phone) === String(idOrPhone) || String(patient.phone || '').replace(/\D/g, '') === String(idOrPhone || '').replace(/\D/g, '')) || null,
        patientMatchesDentist: () => true,
        appointmentMatchesDentist: () => true,
        getWhatsAppClient: () => null,
        enqueueWASend: async () => {},
        jwtSecret: 'finance-test-secret'
    });
    service.ensureFinanceCollections(tenant);
    return { service, tenant, users, tempDir };
}

test('createContaReceberFromTratamento gera entrada + parcelas restantes', async () => {
    const { service, tenant, tempDir } = setupService();
    const result = service.createContaReceberFromTratamento({
        paciente_id: 'patient-1',
        tratamento_id: 'treatment-1',
        descricao: 'Plano de implante',
        valor_total: 400,
        entrada: 100,
        num_parcelas: 3,
        data_primeira_parcela: '2026-03-20',
        forma_pagamento: 'pix'
    }, {
        tenantId: tenant.tenantId,
        clinicId: tenant.clinicId,
        role: 'chefe',
        userId: 'owner-1',
        userName: 'Chefe'
    }, {
        tenantId: tenant.tenantId,
        tenantData: tenant
    });

    assert.equal(result.success, true);
    assert.equal(result.contaReceber.valor_total, 400);
    assert.equal(result.contaReceber.valor_pago, 100);
    assert.equal(result.contaReceber.valor_restante, 300);
    assert.equal(result.contaReceber.status, 'parcial');
    assert.equal(result.parcelas.length, 4);
    assert.equal(result.parcelas[0].numero, 0);
    assert.equal(result.parcelas[0].status, 'pago');
    assert.deepEqual(result.parcelas.slice(1).map((parcela) => parcela.valor), [100, 100, 100]);

    const receiptsDir = path.join(tempDir, tenant.tenantId, 'recibos');
    assert.ok(fs.existsSync(receiptsDir));
});

test('registerPayment cobre parcial, integral e estorno', async () => {
    const { service, tenant } = setupService();
    const created = service.createContaReceberFromTratamento({
        paciente_id: 'patient-1',
        tratamento_id: 'treatment-1',
        descricao: 'Ortodontia',
        valor_total: 300,
        entrada: 0,
        num_parcelas: 3,
        data_primeira_parcela: '2026-03-20',
        forma_pagamento: 'pix'
    }, {
        tenantId: tenant.tenantId,
        clinicId: tenant.clinicId,
        role: 'chefe',
        userId: 'owner-1',
        userName: 'Chefe'
    }, {
        tenantId: tenant.tenantId,
        tenantData: tenant
    });

    const parcelaId = created.parcelas[0].id;

    const partial = service.registerPayment(parcelaId, {
        valor: 40,
        forma_pagamento: 'pix'
    }, {
        tenantId: tenant.tenantId,
        clinicId: tenant.clinicId,
        role: 'secretaria',
        userId: 'owner-1',
        userName: 'Secretaria'
    }, {
        tenantId: tenant.tenantId,
        tenantData: tenant,
        partialOnly: true
    });

    assert.equal(partial.parcela.status, 'parcial');
    assert.equal(partial.parcela.valor_restante, 60);

    const full = service.registerPayment(parcelaId, {
        valor: 60,
        forma_pagamento: 'pix'
    }, {
        tenantId: tenant.tenantId,
        clinicId: tenant.clinicId,
        role: 'secretaria',
        userId: 'owner-1',
        userName: 'Secretaria'
    }, {
        tenantId: tenant.tenantId,
        tenantData: tenant
    });

    assert.equal(full.parcela.status, 'pago');
    assert.equal(full.contaReceber.valor_pago >= 100, true);

    const refund = service.refundPayment(partial.payment.id, {
        passwordHash: 'hash-owner',
        motivo: 'Teste de estorno'
    }, {
        tenantId: tenant.tenantId,
        clinicId: tenant.clinicId,
        role: 'chefe',
        userId: 'owner-1',
        userName: 'Chefe'
    }, {
        tenantId: tenant.tenantId,
        tenantData: tenant
    });

    assert.equal(refund.payment.estornado, true);
    assert.equal(refund.parcela.status, 'parcial');
    assert.equal(refund.parcela.valor_restante, 40);
});
