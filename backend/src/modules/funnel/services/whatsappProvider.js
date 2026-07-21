let MessageMedia = null;
try {
    const ww = require('whatsapp-web.js');
    MessageMedia = ww.MessageMedia;
} catch (_) {}

function normalizePhone(phone) {
    return String(phone || '').replace(/\D/g, '').trim();
}

class WhatsAppProvider {
    constructor(options) {
        this.getClient = options.getClient;
        this.enqueueText = options.enqueueText;
        this.provider = options.provider || 'whatsapp-webjs';
    }

    isReady(tenantId) {
        return !!this.getClient?.(tenantId);
    }

    async sendText(tenantId, phone, text, options = {}) {
        const client = this.getClient?.(tenantId);
        if (!client) throw new Error('WhatsApp client indisponivel');
        if (this.enqueueText) {
            return this.enqueueText(tenantId, client, phone, text, options);
        }
        return client.sendMessage(`${normalizePhone(phone)}@c.us`, String(text || ''));
    }

    async sendMedia(tenantId, phone, media) {
        const client = this.getClient?.(tenantId);
        if (!client) throw new Error('WhatsApp client indisponivel');
        if (!MessageMedia) throw new Error('whatsapp-web.js MessageMedia indisponivel');
        const to = `${normalizePhone(phone)}@c.us`;
        const instance = new MessageMedia(media.mimeType, media.data, media.fileName || 'arquivo');
        return client.sendMessage(to, instance, { caption: media.caption || '' });
    }

    async sendDocument(tenantId, phone, media) {
        return this.sendMedia(tenantId, phone, media);
    }

    async sendButtons() {
        throw new Error('Buttons nao suportados pelo provider atual');
    }

    async sendLocation() {
        throw new Error('Location nao suportada pelo provider atual');
    }
}

module.exports = {
    WhatsAppProvider
};
