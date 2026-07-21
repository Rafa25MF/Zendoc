function createAuditDigestJob(auditService) {
    return function runAuditDigestJob(day, clinicId) {
        if (!auditService.digestForDay) {
            throw new Error('Audit service indisponivel para digest');
        }
        return auditService.digestForDay(day || null, clinicId || null);
    };
}

module.exports = { createAuditDigestJob };
