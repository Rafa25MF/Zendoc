const test = require('node:test');
const assert = require('node:assert/strict');

const { createSecurityService } = require('../services/security.service');
const { createTempDir, createUuidFactory, createDbFixture } = require('./test-utils');

function createTotp(secret) {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    const clean = String(secret || '').toUpperCase().replace(/=+$/g, '').replace(/[^A-Z2-7]/g, '');
    let bits = '';
    for (const char of clean) bits += alphabet.indexOf(char).toString(2).padStart(5, '0');
    const bytes = [];
    for (let index = 0; index + 8 <= bits.length; index += 8) bytes.push(Number.parseInt(bits.slice(index, index + 8), 2));
    const key = Buffer.from(bytes);
    const counter = Math.floor(Date.now() / 30000);
    const buf = Buffer.alloc(8);
    buf.writeBigUInt64BE(BigInt(counter));
    const hmac = require('crypto').createHmac('sha1', key).update(buf).digest();
    const pos = hmac[hmac.length - 1] & 0x0f;
    return ((hmac.readUInt32BE(pos) & 0x7fffffff) % 1000000).toString().padStart(6, '0');
}

async function setupService() {
    const db = createDbFixture();
    const tempDir = createTempDir();
    const service = createSecurityService({
        storageRoot: tempDir,
        getDatabase: () => db,
        saveDB: () => {},
        uuidv4: createUuidFactory(),
        ensureChiefUserForTenant(tenantId, tenant) {
            tenant.ownerUserId = 'owner-1';
            return db.users['owner-1'];
        }
    });
    db.users['owner-1'].passwordHash = await service.hashPassword('SenhaForte!123');
    db.tenants['tenant-1'].loginPasswordHash = db.users['owner-1'].passwordHash;
    return { service, db };
}

test('auth login e refresh rotativo funcionam', async () => {
    const { service } = await setupService();
    const login = await service.authenticateTenantLogin({
        loginUser: 'chefe',
        password: 'SenhaForte!123',
        req: { headers: { 'user-agent': 'test-agent' }, socket: { remoteAddress: '127.0.0.1' } }
    });
    assert.equal(login.ok, true);
    assert.equal(typeof login.data.accessToken, 'string');
    assert.equal(typeof login.data.refreshToken, 'string');
    assert.equal(typeof login.data.sessionId, 'string');

    const rotated = await service.rotateRefreshToken({
        refreshToken: login.data.refreshToken,
        req: { headers: { 'user-agent': 'test-agent' }, socket: { remoteAddress: '127.0.0.1' } }
    });
    assert.equal(rotated.ok, true);
    assert.notEqual(rotated.data.refreshToken, login.data.refreshToken);

    const revoked = await service.revokeSessionById({ sessionId: login.data.sessionId, actor: { userId: 'owner-1' } });
    assert.equal(revoked.ok, true);
    assert.equal(service.verifyAccessToken(login.data.accessToken), null);
});

test('lockout progressivo bloqueia conta apos falhas repetidas', async () => {
    const { service } = await setupService();
    for (let index = 0; index < 5; index += 1) {
        const result = await service.authenticateTenantLogin({
            loginUser: 'chefe',
            password: 'senha-errada',
            req: { headers: { 'user-agent': 'test-agent' }, socket: { remoteAddress: '127.0.0.1' } }
        });
        assert.equal(result.ok, false);
    }
    const locked = await service.authenticateTenantLogin({
        loginUser: 'chefe',
        password: 'SenhaForte!123',
        req: { headers: { 'user-agent': 'test-agent' }, socket: { remoteAddress: '127.0.0.1' } }
    });
    assert.equal(locked.status, 423);
});

test('login permanece somente com senha mesmo com configuracao MFA antiga', async () => {
    const { service } = await setupService();
    const setup = await service.setupMfa({ tenantId: 'tenant-1', actor: { userId: 'owner-1', role: 'chefe' } });
    assert.equal(setup.ok, true);
    const code = createTotp(setup.data.manualSecret);
    const confirm = await service.confirmMfa({ tenantId: 'tenant-1', actor: { userId: 'owner-1', role: 'chefe' }, code });
    assert.equal(confirm.ok, true);

    const passwordOnly = await service.authenticateTenantLogin({
        loginUser: 'chefe',
        password: 'SenhaForte!123',
        req: { headers: { 'user-agent': 'test-agent' }, socket: { remoteAddress: '127.0.0.1' } }
    });
    assert.equal(passwordOnly.ok, true);
    assert.equal(passwordOnly.data.mfaEnrollmentRequired, undefined);
});

test('reautenticacao de acao sensivel exige apenas a senha', async () => {
    const { service } = await setupService();
    const setup = await service.setupMfa({ tenantId: 'tenant-1', actor: { userId: 'owner-1', role: 'chefe' } });
    const confirm = await service.confirmMfa({
        tenantId: 'tenant-1',
        actor: { userId: 'owner-1', role: 'chefe' },
        code: createTotp(setup.data.manualSecret)
    });
    assert.equal(confirm.ok, true);

    const reauthenticated = await service.reauthenticateSensitiveAction({
        tenantId: 'tenant-1',
        actor: { userId: 'owner-1', role: 'chefe' },
        password: 'SenhaForte!123',
        action: 'export'
    });
    assert.equal(reauthenticated.ok, true);
});

test('audit digest diario e token temporario de download sao gerados', async () => {
    const { service } = await setupService();
    service.appendAuditLog({
        tenantId: 'tenant-1',
        clinicId: 'clinica-tenant-1',
        userId: 'owner-1',
        action: 'security_test'
    });

    const security = service.ensureSecurityRoot();
    assert.equal(security.auditLogs.length, 1);
    assert.equal(security.logDigests.length, 1);
    assert.equal(typeof security.logDigests[0].digest, 'string');
    assert.ok(security.logDigests[0].digest.length >= 32);

    const token = service.signTemporaryDownloadToken({
        tenantId: 'tenant-1',
        patientId: 'patient-1',
        fileId: 'file-1',
        ttlMs: 60000
    });
    const payload = service.verifyTemporaryDownloadToken(token);
    assert.equal(payload.tenantId, 'tenant-1');
    assert.equal(payload.patientId, 'patient-1');
    assert.equal(payload.fileId, 'file-1');
});
