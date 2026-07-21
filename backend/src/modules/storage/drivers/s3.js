class S3Storage {
    constructor(options = {}) {
        this.bucket = options.bucket;
        this.client = options.client;
        if (!this.bucket) throw new Error('S3 bucket nao configurado');
        if (!this.client) throw new Error('S3 client nao configurado');
    }

    async putBuffer(key, buffer, contentType) {
        await this.client.putObject({
            Bucket: this.bucket,
            Key: key,
            Body: buffer,
            ContentType: contentType || 'application/octet-stream'
        });
        return { key };
    }

    async getBuffer(key) {
        const result = await this.client.getObject({ Bucket: this.bucket, Key: key });
        return Buffer.from(await result.Body.transformToByteArray());
    }

    async exists(key) {
        try {
            await this.client.headObject({ Bucket: this.bucket, Key: key });
            return true;
        } catch (_) {
            return false;
        }
    }
}

module.exports = {
    S3Storage
};
