const mongoose = require('mongoose');

const { Schema } = mongoose;

const ReviewAuditSchema = new Schema({
    clinic_id: { type: String, index: true, required: true },
    review_id: { type: String, index: true, required: true },
    actor_user_id: { type: String, default: null },
    actor_role: { type: String, default: null },
    action: { type: String, required: true },
    reason: { type: String, default: '' },
    meta: { type: Schema.Types.Mixed, default: {} },
    created_at: { type: Date, default: Date.now }
}, { timestamps: false });

ReviewAuditSchema.index({ clinic_id: 1, created_at: -1 });
ReviewAuditSchema.index({ review_id: 1, created_at: -1 });

module.exports = mongoose.models.ReviewAudit || mongoose.model('ReviewAudit', ReviewAuditSchema, 'review_audit_logs');
