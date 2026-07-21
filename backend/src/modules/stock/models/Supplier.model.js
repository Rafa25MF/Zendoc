const mongoose = require('mongoose');

const { Schema } = mongoose;

function createSupplierModel(payload) {
    return {
        id: payload.id,
        clinic_id: payload.clinic_id || payload.clinicId || null,
        name: String(payload.name || '').trim(),
        contact: String(payload.contact || '').trim(),
        email: String(payload.email || '').trim(),
        phone: String(payload.phone || '').trim(),
        lead_time_days: Number(payload.lead_time_days || 0) || 0,
        default_currency: String(payload.default_currency || 'BRL').trim(),
        notes: String(payload.notes || '').trim(),
        created_at: payload.created_at || new Date().toISOString(),
        updated_at: payload.updated_at || payload.created_at || new Date().toISOString(),
        deleted_at: payload.deleted_at || null
    };
}

const SupplierSchema = new Schema({
    clinic_id: { type: String, index: true, required: true },
    name: { type: String, required: true },
    contact: { type: String, default: '' },
    email: { type: String, default: '' },
    phone: { type: String, default: '' },
    lead_time_days: { type: Number, default: 0 },
    default_currency: { type: String, default: 'BRL' },
    notes: { type: String, default: '' },
    deleted_at: { type: Date, default: null }
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

SupplierSchema.index({ clinic_id: 1, name: 1 });

const Supplier = mongoose.models.Supplier || mongoose.model('Supplier', SupplierSchema, 'stock_suppliers');

module.exports = {
    createSupplierModel,
    Supplier
};
