const mongoose = require('mongoose');

const { EtapaFunil } = require('../modules/vendas/models/EtapaFunil.model');

const DEFAULT_ETAPAS = [
    { nome: 'Em aberto', ordem: 1, cor: '#6B7280', tipo: 'normal' },
    { nome: 'Em andamento', ordem: 2, cor: '#3B82F6', tipo: 'normal' },
    { nome: 'Ganho', ordem: 3, cor: '#10B981', tipo: 'ganho' },
    { nome: 'Perdido', ordem: 4, cor: '#EF4444', tipo: 'perdido' }
];

async function seedEtapasFunil(options = {}) {
    const mongo = options.mongoose || mongoose;
    const uri = options.uri || process.env.MONGODB_URI || '';
    let shouldDisconnect = false;

    if (mongo.connection.readyState !== 1) {
        if (options.connectIfNeeded !== true) {
            return { skipped: true, reason: 'mongodb_not_connected' };
        }
        if (!uri) {
            return { skipped: true, reason: 'mongodb_uri_not_configured' };
        }
        await mongo.connect(uri);
        shouldDisconnect = true;
    }

    for (const etapa of DEFAULT_ETAPAS) {
        await EtapaFunil.findOneAndUpdate(
            { nome: etapa.nome },
            { $set: etapa },
            { upsert: true, returnDocument: 'after' }
        );
    }

    if (shouldDisconnect) await mongo.disconnect();
    return { ok: true, total: DEFAULT_ETAPAS.length };
}

module.exports = {
    seedEtapasFunil,
    DEFAULT_ETAPAS
};
