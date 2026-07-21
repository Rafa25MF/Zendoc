const crypto = require('crypto');

function resolveKey() {
    const raw = String(process.env.STORAGE_MASTER_KEY || process.env.SECURITY_MASTER_KEY || process.env.MASTER_KEY || '');
    const keyMaterial = raw.trim() || 'zendoc-local-key';
    return crypto.createHash('sha256').update(keyMaterial).digest();
}

function encryptField(value, purpose = 'field') {
    const iv = crypto.randomBytes(12);
    const key = resolveKey();
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(String(purpose)));
    const encrypted = Buffer.concat([cipher.update(String(value || ''), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `enc:v1:${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

function decryptField(value, purpose = 'field') {
    const raw = String(value || '');
    if (!raw.startsWith('enc:v1:')) return raw;
    const parts = raw.slice(7).split('.');
    const iv = Buffer.from(parts[0] || '', 'base64url');
    const tag = Buffer.from(parts[1] || '', 'base64url');
    const data = Buffer.from(parts[2] || '', 'base64url');
    const key = resolveKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(Buffer.from(String(purpose)));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

module.exports = {
    encryptField,
    decryptField
};
