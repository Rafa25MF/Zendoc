const { getEnvConfig } = require('../tools/backup/lib/config');
const { createLogger } = require('../tools/backup/lib/logger');
const { cleanupClinicBackups, prunePendingDeletions } = require('../tools/backup/lib/core');

function createBackupCleanupService() {
  const config = getEnvConfig();
  const logger = createLogger(config.logPath, false);
  return {
    handleClinicDelete(clinicId, performedBy, ip) {
      return cleanupClinicBackups(config, logger, clinicId, performedBy, ip);
    },
    prunePending() {
      return prunePendingDeletions(config, logger);
    }
  };
}

module.exports = { createBackupCleanupService };


