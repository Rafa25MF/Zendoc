const mongoose = require('mongoose');

const { Schema } = mongoose;

// Adaptacao minima: o sistema atual usa UUID/string em vez de ObjectId.
const idField = {
    type: String,
    required: true,
    trim: true
};

const ContaReceberSchema = new Schema({
    clinica_id: { ...idField, index: true },
    paciente_id: { ...idField, index: true },
    tratamento_id: { type: String, default: null, trim: true },
    descricao: { type: String, default: '', trim: true },
    valor_total: { type: Number, required: true, min: 0 },
    valor_pago: { type: Number, default: 0, min: 0 },
    valor_restante: { type: Number, required: true, min: 0 },
    status: {
        type: String,
        enum: ['pendente', 'parcial', 'pago', 'cancelado'],
        default: 'pendente'
    },
    criado_por: idField,
    criado_em: { type: Date, default: Date.now },
    entrada: { type: Number, default: 0, min: 0 },
    num_parcelas: { type: Number, default: 0, min: 0 },
    forma_pagamento: { type: String, default: '', trim: true },
    ultima_atualizacao: { type: Date, default: Date.now }
}, {
    versionKey: false,
    strict: false
});

ContaReceberSchema.index({ clinica_id: 1, paciente_id: 1, status: 1 });
ContaReceberSchema.index({ clinica_id: 1, criado_em: -1 });

module.exports = mongoose.models.ContaReceber || mongoose.model('ContaReceber', ContaReceberSchema, 'contas_receber');
