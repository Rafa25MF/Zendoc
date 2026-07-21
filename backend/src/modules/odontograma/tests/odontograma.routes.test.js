const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const { initOdontogramaModule } = require('..');
const { createTenantFixture, createUuidFactory, requestJson } = require('../../finance/tests/test-utils');

function setupApp() {
    const tenant = createTenantFixture();
    const app = express();
    app.use(express.json({ limit: '5mb' }));

    initOdontogramaModule({
        app,
        uuidv4: createUuidFactory(),
        saveDB: () => {},
        validateTenant(req, res, next) {
            req.tenantId = tenant.tenantId;
            req.tenantData = tenant;
            req.actor = { role: req.headers['x-user-role'] || 'chefe', userId: 'owner-1', clinicId: tenant.clinicId, userName: 'Owner' };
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
    return { server, tenant };
}

test('GET/POST odontograma por dente', async (t) => {
    const { server } = setupApp();
    t.after(() => server.close());

    const created = await requestJson(server, 'POST', '/api/odontograma/patient-1/tooth', {
        tooth_number: 11,
        procedure: 'restauracao',
        date: '2026-03-09',
        notes: 'teste'
    });
    assert.equal(created.statusCode, 200);
    assert.equal(created.body.success, true);

    const map = await requestJson(server, 'GET', '/api/odontograma/patient-1');
    assert.equal(map.statusCode, 200);
    assert.equal(map.body.patient_id, 'patient-1');
    assert.equal(Array.isArray(map.body.history_by_tooth['11']), true);

    const history = await requestJson(server, 'GET', '/api/odontograma/patient-1/tooth/11/history');
    assert.equal(history.statusCode, 200);
    assert.equal(history.body.entries.length, 1);
    assert.equal(history.body.entries[0].procedure, 'restauracao');
});

