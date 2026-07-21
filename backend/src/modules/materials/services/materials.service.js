const { createMaterialModel } = require('../models/Material.model');
const { createMaterialMovementModel } = require('../models/MaterialMovement.model');

function createMaterialsService(options) {
    const uuidv4 = options.uuidv4;

    function ensureCollections(tenantData) {
        if (!Array.isArray(tenantData.materials)) tenantData.materials = [];
        if (!Array.isArray(tenantData.materialMovements)) tenantData.materialMovements = [];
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

    function findMaterial(req, id) {
        ensureCollections(req.tenantData);
        return req.tenantData.materials.find((item) => String(item.id) === String(id) && !item.deleted_at) || null;
    }

    function create(req, payload) {
        ensureCollections(req.tenantData);
        assertClinicAccess(req);

        const name = String(payload.name || '').trim();
        if (!name) {
            const err = new Error('Nome do material obrigatorio');
            err.status = 400;
            throw err;
        }

        const row = createMaterialModel({
            id: uuidv4(),
            clinica_id: req.tenantData.clinicId || null,
            sku: payload.sku || '',
            name,
            category: payload.category || 'geral',
            unit: payload.unit || 'un',
            quantity: payload.quantity,
            min_quantity: payload.min_quantity,
            cost_unit: payload.cost_unit,
            provider: payload.provider,
            last_purchase_date: payload.last_purchase_date || null,
            notes: payload.notes || '',
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
        });

        req.tenantData.materials.unshift(row);
        options.saveDB();
        return row;
    }

    function list(req, query) {
        ensureCollections(req.tenantData);
        assertClinicAccess(req);

        const category = String(query.category || '').trim().toLowerCase();
        const belowMin = String(query.abaixo_min || '').trim().toLowerCase() === 'true';

        return req.tenantData.materials
            .filter((item) => !item.deleted_at)
            .filter((item) => !category || String(item.category || '').trim().toLowerCase() === category)
            .filter((item) => !belowMin || Number(item.quantity || 0) <= Number(item.min_quantity || 0));
    }

    function createMovement(req, materialId, payload) {
        ensureCollections(req.tenantData);
        assertClinicAccess(req);

        const material = findMaterial(req, materialId);
        if (!material) {
            const err = new Error('Material nao encontrado');
            err.status = 404;
            throw err;
        }

        const type = String(payload.type || '').trim().toLowerCase();
        if (!['in', 'out', 'adjustment'].includes(type)) {
            const err = new Error('Tipo de movimentacao invalido');
            err.status = 400;
            throw err;
        }

        const quantity = Math.abs(Number(payload.quantity || 0) || 0);
        if (!quantity) {
            const err = new Error('Quantidade invalida');
            err.status = 400;
            throw err;
        }

        if (type === 'in') material.quantity += quantity;
        if (type === 'out') material.quantity -= quantity;
        if (type === 'adjustment') material.quantity += Number(payload.delta || 0) || 0;

        if (material.quantity < 0) material.quantity = 0;
        material.updated_at = new Date().toISOString();

        const movement = createMaterialMovementModel({
            id: uuidv4(),
            material_id: material.id,
            clinica_id: req.tenantData.clinicId || null,
            type,
            quantity,
            reason: payload.reason || '',
            related_treatment_id: payload.related_treatment_id || null,
            procedure_code: payload.procedure_code || null,
            user_id: req.actor.userId || null,
            date: new Date().toISOString()
        });

        req.tenantData.materialMovements.unshift(movement);
        options.saveDB();
        return { material, movement };
    }

    function adjust(req, materialId, payload) {
        const delta = Number(payload.delta || 0) || 0;
        if (!delta) {
            const err = new Error('Delta obrigatorio para ajuste');
            err.status = 400;
            throw err;
        }
        return createMovement(req, materialId, {
            type: 'adjustment',
            quantity: Math.abs(delta),
            delta,
            reason: payload.reason || 'Ajuste manual'
        });
    }

    function parsePeriodStart(period) {
        const raw = String(period || '30d').trim().toLowerCase();
        const m = raw.match(/^(\d+)(d|m|y)$/);
        const now = Date.now();
        if (!m) return new Date(now - 30 * 86400000);
        const value = Number(m[1]) || 30;
        const unit = m[2];
        if (unit === 'd') return new Date(now - value * 86400000);
        if (unit === 'm') return new Date(now - value * 30 * 86400000);
        return new Date(now - value * 365 * 86400000);
    }

    function report(req, query) {
        ensureCollections(req.tenantData);
        assertClinicAccess(req);

        const start = parsePeriodStart(query.period);
        const movements = req.tenantData.materialMovements.filter((item) => new Date(item.date || 0) >= start);

        const byMaterial = {};
        const byProcedure = {};

        movements.forEach((mv) => {
            const material = req.tenantData.materials.find((it) => String(it.id) === String(mv.material_id));
            const materialName = material.name || mv.material_id;
            const key = String(materialName);
            if (!byMaterial[key]) byMaterial[key] = { material_id: mv.material_id, material_name: materialName, total_in: 0, total_out: 0, total_adjustment: 0 };
            if (mv.type === 'in') byMaterial[key].total_in += Number(mv.quantity || 0);
            if (mv.type === 'out') byMaterial[key].total_out += Number(mv.quantity || 0);
            if (mv.type === 'adjustment') byMaterial[key].total_adjustment += Number(mv.quantity || 0);

            const proc = String(mv.procedure_code || 'nao_informado');
            if (!byProcedure[proc]) byProcedure[proc] = 0;
            if (mv.type === 'out') byProcedure[proc] += Number(mv.quantity || 0);
        });

        return {
            period: String(query.period || '30d'),
            by_material: Object.values(byMaterial),
            by_procedure: Object.keys(byProcedure).map((code) => ({ procedure_code: code, quantity: byProcedure[code] }))
        };
    }

    return {
        ensureCollections,
        list,
        create,
        adjust,
        createMovement,
        report
    };
}

module.exports = {
    createMaterialsService
};

