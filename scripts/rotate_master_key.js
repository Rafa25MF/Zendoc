const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const dbPath = path.resolve(process.env.DB_FILE || 'database-multi.json');
const oldSecret = String(process.env.MASTER_KEY || process.env.SECURITY_MASTER_KEY || '').trim();
const newSecret = String(process.env.NEW_MASTER_KEY || '').trim();

if (!oldSecret || !newSecret) {
    throw new Error('Defina MASTER_KEY/SECURITY_MASTER_KEY e NEW_MASTER_KEY antes de rodar a rotacao.');
}

function keyFrom(secret) {
    return crypto.createHash('sha256').update(secret).digest();
}

function decrypt(value, purpose, key) {
    if (typeof value !== 'string' || !value.startsWith('enc:v1:')) return value;
    const [ivPart, tagPart, dataPart] = value.slice(7).split('.');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivPart || '', 'base64url'));
    decipher.setAAD(Buffer.from(String(purpose || 'generic')));
    decipher.setAuthTag(Buffer.from(tagPart || '', 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(dataPart || '', 'base64url')), decipher.final()]).toString('utf8');
}

function encrypt(value, purpose, key) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(String(purpose || 'generic')));
    const encrypted = Buffer.concat([cipher.update(String(value || ''), 'utf8'), cipher.final()]);
    return `enc:v1:${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${encrypted.toString('base64url')}`;
}

function reencryptObject(node, oldKey, nextKey) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
        node.forEach((entry) => reencryptObject(entry, oldKey, nextKey));
        return;
    }
    Object.keys(node).forEach((key) => {
        const value = node[key];
        if (typeof value === 'string' && value.startsWith('enc:v1:')) {
            const clear = decrypt(value, `totp:${node.id || 'generic'}`, oldKey);
            node[key] = encrypt(clear, `totp:${node.id || 'generic'}`, nextKey);
            return;
        }
        reencryptObject(value, oldKey, nextKey);
    });
}

const db = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
reencryptObject(db, keyFrom(oldSecret), keyFrom(newSecret));
fs.writeFileSync(dbPath, JSON.stringify(db, null, 2));
console.log(`MASTER_KEY rotacionada em ${dbPath}`);
