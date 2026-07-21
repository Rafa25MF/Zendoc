const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const { initMaterialsModule } = require('..');
const { createTenantFixture, createUuidFactory, requestJson } = require('../../finance/tests/test-utils');

function setupApp() {
    const tenant = createTenantFixture();
    const app = express();
    app.use(express.json({ limit: '5mb' }));

    initMaterialsModule({
        app,
        uuidv4: createUuidFactory(),
        saveDB: () => {},
        validateTenant(req, res, next) {
            req.tenantId = tenant.tenantId;
            req.tenantData = tenant;
            req.actor = { role: req.headers['x-user-role'] || 'chefe', userId: 'owner-1', clinicId: tenant.clinicId };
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

test('materials create and adjust', async (t) => {
    const { server } = setupApp();
    t.after(() => server.close());

    const created = await requestJson(server, 'POST', '/api/materials', {
        name: 'Resina A2',
        sku: 'RES-A2',
        quantity: 10,
        min_quantity: 3
    });
    assert.equal(created.statusCode, 200);
    assert.equal(created.body.success, true);

    const id = created.body.material.id;
    const adjusted = await requestJson(server, 'PUT', `/api/materials/${id}/adjust`, {
        delta: -4,
        reason: 'uso clinico'
    });
    assert.equal(adjusted.statusCode, 200);
    assert.equal(adjusted.body.material.quantity, 6);

    const report = await requestJson(server, 'GET', '/api/materials/report?period=30d');
    assert.equal(report.statusCode, 200);
    assert.equal(Array.isArray(report.body.by_material), true);
});

