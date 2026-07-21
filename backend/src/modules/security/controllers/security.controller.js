const { createSessionView } = require('../models/session.model');
const { createAuditLogView } = require('../models/audit-log.model');
const { createSecurityAlertView } = require('../models/security-alert.model');

function createSecurityController(options) {
    const service = options.service;

    function sendResult(res, result) {
        if (!result) return res.status(500).json({ error: 'Resposta vazia do modulo de seguranca' });
        if (result.ok === false) return res.status(result.status || 400).json({ error: result.error || 'Falha de seguranca', details: result.details || undefined, mfaRequired: result.mfaRequired === true });
        return res.status(result.status || 200).json(result.data || { success: true });
    }

    return {
        async refresh(req, res) {
            const result = await service.rotateRefreshToken({ refreshToken: req.body.refreshToken, req, fingerprint: req.body.fingerprint });
            return sendResult(res, result);
        },
        async logout(req, res) {
            const result = await service.revokeByRefreshToken({
                refreshToken: req.body.refreshToken,
                actor: req.actor || null,
                ip: service.resolveIp(req),
                userAgent: String(req.headers['user-agent'] || '')
            });
            return sendResult(res, result);
        },
        async revokeAll(req, res) {
            const result = await service.revokeAllSessionsForClinic({
                tenantId: req.tenantId,
                clinicId: req.tenantData.clinicId || null,
                actor: req.actor || null,
                ip: service.resolveIp(req),
                userAgent: String(req.headers['user-agent'] || '')
            });
            return sendResult(res, result);
        },
        async setupMfa(req, res) {
            const result = await service.setupMfa({ tenantId: req.tenantId, actor: req.actor || null, issuer: req.body.issuer });
            return sendResult(res, result);
        },
        async confirmMfa(req, res) {
            const result = await service.confirmMfa({ tenantId: req.tenantId, actor: req.actor || null, code: req.body.code });
            return sendResult(res, result);
        },
        async disableMfa(req, res) {
            const result = await service.disableMfa({
                tenantId: req.tenantId,
                actor: req.actor || null,
                code: req.body.code,
                password: req.body.password,
                passwordHash: req.body.passwordHash,
                ip: service.resolveIp(req),
                userAgent: String(req.headers['user-agent'] || '')
            });
            return sendResult(res, result);
        },
        getSettings(req, res) {
            const result = service.getSecuritySettingsSummary({ tenantId: req.tenantId, actor: req.actor || null });
            return sendResult(res, result);
        },
        updateSettings(req, res) {
            const result = service.updateTenantSettings({ tenantId: req.tenantId, actor: req.actor || null, payload: req.body || {} });
            return sendResult(res, result);
        },
        getSessions(req, res) {
            const data = service.listSessions({ tenantId: req.tenantId, includeRevoked: String(req.query.includeRevoked || '').toLowerCase() === 'true' });
            res.json({ success: true, sessions: data.sessions.map(createSessionView), total: data.total });
        },
        async revokeSession(req, res) {
            const result = await service.revokeSessionById({
                sessionId: req.params.sessionId,
                actor: req.actor || null,
                ip: service.resolveIp(req),
                userAgent: String(req.headers['user-agent'] || '')
            });
            return sendResult(res, result);
        },
        getAlerts(req, res) {
            const data = service.listAlerts({
                tenantId: req.tenantId,
                unreadOnly: String(req.query.unreadOnly || '').toLowerCase() === 'true',
                limit: req.query.limit
            });
            res.json({ success: true, alerts: data.alerts.map(createSecurityAlertView), total: data.total });
        },
        getLockedUsers(req, res) {
            const data = service.listLockedUsers({ tenantId: req.tenantId });
            res.json(data);
        },
        unlockUser(req, res) {
            const result = service.unlockUser({
                tenantId: req.tenantId,
                clinicId: req.tenantData.clinicId || null,
                actor: req.actor || null,
                userId: req.params.userId
            });
            return sendResult(res, result);
        },
        getAudit(req, res) {
            const data = service.listAuditLogs({
                tenantId: req.tenantId,
                from: req.query.from,
                to: req.query.to,
                page: req.query.page,
                pageSize: req.query.pageSize
            });
            res.json({
                success: true,
                logs: data.logs.map(createAuditLogView),
                total: data.total,
                page: data.page,
                pageSize: data.pageSize,
                digests: data.digests || []
            });
        }
    };
}

module.exports = {
    createSecurityController
};
