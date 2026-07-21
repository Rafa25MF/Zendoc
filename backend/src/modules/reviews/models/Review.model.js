const mongoose = require('mongoose');

const { Schema } = mongoose;

function createReviewModel(payload) {
    return {
        id: payload.id,
        clinica_id: payload.clinica_id || payload.clinic_id || null,
        appointment_id: payload.appointment_id || null,
        target_type: payload.target_type,
        target_id: payload.target_id,
        rating: Number(payload.rating || 0),
        comment: String(payload.comment || '').trim(),
        author_name: String(payload.author_name || '').trim(),
        patient_name: String(payload.patient_name || payload.paciente_nome || payload.patient_nome || '').trim(),
        anonymous: payload.anonymous === true,
        consent: payload.consent === true,
        consent_at: payload.consent_at || null,
        consent_ip: payload.consent_ip || null,
        consent_user_agent: String(payload.consent_user_agent || '').trim(),
        verified: payload.verified === true,
        token_hash: payload.token_hash || null,
        ip: payload.ip || null,
        device_info: String(payload.device_info || '').trim(),
        status: payload.status || 'published',
        response_note: payload.response_note || '',
        response_public: payload.response_public !== false,
        reviewed_at: payload.reviewed_at || null,
        deleted_at: payload.deleted_at || null,
        deleted_by: payload.deleted_by || null,
        anonymized_at: payload.anonymized_at || null,
        anonymized_by: payload.anonymized_by || null,
        moderation_logs: Array.isArray(payload.moderation_logs) ? payload.moderation_logs : [],
        created_at: payload.created_at || new Date().toISOString(),
        updated_at: payload.updated_at || payload.created_at || new Date().toISOString()
    };
}

const ModerationLogSchema = new Schema({
    action: { type: String, required: true },
    reason: { type: String, default: '' },
    actor_user_id: { type: String, default: null },
    actor_role: { type: String, default: null },
    created_at: { type: Date, default: Date.now }
}, { _id: false });

const ReviewSchema = new Schema({
    clinic_id: { type: String, index: true, required: true },
    appointment_id: { type: String, default: null },
    target_type: { type: String, enum: ['dentista', 'funcionario'], required: true },
    target_id: { type: String, required: true },
    rating: { type: Number, min: 1, max: 5, required: true },
    comment: { type: String, default: '' },
    author_name: { type: String, default: '' },
    patient_name: { type: String, default: '' },
    anonymous: { type: Boolean, default: false },
    consent: { type: Boolean, default: false },
    consent_at: { type: Date, default: null },
    consent_ip: { type: String, default: null },
    consent_user_agent: { type: String, default: '' },
    verified: { type: Boolean, default: false },
    token_hash: { type: String, default: null },
    ip: { type: String, default: null },
    device_info: { type: String, default: '' },
    status: { type: String, default: 'published' },
    response_note: { type: String, default: '' },
    response_public: { type: Boolean, default: true },
    reviewed_at: { type: Date, default: null },
    deleted_at: { type: Date, default: null },
    deleted_by: { type: String, default: null },
    anonymized_at: { type: Date, default: null },
    anonymized_by: { type: String, default: null },
    moderation_logs: { type: [ModerationLogSchema], default: [] }
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

ReviewSchema.index({ clinic_id: 1, created_at: -1 });
ReviewSchema.index({ clinic_id: 1, target_type: 1, target_id: 1, created_at: -1 });
ReviewSchema.index({ comment: 'text', author_name: 'text' }, { weights: { comment: 5, author_name: 2 } });

const Review = mongoose.models.Review || mongoose.model('Review', ReviewSchema, 'reviews');

module.exports = {
    createReviewModel,
    Review
};
