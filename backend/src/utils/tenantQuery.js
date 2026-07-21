function ensureClinicFilter(filter, context) {
    const clinicId = String(context.clinic_id || context.clinicId || '').trim();
    if (!clinicId) {
        const err = new Error('CLINIC_CONTEXT_MISSING');
        err.status = 403;
        throw err;
    }

    const scoped = { ...(filter || {}) };
    const filterClinicId = String(scoped.clinic_id || scoped.clinica_id || '').trim();
    if (filterClinicId && filterClinicId !== clinicId) {
        const err = new Error('cross-clinic access blocked');
        err.status = 403;
        throw err;
    }

    scoped.clinic_id = clinicId;
    if (scoped.clinica_id) scoped.clinica_id = clinicId;
    return scoped;
}

function tenantQuery(model, filter, req) {
    const scoped = ensureClinicFilter(filter, req);
    if (!model) return scoped;
    if (typeof model.find === 'function') return model.find(scoped);
    if (typeof model.findOne === 'function') return model.findOne(scoped);
    return scoped;
}

module.exports = {
    tenantQuery,
    ensureClinicFilter
};
