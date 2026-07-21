const repo = require('../repositories/fileMetadataRepository');
const { summarizeTextFromBuffer } = require('./fileProcessingService');
const { buscar_arquivo_por_intencao } = require('./fileSemanticSearchService');

function consultar_arquivos_para_ia(tenantData, patientId) {
    const all = tenantData.fileDocuments || [];
    return all
        .filter(doc => String(doc.patientId) === String(patientId))
        .filter(doc => doc.status === 'ativo' || doc.status === 'arquivado')
        .filter(doc => doc.permitir_acesso_ia === true)
        .map(repo.sanitizeDocForAi);
}

function resumir_documento_para_ia(tenantData, fileId, storage) {
    const doc = repo.findFileById(tenantData, fileId);
    if (!doc) throw new Error('Arquivo nao encontrado');
    if (!doc.permitir_acesso_ia) throw new Error('Acesso da IA nao permitido para este arquivo');
    if (doc.status !== 'ativo' && doc.status !== 'arquivado') throw new Error('Arquivo indisponivel');

    if (doc.resumo_semantico) {
        return {
            id: doc.id,
            resumo: doc.resumo_semantico,
            permitir_exibir_para_cliente: !!doc.permitir_exibir_para_cliente
        };
    }

    const mime = String(doc.mimeType || '');
    if (!['text/plain', 'application/json', 'text/csv'].includes(mime)) {
        return {
            id: doc.id,
            resumo: 'Resumo automatico indisponivel para este tipo de arquivo.',
            permitir_exibir_para_cliente: !!doc.permitir_exibir_para_cliente
        };
    }
    const buffer = storage.getBuffer(doc.storageKey);
    const resumo = summarizeTextFromBuffer(buffer);
    return {
        id: doc.id,
        resumo,
        permitir_exibir_para_cliente: !!doc.permitir_exibir_para_cliente
    };
}

function buscarArquivoIAComFallback(tenantData, patientId, textoDoCliente) {
    return buscar_arquivo_por_intencao(tenantData, patientId, textoDoCliente);
}

module.exports = {
    consultar_arquivos_para_ia,
    resumir_documento_para_ia,
    buscarArquivoIAComFallback
};
