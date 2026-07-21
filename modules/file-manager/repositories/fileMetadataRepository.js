function ensureCollections(tenantData) {
    if (!tenantData.fileDocuments) tenantData.fileDocuments = [];
    if (!tenantData.fileAccessLogs) tenantData.fileAccessLogs = [];
    if (!tenantData.fileEmbeddings) tenantData.fileEmbeddings = [];
    if (!tenantData.fileDocumentIndexes) {
        tenantData.fileDocumentIndexes = {
            byPatient: {},
            byCategory: {},
            byDate: []
        };
    }
}

function rebuildIndexes(tenantData) {
    ensureCollections(tenantData);
    const byPatient = {};
    const byCategory = {};
    const byDate = [];
    for (const doc of tenantData.fileDocuments) {
        if (!doc || doc.status === 'excluido_logico') continue;
        const patientId = String(doc.patientId || '');
        const category = String(doc.categoria || 'documento');
        if (!byPatient[patientId]) byPatient[patientId] = [];
        if (!byCategory[category]) byCategory[category] = [];
        byPatient[patientId].push(doc.id);
        byCategory[category].push(doc.id);
        byDate.push({ id: doc.id, uploadedAt: doc.uploadedAt || doc.createdAt || null });
    }
    byDate.sort((a, b) => new Date(b.uploadedAt || 0) - new Date(a.uploadedAt || 0));
    tenantData.fileDocumentIndexes = { byPatient, byCategory, byDate };
}

function insertFileDocument(tenantData, doc) {
    ensureCollections(tenantData);
    tenantData.fileDocuments.push(doc);
    rebuildIndexes(tenantData);
    return doc;
}

function findFileById(tenantData, fileId) {
    ensureCollections(tenantData);
    return tenantData.fileDocuments.find(d => d.id === fileId) || null;
}

function findLatestVersionByGroup(tenantData, versionGroupId) {
    ensureCollections(tenantData);
    return tenantData.fileDocuments
        .filter(d => d.versionGroupId === versionGroupId && d.status !== 'excluido_logico')
        .sort((a, b) => Number(b.version || 1) - Number(a.version || 1))[0] || null;
}

function listPatientFiles(tenantData, patientId, opts) {
    ensureCollections(tenantData);
    const page = Math.max(1, Number(opts.page || 1));
    const pageSize = Math.max(1, Math.min(100, Number(opts.pageSize || 20)));
    const categoria = opts.categoria ? String(opts.categoria).toLowerCase() : null;
    const status = opts.status ? String(opts.status) : 'ativo';

    let rows = tenantData.fileDocuments.filter(d => String(d.patientId) === String(patientId));
    if (categoria) rows = rows.filter(d => String(d.categoria || '').toLowerCase() === categoria);
    if (status !== 'all') rows = rows.filter(d => String(d.status || '') === status);
    rows = rows.sort((a, b) => new Date(b.uploadedAt || 0) - new Date(a.uploadedAt || 0));

    const total = rows.length;
    const start = (page - 1) * pageSize;
    const data = rows.slice(start, start + pageSize);
    return { page, pageSize, total, data };
}

function sanitizeDocForAi(doc) {
    return {
        id: doc.id,
        patientId: doc.patientId,
        categoria: doc.categoria,
        fileType: doc.fileType,
        originalName: doc.originalName,
        size: doc.size,
        uploadedAt: doc.uploadedAt,
        status: doc.status,
        permitir_acesso_ia: !!doc.permitir_acesso_ia,
        permitir_exibir_para_cliente: !!doc.permitir_exibir_para_cliente,
        resumo_semantico: doc.resumo_semantico || '',
        palavras_chave: Array.isArray(doc.palavras_chave) ? doc.palavras_chave : [],
        tipo_detectado_por_ia: doc.tipo_detectado_por_ia || null,
        status_processamento: doc.status_processamento || 'pendente'
    };
}

function upsertEmbedding(tenantData, record) {
    ensureCollections(tenantData);
    const idx = tenantData.fileEmbeddings.findIndex(e => e.fileId === record.fileId);
    if (idx >= 0) tenantData.fileEmbeddings[idx] = { ...tenantData.fileEmbeddings[idx], ...record };
    else tenantData.fileEmbeddings.push(record);
}

function listEmbeddingsByPatient(tenantData, patientId) {
    ensureCollections(tenantData);
    return (tenantData.fileEmbeddings || []).filter(e => String(e.patientId) === String(patientId));
}

function appendAccessLog(tenantData, entry) {
    ensureCollections(tenantData);
    tenantData.fileAccessLogs.push({
        id: entry.id,
        fileId: entry.fileId,
        patientId: entry.patientId,
        action: entry.action,
        actorRole: entry.actorRole,
        actor: entry.actor,
        createdAt: entry.createdAt,
        details: entry.details || {}
    });
    if (tenantData.fileAccessLogs.length > 12000) {
        tenantData.fileAccessLogs = tenantData.fileAccessLogs.slice(-12000);
    }
}

module.exports = {
    ensureCollections,
    rebuildIndexes,
    insertFileDocument,
    findFileById,
    findLatestVersionByGroup,
    listPatientFiles,
    appendAccessLog,
    sanitizeDocForAi,
    upsertEmbedding,
    listEmbeddingsByPatient
};