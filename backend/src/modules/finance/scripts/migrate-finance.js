require('dotenv').config();

const mongoose = require('mongoose');

const ContaReceber = require('../models/ContaReceber.model');
const Parcela = require('../models/Parcela.model');
const Pagamento = require('../models/Pagamento.model');
const Despesa = require('../models/Despesa.model');
const FinanceLog = require('../models/FinanceLog.model');

async function main() {
    const uri = process.env.MONGODB_URI;
    if (!uri) {
        throw new Error('MONGODB_URI obrigatorio para migrate:finance');
    }

    await mongoose.connect(uri);

    const models = [ContaReceber, Parcela, Pagamento, Despesa, FinanceLog];
    for (const model of models) {
        await model.createCollection().catch(() => {});
        await model.syncIndexes();
        console.log(`[migrate:finance] ${model.collection.collectionName} pronto`);
    }

    await mongoose.disconnect();
}

main().catch((error) => {
    console.error('[migrate:finance]', error.message);
    process.exitCode = 1;
});
