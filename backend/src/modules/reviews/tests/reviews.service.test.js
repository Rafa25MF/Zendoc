const test = require('node:test');
const assert = require('node:assert/strict');

const { createReviewsService } = require('../services/reviews.service');

function setupCtx() {
    const tenants = {
        t1: {
            tenantId: 't1',
            clinicId: 'c1',
            clinicName: 'Clinica Teste',
            employees: [{ id: 'd1', name: 'Dr A', role: 'dentista' }],
            reviews: [],
            ratingSummaries: [],
            reviewTokens: [],
            reviewAuditLogs: [],
            reviewSettings: { qrcode_default_ttl_days: 30, show_stars_on_profiles: true, notify_employee_on_review: false, show_logo_on_review_page: false, review_page_logo_url: '' }
        }
    };
    const service = createReviewsService({
        uuidv4: (() => { let n = 0; return () => `id-${++n}`; })(),
        saveDB: () => {},
        getAllTenants: () => tenants,
        jwtSecret: 'test-secret'
    });
    const req = { tenantId: 't1', tenantData: tenants.t1, actor: { role: 'chefe', userId: 'u1' } };
    return { service, req, tenants };
}

test('reviews token generate and submit verified', async () => {
    const { service, req } = setupCtx();
    const tokenData = await service.generateToken(req, { clinic_id: 'c1', single_use: false, max_usage: 10, ttl_days: 30 });
    assert.equal(!!tokenData.token, true);

    const result = service.submitReview({}, {
        token: tokenData.token,
        target_type: 'dentista',
        target_id: 'd1',
        rating: 5,
        comment: 'excelente',
        clinic_id: 'c1',
        consent: true
    }, { ip: '1.1.1.1', userAgent: 'test' });

    assert.equal(result.ok, true);
    assert.equal(result.verified, true);
    const summary = service.summary(req, 'dentista', 'd1');
    assert.equal(summary.count, 1);
    assert.equal(summary.avg_rating, 5);
});

test('reviews moderation recalculates summary', async () => {
    const { service, req } = setupCtx();
    const tokenData = await service.generateToken(req, { clinic_id: 'c1' });

    const result = service.submitReview({}, {
        token: tokenData.token,
        target_type: 'dentista',
        target_id: 'd1',
        rating: 4,
        clinic_id: 'c1',
        consent: true
    }, { ip: '2.2.2.2', userAgent: 'test' });

    const summaryBefore = service.summary(req, 'dentista', 'd1');
    assert.equal(summaryBefore.count, 1);

    service.moderate(req, result.review_id, { action: 'hide', note: 'ocultar' });
    const summaryAfter = service.summary(req, 'dentista', 'd1');
    assert.equal(summaryAfter.count, 0);
});

