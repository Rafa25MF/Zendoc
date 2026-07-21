const crypto = require('crypto');
const fs = require('fs');

const MAGIC = Buffer.from('ZBK1');

function encryptFile(inputPath, outputPath, key, metadata) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const plain = fs.readFileSync(inputPath);
    const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tag = cipher.getAuthTag();
    const header = Buffer.from(JSON.stringify({
        version: 1,
        algorithm: 'aes-256-gcm',
        iv: iv.toString('base64'),
        authTag: tag.toString('base64'),
        createdAt: new Date().toISOString(),
        metadata: metadata || {}
    }), 'utf8');
    const headerLen = Buffer.alloc(4);
    headerLen.writeUInt32BE(header.length, 0);
    fs.writeFileSync(outputPath, Buffer.concat([MAGIC, headerLen, header, encrypted]));
    return { iv: iv.toString('base64'), authTag: tag.toString('base64'), size: encrypted.length };
}

function decryptFile(inputPath, outputPath, key) {
    const payload = fs.readFileSync(inputPath);
    const magic = payload.subarray(0, 4);
    if (!magic.equals(MAGIC)) throw new Error('Container criptografado invalido');
    const headerLen = payload.readUInt32BE(4);
    const header = JSON.parse(payload.subarray(8, 8 + headerLen).toString('utf8'));
    const data = payload.subarray(8 + headerLen);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(header.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(header.authTag, 'base64'));
    const plain = Buffer.concat([decipher.update(data), decipher.final()]);
    fs.writeFileSync(outputPath, plain);
    return header;
}

function hmacFile(filePath, hmacKey) {
    const hmac = crypto.createHmac('sha256', hmacKey);
    const fd = fs.openSync(filePath, 'r');
    try {
        const buffer = Buffer.allocUnsafe(1024 * 1024);
        let read = 0;
        while ((read = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
            hmac.update(buffer.subarray(0, read));
        }
    } finally {
        fs.closeSync(fd);
    }
    return hmac.digest('hex');
}

function sha256File(filePath) {
    const hash = crypto.createHash('sha256');
    const fd = fs.openSync(filePath, 'r');
    try {
        const buffer = Buffer.allocUnsafe(1024 * 1024);
        let read = 0;
        while ((read = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
            hash.update(buffer.subarray(0, read));
        }
    } finally {
        fs.closeSync(fd);
    }
    return hash.digest('hex');
}

module.exports = { encryptFile, decryptFile, hmacFile, sha256File };


