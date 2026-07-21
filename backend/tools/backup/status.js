#!/usr/bin/env node
const { getEnvConfig } = require('./lib/config');
const { backupStatus } = require('./lib/core');

async function main() {
    const limit = Number(process.argv[2] || 20) || 20;
    const config = getEnvConfig();
    const rows = backupStatus(config, limit);
    console.log(JSON.stringify({ success: true, total: rows.length, rows }, null, 2));
}

main().catch((error) => {
    console.error(error.message || String(error));
    process.exit(1);
});


