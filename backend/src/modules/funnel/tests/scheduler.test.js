const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const { LocalEncryptedStorage } = require('../../../../../modules/file-manager/storage/localEncryptedStorage');
const { createFunnelSchedulerService } = require('../services/funnelScheduler.service');
const { createFunnelConversationService } = require('../services/funnelConversation.service');

test('scheduler sends scheduled file with consent', async () => {
    const storageRoot = path.join(process.cwd(), 'storage', 'tests', 'funnel');
    fs.mkdirSync(storageRoot, { recursive: true });
    const storage = new LocalEncryptedStorage(storageRoot);
    const tenantData = {
        clinicId: 'c1',
        patients: [{ id: 'p1', name: 'Paciente', phone: '11999990000' }],
        fileDocuments: [{
            id: 'f1',
            patientId: 'p1',
            originalName: 'Arquivo.pdf',
            mimeType: 'application/pdf',
            storageKey: 't1/p1/f1.enc',
            categoria: 'pdf',
            status: 'ativo',
            permitir_acesso_ia: true
        }],
        funnelFileConsents: [{ id: 'c1', patient_id: 'p1', file_id: 'f1' }],
        funnelScheduledSends: [],
        funnelSettings: { allowEmojis: true, dedupeHours: 24 }
    };
    storage.putBuffer('t1/p1/f1.enc', Buffer.from('conteudo'));
    const sent = [];
    const scheduler = createFunnelSchedulerService({
        uuidv4: (() => { let n = 0; return () => `id-${++n}`; })(),
        saveDB: () => {},
        aiService: { generateFileMessage: async () => ({ text: 'msg', source: 'fallback' }) },
        conversationService: createFunnelConversationService({}),
        whatsappProvider: { sendMedia: async (tenantId, phone) => { sent.push({ tenantId, phone }); } },
        storage
    });
    const req = { tenantData, tenantId: 't1', actor: { userId: 'u1' } };
    const row = scheduler.scheduleSend(req, {
        patient_id: 'p1',
        file_id: 'f1',
        scheduled_at: new Date(Date.now() - 1000).toISOString(),
        generate_by_ai: true
    });
    await scheduler.processDueSends('t1', tenantData, new Date());
    assert.equal(sent.length, 1);
    assert.equal(row.status, 'sent');
});
