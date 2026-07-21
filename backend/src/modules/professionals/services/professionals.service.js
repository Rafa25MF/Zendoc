const { createProfessionalModel } = require('../models/Professional.model');

function createProfessionalsService(options) {
    const uuidv4 = options.uuidv4;

    function ensureCollections(tenantData) {
        if (!Array.isArray(tenantData.professionals)) tenantData.professionals = [];
    }

    function assertClinicAccess(req) {
        const tenantClinicId = String(req.tenantData.clinicId || '').trim();
        const actorClinicId = String(req.actor.clinicId || tenantClinicId).trim();
        if (tenantClinicId && actorClinicId && tenantClinicId !== actorClinicId) {
            const err = new Error('Acesso cruzado entre clinicas bloqueado');
            err.status = 403;
            throw err;
        }
    }

    function list(req) {
        ensureCollections(req.tenantData);
        assertClinicAccess(req);
        return req.tenantData.professionals.filter((item) => !item.deleted_at);
    }

    function getById(req, id) {
        ensureCollections(req.tenantData);
        assertClinicAccess(req);
        return req.tenantData.professionals.find((item) => String(item.id) === String(id) && !item.deleted_at) || null;
    }

    function create(req, payload) {
        ensureCollections(req.tenantData);
        assertClinicAccess(req);

        const name = String(payload.name || '').trim();
        if (!name) {
            const err = new Error('Nome obrigatorio');
            err.status = 400;
            throw err;
        }

        const row = createProfessionalModel({
            id: uuidv4(),
            clinica_id: req.tenantData.clinicId || null,
            name,
            cro: payload.cro,
            specialties: payload.specialties,
            phone: payload.phone,
            email: payload.email,
            commission_percent: payload.commission_percent,
            active: payload.active !== false,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
        });

        req.tenantData.professionals.unshift(row);
        options.saveDB();
        return row;
    }

    function update(req, id, payload) {
        const current = getById(req, id);
        if (!current) {
            const err = new Error('Profissional nao encontrado');
            err.status = 404;
            throw err;
        }

        const next = createProfessionalModel({
            ...current,
            ...payload,
            id: current.id,
            clinica_id: current.clinica_id,
            created_at: current.created_at,
            updated_at: new Date().toISOString()
        });

        const idx = req.tenantData.professionals.findIndex((item) => String(item.id) === String(current.id));
        req.tenantData.professionals[idx] = next;
        options.saveDB();
        return next;
    }

    function softDelete(req, id) {
        const current = getById(req, id);
        if (!current) {
            const err = new Error('Profissional nao encontrado');
            err.status = 404;
            throw err;
        }
        current.active = false;
        current.deleted_at = new Date().toISOString();
        current.updated_at = new Date().toISOString();
        options.saveDB();
        return current;
    }

    return {
        ensureCollections,
        list,
        getById,
        create,
        update,
        softDelete
    };
}

module.exports = {
    createProfessionalsService
};

