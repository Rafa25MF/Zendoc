function createProfessionalModel(payload) {
    return {
        id: payload.id,
        clinica_id: payload.clinica_id,
        name: String(payload.name || '').trim(),
        cro: String(payload.cro || '').trim(),
        specialties: Array.isArray(payload.specialties) ? payload.specialties.map((v) => String(v || '').trim()).filter(Boolean) : [],
        phone: String(payload.phone || '').trim(),
        email: String(payload.email || '').trim().toLowerCase(),
        commission_percent: Math.max(0, Math.min(100, Number(payload.commission_percent || 0) || 0)),
        active: payload.active !== false,
        created_at: payload.created_at || new Date().toISOString(),
        updated_at: payload.updated_at || new Date().toISOString(),
        deleted_at: payload.deleted_at || null
    };
}

module.exports = {
    createProfessionalModel
};

