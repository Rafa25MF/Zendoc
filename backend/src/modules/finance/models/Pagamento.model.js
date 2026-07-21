const mongoose = require('mongoose');

const { Schema } = mongoose;

const PagamentoSchema = new Schema({
    parcela_id: { type: String, required: true, trim: true, index: true },
    user_id: { type: String, required: true, trim: true },
    valor: { type: Number, required: true, min: 0.01 },
    forma_pagamento: { type: String, required: true, trim: true },
    transacao_gateway: { type: String, default: '', trim: true },
    criado_em: { type: Date, default: Date.now },
    comprovante_url: { type: String, default: '', trim: true },
    recibo_url: { type: String, default: '', trim: true },
    tipo: {
        type: String,
        enum: ['entrada', 'integral', 'parcial', 'estorno'],
        default: 'integral'
    },
    estornado: { type: Boolean, default: false },
    estornado_em: { type: Date, default: null },
    estornado_por: { type: String, default: null, trim: true },
    estorno_motivo: { type: String, default: '', trim: true }
}, {
    versionKey: false,
    strict: false
});

PagamentoSchema.index({ criado_em: -1 });
PagamentoSchema.index({ parcela_id: 1, criado_em: -1 });

module.exports = mongoose.models.Pagamento || mongoose.model('Pagamento', PagamentoSchema, 'pagamentos');
