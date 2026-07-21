const mongoose = require('mongoose');

const { Schema } = mongoose;

function createStockMovementModel(payload) {
    return {
        id: payload.id,
        clinic_id: payload.clinic_id || payload.clinicId || null,
        product_id: payload.product_id,
        location_from: payload.location_from || null,
        location_to: payload.location_to || null,
        lot_id: payload.lot_id || null,
        qty: Number(payload.qty || 0) || 0,
        type: payload.type || 'adjust',
        reference: payload.reference || null,
        reason_code: payload.reason_code || null,
        user_id: payload.user_id || null,
        before_qty: Number(payload.before_qty || 0) || 0,
        after_qty: Number(payload.after_qty || 0) || 0,
        created_at: payload.created_at || new Date().toISOString()
    };
}

const StockMovementSchema = new Schema({
    clinic_id: { type: String, index: true, required: true },
    product_id: { type: String, index: true, required: true },
    location_from: { type: String, default: null },
    location_to: { type: String, default: null },
    lot_id: { type: String, default: null },
    qty: { type: Number, required: true },
    type: { type: String, enum: ['in', 'out', 'transfer', 'adjust', 'return', 'loss', 'receive'], default: 'adjust' },
    reference: { type: String, default: null },
    reason_code: { type: String, default: null },
    user_id: { type: String, default: null },
    before_qty: { type: Number, default: 0 },
    after_qty: { type: Number, default: 0 }
}, { timestamps: { createdAt: 'created_at', updatedAt: false } });

StockMovementSchema.index({ clinic_id: 1, product_id: 1, created_at: -1 });

const StockMovement = mongoose.models.StockMovement || mongoose.model('StockMovement', StockMovementSchema, 'stock_movements');

module.exports = {
    createStockMovementModel,
    StockMovement
};
