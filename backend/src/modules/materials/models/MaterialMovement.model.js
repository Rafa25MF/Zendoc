function createMaterialMovementModel(payload) {
    return {
        id: payload.id,
        material_id: payload.material_id,
        clinica_id: payload.clinica_id,
        type: payload.type,
        quantity: Number(payload.quantity || 0) || 0,
        reason: String(payload.reason || '').trim(),
        related_treatment_id: payload.related_treatment_id || null,
        procedure_code: payload.procedure_code || null,
        user_id: payload.user_id || null,
        date: payload.date || new Date().toISOString()
    };
}

module.exports = {
    createMaterialMovementModel
};

