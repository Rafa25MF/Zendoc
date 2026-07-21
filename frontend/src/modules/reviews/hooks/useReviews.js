import { useCallback, useMemo, useState } from 'react';

function buildQuery(filters, extra = {}) {
    const params = new URLSearchParams();
    if (filters.ratings.length) params.set('ratings', filters.ratings.join(','));
    if (filters.status) params.set('status', filters.status);
    if (filters.verified !== '') params.set('verified', filters.verified);
    if (filters.targetType) params.set('target_type', filters.targetType);
    if (filters.targetId) params.set('target_id', filters.targetId);
    if (filters.from) params.set('from', filters.from);
    if (filters.to) params.set('to', filters.to);
    if (filters.sort) params.set('sort', filters.sort);
    if (filters.text) params.set('q', filters.text);
    Object.entries(extra).forEach(([key, value]) => {
        if (value !== undefined && value !== null && value !== '') params.set(key, value);
    });
    return params.toString();
}

export function useReviews({ apiBase, token, tenantId }) {
    const [filters, setFilters] = useState({
        ratings: [],
        status: '',
        verified: '',
        targetType: '',
        targetId: '',
        from: '',
        to: '',
        sort: 'recent',
        text: ''
    });
    const [list, setList] = useState({ items: [], next_cursor: null, total: 0 });
    const [summary, setSummary] = useState(null);
    const [loading, setLoading] = useState(false);

    const headers = useMemo(() => ({
        'Content-Type': 'application/json',
        Authorization: token ? `Bearer ${token}` : undefined,
        'X-Tenant-ID': tenantId || undefined
    }), [token, tenantId]);

    const loadReviews = useCallback(async (reset) => {
        setLoading(true);
        try {
            const listUrl = `${apiBase}/reviews${buildQuery(filters, { cursor: reset ? '' : list.next_cursor || '' })}`;
            const listRes = await fetch(listUrl, { headers });
            const listData = await listRes.json();
            if (listRes.ok) setList(listData);

            const summaryUrl = `${apiBase}/reviews/summary${buildQuery(filters)}`;
            const summaryRes = await fetch(summaryUrl, { headers });
            const summaryData = await summaryRes.json();
            if (summaryRes.ok) setSummary(summaryData.summary || null);
        } finally {
            setLoading(false);
        }
    }, [apiBase, filters, headers, list.next_cursor]);

    const exportCsv = useCallback(async () => {
        const url = `${apiBase}/reviews/export${buildQuery(filters)}`;
        const res = await fetch(url, { headers });
        if (!res.ok) return;
        const blob = await res.blob();
        const link = document.createElement('a');
        link.href = window.URL.createObjectURL(blob);
        link.download = `reviews-${new Date().toISOString().slice(0, 10)}.csv`;
        document.body.appendChild(link);
        link.click();
        link.remove();
    }, [apiBase, filters, headers]);

    const moderateOne = useCallback(async (id, action, payload = {}) => {
        const res = await fetch(`${apiBase}/reviews/${id}/moderate`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ action, ...payload })
        });
        if (res.ok) await loadReviews(true);
        return res.ok;
    }, [apiBase, headers, loadReviews]);

    const moderateBulk = useCallback(async (action, ids, reason = '') => {
        const res = await fetch(`${apiBase}/reviews/bulk-moderate`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ action, ids, reason })
        });
        if (res.ok) await loadReviews(true);
        return res.ok;
    }, [apiBase, headers, loadReviews]);

    return {
        filters,
        setFilters,
        list,
        summary,
        loading,
        loadReviews,
        exportCsv,
        moderateOne,
        moderateBulk
    };
}
