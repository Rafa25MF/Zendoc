const { createResumeConversationsJob } = require('../src/modules/funnel/scheduler/resumeConversations');
const { createFunnelConversationService } = require('../src/modules/funnel/services/funnelConversation.service');

describe('resume job', () => {
    test('sends only once per window', async () => {
        const tenantData = {
            funnelSettings: { resumeHours: 24, maxResumeAttempts: 2 },
            patients: [{ id: 'p1', name: 'Ana', phone: '11999990000' }],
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
                sendText: async () => sends.push('ok')
            }
        });
        await job('t1', tenantData, new Date());
        await job('t1', tenantData, new Date());
        expect(sends.length).toBe(1);
    });
});
