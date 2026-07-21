#!/usr/bin/env node
const { getEnvConfig } = require('./lib/config');
const { createLogger } = require('./lib/logger');
const { createBackup, pruneBackups, verifyBackup } = require('./lib/core');
const { verifyBackupFile, saveChecksum } = require('../../backup/backupVerifier');

function parseArgs(argv) {
    const args = { backupType: 'daily', dryRun: false, verbose: false, skipPrune: false, skipVerify: false };
    argv.forEach((value, index) => {
        if (index === 0 && ['daily', 'weekly', 'monthly'].includes(value)) args.backupType = value;
        if (value === '--dry-run') args.dryRun = true;
        if (value === '--verbose') args.verbose = true;
        if (value === '--skip-prune') args.skipPrune = true;
        if (value === '--skip-verify') args.skipVerify = true;
    });
    return args;
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    const config = getEnvConfig();
    const logger = createLogger(config.logPath, args.verbose);

    const result = createBackup(config, logger, args);
    if (!args.skipVerify) verifyBackup(config, logger, result.path);
    const verification = verifyBackupFile(result.path);
    if (!verification.ok) {
        throw new Error(`backup_invalid:${verification.reason}`);
    }
    saveChecksum(result.path, verification.checksum);
    if (!args.skipPrune) pruneBackups(config, logger);
    console.log(JSON.stringify({ success: true, result }, null, 2));
}

main().catch((error) => {
    console.error(error.message || String(error));
    process.exit(1);
});


