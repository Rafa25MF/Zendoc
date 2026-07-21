const mongoose = require('mongoose');

const { Schema } = mongoose;

const LancamentoFinanceiroSchema = new Schema({
    paciente_id: { type: Schema.Types.ObjectId, ref: 'Paciente', required: true, index: true },
    tratamento_id: { type: Schema.Types.ObjectId, ref: 'Tratamento', default: null, index: true },
    orcamento_id: { type: Schema.Types.ObjectId, ref: 'Orcamento', default: null, index: true },
    dentista: { type: String, default: '', trim: true },
    plano: { type: String, default: '', trim: true },
    tratamento_nome: { type: String, default: '', trim: true },
    dentes_regiao: { type: String, default: '', trim: true },
    tipo: {
        type: String,
        enum: ['receita', 'despesa'],
        default: 'receita'
    },
    valor: { type: Number, required: true, min: 0 },
    vencimento: { type: Date, default: null, index: true },
    data_pagamento: { type: Date, default: null },
    status: {
        type: String,
        enum: ['pendente', 'recebido', 'pago', 'cancelado'],
        default: 'pendente'
    },
    observacao: { type: String, default: '', trim: true }
}, {
    timestamps: { createdAt: 'criado_em', updatedAt: false },
    versionKey: false,
    strict: false
});

LancamentoFinanceiroSchema.index({ paciente_id: 1, status: 1, vencimento: 1 });
LancamentoFinanceiroSchema.index({ tipo: 1, vencimento: 1 });

module.exports = mongoose.models.LancamentoFinanceiro
    || mongoose.model('LancamentoFinanceiro', LancamentoFinanceiroSchema, 'lancamentos_financeiros');
