function createPruneDeletedReviewsJob(reviewsModule) {
    return function runPruneDeletedReviews() {
        if (!reviewsModule.service.pruneDeletedReviews) {
            return { removed: 0, retention_days: Number(process.env.REVIEW_SOFT_DELETE_RETENTION_DAYS || 30) || 30 };
        }
        return reviewsModule.service.pruneDeletedReviews(process.env.REVIEW_SOFT_DELETE_RETENTION_DAYS);
    };
}

module.exports = { createPruneDeletedReviewsJob };
