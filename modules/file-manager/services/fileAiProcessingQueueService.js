const { randomUUID: uuidv4 } = require('crypto');
const repo = require('../repositories/fileMetadataRepository');
const { extractStructuredContent, buildSemanticFields } = require('./fileContentExtractionService');
const { vectorizeText } = require('./fileEmbeddingService');

function createFileAiProcessingQueueService(deps) {
    const { getTenantData, storage, saveDB, maxConcurrent = Number(process.env.FILE_AI_MAX_CONCURRENT || 2) } = deps;
    const queue = [];
    let running = 0;

    function enqueue(job) {
        queue.push({
            id: uuidv4(),
            tenantId: job.tenantId,
            patientId: String(job.patientId),
            fileId: String(job.fileId),
            createdAt: new Date().toISOString()
        });
        processNext();
    }

    function processNext() {
        while (running < maxConcurrent && queue.length > 0) {
            const job = queue.shift();
            running += 1;
            handleJob(job)
                .catch(() => {})
                .finally(() => {
                    running -= 1;
                    processNext();
                });
        }
    }

    async function handleJob(job) {
        const tenantData = getTenantData(job.tenantId);
        if (!tenantData) return;
        repo.ensureCollections(tenantData);
        const doc = repo.findFileById(tenantData, job.fileId);
        if (!doc || doc.status === 'excluido_logico') return;

        doc.status_processamento = 'processando';
        doc.updatedAt = new Date().toISOString();
        saveDB();

        try {
            const buffer = storage.getBuffer(doc.storageKey);
            const extraction = extractStructuredContent(doc, buffer);
            const semantic = buildSemanticFields(doc, extraction.text);
            const vectorText = `${doc.originalName || ''} ${semantic.tipo_detectado_por_ia || ''} ${semantic.resumo_semantico || ''} ${(semantic.palavras_chave || []).join(' ')}`;
            const vector = vectorizeText(vectorText);
            const embeddingId = uuidv4();

            repo.upsertEmbedding(tenantData, {
                id: embeddingId,
                tenantId: job.tenantId,
                patientId: doc.patientId,
                fileId: doc.id,
                vector,
                createdAt: new Date().toISOString()
            });

            doc.resumo_semantico = semantic.resumo_semantico;
            doc.palavras_chave = semantic.palavras_chave;
            doc.tipo_detectado_por_ia = semantic.tipo_detectado_por_ia;
            doc.embedding_id = embeddingId;
            doc.data_processamento_ia = new Date().toISOString();
            doc.status_processamento = 'processado';
            doc.updatedAt = new Date().toISOString();

            repo.appendAccessLog(tenantData, {
                id: uuidv4(),
                fileId: doc.id,
                patientId: doc.patientId,
                action: 'ai_interpretation',
                actorRole: 'ia',
                actor: 'file-ai-worker',
                createdAt: new Date().toISOString(),
                details: {
                    method: extraction.method,
                    status_processamento: doc.status_processamento
                }
            });
        } catch (e) {
            doc.status_processamento = 'erro';
            doc.updatedAt = new Date().toISOString();
            repo.appendAccessLog(tenantData, {
                id: uuidv4(),
                fileId: doc.id,
                patientId: doc.patientId,
                action: 'ai_interpretation_error',
                actorRole: 'ia',
                actor: 'file-ai-worker',
                createdAt: new Date().toISOString(),
                details: { error: e.message || 'processing_error' }
            });
        }
        saveDB();
    }

    return {
        enqueue,
        metrics: () => ({ queueSize: queue.length, running, maxConcurrent })
    };
}

module.exports = {
    createFileAiProcessingQueueService
};
