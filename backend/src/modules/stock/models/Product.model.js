const mongoose = require('mongoose');

const { Schema } = mongoose;

function createProductModel(payload) {
    return {
        id: payload.id,
        clinic_id: payload.clinic_id || payload.clinicId || null,
        sku: String(payload.sku || '').trim(),
        name: String(payload.name || '').trim(),
        description: String(payload.description || '').trim(),
        category: String(payload.category || 'geral').trim(),
        brand: String(payload.brand || '').trim(),
        unit: String(payload.unit || 'un').trim(),
        cost: Number(payload.cost || 0) || 0,
        price: Number(payload.price || 0) || 0,
        reorder_point: Number(payload.reorder_point || 0) || 0,
        safety_stock: Number(payload.safety_stock || 0) || 0,
        barcode: String(payload.barcode || '').trim(),
        qr_code: String(payload.qr_code || '').trim(),
        allow_negative_stock: payload.allow_negative_stock === true,
        valuation_method: String(payload.valuation_method || 'avg').trim().toLowerCase(),
        lot_tracking: payload.lot_tracking !== false,
        expiry_tracking: payload.expiry_tracking !== false,
        default_location_id: payload.default_location_id || null,
        created_at: payload.created_at || new Date().toISOString(),
        updated_at: payload.updated_at || payload.created_at || new Date().toISOString(),
        deleted_at: payload.deleted_at || null
    };
}

const ProductSchema = new Schema({
    clinic_id: { type: String, index: true, required: true },
    sku: { type: String, index: true, required: true },
    name: { type: String, required: true },
    description: { type: String, default: '' },
    category: { type: String, default: 'geral' },
    brand: { type: String, default: '' },
    unit: { type: String, default: 'un' },
    cost: { type: Number, default: 0 },
    price: { type: Number, default: 0 },
    reorder_point: { type: Number, default: 0 },
    safety_stock: { type: Number, default: 0 },
    barcode: { type: String, default: '' },
    qr_code: { type: String, default: '' },
    allow_negative_stock: { type: Boolean, default: false },
    valuation_method: { type: String, enum: ['avg', 'fifo', 'fefo'], default: 'avg' },
    lot_tracking: { type: Boolean, default: true },
    expiry_tracking: { type: Boolean, default: true },
    default_location_id: { type: String, default: null },
    deleted_at: { type: Date, default: null }
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

ProductSchema.index({ clinic_id: 1, sku: 1 }, { unique: true });
ProductSchema.index({ clinic_id: 1, name: 1 });

const StockProduct = mongoose.models.StockProduct || mongoose.model('StockProduct', ProductSchema, 'stock_products');

module.exports = {
    createProductModel,
    StockProduct
};
