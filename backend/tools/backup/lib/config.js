const path = require('path');
const os = require('os');
const crypto = require('crypto');
const fs = require('fs');
try { require('dotenv').config(); } catch (_) {}

function decodeKey(value, label, nodeEnv) {
    const raw = String(value || '').trim();
    if (!raw) {
        if (nodeEnv === 'development' || nodeEnv === 'local' || nodeEnv === 'test') {
            return crypto.createHash('sha256').update(`zendoc-backup-${label}-dev`).digest();
        }
        throw new Error(`${label} ausente`);
    }
    if (/^[a-fA-F0-9]+$/.test(raw) && raw.length % 2 === 0) {
        return Buffer.from(raw, 'hex');
    }
    return Buffer.from(raw, 'base64');
}

function ensureDir(dirPath) {
    fs.mkdirSync(dirPath, { recursive: true });
    return dirPath;
}

function getEnvConfig() {
    const nodeEnv = String(process.env.NODE_ENV || 'development').trim().toLowerCase();
    const basePath = process.env.BACKUP_BASE_PATH || path.join(process.cwd(), 'backups');
    const tmpPath = process.env.BACKUP_TMP_PATH || path.join(os.tmpdir(), 'zendoc_backup_work');
    const includePaths = String(process.env.BACKUP_INCLUDE_PATHS || 'storage,uploads')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
        .map((item) => path.isAbsolute(item) ? item : path.join(process.cwd(), item));

    const config = {
        basePath: ensureDir(basePath),
        tmpPath: ensureDir(tmpPath),
        logPath: process.env.BACKUP_LOG_PATH || '/var/log/zendoc_backup.log',
        historyPath: process.env.BACKUP_HISTORY_PATH || '/var/log/backup_history.json',
        minDiskFreePercent: Math.max(5, Math.min(50, Number(process.env.BACKUP_MIN_DISK_FREE_PERCENT || 15) || 15)),
        maxConcurrent: Math.max(1, Number(process.env.MAX_CONCURRENT_BACKUPS || 1) || 1),
        retentionDaily: Math.max(1, Number(process.env.RETENTION_DAILY || 7) || 7),
        retentionWeekly: Math.max(1, Number(process.env.RETENTION_WEEKLY || 4) || 4),
        retentionMonthly: Math.max(1, Number(process.env.RETENTION_MONTHLY || 12) || 12),
        archiveGraceHours: Math.max(1, Number(process.env.BACKUP_ARCHIVE_GRACE_HOURS || 24) || 24),
        pendingDeleteDays: Math.max(1, Number(process.env.BACKUP_PENDING_DELETE_DAYS || 90) || 90),
        mongoUri: String(process.env.MONGO_URI || '').trim() || 'mongodb://localhost:27017/zendoc',
        dbFile: process.env.DB_FILE || path.join(process.cwd(), 'database-multi.json'),
        encryptionKey: decodeKey(process.env.BACKUP_ENCRYPTION_KEY, 'BACKUP_ENCRYPTION_KEY', nodeEnv),
        hmacKey: decodeKey(process.env.BACKUP_HMAC_KEY, 'BACKUP_HMAC_KEY', nodeEnv),
        includePaths,
        nodeEnv,
        forceClinicBackupDeletion: String(process.env.FORCE_CLINIC_BACKUP_DELETION || '').toLowerCase() === 'true',
        offsiteTarget: String(process.env.OFFSITE_SSH_TARGET || '').trim(),
        projectRoot: process.cwd(),
        registryPath: path.join(basePath, 'backup_registry.json'),
        auditPath: path.join(basePath, 'backup_audit_logs.json')
    };

    if (config.encryptionKey.length !== 32) throw new Error('BACKUP_ENCRYPTION_KEY deve ter 32 bytes');
    if (config.hmacKey.length !== 32) throw new Error('BACKUP_HMAC_KEY deve ter 32 bytes');
    return config;
}

module.exports = { getEnvConfig, ensureDir };


