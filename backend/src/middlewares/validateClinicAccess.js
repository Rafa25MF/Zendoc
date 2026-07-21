function createValidateClinicAccess() {
    return function validateClinicAccess(req, res, next) {
        const clinicFromTenant = String(req.tenantData.clinicId || '').trim();
        const clinicFromActor = String(
            req.actor.clinicId
            || req.user.clinic_id
            || req.user.clinicId
            || req.authPayload.clinic_id
            || req.authPayload.clinicId
            || ''
        ).trim();
        const clinicFromRequest = String(req.clinic_id || '').trim();
        const resolved = clinicFromRequest || clinicFromActor || clinicFromTenant;

        if (!resolved) {
            return res.status(403).json({ error: 'CLINIC_CONTEXT_MISSING', message: 'Clinica nao identificada para esta sessao' });
        }
        if (clinicFromTenant && resolved && clinicFromTenant !== resolved) {
            return res.status(403).json({ error: 'CLINIC_ACCESS_DENIED', message: 'Acesso a dados de outra clinica bloqueado' });
        }

        req.clinic_id = resolved;
        return next();
    };
}

function createValidateClinicAndRole(validateClinicAccess) {
    return function validateClinicAndRole(roles) {
        const allowed = new Set((roles || []).map((item) => String(item || '').trim().toLowerCase()));
        return function clinicRoleGuard(req, res, next) {
            return validateClinicAccess(req, res, function afterClinicCheck() {
                const role = String(req.actor.role || req.user.role || '').trim().toLowerCase();
                if (!allowed.size || allowed.has(role)) return next();
                return res.status(403).json({ error: 'ROLE_ACCESS_DENIED', message: 'Perfil sem permissao para esta acao' });
            });
        };
    };
}

module.exports = {
    createValidateClinicAccess,
    createValidateClinicAndRole
};
