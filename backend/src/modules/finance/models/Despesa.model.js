const mongoose = require('mongoose');

const { Schema } = mongoose;

const DespesaSchema = new Schema({
    clinica_id: { type: String, required: true, trim: true, index: true },
    descricao: { type: String, required: true, trim: true },
    categoria: { type: String, default: '', trim: true },
    valor: { type: Number, required: true, min: 0.01 },
    data_vencimento: { type: Date, required: true, index: true },
    status: {
        type: String,
        enum: ['pendente', 'pago'],
        default: 'pendente'
    },
    recorrente: { type: Boolean, default: false },
    observacoes: { type: String, default: '', trim: true },
    criado_por: { type: String, default: null, trim: true },
    criado_em: { type: Date, default: Date.now },
    data_pagamento: { type: Date, default: null }
}, {
    versionKey: false,
    strict: false
});

DespesaSchema.index({ clinica_id: 1, status: 1, data_vencimento: 1 });

module.exports = mongoose.models.Despesa || mongoose.model('Despesa', DespesaSchema, 'despesas');
