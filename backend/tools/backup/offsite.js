#!/usr/bin/env node
const { getEnvConfig } = require('./lib/config');
const { createLogger } = require('./lib/logger');
const { offsiteTransfer } = require('./lib/core');

async function main() {
    const source = process.argv[2] || '';
    const target = process.argv[3] || '';
    if (!source) {
        console.error('Uso: node offsite.js <backup.enc> [OFFSITE_SSH_TARGET]');
        process.exit(1);
    }
    const config = getEnvConfig();
    const logger = createLogger(config.logPath, process.argv.includes('--verbose'));
    const result = offsiteTransfer(config, logger, { source, target });
    console.log(JSON.stringify({ success: true, result }, null, 2));
}

main().catch((error) => {
    console.error(error.message || String(error));
    process.exit(1);
});


