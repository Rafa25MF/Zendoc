function createFileConsentModel(payload) {
    return {
        id: payload.id,
        patient_id: payload.patient_id || null,
        clinic_id: payload.clinic_id || null,
        file_id: payload.file_id || null,
        consent_type: payload.consent_type || 'file_send',
        granted_at: payload.granted_at || new Date().toISOString(),
        granted_by: payload.granted_by || null,
        ip: payload.ip || null,
        created_at: payload.created_at || new Date().toISOString()
    };
}

module.exports = {
    createFileConsentModel
};
