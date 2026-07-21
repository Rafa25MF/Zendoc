const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const { initSecurityModule } = require('../index');
const { createTempDir, createUuidFactory, createDbFixture, requestJson } = require('./test-utils');

async function setupApp() {
    const db = createDbFixture();
    const app = express();
    app.use(express.json({ limit: '10mb' }));

    const security = initSecurityModule({
        app,
        storageRoot: createTempDir(),
        getDatabase: () => db,
        saveDB: () => {},
        uuidv4: createUuidFactory(),
        validateTenant(req, res, next) {
            req.tenantId = 'tenant-1';
            req.tenantData = db.tenants['tenant-1'];
            req.actor = { userId: 'owner-1', role: 'chefe', tenantId: 'tenant-1' };
            next();
        },
        ensureChiefUserForTenant(tenantId, tenant) {
            tenant.ownerUserId = 'owner-1';
            return db.users['owner-1'];
        }
    });

    db.users['owner-1'].passwordHash = await security.service.hashPassword('SenhaForte!123');
    db.tenants['tenant-1'].loginPasswordHash = db.users['owner-1'].passwordHash;

    const login = await security.service.authenticateTenantLogin({
        loginUser: 'chefe',
        password: 'SenhaForte!123',
        req: { headers: { 'user-agent': 'test-agent' }, socket: { remoteAddress: '127.0.0.1' } }
    });

    const server = app.listen(0);
    return { server, login };
}

test('GET /api/security/settings retorna configuracoes para chefe', async (t) => {
    const { server } = await setupApp();
    t.after(() => server.close());
    const response = await requestJson(server, 'GET', '/api/security/settings');
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.success, true);
    assert.equal(typeof response.body.settings.maxSessions, 'number');
});

test('POST /api/auth/refresh renova access token', async (t) => {
    const { server, login } = await setupApp();
    t.after(() => server.close());
    const response = await requestJson(server, 'POST', '/api/auth/refresh', {
        refreshToken: login.data.refreshToken
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.success, true);
    assert.notEqual(response.body.refreshToken, login.data.refreshToken);
});

test('GET /api/security/audit exige reautenticacao', async (t) => {
    const { server } = await setupApp();
    t.after(() => server.close());

    const denied = await requestJson(server, 'GET', '/api/security/audit');
    assert.equal(denied.statusCode, 403);

    const allowed = await requestJson(server, 'GET', '/api/security/audit', null, {
        'x-reauth-password': 'SenhaForte!123'
    });
    assert.equal(allowed.statusCode, 200);
    assert.equal(allowed.body.success, true);
});
