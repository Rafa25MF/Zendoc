const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

function createTempDir(prefix = 'finance-tests-') {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createUuidFactory() {
    let seq = 0;
    return () => `id-${++seq}`;
}

function createTenantFixture() {
    return {
        tenantId: 'tenant-1',
        clinicId: 'clinica-tenant-1',
        clinicName: 'Clinica Financeira',
        ownerUserId: 'owner-1',
        loginUser: 'chefe',
        loginEmail: 'chefe@clinica.test',
        active: true,
        clinicInfo: {
            name: 'Clinica Financeira',
            email: 'chefe@clinica.test',
            phone: '11999998888'
        },
        patients: [
            { id: 'patient-1', name: 'Maria Silva', phone: '11999990001', email: 'maria@test.com' }
        ],
        tratamentos: [
            {
                id: 'treatment-1',
                paciente_id: 'patient-1',
                dentista_id: 'dentist-1',
                doctor: 'Dr. Joao',
                status: 'em_tratamento',
                plano_tratamento: 'Implante unitario'
            }
        ],
        appointments: [],
        employees: [
            { id: 'dentist-1', name: 'Dr. Joao', role: 'dentista' }
        ]
    };
}

function requestJson(server, method, routePath, payload = null) {
    return new Promise((resolve, reject) => {
        const body = payload ? JSON.stringify(payload) : '';
        const port = server.address().port;
        const req = http.request({
            hostname: '127.0.0.1',
            port,
            path: routePath,
            method,
            headers: {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(body || '')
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
                resolve({
                    statusCode: res.statusCode,
                    body: parsed
                });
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
    createTenantFixture,
    requestJson
};
