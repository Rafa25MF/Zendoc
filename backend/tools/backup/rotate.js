#!/usr/bin/env node
const { getEnvConfig } = require('./lib/config');
const { createLogger } = require('./lib/logger');
const { rotateKeys } = require('./lib/core');

function decodeKey(value) {
    const raw = String(value || '').trim();
    if (!raw) return null;
    if (/^[a-fA-F0-9]+$/.test(raw) && raw.length % 2 === 0) return Buffer.from(raw, 'hex');
    return Buffer.from(raw, 'base64');
}

async function main() {
    const dryRun = process.argv.includes('--dry-run');
    const verbose = process.argv.includes('--verbose');
    const oldKey = decodeKey(process.env.BACKUP_ENCRYPTION_KEY_OLD);
    const newKey = decodeKey(process.env.BACKUP_ENCRYPTION_KEY_NEW);

    if (!oldKey || !newKey) {
        console.error('Defina BACKUP_ENCRYPTION_KEY_OLD e BACKUP_ENCRYPTION_KEY_NEW');
        process.exit(1);
    }

    const config = getEnvConfig();
    const logger = createLogger(config.logPath, verbose);
    const result = rotateKeys(config, logger, { oldKey, newKey, dryRun });
    console.log(JSON.stringify({ success: true, result }, null, 2));
}

main().catch((error) => {
    console.error(error.message || String(error));
    process.exit(1);
});


