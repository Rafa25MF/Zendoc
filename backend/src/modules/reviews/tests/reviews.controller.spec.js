const test = require('node:test');
const assert = require('node:assert/strict');

const { createReviewsService } = require('../services/reviews.service');

function buildTenant() {
    return {
        tenantId: 't1',
        clinicId: 'c1',
        clinicName: 'Clinica A',
        reviews: [
            { id: 'r1', clinica_id: 'c1', target_type: 'dentista', target_id: 'd1', rating: 5, comment: 'Excelente', author_name: 'Ana', anonymous: false, verified: true, status: 'published', created_at: new Date().toISOString() }
        ],
        ratingSummaries: [],
        reviewTokens: [],
        reviewAuditLogs: []
    };
}

test('listReviews retorna itens com preview', async () => {
    const tenant = buildTenant();
    const service = createReviewsService({
        uuidv4: () => 'id-1',
        saveDB: () => {},
        getAllTenants: () => ({ [tenant.tenantId]: tenant }),
        jwtSecret: 'test'
    });
    const req = { tenantId: tenant.tenantId, tenantData: tenant, clinic_id: tenant.clinicId, actor: { role: 'chefe' } };
    const result = service.listReviews(req, {});
    assert.equal(result.items.length, 1);
    assert.ok(String(result.items[0].comment_preview || '').length <= 180);
});
