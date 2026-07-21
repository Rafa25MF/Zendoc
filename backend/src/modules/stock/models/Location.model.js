const mongoose = require('mongoose');

const { Schema } = mongoose;

function createLocationModel(payload) {
    return {
        id: payload.id,
        clinic_id: payload.clinic_id || payload.clinicId || null,
        name: String(payload.name || '').trim(),
        address: String(payload.address || '').trim(),
        type: String(payload.type || 'clinic').trim(),
        is_default: payload.is_default === true,
        created_at: payload.created_at || new Date().toISOString(),
        updated_at: payload.updated_at || payload.created_at || new Date().toISOString(),
        deleted_at: payload.deleted_at || null
    };
}

const LocationSchema = new Schema({
    clinic_id: { type: String, index: true, required: true },
    name: { type: String, required: true },
    address: { type: String, default: '' },
    type: { type: String, default: 'clinic' },
    is_default: { type: Boolean, default: false },
    deleted_at: { type: Date, default: null }
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

LocationSchema.index({ clinic_id: 1, name: 1 });

const StockLocation = mongoose.models.StockLocation || mongoose.model('StockLocation', LocationSchema, 'stock_locations');

module.exports = {
    createLocationModel,
    StockLocation
};
