const { createToothHistoryModel } = require('../models/ToothHistory.model');

const VALID_TOOTH_NUMBERS = new Set([
    11,12,13,14,15,16,17,18,
    21,22,23,24,25,26,27,28,
    31,32,33,34,35,36,37,38,
    41,42,43,44,45,46,47,48
]);

function createOdontogramaService(options) {
    const uuidv4 = options.uuidv4;

    function ensureCollections(tenantData) {
        if (!Array.isArray(tenantData.toothHistory)) tenantData.toothHistory = [];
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

    function normalizeDate(value) {
        const raw = String(value || '').trim();
        if (!raw) return new Date().toISOString().slice(0, 10);
        if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
        if (/^\d{2}\/\d{2}\/\d{4}$/.test(raw)) {
            const [d, m, y] = raw.split('/');
            return `${y}-${m}-${d}`;
        }
        return new Date().toISOString().slice(0, 10);
    }

    function createToothEntry(req, patientId, payload) {
        ensureCollections(req.tenantData);
        assertClinicAccess(req);

        const toothNumber = Number(payload.tooth_number);
        if (!VALID_TOOTH_NUMBERS.has(toothNumber)) {
            const err = new Error('Numero do dente invalido');
            err.status = 400;
            throw err;
        }
        const procedure = String(payload.procedure || '').trim();
        if (!procedure) {
            const err = new Error('Procedimento obrigatorio');
            err.status = 400;
            throw err;
        }

        const entry = createToothHistoryModel({
            id: uuidv4(),
            patient_id: String(patientId),
            clinica_id: req.tenantData.clinicId || null,
            tooth_number: toothNumber,
            procedure,
            procedure_code: payload.procedure_code || procedure,
            date: normalizeDate(payload.date),
            dentist_id: payload.dentist_id || req.actor.dentistId || req.actor.userId || null,
            dentist_name: payload.dentist_name || req.actor.dentistName || req.actor.userName || '',
            notes: payload.notes || '',
            created_by: req.actor.userId || req.authPayload.userId || null,
            created_at: new Date().toISOString()
        });

        req.tenantData.toothHistory.unshift(entry);
        if (req.tenantData.toothHistory.length > 20000) req.tenantData.toothHistory = req.tenantData.toothHistory.slice(0, 20000);
        options.saveDB();
        return entry;
    }

    function listPatientMap(req, patientId) {
        ensureCollections(req.tenantData);
        assertClinicAccess(req);

        const entries = req.tenantData.toothHistory
            .filter((item) => !item.deleted_at && String(item.patient_id) === String(patientId))
            .sort((a, b) => new Date(b.created_at || b.date || 0) - new Date(a.created_at || a.date || 0));

        const grouped = {};
        entries.forEach((item) => {
            const key = String(item.tooth_number);
            if (!grouped[key]) grouped[key] = [];
            grouped[key].push(item);
        });

        const map = {};
        Object.keys(grouped).forEach((tooth) => {
            map[tooth] = grouped[tooth][0];
        });

        return {
            patient_id: String(patientId),
            clinica_id: req.tenantData.clinicId || null,
            map,
            history_by_tooth: grouped
        };
    }

    function getToothHistory(req, patientId, toothNumber) {
        ensureCollections(req.tenantData);
        assertClinicAccess(req);

        const normalizedTooth = Number(toothNumber);
        if (!VALID_TOOTH_NUMBERS.has(normalizedTooth)) {
            const err = new Error('Numero do dente invalido');
            err.status = 400;
            throw err;
        }

        return req.tenantData.toothHistory
            .filter((item) => !item.deleted_at && String(item.patient_id) === String(patientId) && Number(item.tooth_number) === normalizedTooth)
            .sort((a, b) => new Date(b.created_at || b.date || 0) - new Date(a.created_at || a.date || 0));
    }

    return {
        ensureCollections,
        createToothEntry,
        listPatientMap,
        getToothHistory
    };
}

module.exports = {
    createOdontogramaService
};

