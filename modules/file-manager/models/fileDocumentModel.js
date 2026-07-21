const { randomUUID: uuidv4 } = require('crypto');

function createFileDocumentModel(input) {
    const now = new Date().toISOString();
    const id = input.id || uuidv4();
    const patientId = String(input.patientId || '');
    const categoria = String(input.categoria || 'geral').trim().toLowerCase();
    const permitirAcessoIA = !!input.permitir_acesso_ia;
    const permitirExibirParaCliente = !!input.permitir_exibir_para_cliente;

    return {
        id,
        patientId,
        tenantId: String(input.tenantId || ''),
        fileType: String(input.fileType || input.mimeType || 'application/octet-stream'),
        mimeType: String(input.mimeType || 'application/octet-stream'),
        originalName: String(input.originalName || ''),
        hash: String(input.hash || ''),
        size: Number(input.size || 0),
        secureUrl: String(input.secureUrl || ''),
        uploadedAt: input.uploadedAt || now,
        categoria,
        status: String(input.status || 'ativo'),
        version: Number(input.version || 1),
        versionGroupId: String(input.versionGroupId || id),
        storageKey: String(input.storageKey || ''),
        thumbnailStorageKey: input.thumbnailStorageKey ? String(input.thumbnailStorageKey) : null,
        permitir_acesso_ia: permitirAcessoIA,
        allowed_for_ai: permitirAcessoIA,
        permitir_exibir_para_cliente: permitirExibirParaCliente,
        ia_autorizada: permitirAcessoIA,
        visivel_para_cliente: permitirExibirParaCliente,
        iaAutorizada: permitirAcessoIA,
        visivelParaCliente: permitirExibirParaCliente,
        iaResumoCache: input.iaResumoCache || null,
        resumo_semantico: input.resumo_semantico || '',
        palavras_chave: Array.isArray(input.palavras_chave) ? input.palavras_chave : [],
        tipo_detectado_por_ia: input.tipo_detectado_por_ia || null,
        embedding_id: input.embedding_id || null,
        data_processamento_ia: input.data_processamento_ia || null,
        status_processamento: input.status_processamento || 'pendente',
        text_index: input.text_index || '',
        text_indexed: input.text_indexed === true,
        text_indexed_at: input.text_indexed_at || null,
        text_index_source: input.text_index_source || null,
        archivedAt: input.archivedAt || null,
        deletedAt: input.deletedAt || null,
        createdAt: input.createdAt || now,
        updatedAt: input.updatedAt || now,
        uploadedById: input.uploadedById ? String(input.uploadedById) : null,
        uploadedByRole: input.uploadedByRole ? String(input.uploadedByRole) : null,
        uploadedByName: input.uploadedByName ? String(input.uploadedByName) : ''
    };
}

function updatePermissionFlags(doc, allowIA, allowClient) {
    const ia = !!allowIA;
    const client = !!allowClient;
    doc.permitir_acesso_ia = ia;
    doc.allowed_for_ai = ia;
    doc.permitir_exibir_para_cliente = client;
    doc.ia_autorizada = ia;
    doc.visivel_para_cliente = client;
    doc.iaAutorizada = ia;
    doc.visivelParaCliente = client;
    doc.updatedAt = new Date().toISOString();
    return doc;
}

module.exports = {
    createFileDocumentModel,
    updatePermissionFlags
};
