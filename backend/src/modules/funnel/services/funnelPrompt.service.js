const BANNED_TERMS = ['senha', 'cartao', 'numero completo', 'pix chave'];

function createFunnelPromptService(options) {
    const getDatabase = options.getDatabase || (() => ({}));
    const saveDB = options.saveDB || (() => {});

    function ensurePromptSettings(tenantData) {
        if (!tenantData.funnelPrompt) {
            tenantData.funnelPrompt = {
                clinicPrompt: '',
                useUniversal: true
            };
        }
    }

    function getUniversalPrompt() {
        const db = getDatabase();
        return String(db.metadata.universalPrompt || '').trim();
    }

    function getClinicPrompt(tenantData) {
        ensurePromptSettings(tenantData);
        return {
            clinicPrompt: String(tenantData.funnelPrompt.clinicPrompt || ''),
            useUniversal: tenantData.funnelPrompt.useUniversal !== false
        };
    }

    function validatePrompt(text) {
        const trimmed = String(text || '').trim();
        if (trimmed.length > 3000) {
            const err = new Error('Prompt da clinica excede 3000 caracteres');
            err.status = 400;
            throw err;
        }
        const normalized = trimmed.toLowerCase();
        const blocked = BANNED_TERMS.find((term) => normalized.includes(term));
        if (blocked) {
            const err = new Error(`Termo proibido no prompt: ${blocked}`);
            err.status = 400;
            throw err;
        }
    }

    function updateClinicPrompt(tenantData, payload) {
        ensurePromptSettings(tenantData);
        const nextPrompt = String(payload.prompt || '').trim();
        validatePrompt(nextPrompt);
        tenantData.funnelPrompt.clinicPrompt = nextPrompt;
        tenantData.funnelPrompt.useUniversal = payload.useUniversal !== false;
        saveDB();
        return getClinicPrompt(tenantData);
    }

    function composePrompt(tenantData, historyTail) {
        const universal = getUniversalPrompt();
        const clinic = getClinicPrompt(tenantData);
        const parts = [];
        if (clinic.useUniversal && universal) parts.push(universal);
        if (clinic.clinicPrompt) parts.push(`CLINIC_PROMPT: ${clinic.clinicPrompt}`);
        if (historyTail) parts.push(`CONTEXT: ${historyTail}`);
        return parts.join('\n\n');
    }

    return {
        getUniversalPrompt,
        getClinicPrompt,
        updateClinicPrompt,
        composePrompt
    };
}

module.exports = {
    createFunnelPromptService
};
