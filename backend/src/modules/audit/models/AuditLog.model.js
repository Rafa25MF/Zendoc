function createAuditLogModel(payload) {
    return {
        id: payload.id,
        action: String(payload.action || '').trim(),
        user_id: payload.user_id || null,
        clinic_id: payload.clinic_id || null,
        target_type: payload.target_type || null,
        target_id: payload.target_id || null,
        before: payload.before || null,
        after: payload.after || null,
        ip: payload.ip || null,
        user_agent: payload.user_agent || '',
        created_at: payload.created_at || new Date().toISOString()
    };
}

module.exports = { createAuditLogModel };
