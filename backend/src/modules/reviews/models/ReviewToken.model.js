function createReviewTokenModel(payload) {
    return {
        id: payload.id,
        token_hash: payload.token_hash,
        clinic_id: payload.clinic_id || null,
        appointment_id: payload.appointment_id || null,
        generated_by_user_id: payload.generated_by_user_id || null,
        created_at: payload.created_at || new Date().toISOString(),
        expires_at: payload.expires_at,
        single_use: payload.single_use === true,
        usage_count: Number(payload.usage_count || 0),
        max_usage: Number(payload.max_usage || (payload.single_use ? 1 : 10000)),
        description: String(payload.description || '').trim(),
        review_url: payload.review_url || null,
        invalidated_at: payload.invalidated_at || null
    };
}

module.exports = { createReviewTokenModel };

