#!/usr/bin/env node
const { getEnvConfig } = require('./lib/config');
const { createLogger } = require('./lib/logger');
const { verifyBackup } = require('./lib/core');

async function main() {
    const backupPath = process.argv[2];
    if (!backupPath) {
        console.error('Uso: node verify.js <backup.enc> [--verbose]');
        process.exit(1);
    }
    const verbose = process.argv.includes('--verbose');
    const config = getEnvConfig();
    const logger = createLogger(config.logPath, verbose);
    const result = verifyBackup(config, logger, backupPath);
    console.log(JSON.stringify({ success: true, result }, null, 2));
}

main().catch((error) => {
    console.error(error.message || String(error));
    process.exit(1);
});


