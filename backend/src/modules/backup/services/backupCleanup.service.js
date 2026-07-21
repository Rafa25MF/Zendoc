const { getEnvConfig } = require('../../../../tools/backup/lib/config');
const { createLogger } = require('../../../../tools/backup/lib/logger');
const { cleanupClinicBackups, prunePendingDeletions } = require('../../../../tools/backup/lib/core');

function createBackupCleanupService() {
    return {
        handleClinicDelete(clinicaId, performedBy, ip) {
            const config = getEnvConfig();
            const logger = createLogger(config.logPath, false);
            return cleanupClinicBackups(config, logger, clinicaId, performedBy, ip);
        },
        prunePendingDeletions() {
            const config = getEnvConfig();
            const logger = createLogger(config.logPath, false);
            return prunePendingDeletions(config, logger);
        }
    };
}

module.exports = { createBackupCleanupService };


