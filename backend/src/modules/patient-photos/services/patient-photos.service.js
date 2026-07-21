const fs = require('fs');
const path = require('path');
const { createPatientPhotoModel } = require('../models/PatientPhoto.model');

const ALLOWED_TYPES = new Set(['foto_inicial', 'foto_final', 'intraoral', 'exame']);

function createPatientPhotosService(options) {
    const uuidv4 = options.uuidv4;
    const storageRoot = options.storageRoot || path.join(process.cwd(), 'storage', 'patient_photos');
    const storage = options.storage || null;

    function ensureCollections(tenantData) {
        if (!Array.isArray(tenantData.patientPhotos)) tenantData.patientPhotos = [];
    }

    function ensureDir(dirPath) {
        if (!fs.existsSync(dirPath)) fs.mkdirSync(dirPath, { recursive: true });
    }

    function findPatient(tenantData, patientId) {
        return (tenantData.patients || []).find((p) => String(p.id) === String(patientId) || String(p.phone) === String(patientId)) || null;
    }

    function saveFile(req, patientId, file) {
        const tenantId = String(req.tenantId || 'tenant');
        const id = uuidv4();
        const ext = path.extname(file.originalname || '').toLowerCase() || '.bin';
        if (storage?.USE_S3) {
            return (async () => {
                const prefix = `tenants/${tenantId}/patient_photos/${patientId}/`;
                const uploaded = await storage.uploadFile(tenantId, id, file.buffer, file.mimetype, file.originalname, { prefix });
                const thumbKey = `${prefix}${id}_thumb${ext}`;
                await storage.uploadFile(tenantId, `${id}_thumb`, file.buffer, file.mimetype, file.originalname, { prefix });
                return {
                    id,
                    file_url: null,
                    thumbnail_url: null,
                    storage_key: uploaded.key,
                    thumbnail_key: thumbKey
                };
            })();
        }
        const folder = path.join(storageRoot, tenantId, String(patientId));
        ensureDir(folder);
        const fileName = `${id}${ext}`;
        const filePath = path.join(folder, fileName);
        fs.writeFileSync(filePath, file.buffer);

        const thumbName = `${id}_thumb${ext}`;
        const thumbPath = path.join(folder, thumbName);
        fs.writeFileSync(thumbPath, file.buffer);

        const relativeBase = `/storage/patient_photos/${tenantId}/${patientId}`;
        return {
            id,
            file_url: `${relativeBase}/${fileName}`,
            thumbnail_url: `${relativeBase}/${thumbName}`,
            storage_key: null,
            thumbnail_key: null
        };
    }

    function validateFile(file) {
        if (!file) {
            const err = new Error('Arquivo obrigatorio');
            err.status = 400;
            throw err;
        }
        const mime = String(file.mimetype || '').toLowerCase();
        if (!/^image\//.test(mime)) {
            const err = new Error('Tipo de arquivo invalido. Apenas imagem');
            err.status = 400;
            throw err;
        }
        if (Number(file.size || 0) > 12 * 1024 * 1024) {
            const err = new Error('Arquivo excede 12MB');
            err.status = 400;
            throw err;
        }
    }

    function upload(req, patientId, file, payload) {
        ensureCollections(req.tenantData);
        const patient = findPatient(req.tenantData, patientId);
        if (!patient) {
            const err = new Error('Paciente nao encontrado');
            err.status = 404;
            throw err;
        }
        validateFile(file);

        const type = ALLOWED_TYPES.has(String(payload.type || '').trim()) ? String(payload.type).trim() : 'intraoral';
        const finalize = (fileInfo) => {
            const row = createPatientPhotoModel({
                id: fileInfo.id,
                patient_id: patient.id,
                clinica_id: req.tenantData.clinicId || null,
                uploader_id: req.actor.userId || null,
                type,
                caption: payload.caption || '',
                file_url: fileInfo.file_url,
                thumbnail_url: fileInfo.thumbnail_url,
                storage_key: fileInfo.storage_key || null,
                thumbnail_key: fileInfo.thumbnail_key || null,
                created_at: new Date().toISOString()
            });
            req.tenantData.patientPhotos.unshift(row);
            options.saveDB();
            return row;
        };
        const fileInfo = saveFile(req, patient.id, file);
        return fileInfo && typeof fileInfo.then === 'function' ? fileInfo.then(finalize) : finalize(fileInfo);
    }

    function list(req, patientId) {
        ensureCollections(req.tenantData);
        const items = req.tenantData.patientPhotos
            .filter((item) => !item.deleted_at && String(item.patient_id) === String(patientId))
            .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
        if (!storage?.USE_S3) return items;
        return Promise.all(items.map(async (row) => {
            if (!row.storage_key) return row;
            const fileUrl = await storage.getSignedUrl(row.storage_key, 3600);
            const thumbUrl = row.thumbnail_key ? await storage.getSignedUrl(row.thumbnail_key, 3600) : null;
            return { ...row, file_url: fileUrl || row.file_url, thumbnail_url: thumbUrl || row.thumbnail_url };
        }));
    }

    function softDelete(req, patientId, photoId) {
        ensureCollections(req.tenantData);
        const row = req.tenantData.patientPhotos.find((item) => !item.deleted_at && String(item.patient_id) === String(patientId) && String(item.id) === String(photoId));
        if (!row) {
            const err = new Error('Foto nao encontrada');
            err.status = 404;
            throw err;
        }
        row.deleted_at = new Date().toISOString();
        if (storage?.USE_S3 && row.storage_key) {
            setImmediate(() => {
                storage.deleteFile(row.storage_key).catch(() => {});
                if (row.thumbnail_key) storage.deleteFile(row.thumbnail_key).catch(() => {});
            });
        }
        options.saveDB();
        return row;
    }

    return {
        ensureCollections,
        upload,
        list,
        softDelete
    };
}

module.exports = {
    createPatientPhotosService
};

