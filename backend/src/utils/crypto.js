const crypto = require('crypto');

function deriveKey(secret) {
    const base = String(secret || process.env.MASTER_KEY || process.env.SECURITY_MASTER_KEY || 'zendoc-local-master-key');
    return crypto.createHash('sha256').update(base).digest();
}

function encryptText(plain, secret) {
    const iv = crypto.randomBytes(12);
    const key = deriveKey(secret);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(String(plain || ''), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${iv.toString('base64url')}.${ciphertext.toString('base64url')}.${tag.toString('base64url')}`;
}

function decryptText(payload, secret) {
    const [ivB64, bodyB64, tagB64] = String(payload || '').split('.');
    if (!ivB64 || !bodyB64 || !tagB64) return '';
    const key = deriveKey(secret);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
    const plain = Buffer.concat([decipher.update(Buffer.from(bodyB64, 'base64url')), decipher.final()]);
    return plain.toString('utf8');
}

module.exports = {
    encryptText,
    decryptText
};
