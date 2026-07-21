const mongoose = require('mongoose');

const { Schema } = mongoose;

function createStockLotModel(payload) {
    return {
        id: payload.id,
        clinic_id: payload.clinic_id || payload.clinicId || null,
        product_id: payload.product_id,
        location_id: payload.location_id,
        lot_number: payload.lot_number || null,
        serial_number: payload.serial_number || null,
        quantity: Number(payload.quantity || 0) || 0,
        expiry_date: payload.expiry_date || null,
        manufactured_at: payload.manufactured_at || null,
        status: payload.status || 'available',
        created_at: payload.created_at || new Date().toISOString(),
        updated_at: payload.updated_at || payload.created_at || new Date().toISOString()
    };
}

const StockLotSchema = new Schema({
    clinic_id: { type: String, index: true, required: true },
    product_id: { type: String, index: true, required: true },
    location_id: { type: String, index: true, required: true },
    lot_number: { type: String, default: null },
    serial_number: { type: String, default: null },
    quantity: { type: Number, default: 0 },
    expiry_date: { type: Date, default: null },
    manufactured_at: { type: Date, default: null },
    status: { type: String, enum: ['available', 'blocked', 'expired'], default: 'available' }
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

StockLotSchema.index({ clinic_id: 1, product_id: 1, location_id: 1 });
StockLotSchema.index({ clinic_id: 1, expiry_date: 1 });

const StockLot = mongoose.models.StockLot || mongoose.model('StockLot', StockLotSchema, 'stock_lots');

module.exports = {
    createStockLotModel,
    StockLot
};
