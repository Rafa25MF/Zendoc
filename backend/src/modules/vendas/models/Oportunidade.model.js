const mongoose = require('mongoose');

const { Schema } = mongoose;

function createOportunidadeModel(payload) {
    return {
        paciente_id: payload.paciente_id || null,
        orcamento_id: payload.orcamento_id || null,
        etapa_id: payload.etapa_id || null,
        valor: Number(payload.valor || 0) || 0,
        observacao: String(payload.observacao || '').trim(),
        origem: String(payload.origem || 'manual').trim()
    };
}

const OportunidadeSchema = new Schema({
    paciente_id: { type: Schema.Types.ObjectId, ref: 'Paciente', required: true, index: true },
    orcamento_id: { type: Schema.Types.ObjectId, ref: 'Orcamento', default: null, index: true },
    etapa_id: { type: Schema.Types.ObjectId, ref: 'EtapaFunil', required: true, index: true },
    valor: { type: Number, default: 0 },
    observacao: { type: String, default: '', trim: true },
    origem: { type: String, enum: ['orcamento', 'manual', 'novo_paciente'], default: 'manual' }
}, { timestamps: true });

OportunidadeSchema.index({ etapa_id: 1, createdAt: -1 });
OportunidadeSchema.index({ paciente_id: 1, createdAt: -1 });

const Oportunidade = mongoose.models.Oportunidade || mongoose.model('Oportunidade', OportunidadeSchema, 'oportunidades');

module.exports = {
    createOportunidadeModel,
    Oportunidade
};
