function createRatingSummaryModel(payload) {
    return {
        id: payload.id,
        target_type: payload.target_type,
        target_id: payload.target_id,
        avg_rating: Number(payload.avg_rating || 0),
        count: Number(payload.count || 0),
        updated_at: payload.updated_at || new Date().toISOString()
    };
}

module.exports = { createRatingSummaryModel };

