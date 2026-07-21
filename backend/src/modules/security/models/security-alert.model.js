function createSecurityAlertView(alert) {
    return {
        id: alert.id,
        tenantId: alert.tenantId || null,
        clinica_id: alert.clinica_id || null,
        type: alert.type || 'generic',
        severity: alert.severity || 'medium',
        message: alert.message || '',
        details: alert.details || {},
        ip: alert.ip || null,
        createdAt: alert.createdAt || null,
        read: alert.read === true
    };
}

module.exports = {
    createSecurityAlertView
};
