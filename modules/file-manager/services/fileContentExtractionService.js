const { tokenize } = require('./fileEmbeddingService');
const { detectTypeByContent } = require('./fileProcessingService');

const OCR_MAX_BYTES = Number(process.env.FILE_OCR_MAX_MB || 6) * 1024 * 1024;

function sanitizeExtractedText(text) {
    const raw = String(text || '');
    return raw
        .replace(/\u0000/g, ' ')
        .replace(/[^\x09\x0A\x0D\x20-\x7E]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 20000);
}

function pickKeywords(text, max = 20) {
    const stop = new Set(['de', 'da', 'do', 'a', 'e', 'o', 'os', 'as', 'para', 'com', 'em', 'no', 'na', 'um', 'uma']);
    const freq = new Map();
    for (const token of tokenize(text)) {
        if (token.length < 3 || stop.has(token)) continue;
        freq.set(token, (freq.get(token) || 0) + 1);
    }
    return Array.from(freq.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, max)
        .map(([token]) => token);
}

function extractFromPdf(buffer) {
    const text = sanitizeExtractedText(buffer.toString('utf8'));
    return { text, method: 'pdf_text_fallback' };
}

function extractFromText(buffer) {
    return { text: sanitizeExtractedText(buffer.toString('utf8')), method: 'text_plain' };
}

function extractFromDicom(buffer) {
    const header = buffer.length > 132 && buffer.toString('ascii', 128, 132) === 'DICM' ? 'DICM' : 'UNKNOWN';
    return {
        text: sanitizeExtractedText(`DICOM_HEADER=${header}`),
        method: 'dicom_metadata'
    };
}

function extractFromImage(buffer) {
    if (buffer.length > OCR_MAX_BYTES) return { text: '', method: 'ocr_skipped_size_limit' };
    return { text: '', method: 'ocr_unavailable' };
}

function extractStructuredContent(doc, buffer) {
    const mime = String(doc.mimeType || '').toLowerCase();
    if (mime === 'application/pdf') return extractFromPdf(buffer);
    if (mime.startsWith('text/') || mime === 'application/json') return extractFromText(buffer);
    if (mime === 'application/dicom') return extractFromDicom(buffer);
    if (mime.startsWith('image/')) return extractFromImage(buffer);
    return { text: '', method: 'unsupported_type' };
}

function buildSemanticFields(doc, extractedText) {
    const type = detectTypeByContent(doc.mimeType, doc.originalName);
    const text = sanitizeExtractedText(extractedText);
    const resumo = text ? (text.length > 900 ? `${text.slice(0, 900)}...` : text) : `Arquivo ${type} sem texto extraivel.`;
    return {
        resumo_semantico: resumo,
        palavras_chave: pickKeywords(text),
        tipo_detectado_por_ia: type
    };
}

module.exports = {
    sanitizeExtractedText,
    extractStructuredContent,
    buildSemanticFields
};