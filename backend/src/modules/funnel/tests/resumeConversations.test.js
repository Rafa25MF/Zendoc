const test = require('node:test');
const assert = require('node:assert/strict');

const { createFunnelConversationService } = require('../services/funnelConversation.service');
const { createResumeConversationsJob } = require('../scheduler/resumeConversations');

test('resume job sends only once per window', async () => {
    const tenantData = {
        clinicId: 'c1',
        patients: [{ id: 'p1', name: 'Ana', phone: '11999990000' }],
        funnelSettings: { resumeHours: 24, maxResumeAttempts: 2 },
        funnelConversations: [{
            id: 'c1',
            patient_id: 'p1',
            phone: '11999990000',
            state: 'awaiting_patient',
            last_interaction_at: new Date(Date.now() - 30 * 3600000).toISOString(),
            resume_attempts: 0
        }]
    };
    const sends = [];
    const job = createResumeConversationsJob({
        conversationService: createFunnelConversationService({}),
        whatsappProvider: {
            isReady: () => true,
            sendText: async (tenantId, phone) => { sends.push({ tenantId, phone }); }
        }
    });
    const now = new Date();
    await job('t1', tenantData, now);
    assert.equal(sends.length, 1);
    await job('t1', tenantData, now);
    assert.equal(sends.length, 1);
});
