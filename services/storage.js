'use strict';
const path = require('path');
const fs   = require('fs');

const USE_S3 = !!(process.env.AWS_S3_BUCKET && process.env.AWS_ACCESS_KEY_ID);

let _s3Client = null;
let _bucket   = null;

function initStorage() {
    if (!USE_S3) {
        console.log('[Storage] Modo local — uploads em disco');
        return;
    }
    const { S3Client } = require('@aws-sdk/client-s3');
    _bucket = process.env.AWS_S3_BUCKET;
    _s3Client = new S3Client({
        region:      process.env.AWS_REGION || 'us-east-1',
        endpoint:    process.env.AWS_S3_ENDPOINT,
        credentials: {
            accessKeyId:     process.env.AWS_ACCESS_KEY_ID,
            secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY
        },
        forcePathStyle: !!process.env.AWS_S3_ENDPOINT
    });
    console.log(`[Storage] S3/R2 ativado — bucket: ${_bucket}`);
}

async function uploadFile(tenantId, fileId, fileInput, mimeType, originalName, options = {}) {
    if (!USE_S3) {
        if (typeof fileInput === 'string') {
            return { url: `/uploads/${tenantId}/${path.basename(fileInput)}`, key: null };
        }
        return { url: null, key: null };
    }
    const { PutObjectCommand } = require('@aws-sdk/client-s3');
    const ext = originalName ? path.extname(originalName) : (typeof fileInput === 'string' ? path.extname(fileInput) : '');
    const prefix = options.prefix ? String(options.prefix).replace(/\/+$/g, '') + '/' : 'tenants/' + tenantId + '/files/';
    const key = `${prefix}${fileId}${ext}`;
    const fileBuffer = Buffer.isBuffer(fileInput) ? fileInput : fs.readFileSync(fileInput);

    await _s3Client.send(new PutObjectCommand({
        Bucket:      _bucket,
        Key:         key,
        Body:        fileBuffer,
        ContentType: mimeType || 'application/octet-stream',
        ACL:         'private'
    }));

    if (typeof fileInput === 'string') {
        try { fs.unlinkSync(fileInput); } catch (_) {}
    }

    return { url: null, key };
}

async function getSignedUrl(key, expiresInSeconds = 3600) {
    if (!USE_S3 || !key) return null;
    const { GetObjectCommand } = require('@aws-sdk/client-s3');
    const { getSignedUrl: sign } = require('@aws-sdk/s3-request-presigner');
    return sign(_s3Client, new GetObjectCommand({ Bucket: _bucket, Key: key }), {
        expiresIn: expiresInSeconds
    });
}

async function deleteFile(key) {
    if (!USE_S3 || !key) return;
    const { DeleteObjectCommand } = require('@aws-sdk/client-s3');
    await _s3Client.send(new DeleteObjectCommand({ Bucket: _bucket, Key: key }));
}

module.exports = { initStorage, uploadFile, getSignedUrl, deleteFile, USE_S3 };
