function createAuditLogView(log) {
    return {
        id: log.id,
        user_id: log.user_id || null,
        clinica_id: log.clinica_id || null,
        tenantId: log.tenantId || null,
        action: log.action || 'unknown_action',
        target: log.target || null,
        before: log.before || null,
        after: log.after || null,
        ip: log.ip || null,
        user_agent: log.user_agent || null,
        timestamp: log.timestamp || null
    };
}

module.exports = {
    createAuditLogView
};
