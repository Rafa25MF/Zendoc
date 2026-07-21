function createMaterialModel(payload) {
    return {
        id: payload.id,
        clinica_id: payload.clinica_id,
        sku: String(payload.sku || '').trim(),
        name: String(payload.name || '').trim(),
        category: String(payload.category || '').trim(),
        unit: String(payload.unit || 'un').trim(),
        quantity: Number(payload.quantity || 0) || 0,
        min_quantity: Number(payload.min_quantity || 0) || 0,
        cost_unit: Number(payload.cost_unit || 0) || 0,
        provider: String(payload.provider || '').trim(),
        last_purchase_date: payload.last_purchase_date || null,
        notes: String(payload.notes || '').trim(),
        created_at: payload.created_at || new Date().toISOString(),
        updated_at: payload.updated_at || new Date().toISOString(),
        deleted_at: payload.deleted_at || null
    };
}

module.exports = {
    createMaterialModel
};

