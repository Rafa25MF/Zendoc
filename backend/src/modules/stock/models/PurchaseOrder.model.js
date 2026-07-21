const mongoose = require('mongoose');

const { Schema } = mongoose;

function createPurchaseOrderModel(payload) {
    return {
        id: payload.id,
        clinic_id: payload.clinic_id || payload.clinicId || null,
        supplier_id: payload.supplier_id || null,
        items: Array.isArray(payload.items) ? payload.items : [],
        status: payload.status || 'draft',
        expected_arrival: payload.expected_arrival || null,
        received_at: payload.received_at || null,
        notes: payload.notes || '',
        created_at: payload.created_at || new Date().toISOString(),
        updated_at: payload.updated_at || payload.created_at || new Date().toISOString()
    };
}

const PurchaseOrderItemSchema = new Schema({
    product_id: { type: String, required: true },
    qty: { type: Number, required: true },
    price: { type: Number, default: 0 }
}, { _id: false });

const PurchaseOrderSchema = new Schema({
    clinic_id: { type: String, index: true, required: true },
    supplier_id: { type: String, default: null },
    items: { type: [PurchaseOrderItemSchema], default: [] },
    status: { type: String, enum: ['draft', 'issued', 'received', 'cancelled', 'partial'], default: 'draft' },
    expected_arrival: { type: Date, default: null },
    received_at: { type: Date, default: null },
    notes: { type: String, default: '' }
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

PurchaseOrderSchema.index({ clinic_id: 1, status: 1, created_at: -1 });

const PurchaseOrder = mongoose.models.PurchaseOrder || mongoose.model('PurchaseOrder', PurchaseOrderSchema, 'stock_purchase_orders');

module.exports = {
    createPurchaseOrderModel,
    PurchaseOrder
};
