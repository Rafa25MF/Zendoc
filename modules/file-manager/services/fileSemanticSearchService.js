const repo = require('../repositories/fileMetadataRepository');
const { vectorizeText, cosineSimilarity } = require('./fileEmbeddingService');

const HIGH_THRESHOLD = Number(process.env.FILE_SEMANTIC_HIGH || 0.74);
const MEDIUM_THRESHOLD = Number(process.env.FILE_SEMANTIC_MEDIUM || 0.58);

function normalizeName(value) {
    return String(value || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
}

function buscar_arquivo_por_intencao(tenantData, patientId, textoDoCliente) {
    const files = (tenantData.fileDocuments || [])
        .filter(doc => String(doc.patientId) === String(patientId))
        .filter(doc => doc.status !== 'excluido_logico')
        .filter(doc => doc.permitir_acesso_ia === true);

    const q = normalizeName(textoDoCliente);
    const byName = files.find(doc => normalizeName(doc.originalName).includes(q));
    if (byName) {
        return {
            strategy: 'nome',
            confidence: 0.99,
            matchLevel: 'alta',
            file: repo.sanitizeDocForAi(byName)
        };
    }

    const queryEmbedding = vectorizeText(textoDoCliente);
    const embeddings = repo.listEmbeddingsByPatient(tenantData, patientId);
    let best = { score: 0, item: null };
    for (const emb of embeddings) {
        const score = cosineSimilarity(queryEmbedding, emb.vector || []);
        if (score > best.score) best = { score, item: emb };
    }
    if (!best.item) return { strategy: 'semantica', confidence: 0, matchLevel: 'baixa', file: null };

    const doc = repo.findFileById(tenantData, best.item.fileId);
    if (!doc || doc.permitir_acesso_ia !== true || doc.status === 'excluido_logico') {
        return { strategy: 'semantica', confidence: 0, matchLevel: 'baixa', file: null };
    }
    const matchLevel = best.score >= HIGH_THRESHOLD ? 'alta' : best.score >= MEDIUM_THRESHOLD ? 'media' : 'baixa';
    return {
        strategy: 'semantica',
        confidence: Number(best.score.toFixed(4)),
        matchLevel,
        file: repo.sanitizeDocForAi(doc)
    };
}

module.exports = {
    buscar_arquivo_por_intencao,
    HIGH_THRESHOLD,
    MEDIUM_THRESHOLD
};