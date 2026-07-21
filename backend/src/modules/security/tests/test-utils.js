const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

function createTempDir(prefix = 'security-tests-') {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createUuidFactory() {
    let seq = 0;
    return () => `sec-${++seq}`;
}

function createDbFixture() {
    return {
        tenants: {
            'tenant-1': {
                tenantId: 'tenant-1',
                clinicId: 'clinica-tenant-1',
                clinicName: 'Clinica Segura',
                loginUser: 'chefe',
                loginEmail: 'chefe@clinica.test',
                loginPasswordHash: '',
                active: true,
                employees: [],
                notifications: []
            }
        },
        users: {
            'owner-1': {
                id: 'owner-1',
                tenantId: 'tenant-1',
                clinica_id: 'clinica-tenant-1',
                nome: 'Chefe Teste',
                email: 'chefe@clinica.test',
                username: 'chefe',
                passwordHash: '',
                role: 'chefe',
                active: true,
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString()
            }
        }
    };
}

function requestJson(server, method, routePath, payload = null, headers = {}) {
    return new Promise((resolve, reject) => {
        const body = payload ? JSON.stringify(payload) : '';
        const req = http.request({
            hostname: '127.0.0.1',
            port: server.address().port,
            path: routePath,
            method,
            headers: {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(body || ''),
                ...headers
            }
        }, (res) => {
            let data = '';
            res.on('data', (chunk) => { data += chunk; });
            res.on('end', () => {
                let parsed = {};
                try {
                    parsed = data ? JSON.parse(data) : {};
                } catch (_) {
                    parsed = { raw: data };
                }
                resolve({ statusCode: res.statusCode, body: parsed });
            });
        });
        req.on('error', reject);
        if (body) req.write(body);
        req.end();
    });
}

module.exports = {
    createTempDir,
    createUuidFactory,
    createDbFixture,
    requestJson
};
