const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const { initReportsModule } = require('..');
const { createTenantFixture, requestJson } = require('../../finance/tests/test-utils');

function setupApp() {
    const tenant = createTenantFixture();
    tenant.appointments = [
        { id: 'a1', date: '09/03/2026', status: 'compareceu', phone: '11999990001', dentista_id: 'dentist-1' },
        { id: 'a2', date: '08/03/2026', status: 'cancelado', phone: '11999990002', dentista_id: 'dentist-1' }
    ];
    tenant.tratamentos = [
        { id: 't1', procedure_code: 'restauracao', updatedAt: '2026-03-09T10:00:00.000Z' },
        { id: 't2', procedure_code: 'canal', updatedAt: '2026-03-08T10:00:00.000Z' }
    ];
    tenant.finance = { pagamentos: [{ paciente_id: 'patient-1', valor: 500, data_pagamento: '2026-03-09' }] };

    const app = express();
    app.use(express.json({ limit: '5mb' }));

    initReportsModule({
        app,
        validateTenant(req, res, next) {
            req.tenantId = tenant.tenantId;
            req.tenantData = tenant;
            req.actor = { role: req.headers['x-user-role'] || 'chefe', dentistId: 'dentist-1' };
            next();
        },
        requireRoles(roles) {
            return (req, res, next) => {
                if (!roles.includes(String(req.actor.role || ''))) return res.status(403).json({ error: 'forbidden' });
                next();
            };
        }
    });

    const server = app.listen(0);
    return { server };
}

test('reports endpoints return aggregated payloads', async (t) => {
    const { server } = setupApp();
    t.after(() => server.close());

    const summary = await requestJson(server, 'GET', '/api/reports/summary?period=30d');
    assert.equal(summary.statusCode, 200);
    assert.equal(typeof summary.body.total_consultas, 'number');

    const procedures = await requestJson(server, 'GET', '/api/reports/procedures?period=30d&top=10');
    assert.equal(procedures.statusCode, 200);
    assert.equal(Array.isArray(procedures.body.items), true);

    const dentists = await requestJson(server, 'GET', '/api/reports/dentists?period=30d');
    assert.equal(dentists.statusCode, 200);
    assert.equal(Array.isArray(dentists.body.items), true);

    const topPatients = await requestJson(server, 'GET', '/api/reports/top-patients?period=365d&limit=10');
    assert.equal(topPatients.statusCode, 200);
    assert.equal(Array.isArray(topPatients.body.items), true);
});

