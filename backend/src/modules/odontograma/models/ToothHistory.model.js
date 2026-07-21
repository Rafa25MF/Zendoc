function createToothHistoryModel(payload) {
    return {
        id: payload.id,
        patient_id: payload.patient_id,
        clinica_id: payload.clinica_id,
        tooth_number: Number(payload.tooth_number),
        procedure: String(payload.procedure || '').trim(),
        procedure_code: String(payload.procedure_code || payload.procedure || '').trim().toLowerCase(),
        date: payload.date,
        dentist_id: payload.dentist_id || null,
        dentist_name: payload.dentist_name || '',
        notes: String(payload.notes || '').trim(),
        created_by: payload.created_by || null,
        created_at: payload.created_at || new Date().toISOString(),
        deleted_at: null
    };
}

module.exports = {
    createToothHistoryModel
};

