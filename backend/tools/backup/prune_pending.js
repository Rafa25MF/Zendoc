#!/usr/bin/env node
const { getEnvConfig } = require('./lib/config');
const { createLogger } = require('./lib/logger');
const { prunePendingDeletions } = require('./lib/core');

async function main() {
    const config = getEnvConfig();
    const logger = createLogger(config.logPath, true);
    const result = prunePendingDeletions(config, logger);
    console.log(JSON.stringify({ success: true, result }, null, 2));
}

main().catch((error) => {
    console.error(error.message || String(error));
    process.exit(1);
});


