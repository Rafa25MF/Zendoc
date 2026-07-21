const path = require('path');
const { LocalEncryptedStorage } = require(path.join(process.cwd(), 'modules', 'file-manager', 'storage', 'localEncryptedStorage'));
const fileRepo = require(path.join(process.cwd(), 'modules', 'file-manager', 'repositories', 'fileMetadataRepository'));
const { createScheduledSendModel } = require('../models/ScheduledSend.model');

function normalizePhone(value) {
    return String(value || '').replace(/\D/g, '').trim();
}

function createFunnelSchedulerService(options) {
    const uuidv4 = options.uuidv4 || (() => `sched-${Date.now()}`);
    const saveDB = options.saveDB || (() => {});
    const aiService = options.aiService;
    const conversationService = options.conversationService;
    const auditService = options.auditService;
    const storageRoot = options.storageRoot || path.join(process.cwd(), 'uploads', 'file-manager');
    const storage = options.storage || new LocalEncryptedStorage(storageRoot);
    const whatsappProvider = options.whatsappProvider;
    const fileSearchService = options.fileSearchService;

    function ensureCollections(tenantData) {
        if (!Array.isArray(tenantData.funnelScheduledSends)) tenantData.funnelScheduledSends = [];
        if (!Array.isArray(tenantData.funnelFileConsents)) tenantData.funnelFileConsents = [];
        if (!tenantData.funnelSettings) {
            tenantData.funnelSettings = {
                allowAiFileRead: false,
                allowEmojis: true,
                resumeHours: Number(process.env.FUNNEL_RESUME_HOURS || 24),
                maxResumeAttempts: Number(process.env.FUNNEL_MAX_RESUME_ATTEMPTS || 3),
                dedupeHours: 24
            };
        }
    }

    function getPatient(tenantData, patientId) {
        return (tenantData.patients || []).find((p) => String(p.id) === String(patientId) || normalizePhone(p.phone) === normalizePhone(patientId)) || null;
    }

    function getFile(tenantData, fileId) {
        fileRepo.ensureCollections(tenantData);
        return fileRepo.findFileById(tenantData, fileId);
    }

    function hasConsent(tenantData, patientId, fileId) {
        ensureCollections(tenantData);
        return (tenantData.funnelFileConsents || []).some((c) => String(c.patient_id) === String(patientId) && String(c.file_id) === String(fileId));
    }

    function requiresConsent(doc) {
        const category = String(doc.categoria || '').toLowerCase();
        return ['documento', 'pdf', 'raio-x', 'imagem', 'planilha', 'texto'].includes(category);
    }

    function isDuplicateTemplate(conversation, templateKey, dedupeHours) {
        if (!conversation.last_sent_templates || !templateKey) return false;
        const last = conversation.last_sent_templates[templateKey];
        if (!last) return false;
        const diff = Date.now() - new Date(last).getTime();
        return diff < dedupeHours * 3600000;
    }

    function scheduleSend(req, payload) {
        ensureCollections(req.tenantData);
        const patient = getPatient(req.tenantData, payload.patient_id);
        if (!patient) {
            const err = new Error('Paciente nao encontrado');
            err.status = 404;
            throw err;
        }
        const doc = getFile(req.tenantData, payload.file_id);
        if (!doc) {
            const err = new Error('Arquivo nao encontrado');
            err.status = 404;
            throw err;
        }
        const scheduledAt = new Date(payload.scheduled_at || '');
        if (!scheduledAt || Number.isNaN(scheduledAt.getTime())) {
            const err = new Error('Data de agendamento invalida');
            err.status = 400;
            throw err;
        }
        if (scheduledAt.getTime() < Date.now() - 5000) {
            const err = new Error('Agendamento precisa ser no futuro');
            err.status = 400;
            throw err;
        }

        const templateKey = payload.message_template?.key || `file:${doc.id}`;
        const conversation = conversationService.findConversation(req.tenantData, patient.id, patient.phone) || null;
        if (conversation && isDuplicateTemplate(conversation, templateKey, req.tenantData.funnelSettings.dedupeHours || 24)) {
            const err = new Error('Template ja enviado para este paciente nas ultimas 24h');
            err.status = 409;
            throw err;
        }

        const row = createScheduledSendModel({
            id: uuidv4(),
            clinic_id: req.tenantData.clinicId || null,
            patient_id: patient.id,
            file_id: doc.id,
            scheduled_at: scheduledAt.toISOString(),
            message_template: payload.message_template || null,
            message_final: payload.message_template?.message || payload.message || null,
            generate_by_ai: payload.generate_by_ai === true,
            created_by: payload.created_by || req.actor.userId || null
        });
        if (requiresConsent(doc) && !hasConsent(req.tenantData, patient.id, doc.id)) {
            row.status = 'waiting_consent';
        }
        req.tenantData.funnelScheduledSends.unshift(row);
        saveDB();
        return row;
    }

    async function generateMessageIfNeeded(tenantData, row, patient, doc) {
        if (!row.generate_by_ai || row.message_final) return row.message_final;
        const tone = tenantData.aiConfig?.tone || 'friendly';
        let contextSnippet = '';
        if (tenantData.funnelSettings.allowAiFileRead === true && doc.permitir_acesso_ia === true && fileSearchService?.ensureTextIndex) {
            try {
                const indexed = await fileSearchService.ensureTextIndex(doc, {
                    tenantData,
                    forAI: true,
                    clinicAllowAI: true
                });
                if (indexed) contextSnippet = String(indexed).slice(0, 800);
            } catch (_) {}
        }
        const fallback = `Ola, ${patient.name || 'Paciente'}. Segue o arquivo ${doc.originalName}. Se precisar, posso ajudar com seu agendamento.`;
        const generated = await aiService.generateFileMessage(tenantData, {
            fileName: doc.originalName,
            patientName: patient.name,
            clinicTone: tone,
            allowEmojis: tenantData.funnelSettings.allowEmojis !== false,
            fallback,
            context: contextSnippet
        });
        row.message_final = generated.text;
        row.message_template = row.message_template || { key: `file:${doc.id}`, source: generated.source, message: row.message_final };
        row.updated_at = new Date().toISOString();
        saveDB();
        return row.message_final;
    }

    async function sendScheduledItem(tenantId, tenantData, row, options = {}) {
        ensureCollections(tenantData);
        const patient = getPatient(tenantData, row.patient_id);
        if (!patient) throw new Error('Paciente nao encontrado');
        const doc = getFile(tenantData, row.file_id);
        if (!doc) throw new Error('Arquivo nao encontrado');
        if (doc.status === 'excluido_logico') throw new Error('Arquivo indisponivel');
        if (requiresConsent(doc) && !hasConsent(tenantData, patient.id, doc.id)) {
            throw new Error('Consentimento pendente para envio deste arquivo');
        }
        const message = await generateMessageIfNeeded(tenantData, row, patient, doc);
        const buffer = storage.getBuffer(doc.storageKey);
        const mimeType = doc.mimeType || doc.fileType || 'application/octet-stream';
        await whatsappProvider.sendMedia(tenantId, patient.phone, {
            mimeType,
            data: buffer.toString('base64'),
            fileName: doc.originalName || 'arquivo',
            caption: message || ''
        });
        fileRepo.appendAccessLog(tenantData, {
            id: uuidv4(),
            fileId: doc.id,
            patientId: doc.patientId,
            action: 'send',
            actorRole: options.actorRole || 'system',
            actor: options.actorName || 'system',
            createdAt: new Date().toISOString(),
            details: { ai_viewed: false }
        });
        row.status = 'sent';
        row.sent_at = new Date().toISOString();
        row.updated_at = row.sent_at;
        row.last_error = null;
        conversationService.updateLastTemplateSent(tenantData, patient.id, row.message_template.key || `file:${doc.id}`, row.sent_at, patient.phone);
        saveDB();
        auditService?.create?.('funnel_file_sent', {
            tenantData,
            user: { userId: options.actorId || row.created_by || null },
            target: { type: 'file', id: doc.id },
            details: {
                patient_id: patient.id,
                scheduled_id: row.id
            }
        });
        return row;
    }

    async function processDueSends(tenantId, tenantData, now = new Date()) {
        ensureCollections(tenantData);
        const nowTs = now.getTime();
        const pending = (tenantData.funnelScheduledSends || []).filter((row) => {
            if (row.status !== 'pending') return false;
            const ts = new Date(row.scheduled_at || 0).getTime();
            return ts && ts <= nowTs;
        });
        const results = [];
        for (const row of pending) {
            try {
                row.status = 'processing';
                row.updated_at = new Date().toISOString();
                row.attempts = Number(row.attempts || 0) + 1;
                await sendScheduledItem(tenantId, tenantData, row);
                results.push({ id: row.id, status: 'sent' });
            } catch (error) {
                const limit = Number(process.env.FUNNEL_RETRY_LIMIT || 3);
                if (row.attempts < limit) {
                    const backoffMs = Math.min(60 * 60 * 1000, Math.pow(2, row.attempts) * 1000);
                    row.status = 'pending';
                    row.scheduled_at = new Date(Date.now() + backoffMs).toISOString();
                    row.last_error = error.message;
                } else {
                    row.status = 'failed';
                    row.last_error = error.message;
                }
                row.updated_at = new Date().toISOString();
                saveDB();
                results.push({ id: row.id, status: row.status, error: error.message });
            }
        }
        return results;
    }

    function listScheduled(req, patientId) {
        ensureCollections(req.tenantData);
        const rows = (req.tenantData.funnelScheduledSends || []).filter((row) => {
            if (!patientId) return true;
            return String(row.patient_id) === String(patientId);
        });
        return rows.sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
    }

    function cancelScheduled(req, id) {
        ensureCollections(req.tenantData);
        const row = (req.tenantData.funnelScheduledSends || []).find((r) => String(r.id) === String(id));
        if (!row) {
            const err = new Error('Agendamento nao encontrado');
            err.status = 404;
            throw err;
        }
        row.status = 'cancelled';
        row.updated_at = new Date().toISOString();
        saveDB();
        return row;
    }

    return {
        ensureCollections,
        scheduleSend,
        listScheduled,
        cancelScheduled,
        processDueSends,
        sendScheduledItem,
        hasConsent
    };
}

module.exports = {
    createFunnelSchedulerService
};

