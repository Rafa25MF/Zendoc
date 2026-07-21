'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/**
 * Verifica integridade de um arquivo de backup.
 * @returns { ok: boolean, reason?: string, checksum?: string, sizeBytes?: number, tenantCount?: number }
 */
function verifyBackupFile(filePath) {
    if (!fs.existsSync(filePath)) {
        return { ok: false, reason: 'file_not_found' };
    }

    const stats = fs.statSync(filePath);
    const MIN_SIZE = 100; // bytes minimos para ser valido

    if (stats.size < MIN_SIZE) {
        return { ok: false, reason: 'file_too_small', sizeBytes: stats.size };
    }

    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.json') {
        try {
            const content = fs.readFileSync(filePath, 'utf8');
            const parsed = JSON.parse(content);
            if (!parsed || typeof parsed !== 'object') {
                return { ok: false, reason: 'json_invalid_structure' };
            }
            if (!parsed.tenants || typeof parsed.tenants !== 'object') {
                return { ok: false, reason: 'json_missing_tenants_key' };
            }
        } catch (e) {
            return { ok: false, reason: 'json_parse_error', error: e.message };
        }
    }

    const fileBuffer = fs.readFileSync(filePath);
    const checksum = crypto.createHash('sha256').update(fileBuffer).digest('hex');

    return {
        ok: true,
        sizeBytes: stats.size,
        checksum,
        tenantCount: null
    };
}

function saveChecksum(filePath, checksum) {
    fs.writeFileSync(filePath + '.sha256', checksum);
}

function verifyChecksum(filePath) {
    const checksumFile = filePath + '.sha256';
    if (!fs.existsSync(checksumFile)) return { ok: false, reason: 'no_checksum_file' };
    const expected = fs.readFileSync(checksumFile, 'utf8').trim();
    const fileBuffer = fs.readFileSync(filePath);
    const actual = crypto.createHash('sha256').update(fileBuffer).digest('hex');
    return { ok: expected === actual, expected, actual };
}

module.exports = { verifyBackupFile, saveChecksum, verifyChecksum };
