const path = require('path');
const { LocalFSStorage } = require('./drivers/local');
const { S3Storage } = require('./drivers/s3');

function createStorage(options = {}) {
    const driver = String(process.env.STORAGE_DRIVER || 'local').toLowerCase();
    if (driver === 's3') {
        let client = options.s3Client;
        if (!client) {
            try {
                const { S3Client } = require('@aws-sdk/client-s3');
                client = new S3Client({
                    region: process.env.S3_REGION,
                    endpoint: process.env.S3_ENDPOINT,
                    credentials: {
                        accessKeyId: process.env.S3_ACCESS_KEY_ID,
                        secretAccessKey: process.env.S3_SECRET_ACCESS_KEY
                    }
                });
            } catch (e) {
                throw new Error('AWS SDK nao instalado para STORAGE_DRIVER=s3');
            }
        }
        return new S3Storage({ bucket: process.env.S3_BUCKET, client });
    }
    const rootDir = options.rootDir || path.join(process.cwd(), 'storage', 'uploads');
    return new LocalFSStorage(rootDir);
}

module.exports = {
    createStorage
};
