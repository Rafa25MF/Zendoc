const test = require('node:test');
const assert = require('node:assert/strict');

const { createFileSearchService } = require('../fileSearch/service');

test('fileSearch returns name matches and respects AI permission', async () => {
    const tenantData = {
        clinicId: 'c1',
        fileDocuments: [
            { id: 'f1', originalName: 'Guia Preparo Limpeza.pdf', permitir_acesso_ia: true, status: 'ativo' },
            { id: 'f2', originalName: 'Outro Documento.pdf', permitir_acesso_ia: false, status: 'ativo' }
        ]
    };
    const service = createFileSearchService({
        storage: { exists: () => false, getBuffer: () => Buffer.from('') },
        saveDB: () => {},
        getTenantById: () => tenantData
    });

    const result = await service.searchFiles('c1', 'preparo limpeza', {
        tenantData,
        forAI: true,
        clinicAllowAI: true
    });
    assert.equal(result.results.length > 0, true);
    assert.equal(result.results[0].id, 'f1');

    const blocked = await service.searchFiles('c1', 'Outro', {
        tenantData,
        forAI: true,
        clinicAllowAI: false
    });
    assert.equal(blocked.results.length, 0);

    const noPermission = await service.searchFiles('c1', 'Outro', {
        tenantData,
        forAI: true,
        clinicAllowAI: true
    });
    assert.equal(noPermission.results.length, 0);
});
