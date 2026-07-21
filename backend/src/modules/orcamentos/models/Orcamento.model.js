const mongoose = require('mongoose');

const { Schema } = mongoose;

function createOrcamentoModel(payload) {
    return {
        paciente_id: payload.paciente_id || null,
        descricao: String(payload.descricao || '').trim(),
        responsavel: String(payload.responsavel || '').trim(),
        data: payload.data || new Date(),
        status: payload.status || 'em_aberto',
        itens: Array.isArray(payload.itens) ? payload.itens : [],
        valor_total: Number(payload.valor_total || 0) || 0,
        desconto: Number(payload.desconto || 0) || 0,
        parcelas: Number(payload.parcelas || 1) || 1,
        data_aprovacao: payload.data_aprovacao || null
    };
}

const OrcamentoItemSchema = new Schema({
    tratamento_nome: { type: String, default: '' },
    plano: { type: String, default: '' },
    dentes_regiao: { type: String, default: '' },
    dentista: { type: String, default: '' },
    valor: { type: Number, default: 0 }
}, { _id: false });

const OrcamentoSchema = new Schema({
    paciente_id: { type: Schema.Types.ObjectId, ref: 'Paciente', required: true, index: true },
    descricao: { type: String, required: true, trim: true },
    responsavel: { type: String, default: '', trim: true },
    data: { type: Date, default: Date.now },
    status: { type: String, enum: ['rascunho', 'em_aberto', 'aprovado', 'reprovado'], default: 'em_aberto' },
    itens: { type: [OrcamentoItemSchema], default: [] },
    valor_total: { type: Number, default: 0 },
    desconto: { type: Number, default: 0 },
    parcelas: { type: Number, default: 1 },
    data_aprovacao: { type: Date, default: null }
}, { timestamps: true });

OrcamentoSchema.index({ paciente_id: 1, status: 1, data: -1 });

const Orcamento = mongoose.models.Orcamento || mongoose.model('Orcamento', OrcamentoSchema, 'orcamentos');

module.exports = {
    createOrcamentoModel,
    Orcamento
};
