'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function parseAppointmentDate(dateValue, timeValue) {
    const raw = String(dateValue || '').trim();
    let date = null;
    if (/^\d{2}\/\d{2}\/\d{4}$/.test(raw)) {
        const [day, month, year] = raw.split('/').map(Number);
        const [hour, minute] = String(timeValue || '00:00').split(':').map(Number);
        date = new Date(year, month - 1, day, hour || 0, minute || 0, 0, 0);
    } else if (raw) {
        date = new Date(raw);
    }
    return date && !Number.isNaN(date.getTime()) ? date : null;
}

function normalizeStatus(value) {
    return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
}

function ensureOperationalRoot(db) {
    if (!Array.isArray(db.operationalAudit)) db.operationalAudit = [];
    if (!db.metadata || typeof db.metadata !== 'object') db.metadata = {};
    if (!db.metadata.operationalSecrets || typeof db.metadata.operationalSecrets !== 'object') {
        db.metadata.operationalSecrets = { rotationVersion: 0, lastRotatedAt: null, auditKeyHash: '' };
    }
    if (!Array.isArray(db.metadata.infrastructureAlerts)) db.metadata.infrastructureAlerts = [];
    return db;
}

function safeBackupName(value) {
    const name = path.basename(String(value || ''));
    return /^backup-[a-zA-Z0-9_.-]+$/.test(name) ? name : '';
}

function listBackupFiles(rootDir, verifyChecksum) {
    const roots = [path.join(rootDir, 'backups'), path.join(rootDir, 'backups', 'critical')];
    const seen = new Set();
    const rows = [];
    roots.forEach((backupDir) => {
        if (!fs.existsSync(backupDir)) return;
        fs.readdirSync(backupDir, { withFileTypes: true }).forEach((entry) => {
            if (!entry.isFile() || !/^backup-.*\.(json|enc)$/i.test(entry.name)) return;
            const fullPath = path.join(backupDir, entry.name);
            if (seen.has(fullPath)) return;
            seen.add(fullPath);
            const stat = fs.statSync(fullPath);
            const checksumPath = `${fullPath}.sha256`;
            let checksumValid = null;
            if (fs.existsSync(checksumPath)) {
                try { checksumValid = verifyChecksum ? verifyChecksum(fullPath).ok === true : null; } catch (_) { checksumValid = false; }
            }
            rows.push({
                name: entry.name,
                relativePath: path.relative(path.join(rootDir, 'backups'), fullPath).replace(/\\/g, '/'),
                sizeBytes: stat.size,
                createdAt: stat.mtime.toISOString(),
                hasChecksum: fs.existsSync(checksumPath),
                checksumValid
            });
        });
    });
    return rows.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}

function testBackupFile(rootDir, relativePath, verifyChecksum) {
    const backupRoot = path.resolve(rootDir, 'backups');
    const fullPath = path.resolve(backupRoot, String(relativePath || ''));
    if (!fullPath.startsWith(`${backupRoot}${path.sep}`) || !fs.existsSync(fullPath)) return { ok: false, reason: 'backup_not_found' };
    const stat = fs.statSync(fullPath);
    if (!stat.isFile() || stat.size < 100) return { ok: false, reason: 'invalid_backup_file' };
    let parsed = null;
    if (path.extname(fullPath).toLowerCase() === '.json') {
        try { parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8')); } catch (error) { return { ok: false, reason: 'json_parse_error', error: error.message }; }
        if (!parsed || typeof parsed !== 'object' || !parsed.tenants || typeof parsed.tenants !== 'object') {
            return { ok: false, reason: 'invalid_database_structure' };
        }
    }
    const checksum = fs.existsSync(`${fullPath}.sha256`) && verifyChecksum ? verifyChecksum(fullPath) : { ok: null };
    return {
        ok: checksum.ok !== false,
        parsed: !!parsed,
        tenantCount: parsed ? Object.keys(parsed.tenants || {}).length : null,
        sizeBytes: stat.size,
        checksumValid: checksum.ok,
        testedAt: new Date().toISOString()
    };
}

function scanCredentialExposure(rootDir) {
    const allowedExt = new Set(['.js', '.cjs', '.mjs', '.json', '.log', '.ndjson', '.md', '.txt']);
    const excludedDirs = new Set(['node_modules', '.git', 'uploads', 'storage', 'backups', '.wwebjs_auth', '.wwebjs_cache', 'tests', '__tests__']);
    const excludedFiles = new Set(['package-lock.json', 'database-multi.json', '.env']);
    const findings = [];
    const patterns = [
        { type: 'private_key', regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/i },
        { type: 'credential_uri', regex: /(?:mongodb(?:\+srv)?|redis|postgres(?:ql)?):\/\/[^\s:'"]+:[^\s@'"]+@/i },
        { type: 'jwt_token', regex: /\beyJ[a-zA-Z0-9_-]{20,}\.[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\b/ },
        { type: 'hardcoded_secret', regex: /\b(?:password|senha|secret|api[_-]?key|token)\b\s*[:=]\s*['"][^'"\r\n]{8,}['"]/i }
    ];
    const walk = (dir) => {
        let entries = [];
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
        entries.forEach((entry) => {
            if (entry.name.startsWith('.') && entry.name !== '.logs') return;
            const fullPath = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                if (!excludedDirs.has(entry.name)) walk(fullPath);
                return;
            }
            if (!entry.isFile() || excludedFiles.has(entry.name) || !allowedExt.has(path.extname(entry.name).toLowerCase())) return;
            let content = '';
            try {
                if (fs.statSync(fullPath).size > 2 * 1024 * 1024) return;
                content = fs.readFileSync(fullPath, 'utf8');
            } catch (_) { return; }
            content.split(/\r?\n/).forEach((line, index) => {
                if (/process\.env|example|placeholder|changeme|seu[_ -]?token/i.test(line)) return;
                patterns.forEach((pattern) => {
                    if (pattern.regex.test(line)) findings.push({
                        type: pattern.type,
                        file: path.relative(rootDir, fullPath).replace(/\\/g, '/'),
                        line: index + 1,
                        severity: pattern.type === 'private_key' || pattern.type === 'credential_uri' ? 'critical' : 'high'
                    });
                });
            });
        });
    };
    walk(rootDir);
    return { scannedAt: new Date().toISOString(), findings: findings.slice(0, 500), total: findings.length };
}

function buildSuspiciousSessions(db) {
    const security = db.security || {};
    const sessions = Array.isArray(security.sessions) ? security.sessions : [];
    const attempts = Array.isArray(security.authAttempts) ? security.authAttempts : [];
    const rows = [];
    const activeByUser = new Map();
    sessions.filter((session) => !session.revoked_at && new Date(session.expires_at || 0).getTime() > Date.now()).forEach((session) => {
        const userId = String(session.user_id || 'unknown');
        if (!activeByUser.has(userId)) activeByUser.set(userId, []);
        activeByUser.get(userId).push(session);
    });
    activeByUser.forEach((userSessions, userId) => {
        const ips = new Set(userSessions.map((session) => session.ip).filter(Boolean));
        if (ips.size >= 3) rows.push({ type: 'multiple_ips', severity: 'high', userId, tenantId: userSessions[0]?.tenantId || null, count: userSessions.length, distinctIps: ips.size, lastSeenAt: userSessions[0]?.last_used_at || null });
    });
    sessions.filter((session) => String(session.revocation_reason || '').includes('reuse')).forEach((session) => {
        rows.push({ type: 'refresh_token_reuse', severity: 'critical', userId: session.user_id || null, tenantId: session.tenantId || null, sessionId: session.id, lastSeenAt: session.last_used_at || session.revoked_at || null });
    });
    const failureGroups = new Map();
    attempts.filter((attempt) => attempt.success === false && new Date(attempt.createdAt || attempt.timestamp || 0).getTime() > Date.now() - 24 * 3600000).forEach((attempt) => {
        const key = `${attempt.tenantId || ''}:${attempt.userId || attempt.loginIdentifier || ''}:${attempt.ip || ''}`;
        failureGroups.set(key, (failureGroups.get(key) || 0) + 1);
    });
    failureGroups.forEach((count, key) => {
        if (count < 5) return;
        const [tenantId, userId, ip] = key.split(':');
        rows.push({ type: 'repeated_login_failures', severity: count >= 10 ? 'critical' : 'high', tenantId: tenantId || null, userId: userId || null, ip: ip || null, count });
    });
    return rows.sort((a, b) => (a.severity === 'critical' ? -1 : 1) - (b.severity === 'critical' ? -1 : 1));
}

function registerOperationalCenter(options) {
    const {
        app, rootDir, dbFile, getDatabase, saveDB, validateTenant, stockService,
        getWhatsAppState, getWhatsAppClients, infrastructureHealth, routeMetrics,
        mongoHealthCheck, verifyChecksum, createCriticalBackupSnapshot, hashPassword,
        validatePasswordPolicy, revokeSessionsForUser, uuidv4
    } = options;
    let scanCache = null;
    let scanCacheAt = 0;

    app.get('/api/operations/summary', validateTenant, async (req, res) => {
        const now = new Date();
        const appointments = Array.isArray(req.tenantData.appointments) ? req.tenantData.appointments : [];
        const completed = new Set(['realizado', 'concluido', 'finalizado', 'cancelado', 'faltou', 'falta']);
        const overdue = appointments.filter((appointment) => {
            const date = parseAppointmentDate(appointment.date, appointment.time);
            return date && date.getTime() < now.getTime() && !completed.has(normalizeStatus(appointment.status));
        });
        const noShows = appointments.filter((appointment) => ['faltou', 'falta'].includes(normalizeStatus(appointment.status)));
        let lowStock = [];
        try { lowStock = stockService?.reportBelowThreshold ? await stockService.reportBelowThreshold(req) : []; } catch (_) {}
        const waState = getWhatsAppState(req.tenantId) || {};
        return res.json({
            generatedAt: now.toISOString(),
            appointments: { overdue: overdue.length, noShows: noShows.length, overdueItems: overdue.slice(0, 10), noShowItems: noShows.slice(-10).reverse() },
            stock: { low: lowStock.length, items: lowStock.slice(0, 20) },
            whatsapp: { connected: waState.status === 'ready', status: waState.status || 'disconnected', lastErrorAt: waState.lastErrorAt || null }
        });
    });

    app.get('/api/audit/history', validateTenant, (req, res) => {
        if (req.actor?.permissions?.canViewAudit !== true) return res.status(403).json({ error: 'Sem permissao para visualizar auditoria.' });
        const db = ensureOperationalRoot(getDatabase());
        const userId = String(req.query.userId || '').trim();
        const limit = Math.max(20, Math.min(1000, Number(req.query.limit || 250)));
        const securityLogs = Array.isArray(db.security?.auditLogs) ? db.security.auditLogs : [];
        const activityLogs = Array.isArray(req.tenantData.activityLogs) ? req.tenantData.activityLogs : [];
        const operational = db.operationalAudit || [];
        const rows = [
            ...securityLogs.filter((row) => String(row.tenantId || '') === String(req.tenantId)).map((row) => ({ ...row, source: 'security' })),
            ...operational.filter((row) => String(row.tenantId || '') === String(req.tenantId)).map((row) => ({ ...row, source: 'operational' })),
            ...activityLogs.map((row) => ({ ...row, source: 'activity', timestamp: row.timestamp || row.at }))
        ].filter((row) => !userId || String(row.userId || row.actorUserId || row.user_id || '') === userId)
            .sort((a, b) => new Date(b.timestamp || b.createdAt || 0) - new Date(a.timestamp || a.createdAt || 0))
            .slice(0, limit);
        res.json({ history: rows, total: rows.length });
    });

    app.get('/admin/api/operations/health', async (req, res) => {
        const db = ensureOperationalRoot(getDatabase());
        let mongo = infrastructureHealth.mongo;
        try { mongo = { ...mongo, ...(await mongoHealthCheck()), lastCheckAt: new Date().toISOString() }; } catch (_) {}
        const routeRows = Array.from(routeMetrics.values()).map((row) => ({
            ...row,
            averageDurationMs: row.requests ? Math.round(row.totalDurationMs / row.requests) : 0,
            errorRate: row.requests ? Number(((row.errors / row.requests) * 100).toFixed(1)) : 0
        })).sort((a, b) => b.errors - a.errors || b.maxDurationMs - a.maxDurationMs).slice(0, 100);
        const tenants = Object.entries(db.tenants || {}).map(([tenantId, tenant]) => {
            const state = getWhatsAppState(tenantId) || {};
            const subscriptionStatus = normalizeStatus(tenant.subscription?.status || (tenant.active === false ? 'inactive' : 'active'));
            const failures = (tenant.securityLogs || []).filter((row) => /fail|error|blocked|denied/i.test(String(row.type || ''))).slice(-1);
            const health = tenant.active === false || ['restricted', 'canceled'].includes(subscriptionStatus) ? 'critical'
                : (state.status && state.status !== 'ready') || failures.length ? 'warning' : 'healthy';
            return {
                tenantId, clinicName: tenant.clinicName || tenant.clinicInfo?.name || tenantId,
                health, active: tenant.active !== false, subscriptionStatus,
                subscriptionEndsAt: tenant.subscription?.currentPeriodEnd || tenant.expiresAt || null,
                lastActivity: tenant.lastActivity || null,
                lastFailure: failures[0]?.timestamp || state.lastErrorAt || null,
                lastFailureType: failures[0]?.type || (state.lastErrorAt ? 'whatsapp' : null),
                whatsappConnected: state.status === 'ready', appointments: (tenant.appointments || []).length,
                patients: (tenant.patients || []).filter((patient) => patient.active !== false).length
            };
        });
        const backups = listBackupFiles(rootDir, verifyChecksum);
        const suspicious = buildSuspiciousSessions(db);
        const secretStore = db.metadata.operationalSecrets;
        const secretAgeDays = secretStore.lastRotatedAt ? Math.floor((Date.now() - new Date(secretStore.lastRotatedAt).getTime()) / 86400000) : null;
        res.json({
            generatedAt: new Date().toISOString(),
            summary: {
                tenants: tenants.length, healthy: tenants.filter((row) => row.health === 'healthy').length,
                warning: tenants.filter((row) => row.health === 'warning').length,
                critical: tenants.filter((row) => row.health === 'critical').length,
                routeErrors: routeRows.reduce((sum, row) => sum + row.errors, 0), suspiciousSessions: suspicious.length
            },
            infrastructure: { mongo, redis: infrastructureHealth.redis, whatsapp: { configured: Object.keys(db.tenants || {}).length, connected: Object.keys(getWhatsAppClients()).length } },
            tenants, routes: routeRows, suspiciousSessions: suspicious.slice(0, 100),
            backups: { total: backups.length, last: backups[0] || null, invalid: backups.filter((row) => row.checksumValid === false).length },
            secrets: { lastRotatedAt: secretStore.lastRotatedAt || null, ageDays: secretAgeDays, rotationDue: secretAgeDays === null || secretAgeDays >= Number(process.env.SECRET_ROTATION_DAYS || 90) }
        });
    });

    app.get('/admin/api/operations/backups', (req, res) => res.json({ backups: listBackupFiles(rootDir, verifyChecksum) }));

    app.post('/admin/api/operations/backups', (req, res) => {
        const result = createCriticalBackupSnapshot('manual-admin-backup', { tenantId: 'global' });
        if (!result.ok) return res.status(500).json({ error: result.error || result.reason || 'Falha no backup.' });
        res.json({ success: true, backup: result });
    });

    app.post('/admin/api/operations/backups/test', (req, res) => {
        const relativePath = String(req.body?.relativePath || '');
        const result = testBackupFile(rootDir, relativePath, verifyChecksum);
        if (!result.ok) return res.status(400).json(result);
        const db = ensureOperationalRoot(getDatabase());
        db.metadata.lastRestoreTest = { relativePath, ...result };
        saveDB();
        res.json({ success: true, result });
    });

    app.get('/admin/api/operations/sessions/suspicious', (req, res) => {
        const rows = buildSuspiciousSessions(ensureOperationalRoot(getDatabase()));
        res.json({ sessions: rows, total: rows.length });
    });

    app.get('/admin/api/operations/credentials/scan', (req, res) => {
        if (!scanCache || Date.now() - scanCacheAt > 10 * 60 * 1000 || String(req.query.refresh) === 'true') {
            scanCache = scanCredentialExposure(rootDir);
            scanCacheAt = Date.now();
        }
        res.json(scanCache);
    });

    app.get('/admin/api/operations/secrets/status', (req, res) => {
        const db = ensureOperationalRoot(getDatabase());
        const store = db.metadata.operationalSecrets;
        const ageDays = store.lastRotatedAt ? Math.floor((Date.now() - new Date(store.lastRotatedAt).getTime()) / 86400000) : null;
        res.json({
            lastRotatedAt: store.lastRotatedAt || null, rotationVersion: store.rotationVersion || 0,
            ageDays, rotationDue: ageDays === null || ageDays >= Number(process.env.SECRET_ROTATION_DAYS || 90),
            configured: {
                jwt: !!String(process.env.JWT_PRIVATE_KEY || process.env.JWT_SECRET || '').trim(),
                admin: !!String(process.env.ADMIN_SECRET || '').trim(),
                delete: !!String(process.env.DELETE_SECRET || '').trim(),
                storage: !!String(process.env.STORAGE_MASTER_KEY || process.env.FILE_ENCRYPTION_KEY || '').trim()
            },
            restartRequiredForEnvironmentSecrets: true
        });
    });

    app.post('/admin/api/operations/secrets/rotate', (req, res) => {
        const db = ensureOperationalRoot(getDatabase());
        const store = db.metadata.operationalSecrets;
        store.auditKeyHash = crypto.createHash('sha256').update(crypto.randomBytes(64)).digest('hex');
        store.lastRotatedAt = new Date().toISOString();
        store.rotationVersion = Number(store.rotationVersion || 0) + 1;
        (db.security?.sessions || []).forEach((session) => {
            if (!session.revoked_at) {
                session.revoked_at = store.lastRotatedAt;
                session.revocation_reason = 'mandatory_secret_rotation';
            }
        });
        db.operationalAudit.unshift({ id: uuidv4(), timestamp: store.lastRotatedAt, userId: 'super-admin', role: 'super_admin', action: 'operational_secret_rotated', status: 200, rotationVersion: store.rotationVersion });
        saveDB();
        res.json({ success: true, lastRotatedAt: store.lastRotatedAt, rotationVersion: store.rotationVersion, sessionsRevoked: true, restartRequiredForEnvironmentSecrets: true });
    });

    app.post('/admin/api/operations/tenants/:tenantId/reset-password', async (req, res) => {
        const db = ensureOperationalRoot(getDatabase());
        const tenant = db.tenants?.[req.params.tenantId];
        if (!tenant) return res.status(404).json({ error: 'Clinica nao encontrada.' });
        const password = String(req.body?.newPassword || '');
        const policy = validatePasswordPolicy ? validatePasswordPolicy(password) : { valid: password.length >= 8, errors: [] };
        if (!policy.valid) return res.status(400).json({ error: (policy.errors || ['Senha fora da politica.']).join('. '), details: policy.errors });
        const backup = createCriticalBackupSnapshot('admin-password-reset', { tenantId: req.params.tenantId });
        if (!backup.ok) return res.status(503).json({ error: 'Backup de seguranca falhou; senha nao alterada.' });
        const owner = Object.values(db.users || {}).find((user) => String(user?.tenantId || '') === String(req.params.tenantId) && user.owner === true);
        if (!owner) return res.status(404).json({ error: 'Usuario chefe nao encontrado.' });
        const passwordHash = await hashPassword(password);
        owner.passwordHash = passwordHash;
        owner.updated_at = new Date().toISOString();
        if (!owner.security || typeof owner.security !== 'object') owner.security = {};
        owner.security.forcePasswordChange = true;
        owner.security.passwordChangedAt = owner.updated_at;
        tenant.loginPasswordHash = passwordHash;
        tenant.loginPassword = '';
        tenant.lastGeneratedPassword = '';
        if (typeof revokeSessionsForUser === 'function') revokeSessionsForUser(req.params.tenantId, owner.id);
        db.operationalAudit.unshift({ id: uuidv4(), timestamp: owner.updated_at, tenantId: req.params.tenantId, clinicId: tenant.clinicId || null, userId: 'super-admin', role: 'super_admin', action: 'admin_password_reset', targetUserId: owner.id, status: 200, backup: backup.fileName });
        saveDB();
        res.json({ success: true, forcePasswordChange: true, sessionsRevoked: true, backup: backup.fileName });
    });

    function runMaintenance() {
        const db = ensureOperationalRoot(getDatabase());
        const inactiveDays = Math.max(30, Number(process.env.INACTIVE_ACCOUNT_DAYS || 180));
        const cutoff = Date.now() - inactiveDays * 86400000;
        let blocked = 0;
        Object.values(db.users || {}).forEach((user) => {
            if (!user || user.owner === true || user.active === false) return;
            const lastLogin = user.security?.lastSuccessfulLoginAt ? new Date(user.security.lastSuccessfulLoginAt).getTime() : 0;
            if (!lastLogin || lastLogin >= cutoff) return;
            user.active = false;
            user.status = 'inativo';
            user.inactiveBlockedAt = new Date().toISOString();
            user.inactiveBlockedReason = `${inactiveDays}_days_without_login`;
            const tenant = db.tenants?.[user.tenantId];
            const employee = (tenant?.employees || []).find((row) => String(row.userId || '') === String(user.id));
            if (employee) { employee.active = false; employee.status = 'inativo'; employee.updatedAt = user.inactiveBlockedAt; }
            db.operationalAudit.unshift({ id: uuidv4(), timestamp: user.inactiveBlockedAt, tenantId: user.tenantId || null, userId: user.id, role: user.role || null, action: 'inactive_account_auto_blocked', status: 200 });
            blocked += 1;
        });
        if (blocked) saveDB();
        return { blocked, inactiveDays };
    }

    return { runMaintenance, scanCredentialExposure: () => scanCredentialExposure(rootDir) };
}

module.exports = { registerOperationalCenter, scanCredentialExposure, buildSuspiciousSessions, testBackupFile };
