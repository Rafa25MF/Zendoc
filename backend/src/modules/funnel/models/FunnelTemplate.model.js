function createFunnelTemplateModel(payload) {
    return {
        id: payload.id,
        clinic_id: payload.clinic_id || null,
        key: String(payload.key || '').trim(),
        content: String(payload.content || '').trim(),
        allow_emojis: payload.allow_emojis !== false,
        created_by: payload.created_by || null,
        updated_at: payload.updated_at || null,
        created_at: payload.created_at || new Date().toISOString()
    };
}

module.exports = {
    createFunnelTemplateModel
};
