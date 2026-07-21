function createValidateClinicAndAuth(options = {}) {
    const verifyAccessToken = options.verifyAccessToken;
    const auditService = options.auditService;
    const getTenantById = options.getTenantById;
    const resolveActor = options.resolveActor;

    function resolveToken(req) {
        const auth = req.headers.authorization || '';
        if (auth.startsWith('Bearer ')) return auth.slice(7);
        return '';
    }

    return async function validateClinicAndAuth(req, res, next) {
        const path = String(req.originalUrl || req.path || '').split('?')[0];
        if (path.startsWith('/public') ||
            path.startsWith('/api/public') ||
            path.startsWith('/api/reviews/public') ||
            path.startsWith('/api/reviews/submit')) {
            return next();
        }
        const token = resolveToken(req);
        if (!token) return res.status(401).json({ error: 'Token de autenticação obrigatório' });
        const payload = typeof verifyAccessToken === 'function'
            ? await Promise.resolve(verifyAccessToken(token))
            : null;
        if (!payload || !payload.tenantId) return res.status(401).json({ error: 'Sessão inválida ou expirada' });

        const tenantId = String(payload.tenantId || '').trim();
        const tenant = typeof getTenantById === 'function' ? getTenantById(tenantId) : null;
        if (!tenant) return res.status(404).json({ error: 'Clínica não encontrada' });

        req.user = payload;
        req.tenantId = tenantId;
        req.tenantData = tenant;
        req.actor = typeof resolveActor === 'function' ? resolveActor(req, tenant) : req.actor;

        const clinicFromPayload = String(payload.clinicId || '').trim();
        const clinicFromTenant = String(tenant.clinicId || '').trim();
        req.clinic_id = clinicFromPayload || clinicFromTenant || null;
        if (!req.clinic_id) console.warn('[AUTH] CLINIC_CONTEXT_MISSING', { path, tenantId, clinicFromPayload, clinicFromTenant });
        if (!req.clinic_id) {
            return res.status(403).json({ error: 'CLINIC_CONTEXT_MISSING' });
        }
        if (clinicFromPayload && clinicFromTenant && clinicFromPayload !== clinicFromTenant) {
            console.warn('[AUTH] CLINIC_ACCESS_DENIED', { path, tenantId, clinicFromPayload, clinicFromTenant });
            if (auditService.create) {
                auditService.create('clinic_access_blocked', {
                    tenantData: tenant,
                    user: { userId: payload.userId || null },
                    target: { type: 'clinic', id: clinicFromPayload },
                    details: { tenantClinicId: clinicFromTenant }
                });
            }
            return res.status(403).json({ error: 'CLINIC_ACCESS_DENIED' });
        }
        return next();
    };
}

module.exports = {
    createValidateClinicAndAuth
};
