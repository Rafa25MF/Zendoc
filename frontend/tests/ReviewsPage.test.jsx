import React from 'react';
import { render, screen } from '@testing-library/react';
import { ReviewsPage } from '../src/pages/ReviewsPage';

beforeEach(() => {
    global.fetch = jest.fn()
        .mockResolvedValueOnce({
            ok: true,
            json: async () => ({ items: [], next_cursor: null, total: 0 })
        })
        .mockResolvedValueOnce({
            ok: true,
            json: async () => ({ summary: { total: 0, avg_rating: 0, distribution: {}, by_status: {} } })
        });
});

test('renderiza pagina de avaliacoes', async () => {
    render(<ReviewsPage apiBase="/api" token="x" tenantId="t1" />);
    expect(await screen.findByText(/Avaliações/i)).toBeInTheDocument();
});
