const path = require('path');
const multer = require('multer');
const { randomUUID: uuidv4 } = require('crypto');

const { createFileDocumentModel, updatePermissionFlags } = require('../models/fileDocumentModel');
const repo = require('../repositories/fileMetadataRepository');
const { processUploadBuffer } = require('../services/fileProcessingService');
const {
    consultar_arquivos_para_ia,
    resumir_documento_para_ia,
    buscarArquivoIAComFallback
} = require('../services/fileAiIntegrationService');

function createFileDocumentsController(deps) {
    const { app, storage, saveDB, validateTenant, middleware, aiQueue } = deps;
    const metadataCache = new Map();
    const cacheTTLms = 60 * 1000;
    const editableCategories = new Set(['geral', 'imagem', 'pdf', 'documento', 'planilha', 'texto', 'raio-x']);
    const upload = multer({
        storage: multer.memoryStorage(),
        limits: { fileSize: Number(process.env.FILE_MAX_SIZE_MB || 15) * 1024 * 1024 }
    });

    function invalidateCache(tenantId, patientId) {
        const prefix = `${tenantId}:${patientId}:`;
        for (const k of metadataCache.keys()) if (k.startsWith(prefix)) metadataCache.delete(k);
    }

    function cacheKey(tenantId, patientId, query) {
        return `${tenantId}:${patientId}:${query.page || 1}:${query.pageSize || 20}:${query.categoria || 'all'}:${query.status || 'ativo'}`;
    }

    function ensurePatient(tenantData, patientId) {
        return (tenantData.patients || []).find(p => p.id === patientId || p.phone === patientId) || null;
    }

    function normalizeName(value) {
        return String(value || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .trim();
    }

    function normalizeCategory(value, fallback = 'geral') {
        const normalized = String(value || '').trim().toLowerCase();
        if (!normalized) return fallback;
        return editableCategories.has(normalized) ? normalized : fallback;
    }

    function normalizeFileName(value, fallback) {
        const raw = String(value || '').trim();
        if (!raw) return fallback;
        const cleaned = raw.replace(/[<>:"/\\|*\x00-\x1F]/g, '').replace(/\s+/g, ' ').trim();
        if (!cleaned) return fallback;
        return cleaned.length > 160 ? cleaned.slice(0, 160) : cleaned;
    }

    function canAccessPatient(req, tenantData, patient) {
        const role = req.actorRole || middleware.resolveActorRole(req);
        if (role !== 'dentista') return true;
        if (!patient) return false;

        const dentistId = String(
            req.actor.dentistId ||
            req.authPayload.dentistId ||
            req.headers['x-actor-employee-id'] ||
            req.headers['x-dentist-id'] ||
            ''
        ).trim();
        const dentistName = String(
            req.actor.dentistName ||
            req.authPayload.dentistName ||
            req.headers['x-actor-employee-name'] ||
            req.headers['x-dentist-name'] ||
            ''
        ).trim();

        if (dentistId && String(patient.dentista_id || '') === dentistId) return true;
        if (dentistName && normalizeName(patient.dentista_nome || '') === normalizeName(dentistName)) return true;

        const patientPhone = String(patient.phone || '').replace(/\D/g, '');
        return (tenantData.appointments || []).some((apt) => {
            const aptPhone = String(apt.phone || '').replace(/\D/g, '');
            if (!aptPhone || aptPhone !== patientPhone) return false;
            if (dentistId && String(apt.dentista_id || '') === dentistId) return true;
            if (dentistName && normalizeName(apt.doctor) === normalizeName(dentistName)) return true;
            return false;
        });
    }

    function logAccess(tenantData, doc, req, action, details) {
        const actor =
            req.actor.userName ||
            req.actor.userEmail ||
            req.authPayload.userName ||
            req.authPayload.userEmail ||
            req.authPayload.loginUser ||
            req.authPayload.email ||
            req.authPayload.userId ||
            'unknown';
        repo.appendAccessLog(tenantData, {
            id: uuidv4(),
            fileId: doc.id || null,
            patientId: doc.patientId || req.params.patientId || null,
            action,
            actorRole: req.actorRole || middleware.resolveActorRole(req),
            actor,
            createdAt: new Date().toISOString(),
            details: details || {}
        });
    }

    app.post(
        '/api/patients/:patientId/documents/upload',
        validateTenant,
        middleware.requireHttpsForFileRoutes,
        middleware.requireAuthenticatedActor,
        middleware.requirePermission('upload'),
        upload.single('file'),
        async (req, res) => {
            try {
                repo.ensureCollections(req.tenantData);
                const patient = ensurePatient(req.tenantData, req.params.patientId);
                if (!patient) return res.status(404).json({ error: 'Paciente nao encontrado' });
                if (!canAccessPatient(req, req.tenantData, patient)) return res.status(403).json({ error: 'Sem acesso aos documentos deste paciente' });
                if (!req.file) return res.status(400).json({ error: 'Arquivo nao enviado' });

                const processed = await processUploadBuffer(req.file);
                const categoria = processed.category;
                const versionar = String(req.body.versionar || 'false') === 'true';
                const allowIA = String(req.body.permitir_acesso_ia || 'false') === 'true';
                const allowClient = String(req.body.permitir_exibir_para_cliente || 'false') === 'true';
                const actor = req.actor || {};
                const uploadedByName = String(
                    actor.userName
                    || actor.dentistName
                    || req.headers['x-actor-employee-name']
                    || req.headers['x-user-role']
                    || 'Equipe'
                ).trim();

                const previous = (req.tenantData.fileDocuments || [])
                    .filter(d => d.patientId === patient.id && d.originalName === req.file.originalname && d.categoria === categoria)
                    .filter(d => d.status !== 'excluido_logico')
                    .sort((a, b) => Number(b.version || 1) - Number(a.version || 1))[0] || null;
                const version = versionar && previous ? Number(previous.version || 1) + 1 : 1;
                const versionGroupId = versionar && previous ? previous.versionGroupId : uuidv4();
                const fileId = uuidv4();
                const ext = processed.ext || path.extname(req.file.originalname || '').replace('.', '') || 'bin';

                const storageKey = `${req.tenantId}/${patient.id}/${fileId}_v${version}.${ext}.enc`;
                storage.putBuffer(storageKey, processed.optimizedBuffer);
                let thumbnailStorageKey = null;
                if (processed.thumbnailBuffer) {
                    thumbnailStorageKey = `${req.tenantId}/${patient.id}/${fileId}_thumb.webp.enc`;
                    storage.putBuffer(thumbnailStorageKey, processed.thumbnailBuffer);
                }

                const doc = createFileDocumentModel({
                    id: fileId,
                    patientId: patient.id,
                    tenantId: req.tenantId,
                    fileType: processed.realMime,
                    mimeType: processed.realMime,
                    originalName: req.file.originalname,
                    hash: processed.hash,
                    size: Number(processed.optimizedBuffer.length || 0),
                    secureUrl: `/api/file-manager/download/${fileId}`,
                    categoria,
                    status: 'ativo',
                    version,
                    versionGroupId,
                    storageKey,
                    thumbnailStorageKey,
                    permitir_acesso_ia: allowIA,
                    permitir_exibir_para_cliente: allowClient,
                    tipo_detectado_por_ia: processed.detectedType,
                    status_processamento: 'pendente',
                    uploadedById: actor.userId || actor.dentistId || req.headers['x-actor-employee-id'] || null,
                    uploadedByRole: actor.role || req.headers['x-user-role'] || null,
                    uploadedByName
                });

                repo.insertFileDocument(req.tenantData, doc);
                invalidateCache(req.tenantId, patient.id);
                logAccess(req.tenantData, doc, req, 'upload', {
                    categoria,
                    mime: processed.realMime,
                    auto_categoria: true,
                    version
                });
                saveDB();
                if (aiQueue) aiQueue.enqueue({ tenantId: req.tenantId, patientId: patient.id, fileId: doc.id });
                res.json({ success: true, file: doc, processamento_assincrono: true });
            } catch (error) {
                res.status(400).json({ error: error.message || 'Falha no upload' });
            }
        }
    );

    app.get(
        '/api/patients/:patientId/documents',
        validateTenant,
        middleware.requireHttpsForFileRoutes,
        middleware.requireAuthenticatedActor,
        middleware.requirePermission('list'),
        (req, res) => {
            repo.ensureCollections(req.tenantData);
            const patient = ensurePatient(req.tenantData, req.params.patientId);
            if (!patient) return res.status(404).json({ error: 'Paciente nao encontrado' });
            if (!canAccessPatient(req, req.tenantData, patient)) return res.status(403).json({ error: 'Sem acesso aos documentos deste paciente' });

            const key = cacheKey(req.tenantId, patient.id, req.query);
            const hit = metadataCache.get(key);
            if (hit && (Date.now() - hit.at) <= cacheTTLms) return res.json(hit.data);

            const pageData = repo.listPatientFiles(req.tenantData, patient.id, {
                page: req.query.page,
                pageSize: req.query.pageSize,
                categoria: req.query.categoria,
                status: req.query.status
            });
            const data = {
                ...pageData,
                data: pageData.data.map(d => ({
                    id: d.id,
                    patientId: d.patientId,
                    fileType: d.fileType,
                    mimeType: d.mimeType,
                    originalName: d.originalName,
                    size: d.size,
                    secureUrl: d.secureUrl,
                    uploadedAt: d.uploadedAt,
                    categoria: d.categoria,
                    status: d.status,
                    version: d.version,
                    permitir_acesso_ia: !!d.permitir_acesso_ia,
                    permitir_exibir_para_cliente: !!d.permitir_exibir_para_cliente,
                    uploadedById: d.uploadedById || null,
                    uploadedByRole: d.uploadedByRole || null,
                    uploadedByName: d.uploadedByName || '',
                    hasThumbnail: !!d.thumbnailStorageKey,
                    resumo_semantico: d.resumo_semantico || '',
                    tipo_detectado_por_ia: d.tipo_detectado_por_ia || null,
                    status_processamento: d.status_processamento || 'pendente'
                }))
            };
            metadataCache.set(key, { at: Date.now(), data });
            res.json(data);
        }
    );

    app.patch(
        '/api/patients/:patientId/documents/:fileId/permissions',
        validateTenant,
        middleware.requireHttpsForFileRoutes,
        middleware.requireAuthenticatedActor,
        middleware.requirePermission('toggle'),
        (req, res) => {
            repo.ensureCollections(req.tenantData);
            const patient = ensurePatient(req.tenantData, req.params.patientId);
            if (!patient) return res.status(404).json({ error: 'Paciente nao encontrado' });
            if (!canAccessPatient(req, req.tenantData, patient)) return res.status(403).json({ error: 'Sem acesso aos documentos deste paciente' });
            const doc = repo.findFileById(req.tenantData, req.params.fileId);
            if (!doc || String(doc.patientId) !== String(patient.id)) return res.status(404).json({ error: 'Arquivo nao encontrado' });

            const role = req.actorRole || middleware.resolveActorRole(req);
            const nextAllowIA = req.body.permitir_acesso_ia === true;
            const nextAllowClient = req.body.permitir_exibir_para_cliente === true;
            if (nextAllowIA !== doc.permitir_acesso_ia && role !== 'chefe') {
                return res.status(403).json({ error: 'Somente o chefe pode autorizar IA para este arquivo' });
            }
            updatePermissionFlags(doc, nextAllowIA, nextAllowClient);
            invalidateCache(req.tenantId, patient.id);
            logAccess(req.tenantData, doc, req, 'permission_update', {
                permitir_acesso_ia: doc.permitir_acesso_ia,
                permitir_exibir_para_cliente: doc.permitir_exibir_para_cliente
            });
            saveDB();
            res.json({ success: true, file: doc });
        }
    );

    app.patch(
        '/api/patients/:patientId/documents/:fileId',
        validateTenant,
        middleware.requireHttpsForFileRoutes,
        middleware.requireAuthenticatedActor,
        middleware.requirePermission('edit'),
        (req, res) => {
            repo.ensureCollections(req.tenantData);
            const patient = ensurePatient(req.tenantData, req.params.patientId);
            if (!patient) return res.status(404).json({ error: 'Paciente nao encontrado' });
            if (!canAccessPatient(req, req.tenantData, patient)) return res.status(403).json({ error: 'Sem acesso aos documentos deste paciente' });
            const doc = repo.findFileById(req.tenantData, req.params.fileId);
            if (!doc || String(doc.patientId) !== String(patient.id)) return res.status(404).json({ error: 'Arquivo nao encontrado' });
            if (doc.status === 'excluido_logico') return res.status(410).json({ error: 'Arquivo excluido' });

            const before = {
                originalName: doc.originalName,
                categoria: doc.categoria
            };
            const nextName = normalizeFileName(req.body.originalName || req.body.nome_arquivo || req.body.name, doc.originalName);
            const nextCategory = normalizeCategory(req.body.categoria, normalizeCategory(doc.categoria || 'geral'));

            doc.originalName = nextName;
            doc.categoria = nextCategory;
            doc.updatedAt = new Date().toISOString();
            invalidateCache(req.tenantId, doc.patientId);
            logAccess(req.tenantData, doc, req, 'metadata_update', {
                before,
                after: {
                    originalName: doc.originalName,
                    categoria: doc.categoria
                }
            });
            saveDB();
            res.json({ success: true, file: doc });
        }
    );

    app.patch(
        '/api/patients/:patientId/documents/:fileId/archive',
        validateTenant,
        middleware.requireHttpsForFileRoutes,
        middleware.requireAuthenticatedActor,
        middleware.requirePermission('archive'),
        (req, res) => {
            repo.ensureCollections(req.tenantData);
            const patient = ensurePatient(req.tenantData, req.params.patientId);
            if (!patient) return res.status(404).json({ error: 'Paciente nao encontrado' });
            if (!canAccessPatient(req, req.tenantData, patient)) return res.status(403).json({ error: 'Sem acesso aos documentos deste paciente' });
            const doc = repo.findFileById(req.tenantData, req.params.fileId);
            if (!doc || String(doc.patientId) !== String(patient.id)) return res.status(404).json({ error: 'Arquivo nao encontrado' });
            doc.status = 'arquivado';
            doc.archivedAt = new Date().toISOString();
            doc.updatedAt = new Date().toISOString();
            invalidateCache(req.tenantId, doc.patientId);
            logAccess(req.tenantData, doc, req, 'archive', { status: doc.status });
            saveDB();
            res.json({ success: true, file: doc });
        }
    );

    app.patch(
        '/api/patients/:patientId/documents/:fileId/unarchive',
        validateTenant,
        middleware.requireHttpsForFileRoutes,
        middleware.requireAuthenticatedActor,
        middleware.requirePermission('unarchive'),
        (req, res) => {
            repo.ensureCollections(req.tenantData);
            const patient = ensurePatient(req.tenantData, req.params.patientId);
            if (!patient) return res.status(404).json({ error: 'Paciente nao encontrado' });
            if (!canAccessPatient(req, req.tenantData, patient)) return res.status(403).json({ error: 'Sem acesso aos documentos deste paciente' });
            const doc = repo.findFileById(req.tenantData, req.params.fileId);
            if (!doc || String(doc.patientId) !== String(patient.id)) return res.status(404).json({ error: 'Arquivo nao encontrado' });
            doc.status = 'ativo';
            doc.archivedAt = null;
            doc.updatedAt = new Date().toISOString();
            invalidateCache(req.tenantId, doc.patientId);
            logAccess(req.tenantData, doc, req, 'unarchive', { status: doc.status });
            saveDB();
            res.json({ success: true, file: doc });
        }
    );

    app.delete(
        '/api/patients/:patientId/documents/:fileId',
        validateTenant,
        middleware.requireHttpsForFileRoutes,
        middleware.requireAuthenticatedActor,
        middleware.requirePermission('delete'),
        (req, res) => {
            repo.ensureCollections(req.tenantData);
            const patient = ensurePatient(req.tenantData, req.params.patientId);
            if (!patient) return res.status(404).json({ error: 'Paciente nao encontrado' });
            if (!canAccessPatient(req, req.tenantData, patient)) return res.status(403).json({ error: 'Sem acesso aos documentos deste paciente' });
            const doc = repo.findFileById(req.tenantData, req.params.fileId);
            if (!doc || String(doc.patientId) !== String(patient.id)) return res.status(404).json({ error: 'Arquivo nao encontrado' });
            doc.status = 'excluido_logico';
            doc.deletedAt = new Date().toISOString();
            doc.updatedAt = new Date().toISOString();
            invalidateCache(req.tenantId, doc.patientId);
            const deletedBy = req.authPayload.loginUser || req.authPayload.email || 'unknown';
            logAccess(req.tenantData, doc, req, 'soft_delete', {
                user: deletedBy,
                date: new Date().toLocaleDateString('pt-BR'),
                time: new Date().toLocaleTimeString('pt-BR')
            });
            saveDB();
            res.json({ success: true });
        }
    );

    app.get(
        '/api/patients/:patientId/documents/:fileId/signed-url',
        validateTenant,
        middleware.requireHttpsForFileRoutes,
        middleware.requireAuthenticatedActor,
        middleware.requirePermission('download'),
        (req, res) => {
            repo.ensureCollections(req.tenantData);
            const patient = ensurePatient(req.tenantData, req.params.patientId);
            if (!patient) return res.status(404).json({ error: 'Paciente nao encontrado' });
            if (!canAccessPatient(req, req.tenantData, patient)) return res.status(403).json({ error: 'Sem acesso aos documentos deste paciente' });
            const doc = repo.findFileById(req.tenantData, req.params.fileId);
            if (!doc || String(doc.patientId) !== String(patient.id)) return res.status(404).json({ error: 'Arquivo nao encontrado' });
            if (doc.status === 'excluido_logico') return res.status(410).json({ error: 'Arquivo excluido' });
            const token = middleware.signDownloadToken({
                tenantId: req.tenantId,
                patientId: doc.patientId,
                fileId: doc.id,
                ttlMs: Number(req.query.ttlMs || 5 * 60 * 1000)
            });
            logAccess(req.tenantData, doc, req, 'signed_url');
            saveDB();
            res.json({
                url: `/api/file-manager/download/${doc.id}?tenantId=${encodeURIComponent(req.tenantId)}&token=${encodeURIComponent(token)}`,
                expiresInMs: Number(req.query.ttlMs || 5 * 60 * 1000)
            });
        }
    );

    app.get(
        '/api/file-manager/download/:fileId',
        validateTenant,
        middleware.requireHttpsForFileRoutes,
        middleware.requireAuthenticatedActor,
        middleware.requirePermission('download'),
        (req, res) => {
            repo.ensureCollections(req.tenantData);
            const doc = repo.findFileById(req.tenantData, req.params.fileId);
            if (!doc) return res.status(404).json({ error: 'Arquivo nao encontrado' });
            const patient = ensurePatient(req.tenantData, doc.patientId);
            if (!patient || !canAccessPatient(req, req.tenantData, patient)) return res.status(403).json({ error: 'Sem acesso aos documentos deste paciente' });
            const payload = middleware.verifyDownloadToken(req.query.token);
            if (!payload) return res.status(403).json({ error: 'Token invalido ou expirado' });
            if (payload.fileId !== doc.id || payload.tenantId !== req.tenantId || String(payload.patientId) !== String(doc.patientId)) {
                return res.status(403).json({ error: 'Token incompativel' });
            }
            if (doc.status === 'excluido_logico') return res.status(410).json({ error: 'Arquivo excluido' });
            const buffer = storage.getBuffer(doc.storageKey);
            logAccess(req.tenantData, doc, req, 'download');
            saveDB();
            res.setHeader('Content-Type', doc.mimeType || 'application/octet-stream');
            res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(doc.originalName)}"`);
            res.send(buffer);
        }
    );

    app.get(
        '/api/file-manager/thumbnail/:fileId',
        validateTenant,
        middleware.requireHttpsForFileRoutes,
        middleware.requireAuthenticatedActor,
        middleware.requirePermission('download'),
        (req, res) => {
            repo.ensureCollections(req.tenantData);
            const doc = repo.findFileById(req.tenantData, req.params.fileId);
            if (!doc || !doc.thumbnailStorageKey) return res.status(404).json({ error: 'Thumbnail nao encontrada' });
            const patient = ensurePatient(req.tenantData, doc.patientId);
            if (!patient || !canAccessPatient(req, req.tenantData, patient)) return res.status(403).json({ error: 'Sem acesso aos documentos deste paciente' });
            const payload = middleware.verifyDownloadToken(req.query.token);
            if (!payload) return res.status(403).json({ error: 'Token invalido ou expirado' });
            if (payload.fileId !== doc.id || payload.tenantId !== req.tenantId || String(payload.patientId) !== String(doc.patientId)) {
                return res.status(403).json({ error: 'Token incompativel' });
            }
            const buffer = storage.getBuffer(doc.thumbnailStorageKey);
            logAccess(req.tenantData, doc, req, 'thumbnail');
            saveDB();
            res.setHeader('Content-Type', 'image/webp');
            res.send(buffer);
        }
    );

    app.get(
        '/api/ai/files/query/:patientId',
        validateTenant,
        middleware.requireHttpsForFileRoutes,
        middleware.requireAuthenticatedActor,
        middleware.requirePermission('ai_query'),
        (req, res) => {
            const patient = ensurePatient(req.tenantData, req.params.patientId);
            if (!patient) return res.status(404).json({ error: 'Paciente nao encontrado' });
            if (!canAccessPatient(req, req.tenantData, patient)) return res.status(403).json({ error: 'Sem acesso aos documentos deste paciente' });
            const data = consultar_arquivos_para_ia(req.tenantData, req.params.patientId);
            res.json({ files: data });
        }
    );

    app.get(
        '/api/ai/files/summary/:fileId',
        validateTenant,
        middleware.requireHttpsForFileRoutes,
        middleware.requireAuthenticatedActor,
        middleware.requirePermission('summary'),
        (req, res) => {
            try {
                const summary = resumir_documento_para_ia(req.tenantData, req.params.fileId, storage);
                const doc = repo.findFileById(req.tenantData, req.params.fileId);
                const patient = doc ? ensurePatient(req.tenantData, doc.patientId) : null;
                if (!doc || !patient || !canAccessPatient(req, req.tenantData, patient)) {
                    return res.status(403).json({ error: 'Sem acesso aos documentos deste paciente' });
                }
                if (doc) logAccess(req.tenantData, doc, req, 'ai_summary');
                saveDB();
                res.json({ success: true, summary });
            } catch (e) {
                res.status(400).json({ error: e.message || 'Falha ao resumir documento' });
            }
        }
    );

    app.get(
        '/api/ai/files/intent-search/:patientId',
        validateTenant,
        middleware.requireHttpsForFileRoutes,
        middleware.requireAuthenticatedActor,
        middleware.requirePermission('semantic_search'),
        (req, res) => {
            const text = String(req.query.q || '').trim();
            if (!text) return res.status(400).json({ error: 'Parametro q obrigatorio' });
            const patient = ensurePatient(req.tenantData, req.params.patientId);
            if (!patient) return res.status(404).json({ error: 'Paciente nao encontrado' });
            if (!canAccessPatient(req, req.tenantData, patient)) return res.status(403).json({ error: 'Sem acesso aos documentos deste paciente' });
            const result = buscarArquivoIAComFallback(req.tenantData, req.params.patientId, text);
            if (result.file) {
                const doc = repo.findFileById(req.tenantData, result.file.id);
                if (doc) {
                    logAccess(req.tenantData, doc, req, 'semantic_search', {
                        strategy: result.strategy,
                        confidence: result.confidence,
                        matchLevel: result.matchLevel
                    });
                    saveDB();
                }
            }
            res.json({
                ...result,
                guidance: result.matchLevel === 'alta' ?
                    'confirmar_antes_de_exibir'
                    : result.matchLevel === 'media' ?
                        'perguntar_se_era_este_arquivo'
                        : 'informar_nao_encontrado'
            });
        }
    );

    app.get(
        '/api/patients/:patientId/documents/access-logs',
        validateTenant,
        middleware.requireHttpsForFileRoutes,
        middleware.requireAuthenticatedActor,
        middleware.requirePermission('list'),
        (req, res) => {
            repo.ensureCollections(req.tenantData);
            const patient = ensurePatient(req.tenantData, req.params.patientId);
            if (!patient) return res.status(404).json({ error: 'Paciente nao encontrado' });
            if (!canAccessPatient(req, req.tenantData, patient)) return res.status(403).json({ error: 'Sem acesso aos documentos deste paciente' });
            const logs = (req.tenantData.fileAccessLogs || [])
                .filter(l => String(l.patientId) === String(req.params.patientId))
                .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
            res.json({ logs: logs.slice(0, 500) });
        }
    );

    app.get(
        '/api/file-manager/queue/metrics',
        validateTenant,
        middleware.requireHttpsForFileRoutes,
        middleware.requireAuthenticatedActor,
        middleware.requirePermission('list'),
        (req, res) => {
            res.json({ metrics: aiQueue ? aiQueue.metrics() : { queueSize: 0, running: 0, maxConcurrent: 0 } });
        }
    );
}

module.exports = {
    createFileDocumentsController
};
