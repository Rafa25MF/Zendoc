const { getEnvConfig } = require('../tools/backup/lib/config');
const { createLogger } = require('../tools/backup/lib/logger');
const { createBackup, verifyBackup, restoreBackup, pruneBackups, backupStatus } = require('../tools/backup/lib/core');
const { verifyBackupFile, saveChecksum } = require('./backupVerifier');

function createBackupService() {
  const config = getEnvConfig();
  const logger = createLogger(config.logPath, false);
  return {
    run(type, opts = {}) {
      const result = createBackup(config, logger, { backupType: type || 'daily', ...opts });
      const verification = verifyBackupFile(result.path);
      if (!verification.ok) {
        logger.error('Backup gerado e invalido', { path: result.path, reason: verification.reason });
        throw new Error(`backup_invalid:${verification.reason}`);
      }
      saveChecksum(result.path, verification.checksum);
      return { ...result, verification };
    },
    verify(backupPath) { return verifyBackup(config, logger, backupPath); },
    restore(options) { return restoreBackup(config, logger, options); },
    prune() { return pruneBackups(config, logger); },
    status(limit) { return backupStatus(config, limit); }
  };
}

module.exports = { createBackupService };


