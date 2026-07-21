#!/usr/bin/env node
const readline = require('readline');
const { getEnvConfig } = require('./lib/config');
const { createLogger } = require('./lib/logger');
const { restoreBackup } = require('./lib/core');

function argValue(flag) {
    const idx = process.argv.indexOf(flag);
    if (idx < 0) return '';
    return process.argv[idx + 1] || '';
}

function has(flag) {
    return process.argv.includes(flag);
}

function askConfirm(question) {
    return new Promise((resolve) => {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
        rl.question(question, (answer) => {
            rl.close();
            resolve(String(answer || '').trim());
        });
    });
}

async function main() {
    const backupPath = argValue('--backup') || process.argv[2] || '';
    const targetPath = argValue('--target') || '';
    const preview = has('--preview');
    const dryRun = has('--dry-run');
    const restoreDb = has('--restore-db');
    const force = has('--force');
    const verbose = has('--verbose');

    if (!backupPath) {
        console.error('Uso: node restore.js --backup <arquivo.enc> [--target <dir>] [--preview] [--restore-db] [--dry-run] [--force]');
        process.exit(1);
    }

    if (restoreDb && !force) {
        const answer = await askConfirm('CONFIRME RESTORE DE BANCO (digite RESTORE): ');
        if (answer !== 'RESTORE') {
            console.error('Operacao cancelada pelo usuario.');
            process.exit(1);
        }
    }

    const config = getEnvConfig();
    const logger = createLogger(config.logPath, verbose);

    const result = restoreBackup(config, logger, { backupPath, targetPath, preview, restoreDb: restoreDb && !dryRun });
    if (preview) {
        process.stdout.write(result.preview || '');
        return;
    }
    console.log(JSON.stringify({ success: true, result }, null, 2));
}

main().catch((error) => {
    console.error(error.message || String(error));
    process.exit(1);
});


