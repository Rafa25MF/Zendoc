const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { createPatientPhotosService } = require('../services/patient-photos.service');

function createCtx() {
    const tenant = {
        tenantId: 'tenant-1',
        clinicId: 'clinica-tenant-1',
        patients: [{ id: 'patient-1', name: 'Maria' }]
    };
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'photos-test-'));
    const service = createPatientPhotosService({
        uuidv4: (() => { let n = 0; return () => `p-${++n}`; })(),
        saveDB: () => {},
        storageRoot: root
    });
    const req = {
        tenantId: tenant.tenantId,
        tenantData: tenant,
        actor: { userId: 'u1' }
    };
    return { service, req };
}

test('patient photos upload/list', () => {
    const { service, req } = createCtx();
    const file = {
        originalname: 'foto.jpg',
        mimetype: 'image/jpeg',
        size: 1024,
        buffer: Buffer.from('abc')
    };

    const created = service.upload(req, 'patient-1', file, { type: 'foto_inicial', caption: 'antes' });
    assert.equal(created.type, 'foto_inicial');

    const list = service.list(req, 'patient-1');
    assert.equal(list.length, 1);
    assert.equal(String(list[0].caption), 'antes');
});

