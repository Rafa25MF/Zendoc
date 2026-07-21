function createScheduledSendModel(payload) {
    return {
        id: payload.id,
        clinic_id: payload.clinic_id || null,
        patient_id: payload.patient_id || null,
        file_id: payload.file_id || null,
        scheduled_at: payload.scheduled_at || null,
        message_template: payload.message_template || null,
        message_final: payload.message_final || null,
        generate_by_ai: payload.generate_by_ai === true,
        created_by: payload.created_by || null,
        status: payload.status || 'pending',
        attempts: Number(payload.attempts || 0),
        last_error: payload.last_error || null,
        sent_at: payload.sent_at || null,
        created_at: payload.created_at || new Date().toISOString(),
        updated_at: payload.updated_at || new Date().toISOString()
    };
}

module.exports = {
    createScheduledSendModel
};
