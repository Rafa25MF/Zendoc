function createSecurityMiddlewares(options) {
    const service = options.service;

    function applyGlobalRateLimit(req, res, next) {
        const result = service.applyGlobalRateLimit(req);
        if (result.allowed) return next();
        return res.status(result.status || 429).json({ error: result.error || 'Rate limit atingido' });
    }

    function rejectDangerousPayload(req, res, next) {
        try {
            service.assertNoDangerousKeys(req.body);
            service.assertNoDangerousKeys(req.query);
            return next();
        } catch (error) {
            return res.status(400).json({ error: error.message || 'Payload invalido' });
        }
    }

    function authorize(allowedRoles, authorizeOptions = {}) {
        const allowed = new Set((allowedRoles || []).map((role) => String(role || '').trim().toLowerCase()).filter(Boolean));
        return (req, res, next) => {
            if (!req.authPayload && !req.actor) {
                return res.status(401).json({ error: 'Token ou contexto de autenticacao ausente' });
            }
            const tenantData = req.tenantData || {};
            const authPayload = req.authPayload || {};
            const actor = req.actor || authPayload;
            if (!req.tenantId || !tenantData.clinicId) {
                return res.status(403).json({ error: 'Contexto da clinica nao validado' });
            }
            const role = String(actor.role || '').trim().toLowerCase();
            const actorClinicId = String(actor.clinicId || actor.clinica_id || authPayload.clinicId || '').trim();
            const tenantClinicId = String(tenantData.clinicId || '').trim();
            if (actorClinicId && tenantClinicId && actorClinicId !== tenantClinicId) {
                return res.status(403).json({ error: 'Clinica do token difere do recurso solicitado' });
            }
            if (!allowed.has(role)) {
                return res.status(403).json({ error: 'Perfil sem permissao para esta acao' });
            }
            if (authorizeOptions.resourceOwnerField) {
                const ownerValue = req.params?.[authorizeOptions.resourceOwnerField]
                    || req.body?.[authorizeOptions.resourceOwnerField]
                    || req.query?.[authorizeOptions.resourceOwnerField];
                const actorOwner = actor.dentistId || actor.userId || null;
                if (ownerValue && actorOwner && String(ownerValue) !== String(actorOwner) && role !== 'chefe') {
                    return res.status(403).json({ error: 'Recurso nao pertence ao profissional autenticado' });
                }
            }
            return next();
        };
    }

    async function requireReauth(req, res, next) {
        const body = req.body || {};
        const query = req.query || {};
        const result = await service.reauthenticateSensitiveAction({
            tenantId: req.tenantId,
            actor: req.actor || null,
            password: body.password || req.headers['x-reauth-password'],
            passwordHash: body.passwordHash || req.headers['x-reauth-password-hash'],
            totpCode: body.totpCode || req.headers['x-reauth-totp'],
            action: body.reauthAction || query.reauthAction || 'sensitive',
            requireMfa: body.requireMfa === true,
            ip: service.resolveIp(req),
            userAgent: String(req.headers['user-agent'] || '')
        });
        if (result.ok) return next();
        return res.status(result.status || 403).json({ error: result.error || 'Reautenticacao falhou' });
    }

    return {
        applyGlobalRateLimit,
        rejectDangerousPayload,
        authorize,
        requireReauth
    };
}

module.exports = {
    createSecurityMiddlewares
};
