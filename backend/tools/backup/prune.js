#!/usr/bin/env node
const { getEnvConfig } = require('./lib/config');
const { createLogger } = require('./lib/logger');
const { pruneBackups, prunePendingDeletions } = require('./lib/core');

async function main() {
    const verbose = process.argv.includes('--verbose');
    const config = getEnvConfig();
    const logger = createLogger(config.logPath, verbose);
    const report = pruneBackups(config, logger);
    const pending = prunePendingDeletions(config, logger);
    console.log(JSON.stringify({ success: true, report, pending }, null, 2));
}

main().catch((error) => {
    console.error(error.message || String(error));
    process.exit(1);
});


