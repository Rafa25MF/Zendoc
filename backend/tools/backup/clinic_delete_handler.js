#!/usr/bin/env node
const { getEnvConfig } = require('./lib/config');
const { createLogger } = require('./lib/logger');
const { cleanupClinicBackups } = require('./lib/core');

async function main() {
    const clinicId = process.argv[2] || '';
    const performedBy = process.argv[3] || 'system';
    const ip = process.argv[4] || null;
    if (!clinicId) {
        console.error('Uso: node clinic_delete_handler.js <clinicaId> <performedByUserId> [ip]');
        process.exit(1);
    }
    const config = getEnvConfig();
    const logger = createLogger(config.logPath, true);
    const result = cleanupClinicBackups(config, logger, clinicId, performedBy, ip);
    console.log(JSON.stringify({ success: true, result }, null, 2));
}

main().catch((error) => {
    console.error(error.message || String(error));
    process.exit(1);
});


