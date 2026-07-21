const express = require('express');
const { body, param, validationResult } = require('express-validator');

function createReviewsRouter(options) {
    const router = express.Router();
    const c = options.controller;
    const clinicRole = options.validateClinicAndRole;
    const clinicOnly = options.validateClinicAccess;
    const validate = (rules) => [
        ...rules,
        (req, res, next) => {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                return res.status(400).json({ error: 'Dados invalidos', details: errors.array() });
            }
            return next();
        }
    ];

    router.get('/public/token-info', c.publicTokenInfo);
    router.get('/public/:token', c.publicTokenInfo);
    router.post('/submit', validate([
        body('rating').isNumeric(),
        body('target_type').optional().isString(),
        body('target_id').optional().isString()
    ]), c.submit);
    router.post('/', validate([
        body('comentario').custom((value, { req }) => {
            const msg = String(value || req.body.comment || '').trim();
            if (!msg) throw new Error('Comentario obrigatorio');
            return true;
        }),
        body('profissional_id').custom((value) => {
            if (!String(value || '').trim()) throw new Error('Profissional obrigatorio');
            return true;
        }),
        body('nome').optional().isString(),
        body('paciente_nome').optional().isString(),
        body('anonimo').optional().isBoolean(),
        body('consentimento').custom((value) => {
            if (value !== true) throw new Error('Consentimento obrigatorio');
            return true;
        }),
        body('rating').optional().isNumeric()
    ]), c.submitPublic);
    router.post('/:id/request-removal', c.requestRemoval);

    router.use(options.validateTenant);
    router.use(clinicOnly);
    router.get('/panel/data', clinicRole(['chefe', 'secretaria', 'dentista']), c.panelData);
    router.post('/settings', clinicRole(['chefe']), c.saveSettings);
    router.post('/settings/logo', clinicRole(['chefe']), c.uploadLogoMiddleware, c.uploadLogo);

    router.post('/token/generate', clinicRole(['chefe', 'secretaria']), c.tokenGenerate);
    router.post('/token/regenerate', clinicRole(['chefe']), c.tokenRegenerate);

    router.get('/', clinicRole(['chefe', 'secretaria', 'dentista']), c.list);
    router.get('/summary', clinicRole(['chefe', 'secretaria', 'dentista']), c.listSummary);
    router.get('/export', clinicRole(['chefe']), c.export);
    router.get('/:id', clinicRole(['chefe', 'secretaria', 'dentista']), c.detail);
    router.get('/target/:targetType/:targetId', clinicRole(['chefe', 'secretaria', 'dentista']), c.target);
    router.get('/summary/:targetType/:targetId', clinicRole(['chefe', 'secretaria', 'dentista']), c.summary);
    router.get('/clinic/:clinicId/pending', clinicRole(['chefe']), c.pending);
    router.post('/:id/moderate', clinicRole(['chefe']), validate([
        param('id').isString(),
        body('action').isString(),
        body('note').optional().isString()
    ]), c.moderate);
    router.post('/bulk-moderate', clinicRole(['chefe']), validate([
        body('ids').isArray({ min: 1 }),
        body('action').isString()
    ]), c.bulkModerate);
    router.delete('/:id', clinicRole(['chefe']), c.remove);
    router.delete('/:id/permanent', clinicRole(['chefe']), c.removePermanent);
    router.post('/:id/anonymize', clinicRole(['chefe']), c.anonymize);
    router.post('/:id/auto-anonymize', clinicRole(['chefe']), c.autoAnonymize);
    router.get('/audit/logs', clinicRole(['chefe']), c.audit);

    return router;
}

module.exports = { createReviewsRouter };
