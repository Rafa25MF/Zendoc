const mongoose = require('mongoose');

const { Schema } = mongoose;

const ParcelaSchema = new Schema({
    conta_receber_id: { type: String, required: true, trim: true, index: true },
    numero: { type: Number, required: true, min: 0 },
    valor: { type: Number, required: true, min: 0 },
    vencimento: { type: Date, required: true, index: true },
    status: {
        type: String,
        enum: ['pendente', 'pago', 'parcial', 'atrasado'],
        default: 'pendente'
    },
    data_pagamento: { type: Date, default: null },
    forma_pagamento: { type: String, default: '', trim: true },
    comprovante_url: { type: String, default: '', trim: true },
    reconciliado: { type: Boolean, default: false },
    valor_pago: { type: Number, default: 0, min: 0 },
    valor_restante: { type: Number, default: 0, min: 0 },
    reminder_flags: { type: Schema.Types.Mixed, default: {} }
}, {
    versionKey: false,
    strict: false
});

ParcelaSchema.index({ conta_receber_id: 1, numero: 1 }, { unique: false });
ParcelaSchema.index({ status: 1, vencimento: 1 });

module.exports = mongoose.models.Parcela || mongoose.model('Parcela', ParcelaSchema, 'parcelas');
