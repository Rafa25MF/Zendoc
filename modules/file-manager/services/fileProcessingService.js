const path = require('path');
const crypto = require('crypto');

let sharp = null;
try { sharp = require('sharp'); } catch (_) {}

const DEFAULT_MAX_FILE_SIZE_MB = Number(process.env.FILE_MAX_SIZE_MB || 15);

const ALLOWED_MIME = new Set([
    'image/png',
    'image/jpeg',
    'image/webp',
    'application/pdf',
    'application/dicom',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'text/plain',
    'text/csv',
    'application/json'
]);

function detectMimeFromMagic(buffer, fallbackMime) {
    if (!buffer || buffer.length < 4) return fallbackMime || 'application/octet-stream';
    const hex = buffer.subarray(0, 12).toString('hex');
    if (hex.startsWith('89504e470d0a1a0a')) return 'image/png';
    if (hex.startsWith('ffd8ff')) return 'image/jpeg';
    if (hex.startsWith('25504446')) return 'application/pdf';
    if (hex.startsWith('52494646') && buffer.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
    if (buffer.length > 132 && buffer.toString('ascii', 128, 132) === 'DICM') return 'application/dicom';
    if (hex.startsWith('d0cf11e0a1b11ae1')) return fallbackMime || 'application/msword';
    if (hex.startsWith('504b0304')) return fallbackMime || 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    const asciiStart = buffer.subarray(0, 512).toString('utf8').trim();
    if (asciiStart.startsWith('{') || asciiStart.startsWith('[')) return 'application/json';
    if (/^[\x09\x0A\x0D\x20-\x7E]+$/.test(buffer.subarray(0, 128).toString('latin1'))) {
        return fallbackMime || 'text/plain';
    }
    return fallbackMime || 'application/octet-stream';
}

function detectMaliciousContent(buffer) {
    const sample = buffer.subarray(0, 8192).toString('utf8').toLowerCase();
    const patterns = ['<script', '<php', 'powershell -enc', 'cmd.exe /c', 'eval(base64_decode'];
    for (const p of patterns) {
        if (sample.includes(p)) return { blocked: true, reason: `Assinatura maliciosa detectada: ${p}` };
    }
    return { blocked: false };
}

function detectCategoryFromMime(mimeType) {
    const mime = String(mimeType || '').toLowerCase();
    if (mime === 'application/pdf') return 'pdf';
    if (mime === 'application/dicom') return 'raio-x';
    if (mime === 'application/msword' || mime.includes('wordprocessingml')) return 'documento';
    if (mime === 'application/vnd.ms-excel' || mime.includes('spreadsheetml')) return 'planilha';
    if (mime.startsWith('image/jpeg') || mime.startsWith('image/png') || mime.startsWith('image/webp')) return 'imagem';
    if (mime.startsWith('text/')) return 'texto';
    return 'documento';
}

function detectTypeByContent(mimeType, originalName) {
    const category = detectCategoryFromMime(mimeType);
    const name = String(originalName || '').toLowerCase();
    if (category === 'raio-x') return 'raio_x_dicom';
    if (name.includes('raio') || name.includes('rx') || name.includes('panoram')) return 'raio_x';
    if (category === 'pdf') return 'pdf';
    if (category === 'imagem') return 'imagem_clinica';
    if (category === 'planilha') return 'planilha';
    if (category === 'texto') return 'texto';
    return 'documento';
}

async function processUploadBuffer(file) {
    const originalBuffer = file.buffer;
    const size = Number(originalBuffer.length || 0);
    const maxBytes = DEFAULT_MAX_FILE_SIZE_MB * 1024 * 1024;
    if (size > maxBytes) throw new Error(`Arquivo acima do limite permitido (${DEFAULT_MAX_FILE_SIZE_MB}MB).`);

    const realMime = detectMimeFromMagic(originalBuffer, file.mimetype);
    if (!ALLOWED_MIME.has(realMime)) throw new Error(`Tipo de arquivo nao permitido: ${realMime}`);

    const malicious = detectMaliciousContent(originalBuffer);
    if (malicious.blocked) throw new Error(malicious.reason);

    const hash = crypto.createHash('sha256').update(originalBuffer).digest('hex');
    const ext = path.extname(file.originalname || '').replace('.', '').toLowerCase() || defaultExtension(realMime);

    let optimizedBuffer = originalBuffer;
    let thumbnailBuffer = null;
    if (realMime.startsWith('image/') && sharp) {
        try {
            optimizedBuffer = await sharp(originalBuffer).rotate().jpeg({ quality: 78, mozjpeg: true }).toBuffer();
            thumbnailBuffer = await sharp(originalBuffer)
                .rotate()
                .resize({ width: 280, height: 280, fit: 'inside', withoutEnlargement: true })
                .webp({ quality: 75 })
                .toBuffer();
        } catch (_) {
            optimizedBuffer = originalBuffer;
            thumbnailBuffer = null;
        }
    }

    const category = detectCategoryFromMime(realMime);
    return {
        hash,
        ext,
        realMime,
        category,
        detectedType: detectTypeByContent(realMime, file.originalname),
        originalSize: size,
        optimizedBuffer,
        thumbnailBuffer
    };
}

function defaultExtension(mimeType) {
    if (mimeType === 'image/png') return 'png';
    if (mimeType === 'image/jpeg') return 'jpg';
    if (mimeType === 'image/webp') return 'webp';
    if (mimeType === 'application/pdf') return 'pdf';
    if (mimeType === 'application/dicom') return 'dcm';
    if (mimeType === 'application/msword') return 'doc';
    if (mimeType.includes('wordprocessingml')) return 'docx';
    if (mimeType === 'application/vnd.ms-excel') return 'xls';
    if (mimeType.includes('spreadsheetml')) return 'xlsx';
    if (mimeType === 'application/json') return 'json';
    if (mimeType === 'text/csv') return 'csv';
    if (mimeType === 'text/plain') return 'txt';
    return 'bin';
}

function summarizeTextFromBuffer(buffer) {
    const text = String(buffer.toString('utf8') || '').trim();
    if (!text) return 'Documento sem conteudo textual.';
    const compact = text.replace(/\s+/g, ' ');
    return compact.length > 1200 ? `${compact.slice(0, 1200)}...` : compact;
}

module.exports = {
    processUploadBuffer,
    summarizeTextFromBuffer,
    detectMimeFromMagic,
    detectCategoryFromMime,
    detectTypeByContent
};