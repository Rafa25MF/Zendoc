function createConversationModel(payload) {
    return {
        id: payload.id,
        clinic_id: payload.clinic_id || null,
        patient_id: payload.patient_id || null,
        phone: payload.phone || null,
        state: payload.state || 'active',
        history: Array.isArray(payload.history) ? payload.history : [],
        last_interaction_at: payload.last_interaction_at || new Date().toISOString(),
        resume_attempts: Number(payload.resume_attempts || 0),
        last_resume_sent_at: payload.last_resume_sent_at || null,
        last_sent_templates: payload.last_sent_templates || {},
        updated_at: payload.updated_at || new Date().toISOString(),
        created_at: payload.created_at || new Date().toISOString()
    };
}

module.exports = {
    createConversationModel
};
