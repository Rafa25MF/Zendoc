const fs = require('fs');
const path = require('path');
const { createPatientDocumentModel } = require('../models/PatientDocument.model');

const ALLOWED_DOC_TYPES = new Set(['contrato', 'orcamento', 'consentimento', 'outro']);
const ALLOWED_MIME = new Set(['application/pdf', 'image/jpeg', 'image/png']);

function createPatientDocumentsService(options) {
    const uuidv4 = options.uuidv4;
    const storageRoot = options.storageRoot || path.join(process.cwd(), 'storage', 'patient_documents');
    const storage = options.storage || null;

    function ensureCollections(tenantData) {
        if (!Array.isArray(tenantData.patientDocuments)) tenantData.patientDocuments = [];
    }

    function ensureDir(dirPath) {
        if (!fs.existsSync(dirPath)) fs.mkdirSync(dirPath, { recursive: true });
    }

    function findPatient(tenantData, patientId) {
        return (tenantData.patients || []).find((p) => String(p.id) === String(patientId) || String(p.phone) === String(patientId)) || null;
    }

    function validateFile(file) {
        if (!file) {
            const err = new Error('Arquivo obrigatorio');
            err.status = 400;
            throw err;
        }
        const mime = String(file.mimetype || '').toLowerCase();
        if (!ALLOWED_MIME.has(mime)) {
            const err = new Error('Mime invalido. Permitido: PDF/JPG/PNG');
            err.status = 400;
            throw err;
        }
        const limit = mime === 'application/pdf' ? 20 * 1024 * 1024 : 12 * 1024 * 1024;
        if (Number(file.size || 0) > limit) {
            const err = new Error('Arquivo excede limite permitido');
            err.status = 400;
            throw err;
        }
    }

    async function saveFile(req, patientId, file) {
        const tenantId = String(req.tenantId || 'tenant');
        const id = uuidv4();
        const ext = path.extname(file.originalname || '').toLowerCase() || '.bin';
        if (storage?.USE_S3) {
            const prefix = `tenants/${tenantId}/patient_documents/${patientId}/`;
            const uploaded = await storage.uploadFile(tenantId, id, file.buffer, file.mimetype, file.originalname, { prefix });
            return {
                id,
                file_url: null,
                storage_key: uploaded.key
            };
        }
        const folder = path.join(storageRoot, tenantId, String(patientId));
        ensureDir(folder);
        const fileName = `${id}${ext}`;
        const filePath = path.join(folder, fileName);
        fs.writeFileSync(filePath, file.buffer);

        return {
            id,
            file_url: `/storage/patient_documents/${tenantId}/${patientId}/${fileName}`,
            storage_key: null
        };
    }

    async function upload(req, patientId, file, payload) {
        ensureCollections(req.tenantData);
        const patient = findPatient(req.tenantData, patientId);
        if (!patient) {
            const err = new Error('Paciente nao encontrado');
            err.status = 404;
            throw err;
        }
        validateFile(file);

        const docType = ALLOWED_DOC_TYPES.has(String(payload.doc_type || '').trim()) ? String(payload.doc_type).trim() : 'outro';
        const fileInfo = await saveFile(req, patient.id, file);
        const row = createPatientDocumentModel({
            id: fileInfo.id,
            patient_id: patient.id,
            clinica_id: req.tenantData.clinicId || null,
            uploader_id: req.actor.userId || null,
            name: payload.name || file.originalname,
            doc_type: docType,
            file_url: fileInfo.file_url,
            storage_key: fileInfo.storage_key || null,
            file_mime: file.mimetype,
            metadata: {
                original_name: file.originalname,
                size: file.size,
                observation: String(payload.observation || '').trim(),
                date: payload.date || null
            },
            created_at: new Date().toISOString()
        });

        req.tenantData.patientDocuments.unshift(row);
        options.saveDB();
        return row;
    }

    async function list(req, patientId) {
        ensureCollections(req.tenantData);
        const items = req.tenantData.patientDocuments
            .filter((item) => !item.deleted_at && String(item.patient_id) === String(patientId))
            .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
        if (!storage?.USE_S3) return items;
        const mapped = await Promise.all(items.map(async (row) => {
            if (!row.storage_key) return row;
            const signed = await storage.getSignedUrl(row.storage_key, 3600);
            return { ...row, file_url: signed || row.file_url };
        }));
        return mapped;
    }

    async function getById(req, id) {
        ensureCollections(req.tenantData);
        const row = req.tenantData.patientDocuments.find((item) => !item.deleted_at && String(item.id) === String(id)) || null;
        if (!row) return null;
        if (storage?.USE_S3 && row.storage_key) {
            const signed = await storage.getSignedUrl(row.storage_key, 3600);
            return { ...row, file_url: signed || row.file_url };
        }
        return row;
    }

    async function softDelete(req, id) {
        const row = await getById(req, id);
        if (!row) {
            const err = new Error('Documento nao encontrado');
            err.status = 404;
            throw err;
        }
        row.deleted_at = new Date().toISOString();
        if (storage?.USE_S3 && row.storage_key) {
            setImmediate(() => {
                storage.deleteFile(row.storage_key).catch(() => {});
            });
        }
        options.saveDB();
        return row;
    }

    return {
        ensureCollections,
        upload,
        list,
        getById,
        softDelete
    };
}

module.exports = {
    createPatientDocumentsService
};

