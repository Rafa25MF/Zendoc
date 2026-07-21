const express = require('express');
const request = require('supertest');

const { createReviewsService } = require('../../src/modules/reviews/services/reviews.service');
const { createReviewsController } = require('../../src/modules/reviews/controllers/reviews.controller');
const { createReviewsRouter } = require('../../src/modules/reviews/routes/reviews.routes');

function buildTenant() {
    return {
        tenantId: 't1',
        clinicId: 'c1',
        clinicName: 'Clinica A',
        employees: [{ id: 'd1', name: 'Dr A', role: 'dentista' }],
        reviews: [
            { id: 'r1', clinica_id: 'c1', target_type: 'dentista', target_id: 'd1', rating: 5, comment: 'Excelente', author_name: 'Ana', anonymous: false, verified: true, status: 'published', created_at: new Date('2026-03-01').toISOString() },
            { id: 'r2', clinica_id: 'c1', target_type: 'dentista', target_id: 'd1', rating: 2, comment: 'Ruim', author_name: 'Bob', anonymous: false, verified: false, status: 'flagged', created_at: new Date('2026-03-02').toISOString() }
        ],
        ratingSummaries: [],
        reviewTokens: [],
        reviewAuditLogs: []
    };
}

function buildService(tenant) {
    return createReviewsService({
        uuidv4: (() => { let n = 0; return () => `id-${++n}`; })(),
        saveDB: () => {},
        getAllTenants: () => ({ [tenant.tenantId]: tenant }),
        jwtSecret: 'test'
    });
}

function buildApp(tenant, role = 'chefe') {
    const service = buildService(tenant);
    const controller = createReviewsController({ service });
    const app = express();
    app.use(express.json());
    const validateTenant = (req, res, next) => {
        req.tenantId = tenant.tenantId;
        req.tenantData = tenant;
        req.clinic_id = tenant.clinicId;
        req.actor = { role, userId: 'u-1', clinicId: tenant.clinicId };
        return next();
    };
    const validateClinicAccess = (req, res, next) => next();
    const validateClinicAndRole = () => (req, res, next) => {
        if (role !== 'chefe') return res.status(403).json({ error: 'ROLE_ACCESS_DENIED' });
        return next();
    };
    const router = createReviewsRouter({
        controller,
        validateTenant,
        validateClinicAccess,
        validateClinicAndRole
    });
    app.use('/api/reviews', router);
    return app;
}

test('GET /api/reviews lista com filtros', async () => {
    const tenant = buildTenant();
    const app = buildApp(tenant, 'chefe');
    const res = await request(app).get('/api/reviews?ratings=5&status=published');
    expect(res.status).toBe(200);
    expect(res.body.items.length).toBe(1);
    expect(res.body.items[0].id).toBe('r1');
});

test('GET /api/reviews/summary retorna distribuicao', async () => {
    const tenant = buildTenant();
    const app = buildApp(tenant, 'chefe');
    const res = await request(app).get('/api/reviews/summary');
    expect(res.status).toBe(200);
    expect(res.body.summary.total).toBe(2);
    expect(res.body.summary.distribution[5]).toBe(1);
});

test('POST /api/reviews/bulk-moderate exige chefe', async () => {
    const tenant = buildTenant();
    const app = buildApp(tenant, 'dentista');
    const res = await request(app).post('/api/reviews/bulk-moderate').send({ ids: ['r1'], action: 'flag' });
    expect(res.status).toBe(403);
});

test('GET /api/reviews/export gera CSV', async () => {
    const tenant = buildTenant();
    const app = buildApp(tenant, 'chefe');
    const res = await request(app).get('/api/reviews/export?ratings=5');
    expect(res.status).toBe(200);
    expect(res.text).toMatch(/id,clinic_id,target_type/);
    expect(res.text).toMatch(/r1/);
});
