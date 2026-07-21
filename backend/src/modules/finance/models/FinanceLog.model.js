const mongoose = require('mongoose');

const { Schema } = mongoose;

const FinanceLogSchema = new Schema({
    clinica_id: { type: String, required: true, trim: true, index: true },
    tenant_id: { type: String, required: true, trim: true, index: true },
    user_id: { type: String, default: null, trim: true },
    user_role: { type: String, default: '', trim: true },
    user_name: { type: String, default: '', trim: true },
    action: { type: String, required: true, trim: true },
    entity: { type: String, required: true, trim: true },
    entity_id: { type: String, default: null, trim: true },
    before: { type: Schema.Types.Mixed, default: null },
    after: { type: Schema.Types.Mixed, default: null },
    ip: { type: String, default: '', trim: true },
    timestamp: { type: Date, default: Date.now, index: true },
    meta: { type: Schema.Types.Mixed, default: {} }
}, {
    versionKey: false,
    strict: false
});

module.exports = mongoose.models.FinanceLog || mongoose.model('FinanceLog', FinanceLogSchema, 'finance_logs');
