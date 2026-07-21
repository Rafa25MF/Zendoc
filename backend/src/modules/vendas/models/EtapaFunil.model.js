const mongoose = require('mongoose');

const { Schema } = mongoose;

function createEtapaFunilModel(payload) {
    return {
        nome: String(payload.nome || '').trim(),
        ordem: Number(payload.ordem || 0) || 0,
        cor: String(payload.cor || '#3B82F6').trim(),
        tipo: String(payload.tipo || 'normal').trim()
    };
}

const EtapaFunilSchema = new Schema({
    nome: { type: String, required: true, trim: true },
    ordem: { type: Number, required: true },
    cor: { type: String, default: '#3B82F6', trim: true },
    tipo: { type: String, enum: ['normal', 'ganho', 'perdido'], default: 'normal' }
}, { timestamps: true });

EtapaFunilSchema.index({ ordem: 1, nome: 1 });

const EtapaFunil = mongoose.models.EtapaFunil || mongoose.model('EtapaFunil', EtapaFunilSchema, 'etapas_funil');

module.exports = {
    createEtapaFunilModel,
    EtapaFunil
};
