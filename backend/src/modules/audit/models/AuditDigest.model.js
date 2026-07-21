function createAuditDigestModel(payload) {
    return {
        id: payload.id,
        clinic_id: payload.clinic_id || null,
        day: payload.day,
        digest: payload.digest,
        logs_count: Number(payload.logs_count || 0),
        created_at: payload.created_at || new Date().toISOString()
    };
}

module.exports = { createAuditDigestModel };
