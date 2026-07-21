function createPatientDocumentModel(payload) {
    return {
        id: payload.id,
        patient_id: payload.patient_id,
        clinica_id: payload.clinica_id,
        uploader_id: payload.uploader_id || null,
        name: String(payload.name || '').trim(),
        doc_type: payload.doc_type || 'outro',
        file_url: payload.file_url,
        file_mime: payload.file_mime,
        created_at: payload.created_at || new Date().toISOString(),
        metadata: payload.metadata || {},
        deleted_at: payload.deleted_at || null
    };
}

module.exports = {
    createPatientDocumentModel
};

