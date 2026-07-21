const test = require('node:test');
const assert = require('node:assert/strict');

const { createReviewsService } = require('../../src/modules/reviews/services/reviews.service');
const { createAuditService } = require('../../src/modules/audit/services/audit.service');
const { ensureClinicFilter } = require('../../src/utils/tenantQuery');

function buildCtx() {
    const db = { tenants: {}, auditLogs: [], auditDigests: [] };
    const tenants = {
        t1: {
            tenantId: 't1',
            clinicId: 'c1',
            clinicName: 'Clinica A',
            employees: [{ id: 'd1', name: 'Dr A', role: 'dentista' }],
            reviews: [],
            ratingSummaries: [],
            reviewTokens: [],
            reviewAuditLogs: [],
            reviewSettings: { qrcode_default_ttl_days: 30, show_stars_on_profiles: false, notify_employee_on_review: false, show_logo_on_review_page: false, review_page_logo_url: '' }
        },
        t2: {
            tenantId: 't2',
            clinicId: 'c2',
            clinicName: 'Clinica B',
            employees: [{ id: 'd2', name: 'Dr B', role: 'dentista' }],
            reviews: [],
            ratingSummaries: [],
            reviewTokens: [],
            reviewAuditLogs: [],
            reviewSettings: { qrcode_default_ttl_days: 30, show_stars_on_profiles: false, notify_employee_on_review: false, show_logo_on_review_page: false, review_page_logo_url: '' }
        }
    };
    db.tenants = tenants;

    const auditService = createAuditService({
        uuidv4: (() => { let n = 0; return () => `a-${++n}`; })(),
        getDatabase: () => db,
        saveDB: () => {}
    });

    const reviewsService = createReviewsService({
        uuidv4: (() => { let n = 0; return () => `r-${++n}`; })(),
        saveDB: () => {},
        getAllTenants: () => tenants,
        getDatabase: () => db,
        jwtSecret: 'test-secret',
        auditService
    });

    return { db, tenants, auditService, reviewsService };
}

test('submit sem consentimento com author_name retorna 400', async () => {
    const { reviewsService, tenants } = buildCtx();
    const req = { tenantData: tenants.t1, clinic_id: 'c1' };

    assert.throws(() => reviewsService.submitReview(req, {
        target_type: 'dentista',
        target_id: 'd1',
        rating: 5,
        author_name: 'Rafael',
        consent: false
    }, { ip: '1.1.1.1', userAgent: 'unit-test' }), /Consentimento LGPD obrigatorio/);
});

test('anonymous sem PII e consent=false e aceito e audita', async () => {
    const { reviewsService, tenants, db } = buildCtx();
    const req = { tenantData: tenants.t1, clinic_id: 'c1' };

    const result = reviewsService.submitReview(req, {
        target_type: 'dentista',
        target_id: 'd1',
        rating: 4,
        anonymous: true,
        consent: false
    }, { ip: '2.2.2.2', userAgent: 'unit-test' });

    assert.equal(result.ok, true);
    assert.equal(tenants.t1.reviews[0].anonymous, true);
    assert.equal(tenants.t1.reviews[0].consent, false);
    assert.equal((db.auditLogs || []).some((l) => l.action === 'review_submitted'), true);
});

test('delete e anonymize criam auditoria e removem PII', async () => {
    const { reviewsService, tenants, db } = buildCtx();
    const req = { tenantData: tenants.t1, clinic_id: 'c1', actor: { userId: 'chief-1', role: 'chefe' } };

    const created = reviewsService.submitReview(req, {
        target_type: 'dentista',
        target_id: 'd1',
        rating: 5,
        author_name: 'Nome PII',
        consent: true
    }, { ip: '3.3.3.3', userAgent: 'unit-test' });

    const anonymized = reviewsService.anonymizeReview(req, created.review_id, { reauth_password: 'ok' });
    assert.equal(anonymized.anonymous, true);
    assert.equal(anonymized.author_name, '');

    const deleted = reviewsService.deleteReview(req, created.review_id, { reauth_password: 'ok', reason: 'pedido do paciente' });
    assert.equal(deleted.status, 'deleted');

    assert.equal((db.auditLogs || []).some((l) => l.action === 'review_anonymized'), true);
    assert.equal((db.auditLogs || []).some((l) => l.action === 'review_deleted'), true);
});

test('tenantQuery/clinic filter bloqueia cross-clinic', async () => {
    assert.throws(() => ensureClinicFilter({ clinica_id: 'c2' }, { clinic_id: 'c1' }), /cross-clinic/i);
});

test('digest diario HMAC e gerado', async () => {
    process.env.AUDIT_HMAC_KEY = 'digest-key-test';
    const { auditService, db } = buildCtx();

    auditService.create('review_submitted', { clinic_id: 'c1', target_type: 'review', target_id: 'r-1', req: { headers: {} } });
    const digest = auditService.digestForDay(new Date().toISOString().slice(0, 10), 'c1');

    assert.equal(!!digest.digest, true);
    assert.equal(Array.isArray(db.auditDigests), true);
    assert.equal(db.auditDigests.length > 0, true);
});
