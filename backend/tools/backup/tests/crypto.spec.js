const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const { encryptFile, decryptFile, hmacFile } = require('../lib/crypto');

test('encrypt/decrypt roundtrip AES-256-GCM', async () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-crypto-'));
    const plain = path.join(work, 'plain.txt');
    const enc = path.join(work, 'plain.enc');
    const out = path.join(work, 'plain.out.txt');

    const key = crypto.randomBytes(32);
    fs.writeFileSync(plain, 'conteudo de teste backup');

    encryptFile(plain, enc, key, { hello: 'world' });
    const header = decryptFile(enc, out, key);

    assert.equal(header.algorithm, 'aes-256-gcm');
    assert.equal(fs.readFileSync(out, 'utf8'), 'conteudo de teste backup');

    fs.rmSync(work, { recursive: true, force: true });
});

test('hmac file gera hash deterministico', async () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-hmac-'));
    const f = path.join(work, 'file.bin');
    const key = crypto.randomBytes(32);
    fs.writeFileSync(f, Buffer.from('abc123'));

    const a = hmacFile(f, key);
    const b = hmacFile(f, key);
    assert.equal(a, b);

    fs.rmSync(work, { recursive: true, force: true });
});


