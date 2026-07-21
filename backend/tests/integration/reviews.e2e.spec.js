const test = require('node:test');
const assert = require('node:assert/strict');

const { createReviewsService } = require('../../src/modules/reviews/services/reviews.service');
const { createAuditService } = require('../../src/modules/audit/services/audit.service');

function buildAppCtx() {
    const db = { tenants: {}, auditLogs: [], auditDigests: [] };
    const tenants = {
        t1: {
            tenantId: 't1',
            clinicId: 'clinic-A',
            clinicName: 'Clinic A',
            employees: [{ id: 'dent-A', name: 'Dent A', role: 'dentista' }],
            reviews: [],
            ratingSummaries: [],
            reviewTokens: [],
            reviewAuditLogs: [],
            reviewSettings: { qrcode_default_ttl_days: 30, show_stars_on_profiles: true, notify_employee_on_review: false, show_logo_on_review_page: false, review_page_logo_url: '' }
        },
        t2: {
            tenantId: 't2',
            clinicId: 'clinic-B',
            clinicName: 'Clinic B',
            employees: [{ id: 'dent-B', name: 'Dent B', role: 'dentista' }],
            reviews: [],
            ratingSummaries: [],
            reviewTokens: [],
            reviewAuditLogs: [],
            reviewSettings: { qrcode_default_ttl_days: 30, show_stars_on_profiles: false, notify_employee_on_review: false, show_logo_on_review_page: false, review_page_logo_url: '' }
        }
    };
    db.tenants = tenants;

    const auditService = createAuditService({
        uuidv4: (() => { let n = 0; return () => `audit-${++n}`; })(),
        getDatabase: () => db,
        saveDB: () => {}
    });

    const reviewsService = createReviewsService({
        uuidv4: (() => { let n = 0; return () => `review-${++n}`; })(),
        saveDB: () => {},
        getAllTenants: () => tenants,
        getDatabase: () => db,
        jwtSecret: 'e2e-secret',
        auditService
    });

    return { db, tenants, reviewsService };
}

test('e2e submit com token + summary + request removal + anonymize', async () => {
    const { tenants, reviewsService } = buildAppCtx();
    const adminReq = { tenantData: tenants.t1, clinic_id: 'clinic-A', actor: { userId: 'chief-a', role: 'chefe' } };

    const tokenData = await reviewsService.generateToken(adminReq, { clinic_id: 'clinic-A', single_use: false, ttl_days: 30 });
    const submitted = reviewsService.submitReview({}, {
        token: tokenData.token,
        target_type: 'dentista',
        target_id: 'dent-A',
        rating: 5,
        author_name: 'Paciente Teste',
        consent: true
    }, { ip: '10.0.0.1', userAgent: 'e2e-test' });

    assert.equal(submitted.ok, true);
    assert.equal(submitted.verified, true);

    const summary = reviewsService.summary(adminReq, 'dentista', 'dent-A');
    assert.equal(summary.count, 1);
    assert.equal(summary.avg_rating, 5);

    const removalReq = reviewsService.requestRemoval({}, submitted.review_id, {
        clinic_id: 'clinic-A',
        token: tokenData.token,
        reason: 'solicitacao do paciente'
    });
    assert.equal(removalReq.success, true);

    const anonymized = reviewsService.anonymizeReview(adminReq, submitted.review_id, { reauth_password: 'ok' });
    assert.equal(anonymized.author_name, '');
    assert.equal(anonymized.anonymous, true);
});

test('cross-clinic read retorna 403', async () => {
    const { tenants, reviewsService } = buildAppCtx();
    const reqA = { tenantData: tenants.t1, clinic_id: 'clinic-A', actor: { userId: 'chief-a', role: 'chefe' } };

    reviewsService.submitReview(reqA, {
        target_type: 'dentista',
        target_id: 'dent-A',
        rating: 4,
        consent: false,
        anonymous: true
    }, { ip: '10.0.0.2', userAgent: 'e2e-test' });

    const reqCross = { tenantData: tenants.t1, clinic_id: 'clinic-B', actor: { userId: 'chief-b', role: 'chefe' } };
    assert.throws(() => reviewsService.getTargetReviews(reqCross, 'dentista', 'dent-A', {}), /Acesso a dados de outra clinica bloqueado/);
});
