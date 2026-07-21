const express = require('express');

function createAuditRouter(options) {
    const router = express.Router();
    const c = options.controller;
    const requireReauth = (req, res, next) => {
        if (String(req.headers['x-reauth'] || '').trim()) return next();
        return res.status(400).json({ error: 'REAUTH_REQUIRED', message: 'Reautenticacao obrigatoria para acessar logs de auditoria' });
    };

    router.get('/audit/logs', options.validateTenant, options.validateClinicAndRole(['chefe']), requireReauth, c.listAudit);

    router.get('/admin/audit/digests', options.validateAdmin, c.listDigests);
    router.post('/admin/audit/digest', options.validateAdmin, c.createDigest);

    return router;
}

module.exports = { createAuditRouter };
