function createPatientPhotoModel(payload) {
    return {
        id: payload.id,
        patient_id: payload.patient_id,
        clinica_id: payload.clinica_id,
        uploader_id: payload.uploader_id || null,
        type: payload.type || 'intraoral',
        caption: String(payload.caption || '').trim(),
        file_url: payload.file_url,
        thumbnail_url: payload.thumbnail_url || payload.file_url,
        created_at: payload.created_at || new Date().toISOString(),
        deleted_at: payload.deleted_at || null
    };
}

module.exports = {
    createPatientPhotoModel
};

