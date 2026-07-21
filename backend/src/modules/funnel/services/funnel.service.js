const { createFileConsentModel } = require('../models/FileConsent.model');

function createFunnelService(options) {
    const uuidv4 = options.uuidv4 || (() => `funnel-${Date.now()}`);
    const saveDB = options.saveDB || (() => {});
    const auditService = options.auditService;

    function ensureCollections(tenantData) {
        if (!Array.isArray(tenantData.funnelTemplates)) tenantData.funnelTemplates = [];
        if (!Array.isArray(tenantData.funnelFileConsents)) tenantData.funnelFileConsents = [];
        if (!Array.isArray(tenantData.funnelScheduledSends)) tenantData.funnelScheduledSends = [];
        if (!Array.isArray(tenantData.funnelConversations)) tenantData.funnelConversations = [];
        if (!tenantData.funnelSettings) {
            tenantData.funnelSettings = {
                allowAiFileRead: false,
                allowEmojis: tenantData.aiConfig.useEmojis !== false,
                resumeHours: Number(process.env.FUNNEL_RESUME_HOURS || 24),
                maxResumeAttempts: Number(process.env.FUNNEL_MAX_RESUME_ATTEMPTS || 3),
                dedupeHours: 24
            };
        }
        if (!tenantData.funnelPrompt) {
            tenantData.funnelPrompt = {
                clinicPrompt: '',
                useUniversal: true
            };
        }
    }

    function setAiFileAccess(tenantData, allow) {
        ensureCollections(tenantData);
        tenantData.funnelSettings.allowAiFileRead = allow === true;
        saveDB();
        auditService.create?.('funnel_ai_file_access_updated', {
            tenantData,
            target: { type: 'clinic', id: tenantData.clinicId || null },
            after: { allowAiFileRead: tenantData.funnelSettings.allowAiFileRead }
        });
        return tenantData.funnelSettings.allowAiFileRead;
    }

    function recordConsent(req, payload) {
        ensureCollections(req.tenantData);
        const row = createFileConsentModel({
            id: uuidv4(),
            patient_id: payload.patient_id,
            clinic_id: req.tenantData.clinicId || null,
            file_id: payload.file_id || null,
            consent_type: payload.consent_type || 'file_send',
            granted_at: new Date().toISOString(),
            granted_by: payload.granted_by || req.actor.userId || null,
            ip: payload.ip || req.ip || null
        });
        req.tenantData.funnelFileConsents.unshift(row);
        req.tenantData.funnelScheduledSends = (req.tenantData.funnelScheduledSends || []).map((send) => {
            if (String(send.patient_id) === String(row.patient_id) && String(send.file_id) === String(row.file_id) && send.status === 'waiting_consent') {
                return { ...send, status: 'pending', updated_at: new Date().toISOString() };
            }
            return send;
        });
        saveDB();
        auditService.create?.('funnel_consent_granted', {
            tenantData: req.tenantData,
            user: { userId: row.granted_by },
            target: { type: 'patient', id: row.patient_id },
            after: row
        });
        return row;
    }

    function anonymizePatientData(req, patientId) {
        ensureCollections(req.tenantData);
        const safeId = String(patientId || '').trim();
        if (!safeId) {
            const err = new Error('Paciente invalido');
            err.status = 400;
            throw err;
        }
        req.tenantData.funnelConversations = (req.tenantData.funnelConversations || []).map((conv) => {
            if (String(conv.patient_id || '') !== safeId) return conv;
            return {
                ...conv,
                history: [],
                state: 'anonymized',
                updated_at: new Date().toISOString()
            };
        });
        req.tenantData.funnelScheduledSends = (req.tenantData.funnelScheduledSends || []).filter((row) => String(row.patient_id || '') !== safeId);
        req.tenantData.funnelFileConsents = (req.tenantData.funnelFileConsents || []).filter((row) => String(row.patient_id || '') !== safeId);
        saveDB();
        auditService.create?.('funnel_patient_anonymized', {
            tenantData: req.tenantData,
            target: { type: 'patient', id: safeId }
        });
        return true;
    }

    return {
        ensureCollections,
        setAiFileAccess,
        recordConsent,
        anonymizePatientData
    };
}

module.exports = {
    createFunnelService
};

