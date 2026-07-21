function createAggregateRatingsJob(options = {}) {
    const getAllTenants = typeof options.getAllTenants === 'function' ? options.getAllTenants : () => ({});
    const saveDB = typeof options.saveDB === 'function' ? options.saveDB : () => {};

    function run() {
        const tenants = getAllTenants() || {};
        let updated = 0;
        Object.values(tenants).forEach((tenant) => {
            if (!tenant || typeof tenant !== 'object') return;
            if (!Array.isArray(tenant.reviews)) return;
            if (!Array.isArray(tenant.ratingSummaries)) tenant.ratingSummaries = [];
            const map = new Map();
            tenant.reviews.forEach((review) => {
                if (review.deleted_at || review.status !== 'published' || review.verified !== true) return;
                const key = `${review.target_type}:${review.target_id}`;
                const agg = map.get(key) || { target_type: review.target_type, target_id: review.target_id, count: 0, sum: 0 };
                agg.count += 1;
                agg.sum += Number(review.rating || 0);
                map.set(key, agg);
            });
            tenant.ratingSummaries = Array.from(map.values()).map((item) => ({
                id: `${item.target_type}-${item.target_id}`,
                target_type: item.target_type,
                target_id: item.target_id,
                avg_rating: item.count ? Number((item.sum / item.count).toFixed(2)) : 0,
                count: item.count,
                updated_at: new Date().toISOString()
            }));
            updated += 1;
        });
        if (updated) saveDB();
        return { updated_tenants: updated };
    }

    return { run };
}

module.exports = { createAggregateRatingsJob };
