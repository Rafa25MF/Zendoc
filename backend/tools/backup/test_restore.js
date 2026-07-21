#!/usr/bin/env node
const { getEnvConfig } = require('./lib/config');
const { createLogger } = require('./lib/logger');
const { createBackup, verifyBackup, restoreBackup } = require('./lib/core');

async function main() {
    const config = getEnvConfig();
    const logger = createLogger(config.logPath, true);
    const result = createBackup(config, logger, { backupType: 'daily', dryRun: true });
    verifyBackup(config, logger, result.path);
    restoreBackup(config, logger, {
        backupPath: result.path,
        targetPath: require('path').join(config.tmpPath, `test-restore-${Date.now()}`),
        preview: false,
        restoreDb: false
    });
    console.log(JSON.stringify({ success: true, backup: result.path }, null, 2));
}

main().catch((error) => {
    console.error(error.message || String(error));
    process.exit(1);
});


