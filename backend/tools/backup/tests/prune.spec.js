const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { pruneBackups } = require('../lib/core');
const { createLogger } = require('../lib/logger');

function createConfig(basePath) {
    return {
        basePath,
        tmpPath: path.join(basePath, 'tmp'),
        logPath: path.join(basePath, 'backup.log'),
        historyPath: path.join(basePath, 'history.json'),
        registryPath: path.join(basePath, 'backup_registry.json'),
        auditPath: path.join(basePath, 'audit.json'),
        retentionDaily: 2,
        retentionWeekly: 1,
        retentionMonthly: 1,
        archiveGraceHours: 1,
        hmacKey: Buffer.alloc(32, 1),
        encryptionKey: Buffer.alloc(32, 2)
    };
}

test('prune moves excedentes e gera prune_report', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-prune-'));
    fs.mkdirSync(path.join(base, 'daily'), { recursive: true });
    fs.mkdirSync(path.join(base, 'weekly'), { recursive: true });
    fs.mkdirSync(path.join(base, 'monthly'), { recursive: true });

    const mk = (dir, name, ageMs) => {
        const fp = path.join(base, dir, name);
        fs.writeFileSync(fp, Buffer.from('x'));
        const when = new Date(Date.now() - ageMs);
        fs.utimesSync(fp, when, when);
        return fp;
    };

    mk('daily', 'a.enc', 1000);
    mk('daily', 'b.enc', 2000);
    mk('daily', 'c.enc', 3000);

    const cfg = createConfig(base);
    const logger = createLogger(cfg.logPath, false);
    const report = pruneBackups(cfg, logger);

    assert.ok(report.total_moved >= 1);
    assert.equal(fs.existsSync(path.join(base, 'prune_report.json')), true);

    fs.rmSync(base, { recursive: true, force: true });
});


