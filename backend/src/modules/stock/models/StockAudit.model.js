const mongoose = require('mongoose');

const { Schema } = mongoose;

function createStockAuditModel(payload) {
    return {
        id: payload.id,
        clinic_id: payload.clinic_id || payload.clinicId || null,
        type: payload.type || 'cycle',
        status: payload.status || 'open',
        items: Array.isArray(payload.items) ? payload.items : [],
        user_id: payload.user_id || null,
        created_at: payload.created_at || new Date().toISOString(),
        closed_at: payload.closed_at || null
    };
}

const StockAuditItemSchema = new Schema({
    product_id: { type: String, required: true },
    counted_qty: { type: Number, default: 0 },
    system_qty: { type: Number, default: 0 },
    difference: { type: Number, default: 0 },
    reason: { type: String, default: '' }
}, { _id: false });

const StockAuditSchema = new Schema({
    clinic_id: { type: String, index: true, required: true },
    type: { type: String, enum: ['cycle', 'full'], default: 'cycle' },
    status: { type: String, enum: ['open', 'closed'], default: 'open' },
    items: { type: [StockAuditItemSchema], default: [] },
    user_id: { type: String, default: null },
    closed_at: { type: Date, default: null }
}, { timestamps: { createdAt: 'created_at', updatedAt: false } });

StockAuditSchema.index({ clinic_id: 1, created_at: -1 });

const StockAudit = mongoose.models.StockAudit || mongoose.model('StockAudit', StockAuditSchema, 'stock_audits');

module.exports = {
    createStockAuditModel,
    StockAudit
};
