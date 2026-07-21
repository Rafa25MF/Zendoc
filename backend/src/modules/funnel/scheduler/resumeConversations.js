function normalizePhone(value) {
    return String(value || '').replace(/\D/g, '').trim();
}

function createResumeConversationsJob(options) {
    const conversationService = options.conversationService;
    const whatsappProvider = options.whatsappProvider;
    const notify = options.notify;

    return async function resumeConversations(tenantId, tenantData, now = new Date()) {
        conversationService.ensureCollections(tenantData);
        const settings = tenantData.funnelSettings || {};
        const resumeHours = Number(settings.resumeHours || process.env.FUNNEL_RESUME_HOURS || 24);
        const maxAttempts = Number(settings.maxResumeAttempts || process.env.FUNNEL_MAX_RESUME_ATTEMPTS || 3);
        const cutoff = now.getTime() - resumeHours * 3600000;
        const conversations = tenantData.funnelConversations || [];
        for (const conv of conversations) {
            if (conv.state !== 'awaiting_patient') continue;
            if ((conv.resume_attempts || 0) >= maxAttempts) {
                conv.state = 'closed';
                conv.updated_at = new Date().toISOString();
                continue;
            }
            const lastInteraction = new Date(conv.last_interaction_at || 0).getTime();
            if (!lastInteraction || lastInteraction > cutoff) continue;
            if (conv.last_resume_sent_at) {
                const lastResume = new Date(conv.last_resume_sent_at).getTime();
                if (lastResume && (now.getTime() - lastResume) < resumeHours * 3600000) continue;
            }
            const patient = (tenantData.patients || []).find((p) => String(p.id) === String(conv.patient_id)) || null;
            const phone = patient.phone || conv.phone;
            if (!phone || !whatsappProvider.isReady?.(tenantId)) continue;

            const msg = [
                `Oi ${patient.name || ''}! Posso ajudar com sua consulta`,
                '1) Quero agendar',
                '2) Falar com atendente'
            ].join('\n');
            await whatsappProvider.sendText(tenantId, normalizePhone(phone), msg, { source: 'automation' });
            conv.resume_attempts = Number(conv.resume_attempts || 0) + 1;
            conv.last_resume_sent_at = new Date().toISOString();
            conv.updated_at = conv.last_resume_sent_at;

            if (conv.resume_attempts >= maxAttempts) {
                conv.state = 'closed';
                if (typeof notify === 'function') {
                    notify(tenantId, {
                        type: 'funnel_resume_exhausted',
                        title: 'Retomadas encerradas',
                        body: `${patient.name || phone} nao respondeu apos ${conv.resume_attempts} tentativas.`
                    });
                }
            }
        }
    };
}

module.exports = {
    createResumeConversationsJob
};
