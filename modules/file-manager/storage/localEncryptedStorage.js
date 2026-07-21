const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function resolveEncKey() {
    const raw = process.env.STORAGE_MASTER_KEY || process.env.FILE_ENCRYPTION_KEY || process.env.JWT_SECRET || 'zendoc-files-default-key';
    return crypto.createHash('sha256').update(String(raw)).digest();
}

function encryptBuffer(buffer) {
    const key = resolveEncKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(buffer), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([iv, tag, encrypted]);
}

function decryptBuffer(encryptedBuffer) {
    const key = resolveEncKey();
    const iv = encryptedBuffer.subarray(0, 12);
    const tag = encryptedBuffer.subarray(12, 28);
    const data = encryptedBuffer.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]);
}

function ensureDir(dirPath) {
    if (!fs.existsSync(dirPath)) fs.mkdirSync(dirPath, { recursive: true });
}

class LocalEncryptedStorage {
    constructor(baseDir) {
        this.baseDir = baseDir;
        ensureDir(baseDir);
    }

    fullPath(storageKey) {
        return path.join(this.baseDir, storageKey);
    }

    putBuffer(storageKey, buffer) {
        const filePath = this.fullPath(storageKey);
        ensureDir(path.dirname(filePath));
        const encrypted = encryptBuffer(buffer);
        fs.writeFileSync(filePath, encrypted);
        return { storageKey, filePath };
    }

    getBuffer(storageKey) {
        const filePath = this.fullPath(storageKey);
        const encrypted = fs.readFileSync(filePath);
        return decryptBuffer(encrypted);
    }

    exists(storageKey) {
        return fs.existsSync(this.fullPath(storageKey));
    }
}

module.exports = {
    LocalEncryptedStorage
};
