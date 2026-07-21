'use strict';
const path = require('path');

const ALLOWED_TYPES = new Map([
    ['image/jpeg',      [0xFF, 0xD8, 0xFF]],
    ['image/png',       [0x89, 0x50, 0x4E, 0x47]],
    ['image/webp',      [0x52, 0x49, 0x46, 0x46]],
    ['application/pdf', [0x25, 0x50, 0x44, 0x46]],
    ['image/gif',       [0x47, 0x49, 0x46]]
]);

const ALLOWED_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.pdf', '.txt', '.csv', '.xlsx', '.docx']);
const MAX_SIZE = 10 * 1024 * 1024;

function detectMagicBytes(buffer) {
    for (const [mime, magic] of ALLOWED_TYPES) {
        const matches = magic.every((byte, i) => buffer[i] === byte);
        if (matches) return mime;
    }
    return null;
}

async function validateUploadedFile(req, res, next) {
    const file = req.file || (req.files && req.files[0]);
    if (!file) return next();

    if (file.size > MAX_SIZE) {
        return res.status(400).json({ error: 'file_too_large', maxMB: 10 });
    }

    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
        return res.status(400).json({ error: 'file_type_not_allowed', extension: ext });
    }

    try {
        const fs = require('fs');
        const fd = fs.openSync(file.path, 'r');
        const headerBuffer = Buffer.alloc(8);
        fs.readSync(fd, headerBuffer, 0, 8, 0);
        fs.closeSync(fd);

        const skipMagic = ['.txt', '.csv', '.xlsx', '.docx'].includes(ext);
        if (!skipMagic) {
            const detected = detectMagicBytes(headerBuffer);
            if (!detected) {
                try { fs.unlinkSync(file.path); } catch (_) {}
                return res.status(400).json({ error: 'file_content_invalid', message: 'Conteudo do arquivo nao corresponde ao tipo declarado' });
            }
            file.detectedMimeType = detected;
        }
    } catch (e) {
        return res.status(500).json({ error: 'file_validation_error' });
    }

    next();
}

module.exports = { validateUploadedFile };
