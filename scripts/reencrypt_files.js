const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const baseDir = path.resolve(process.env.FILES_STORAGE_DIR || path.join(process.cwd(), 'uploads', 'file-manager'));
const oldSecret = String(process.env.STORAGE_MASTER_KEY || process.env.FILE_ENCRYPTION_KEY || '').trim();
const newSecret = String(process.env.NEW_STORAGE_MASTER_KEY || '').trim();

if (!oldSecret || !newSecret) {
    throw new Error('Defina STORAGE_MASTER_KEY/FILE_ENCRYPTION_KEY e NEW_STORAGE_MASTER_KEY para recriptografar arquivos.');
}

function keyFrom(secret) {
    return crypto.createHash('sha256').update(secret).digest();
}

function decryptBuffer(buffer, key) {
    const iv = buffer.subarray(0, 12);
    const tag = buffer.subarray(12, 28);
    const data = buffer.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]);
}

function encryptBuffer(buffer, key) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(buffer), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
}

function walk(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(fullPath);
        else if (entry.isFile() && fullPath.endsWith('.enc')) {
            const encrypted = fs.readFileSync(fullPath);
            const clear = decryptBuffer(encrypted, keyFrom(oldSecret));
            const next = encryptBuffer(clear, keyFrom(newSecret));
            fs.writeFileSync(fullPath, next);
            console.log(`Reencriptado: ${fullPath}`);
        }
    }
}

walk(baseDir);
