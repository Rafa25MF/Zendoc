import { useEffect, useState } from 'react';
import { ReviewFilters } from '../modules/reviews/ReviewFilters';
import { ReviewsTable } from '../modules/reviews/ReviewsTable';
import { ReviewDetailModal } from '../modules/reviews/ReviewDetailModal';
import { ReviewCharts } from '../modules/reviews/ReviewCharts';
import { useReviews } from '../modules/reviews/hooks/useReviews';

export function ReviewsPage({ apiBase = '/api', token = '', tenantId = '' }) {
    const [selectedReview, setSelectedReview] = useState(null);
    const { filters, setFilters, list, summary, loading, loadReviews, exportCsv, moderateBulk, moderateOne } = useReviews({
        apiBase,
        token,
        tenantId
    });

    useEffect(() => {
        loadReviews(true);
    }, [filters]);

    return (
        <div className="space-y-6">
            <ReviewFilters filters={filters} onChange={setFilters} onExport={exportCsv} />
            <ReviewCharts summary={summary} />
            <ReviewsTable
                rows={list.items}
                loading={loading}
                onSelect={setSelectedReview}
                onBulkAction={moderateBulk}
                onAction={moderateOne}
                pagination={list}
                onLoadMore={() => loadReviews(false)}
            />
            <ReviewDetailModal
                review={selectedReview}
                onClose={() => setSelectedReview(null)}
                onAction={moderateOne}
            />
        </div>
    );
}
