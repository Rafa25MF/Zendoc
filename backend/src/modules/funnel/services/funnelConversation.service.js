const { createConversationModel } = require('../models/Conversation.model');

function normalizePhone(value) {
    return String(value || '').replace(/\D/g, '').trim();
}

function createFunnelConversationService(options) {
    const uuidv4 = options.uuidv4 || (() => `conv-${Date.now()}`);

    function ensureCollections(tenantData) {
        if (!Array.isArray(tenantData.funnelConversations)) tenantData.funnelConversations = [];
    }

    function findConversation(tenantData, patientId, phone) {
        ensureCollections(tenantData);
        const keyPhone = normalizePhone(phone);
        return tenantData.funnelConversations.find((c) => {
            if (patientId && String(c.patient_id || '') === String(patientId)) return true;
            if (keyPhone && normalizePhone(c.phone) === keyPhone) return true;
            return false;
        }) || null;
    }

    function resolvePatient(tenantData, patientId, phone) {
        const clean = normalizePhone(phone);
        return (tenantData.patients || []).find((p) => {
            if (patientId && String(p.id) === String(patientId)) return true;
            if (clean && normalizePhone(p.phone) === clean) return true;
            return false;
        }) || null;
    }

    function recordMessage(tenantData, payload) {
        ensureCollections(tenantData);
        const patient = resolvePatient(tenantData, payload.patient_id, payload.phone);
        const patientId = payload.patient_id || patient.id || null;
        const phone = payload.phone || patient.phone || '';
        const historyEntry = {
            role: payload.role || 'user',
            content: String(payload.content || '').trim(),
            timestamp: payload.timestamp || new Date().toISOString()
        };
        let conversation = findConversation(tenantData, patientId, phone);
        if (!conversation) {
            conversation = createConversationModel({
                id: uuidv4(),
                clinic_id: tenantData.clinicId || null,
                patient_id: patientId,
                phone: phone || null,
                state: 'active',
                history: []
            });
            tenantData.funnelConversations.unshift(conversation);
        }
        conversation.history = Array.isArray(conversation.history) ? conversation.history : [];
        conversation.history.push(historyEntry);
        if (conversation.history.length > 40) conversation.history = conversation.history.slice(-40);
        conversation.last_interaction_at = historyEntry.timestamp;
        conversation.state = historyEntry.role === 'assistant' || historyEntry.role === 'bot' ? 'awaiting_patient' : 'active';
        conversation.updated_at = new Date().toISOString();
        return conversation;
    }

    function updateLastTemplateSent(tenantData, patientId, templateKey, timestamp, phone) {
        ensureCollections(tenantData);
        let conversation = findConversation(tenantData, patientId, phone || null);
        if (!conversation) {
            conversation = createConversationModel({
                id: uuidv4(),
                clinic_id: tenantData.clinicId || null,
                patient_id: patientId,
                phone: phone || null,
                state: 'active',
                history: []
            });
            tenantData.funnelConversations.unshift(conversation);
        }
        if (!conversation.last_sent_templates || typeof conversation.last_sent_templates !== 'object') {
            conversation.last_sent_templates = {};
        }
        conversation.last_sent_templates[templateKey] = timestamp || new Date().toISOString();
        conversation.updated_at = new Date().toISOString();
        return conversation;
    }

    return {
        ensureCollections,
        recordMessage,
        findConversation,
        updateLastTemplateSent,
        resolvePatient
    };
}

module.exports = {
    createFunnelConversationService
};
