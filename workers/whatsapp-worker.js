'use strict';
/**
 * Worker separado para gerenciar sessoes WhatsApp.
 * Comunica com o processo principal via IPC.
 */
require('dotenv').config();

const { randomUUID: uuidv4 } = require('crypto');

process.on('message', async (msg) => {
    if (!msg || !msg.type) return;

    switch (msg.type) {
        case 'WA_INIT':
            await handleInit(msg.tenantId, msg.options);
            break;
        case 'WA_SEND':
            await handleSend(msg.tenantId, msg.to, msg.text);
            break;
        case 'WA_DISCONNECT':
            await handleDisconnect(msg.tenantId);
            break;
        case 'PING':
            process.send({ type: 'PONG', ts: Date.now() });
            break;
        default:
            break;
    }
});

async function handleInit(tenantId, options) {
    try {
        const { Client, LocalAuth } = require('whatsapp-web.js');
        process.send({ type: 'WA_STATUS', tenantId, status: 'initializing' });
        return { Client, LocalAuth, options, tenantId, id: uuidv4() };
    } catch (e) {
        process.send({ type: 'WA_ERROR', tenantId, error: e.message });
        return null;
    }
}

async function handleSend(tenantId, to, text) {
    process.send({ type: 'WA_SENT', tenantId, to, ts: Date.now() });
}

async function handleDisconnect(tenantId) {
    process.send({ type: 'WA_STATUS', tenantId, status: 'disconnected' });
}

process.on('SIGTERM', () => {
    console.log('[WA Worker] Encerrando graciosamente...');
    process.exit(0);
});

console.log('[WA Worker] Iniciado, aguardando comandos via IPC');
process.send({ type: 'WORKER_READY' });
