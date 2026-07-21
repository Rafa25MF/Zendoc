const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const { createBackup, verifyBackup } = require('../lib/core');
const { createLogger } = require('../lib/logger');

function configForWork(base) {
    return {
        basePath: path.join(base, 'backups'),
        tmpPath: path.join(base, 'tmp'),
        logPath: path.join(base, 'log.txt'),
        historyPath: path.join(base, 'history.json'),
        registryPath: path.join(base, 'backup_registry.json'),
        auditPath: path.join(base, 'audit.json'),
        minDiskFreePercent: 1,
        maxConcurrent: 1,
        retentionDaily: 2,
        retentionWeekly: 1,
        retentionMonthly: 1,
        archiveGraceHours: 24,
        pendingDeleteDays: 90,
        mongoUri: 'mongodb://localhost:27017/zendoc',
        dbFile: path.join(base, 'database-multi.json'),
        encryptionKey: crypto.randomBytes(32),
        hmacKey: crypto.randomBytes(32),
        includePaths: [path.join(base, 'storage')],
        nodeEnv: 'development',
        forceClinicBackupDeletion: false,
        offsiteTarget: '',
        projectRoot: base
    };
}

test('backup dry-run gera enc e verify retorna ok', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-roundtrip-'));
    fs.mkdirSync(path.join(base, 'storage'), { recursive: true });
    fs.writeFileSync(path.join(base, 'storage', 'sample.txt'), 'arquivo de exemplo');
    fs.writeFileSync(path.join(base, 'database-multi.json'), JSON.stringify({ tenants: {} }, null, 2));

    const cfg = configForWork(base);
    const logger = createLogger(cfg.logPath, false);

    const created = createBackup(cfg, logger, { backupType: 'daily', dryRun: true });
    const verified = verifyBackup(cfg, logger, created.path);

    assert.equal(verified.ok, true);
    assert.equal(fs.existsSync(created.path), true);

    fs.rmSync(base, { recursive: true, force: true });
});


