const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const QRCode = require('qrcode');
const { z } = require('zod');

const ROLE_SUPER_ADMIN = 'super_admin';
const ROLE_CHEFE = 'chefe';
const ROLE_DENTISTA = 'dentista';
const ROLE_SECRETARIA = 'secretaria';

function createSlidingWindowStore() {
    const buckets = new Map();
    return {
        take(key, limit, windowMs) {
            const now = Date.now();
            const events = (buckets.get(key) || []).filter((value) => now - value < windowMs);
            events.push(now);
            buckets.set(key, events);
            return {
                allowed: events.length <= limit,
                count: events.length,
                resetAt: (events[0] || now) + windowMs
            };
        }
    };
}

function createSecurityService(options = {}) {
    const storageRoot = path.resolve(options.storageRoot || path.join(process.cwd(), 'storage', 'security'));
    const logsRoot = path.join(storageRoot, 'logs');
    const getDatabase = typeof options.getDatabase === 'function' ? options.getDatabase : () => ({});
    const saveDB = typeof options.saveDB === 'function' ? options.saveDB : () => {};
    const uuidv4 = options.uuidv4 || (() => crypto.randomUUID());
    const ensureChiefUserForTenant = typeof options.ensureChiefUserForTenant === 'function' ? options.ensureChiefUserForTenant : () => null;
    const appendLegacySecurityLog = typeof options.appendSecurityLog === 'function' ? options.appendSecurityLog : () => {};
    const normalizeCredentialValue = options.normalizeCredentialValue || ((value) => String(value || '').trim().toLowerCase());
    const normalizeActorRole = options.normalizeActorRole || ((value) => String(value || '').trim().toLowerCase());
    const accessTokenTtlMinutes = Math.max(5, Number(process.env.JWT_ACCESS_TTL_MINUTES || 15) || 15);
    const refreshTokenTtlDays = Math.max(1, Number(process.env.JWT_REFRESH_TTL_DAYS || 30) || 30);
    const defaultMaxSessions = Math.max(1, Number(process.env.SECURITY_MAX_SESSIONS || 5) || 5);
    const defaultPasswordMaxAgeDays = Math.max(7, Number(process.env.PASSWORD_MAX_AGE_DAYS || 90) || 90);
    const bcryptRounds = Math.max(10, Number(process.env.BCRYPT_ROUNDS || 12) || 12);
    const loginLimiter = createSlidingWindowStore();
    const globalLimiter = createSlidingWindowStore();
    const passwordSchema = z.string()
        .min(8, 'A senha deve ter pelo menos 8 caracteres')
        .regex(/[A-Z]/, 'A senha deve conter letra maiuscula')
        .regex(/[a-z]/, 'A senha deve conter letra minuscula')
        .regex(/\d/, 'A senha deve conter numero')
        .regex(/[^A-Za-z0-9]/, 'A senha deve conter simbolo');

    fs.mkdirSync(logsRoot, { recursive: true });

    function normalizePem(value) {
        return String(value || '').trim().replace(/\\n/g, '\n');
    }

    function serializePemForEnv(value) {
        const normalized = String(value || '').trim().replace(/\r?\n/g, '\\n');
        return `"${normalized}"`;
    }

    function upsertEnvKey(contents, key, value) {
        const line = `${key}=${value}`;
        const regex = new RegExp(`^${key}=.*$`, 'm');
        if (regex.test(contents)) {
            return contents.replace(regex, line);
        }
        return contents.replace(/\s*$/, '') + `\n${line}\n`;
    }

    function persistRsaKeys(privateKeyPem, publicKeyPem) {
        try {
            const envPath = path.join(process.cwd(), '.env');
            if (!fs.existsSync(envPath)) return;
            let contents = fs.readFileSync(envPath, 'utf8');
            contents = upsertEnvKey(contents, 'JWT_PRIVATE_KEY', serializePemForEnv(privateKeyPem));
            contents = upsertEnvKey(contents, 'JWT_PUBLIC_KEY', serializePemForEnv(publicKeyPem));
            fs.writeFileSync(envPath, contents, 'utf8');
        } catch (err) {
            console.warn('[security] Nao foi possivel persistir JWT RSA no .env:', err?.message || err);
        }
    }

    const accessKeys = (() => {
        const privateKeyRaw = normalizePem(process.env.JWT_PRIVATE_KEY || process.env.JWT_PRIVATE_KEY_PEM || '');
        const publicKeyRaw = normalizePem(process.env.JWT_PUBLIC_KEY || process.env.JWT_PUBLIC_KEY_PEM || '');
        if (privateKeyRaw && publicKeyRaw) {
            try {
                // FIX: validar chaves RSA fornecidas antes de usar
                const privateKey = crypto.createPrivateKey(privateKeyRaw);
                const publicKey = crypto.createPublicKey(publicKeyRaw);
                return { privateKey, publicKey, generated: false };
            } catch (err) {
                // FIX: fallback para par gerado caso a chave seja invalida
                console.warn('[security] JWT RSA key invalida, usando chave gerada em memoria:', err?.message || err);
            }
        }
        const pair = crypto.generateKeyPairSync('rsa', {
            modulusLength: 2048,
            publicKeyEncoding: { type: 'spki', format: 'pem' },
            privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
        });
        // Persistir no .env para evitar troca de chaves a cada reinicio (dev)
        persistRsaKeys(pair.privateKey, pair.publicKey);
        return { privateKey: pair.privateKey, publicKey: pair.publicKey, generated: true };
    })();
    if (process.env.NODE_ENV === 'production' && accessKeys.generated === true && String(process.env.SECURITY_REQUIRE_RSA_KEYS || 'true').toLowerCase() === 'true') {
        throw new Error('JWT_PRIVATE_KEY e JWT_PUBLIC_KEY sao obrigatorios em producao.');
    }

    function nowIso() {
        return new Date().toISOString();
    }

    function appendJsonLog(filePrefix, payload) {
        try {
            const dayKey = nowIso().slice(0, 10);
            const logFile = path.join(logsRoot, `${dayKey}-${filePrefix}.ndjson`);
            fs.appendFileSync(logFile, `${JSON.stringify(payload)}\n`, 'utf8');
        } catch (_) {}
    }

    function sha256Hex(value) {
        return crypto.createHash('sha256').update(String(value || '')).digest('hex');
    }

    function parseJsonSafe(value, fallback = null) {
        try {
            return JSON.parse(value);
        } catch (_) {
            return fallback;
        }
    }

    function base64Url(value) {
        return Buffer.from(value).toString('base64url');
    }

    function deriveKey(secret, label) {
        return crypto.createHash('sha256').update(String(secret || '').trim() || `zendoc-${label}-fallback`).digest();
    }

    function resolveIp(req) {
        const forwarded = String(req?.headers?.['x-forwarded-for'] || '').split(',').map((item) => item.trim()).filter(Boolean)[0];
        return forwarded || req?.socket?.remoteAddress || '0.0.0.0';
    }

    function isLocalIp(ip) {
        const value = String(ip || '').trim();
        return value === '::1' || value === '127.0.0.1' || value === '::ffff:127.0.0.1';
    }

    function buildFingerprint(req, explicitFingerprint) {
        const supplied = String(explicitFingerprint || req?.headers?.['x-device-fingerprint'] || '').trim();
        return supplied ? sha256Hex(supplied) : '';
    }

    function normalizeStoredPasswordHash(value) {
        const raw = String(value || '').trim();
        if (!raw) return '';
        if (raw.startsWith('$2') || raw.startsWith('$argon2')) return raw;
        return /^[a-f0-9]{64}$/i.test(raw) ? raw.toLowerCase() : '';
    }

    function sanitizeText(value, maxLength = 4000) {
        return String(value || '')
            .replace(/<script[\s\S]*?<\/script>/gi, ' ')
            .replace(/<style[\s\S]*?<\/style>/gi, ' ')
            .replace(/<\/?[^>]+>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, maxLength);
    }

    function assertNoDangerousKeys(value) {
        if (!value || typeof value !== 'object') return;
        if (Array.isArray(value)) {
            value.forEach(assertNoDangerousKeys);
            return;
        }
        Object.keys(value).forEach((key) => {
            if (key.startsWith('$') || key.includes('.')) {
                throw new Error(`Campo invalido: ${key}`);
            }
            assertNoDangerousKeys(value[key]);
        });
    }

    function encryptField(value, purpose = 'generic') {
        const iv = crypto.randomBytes(12);
        const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(process.env.MASTER_KEY || process.env.SECURITY_MASTER_KEY, 'master'), iv);
        cipher.setAAD(Buffer.from(String(purpose)));
        const encrypted = Buffer.concat([cipher.update(String(value || ''), 'utf8'), cipher.final()]);
        const tag = cipher.getAuthTag();
        return `enc:v1:${base64Url(iv)}.${base64Url(tag)}.${base64Url(encrypted)}`;
    }

    function decryptField(value, purpose = 'generic') {
        const raw = String(value || '').trim();
        if (!raw.startsWith('enc:v1:')) return raw;
        const [ivPart, tagPart, dataPart] = raw.slice(7).split('.');
        const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(process.env.MASTER_KEY || process.env.SECURITY_MASTER_KEY, 'master'), Buffer.from(ivPart || '', 'base64url'));
        decipher.setAAD(Buffer.from(String(purpose)));
        decipher.setAuthTag(Buffer.from(tagPart || '', 'base64url'));
        return Buffer.concat([decipher.update(Buffer.from(dataPart || '', 'base64url')), decipher.final()]).toString('utf8');
    }

    function ensureSecurityRoot() {
        const db = getDatabase();
        if (!db.security || typeof db.security !== 'object' || Array.isArray(db.security)) db.security = {};
        if (!Array.isArray(db.security.sessions)) db.security.sessions = [];
        if (!Array.isArray(db.security.authAttempts)) db.security.authAttempts = [];
        if (!Array.isArray(db.security.auditLogs)) db.security.auditLogs = [];
        if (!Array.isArray(db.security.alerts)) db.security.alerts = [];
        if (!Array.isArray(db.security.logDigests)) db.security.logDigests = [];
        if (!Array.isArray(db.security.blockedIps)) db.security.blockedIps = [];
        if (!Array.isArray(db.security.csrfTokens)) db.security.csrfTokens = [];
        return db.security;
    }

    function ensureTenantSecurity(tenant) {
        if (!tenant || typeof tenant !== 'object') return {};
        if (!tenant.security || typeof tenant.security !== 'object' || Array.isArray(tenant.security)) tenant.security = {};
        if (!tenant.security.settings || typeof tenant.security.settings !== 'object') {
            tenant.security.settings = {
                maxSessions: defaultMaxSessions,
                passwordMaxAgeDays: defaultPasswordMaxAgeDays,
                mfaRequiredRoles: [],
                requireMfaForExport: false,
                requireMfaForDelete: false,
                sessionBindIp: false,
                sessionBindFingerprint: true,
                cookieMode: false,
                purgeWindowDays: 30,
                passwordPolicy: { minLength: 8, requireUppercase: true, requireLowercase: true, requireNumber: true, requireSymbol: true }
            };
        }
        if (!Array.isArray(tenant.security.auditLogs)) tenant.security.auditLogs = [];
        if (!Array.isArray(tenant.security.alerts)) tenant.security.alerts = [];
        if (!Array.isArray(tenant.security.exportLogs)) tenant.security.exportLogs = [];
        return tenant.security;
    }

    function ensureUserSecurity(user) {
        if (!user || typeof user !== 'object') return {};
        if (!user.security || typeof user.security !== 'object' || Array.isArray(user.security)) user.security = {};
        if (!user.security.mfa || typeof user.security.mfa !== 'object') {
            user.security.mfa = { enabled: false, secretEncrypted: '', recoveryCodes: [], pendingSecret: '', pendingRecoveryCodes: [], configuredAt: null, lastUsedAt: null };
        }
        if (!user.security.passwordChangedAt) user.security.passwordChangedAt = user.updated_at || user.created_at || nowIso();
        if (typeof user.security.forcePasswordChange !== 'boolean') user.security.forcePasswordChange = false;
        if (!user.security.lockedUntil) user.security.lockedUntil = null;
        if (!user.security.failedLoginCount) user.security.failedLoginCount = 0;
        return user.security;
    }

    function getTenantSettings(tenant) {
        return ensureTenantSecurity(tenant).settings;
    }

    function getTenantById(tenantId) {
        return getDatabase().tenants?.[tenantId] || null;
    }

    function getUserById(userId) {
        return getDatabase().users?.[userId] || null;
    }

    function getTenantIdByClinicId(clinicId) {
        return Object.keys(getDatabase().tenants || {}).find((tenantId) => String(getDatabase().tenants[tenantId]?.clinicId || '') === String(clinicId || '')) || null;
    }

    function listTenantUsers(tenantId) {
        return Object.values(getDatabase().users || {}).filter((user) => String(user?.tenantId || '') === String(tenantId || ''));
    }

    function normalizeUserLoginIdentifier(user) {
        return [user?.email, user?.username, user?.loginUser, user?.nome].map(normalizeCredentialValue).filter(Boolean);
    }

    function buildPermissions(role) {
        const normalized = normalizeActorRole(role);
        const chief = normalized === ROLE_CHEFE;
        const dentist = normalized === ROLE_DENTISTA;
        const secretary = normalized === ROLE_SECRETARIA;
        return {
            canManageUsers: chief,
            canManageSettings: chief,
            canManageAI: chief,
            canManageWhatsApp: chief,
            canExport: chief,
            canViewStrategicMetrics: chief,
            canAccessLiveChat: chief || secretary,
            canEditClinical: chief || dentist,
            canSchedule: chief || dentist || secretary,
            canManagePatients: chief || dentist || secretary
        };
    }

    function getActorIdentity(params = {}) {
        const tenantId = params.tenantId || params.actor?.tenantId || params.authPayload?.tenantId || null;
        const tenant = tenantId ? getTenantById(tenantId) : null;
        const role = normalizeActorRole(params.actor?.role || params.authPayload?.role || params.role || '');
        let user = params.userId ? getUserById(params.userId) : null;
        if (!user && params.actor?.userId) user = getUserById(params.actor.userId);
        if (!user && params.authPayload?.userId) user = getUserById(params.authPayload.userId);
        if (!user && role === ROLE_CHEFE && tenant) user = ensureChiefUserForTenant(tenantId, tenant);
        return { tenantId, tenant, user, role: role || normalizeActorRole(user?.role || ROLE_CHEFE) };
    }

    function findIdentityByLogin(loginIdentifier) {
        const loginNorm = normalizeCredentialValue(loginIdentifier);
        const user = Object.values(getDatabase().users || {}).find((candidate) => {
            if (!candidate || candidate.active === false || normalizeActorRole(candidate.role) === ROLE_SUPER_ADMIN) return false;
            return normalizeUserLoginIdentifier(candidate).includes(loginNorm);
        }) || null;
        if (user) {
            const tenantId = user.tenantId || getTenantIdByClinicId(user.clinica_id);
            const tenant = tenantId ? getTenantById(tenantId) : null;
            return tenant ? { tenantId, tenant, user, role: normalizeActorRole(user.role || ROLE_DENTISTA) } : null;
        }
        const tenantId = Object.keys(getDatabase().tenants || {}).find((id) => {
            const tenant = getDatabase().tenants[id];
            return normalizeCredentialValue(tenant?.loginUser) === loginNorm || normalizeCredentialValue(tenant?.loginEmail) === loginNorm;
        }) || null;
        if (!tenantId) return null;
        const tenant = getTenantById(tenantId);
        const owner = ensureChiefUserForTenant(tenantId, tenant);
        return { tenantId, tenant, user: owner, role: ROLE_CHEFE };
    }

    function buildIdentityPayload(identity) {
        const role = normalizeActorRole(identity?.role || identity?.user?.role || ROLE_CHEFE);
        return {
            role,
            tenantId: identity?.tenantId || null,
            clinicId: identity?.tenant?.clinicId || identity?.user?.clinica_id || null,
            userId: identity?.user?.id || null,
            loginUser: identity?.user?.email || identity?.user?.username || identity?.tenant?.loginUser || null,
            userName: identity?.user?.nome || identity?.tenant?.ownerName || identity?.tenant?.loginUser || identity?.tenant?.clinicName || null,
            userEmail: identity?.user?.email || identity?.tenant?.loginEmail || null,
            dentistId: role === ROLE_DENTISTA ? (identity?.user?.dentista_id || null) : null,
            dentistName: role === ROLE_DENTISTA ? (identity?.user?.nome || null) : null,
            permissions: buildPermissions(role)
        };
    }

    function syncDailyLogDigest(dayKey) {
        const security = ensureSecurityRoot();
        const digestDate = String(dayKey || nowIso().slice(0, 10));
        const rows = security.auditLogs
            .filter((entry) => String(entry.timestamp || '').slice(0, 10) === digestDate)
            .sort((a, b) => String(a.timestamp || '').localeCompare(String(b.timestamp || '')));
        const digest = crypto
            .createHmac('sha256', deriveKey(process.env.LOG_MASTER_KEY || process.env.MASTER_KEY || process.env.SECURITY_MASTER_KEY, 'log-master'))
            .update(JSON.stringify(rows))
            .digest('hex');
        const payload = {
            id: `digest-${digestDate}`,
            date: digestDate,
            logCount: rows.length,
            digest,
            generatedAt: nowIso()
        };
        const current = security.logDigests.find((entry) => String(entry.date || '') === digestDate);
        if (current) Object.assign(current, payload);
        else security.logDigests.push(payload);
        if (security.logDigests.length > 730) security.logDigests = security.logDigests.slice(-730);
        return payload;
    }

    function appendAuditLog(entry) {
        const security = ensureSecurityRoot();
        const tenant = entry.tenantId ? getTenantById(entry.tenantId) : null;
        if (tenant) ensureTenantSecurity(tenant);
        const record = {
            id: uuidv4(),
            user_id: entry.userId || null,
            clinica_id: entry.clinicId || tenant?.clinicId || null,
            tenantId: entry.tenantId || null,
            action: entry.action || 'unknown_action',
            target: entry.target || null,
            before: entry.before || null,
            after: entry.after || null,
            ip: entry.ip || null,
            user_agent: entry.userAgent || null,
            timestamp: nowIso()
        };
        security.auditLogs.push(record);
        if (security.auditLogs.length > 30000) security.auditLogs = security.auditLogs.slice(-30000);
        if (tenant) {
            tenant.security.auditLogs.push(record);
            if (tenant.security.auditLogs.length > 5000) tenant.security.auditLogs = tenant.security.auditLogs.slice(-5000);
        }
        appendJsonLog('audit', record);
        syncDailyLogDigest(String(record.timestamp || '').slice(0, 10));
        saveDB();
        return record;
    }

    function appendTechnicalLog(level, message, meta = {}) {
        const record = {
            id: uuidv4(),
            level: String(level || 'info'),
            message: String(message || 'technical_event'),
            meta: meta || {},
            timestamp: nowIso()
        };
        appendJsonLog('technical', record);
        return record;
    }

    function createAlert(entry) {
        const security = ensureSecurityRoot();
        const tenant = entry.tenantId ? getTenantById(entry.tenantId) : null;
        if (tenant) ensureTenantSecurity(tenant);
        const alert = {
            id: uuidv4(),
            tenantId: entry.tenantId || null,
            clinica_id: entry.clinicId || tenant?.clinicId || null,
            type: entry.type || 'generic',
            severity: entry.severity || 'medium',
            message: entry.message || 'Evento de seguranca',
            details: entry.details || {},
            ip: entry.ip || null,
            createdAt: nowIso(),
            read: false
        };
        security.alerts.push(alert);
        if (security.alerts.length > 20000) security.alerts = security.alerts.slice(-20000);
        if (tenant) {
            tenant.security.alerts.push(alert);
            if (tenant.security.alerts.length > 2000) tenant.security.alerts = tenant.security.alerts.slice(-2000);
        }
        appendLegacySecurityLog(entry.tenantId || '', `security_alert_${alert.type}`, alert.details || {});
        saveDB();
        return alert;
    }

    function isIpBlocked(ip) {
        const security = ensureSecurityRoot();
        security.blockedIps = security.blockedIps.filter((item) => new Date(item.until || 0).getTime() > Date.now());
        return security.blockedIps.find((item) => String(item.ip) === String(ip)) || null;
    }

    function blockIp(ip, minutes, reason, tenantId) {
        const security = ensureSecurityRoot();
        const until = new Date(Date.now() + (Math.max(1, Number(minutes || 5)) * 60 * 1000)).toISOString();
        security.blockedIps = security.blockedIps.filter((item) => String(item.ip) !== String(ip));
        security.blockedIps.push({ ip, until, reason, tenantId: tenantId || null });
        createAlert({ tenantId, type: 'blocked_ip', severity: 'high', message: `IP ${ip} bloqueado temporariamente`, details: { reason, until }, ip });
    }

    async function hashPassword(plainPassword) {
        return bcrypt.hash(String(plainPassword || ''), bcryptRounds);
    }

    async function verifyPassword(plainPassword, storedHash) {
        const normalized = normalizeStoredPasswordHash(storedHash);
        if (!normalized) return { valid: false, needsUpgrade: false };
        if (normalized.startsWith('$2') || normalized.startsWith('$argon2')) {
            return { valid: await bcrypt.compare(String(plainPassword || ''), normalized), needsUpgrade: false };
        }
        return { valid: sha256Hex(String(plainPassword || '')) === normalized, needsUpgrade: true };
    }

    function validatePasswordPolicy(password) {
        const result = passwordSchema.safeParse(String(password || ''));
        return result.success ?
            { valid: true, errors: [] }
            : { valid: false, errors: result.error.issues.map((issue) => issue.message) };
    }

    function createJwt(payload, ttlSeconds, tokenType = 'access') {
        const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
        const body = base64Url(JSON.stringify({
            ...payload,
            typ: tokenType,
            iat: Math.floor(Date.now() / 1000),
            exp: Math.floor(Date.now() / 1000) + Number(ttlSeconds || 0)
        }));
        const signature = crypto.sign('RSA-SHA256', Buffer.from(`${header}.${body}`), accessKeys.privateKey).toString('base64url');
        return `${header}.${body}.${signature}`;
    }

    function verifyJwt(token) {
        try {
            const [header, body, signature] = String(token || '').split('.');
            if (!header || !body || !signature) return null;
            const valid = crypto.verify('RSA-SHA256', Buffer.from(`${header}.${body}`), accessKeys.publicKey, Buffer.from(signature, 'base64url'));
            if (!valid) return null;
            const payload = parseJsonSafe(Buffer.from(body, 'base64url').toString('utf8'));
            if (!payload || Number(payload.exp || 0) < Math.floor(Date.now() / 1000)) return null;
            return payload;
        } catch (_) {
            return null;
        }
    }

    function verifyLegacyJwt(token) {
        const secret = String(process.env.JWT_SECRET || '').trim();
        if (!secret) return null;
        try {
            const [header, body, signature] = String(token || '').split('.');
            if (!header || !body || !signature) return null;
            const expected = crypto.createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url');
            if (expected !== signature) return null;
            const payload = parseJsonSafe(Buffer.from(body, 'base64url').toString('utf8'));
            if (!payload || Number(payload.exp || 0) < Math.floor(Date.now() / 1000)) return null;
            return payload;
        } catch (_) {
            return null;
        }
    }

    function getSessionById(sessionId) {
        return ensureSecurityRoot().sessions.find((item) => String(item.id) === String(sessionId)) || null;
    }

    function verifyAccessToken(token) {
        const payload = verifyJwt(token) || verifyLegacyJwt(token);
        if (!payload || (payload.typ && payload.typ !== 'access')) return null;
        if (payload.sid) {
            const session = getSessionById(payload.sid);
            if (!session || session.revoked_at || new Date(session.expires_at || 0).getTime() < Date.now()) return null;
        }
        return payload;
    }

    function isUserLocked(user) {
        const state = ensureUserSecurity(user);
        if (!state.lockedUntil) return null;
        const until = new Date(state.lockedUntil);
        if (until.getTime() <= Date.now()) {
            state.lockedUntil = null;
            saveDB();
            return null;
        }
        return until;
    }

    function markAuthAttempt(entry) {
        const security = ensureSecurityRoot();
        security.authAttempts.push({
            id: uuidv4(),
            tenantId: entry.tenantId || null,
            user_id: entry.userId || null,
            login_identifier: normalizeCredentialValue(entry.loginIdentifier),
            ip: entry.ip || null,
            success: entry.success === true,
            reason: entry.reason || null,
            timestamp: nowIso()
        });
        if (security.authAttempts.length > 50000) security.authAttempts = security.authAttempts.slice(-50000);
        saveDB();
    }

    async function verifySubmittedPassword(params) {
        const storedHash = normalizeStoredPasswordHash(params.storedHash);
        if (!storedHash) return { valid: false, needsUpgrade: false };
        if (params.password) return verifyPassword(params.password, storedHash);
        const providedHash = /^[a-f0-9]{64}$/i.test(String(params.passwordHash || '').trim()) ? String(params.passwordHash).trim().toLowerCase() : '';
        return { valid: !!providedHash && /^[a-f0-9]{64}$/i.test(storedHash) && providedHash === storedHash.toLowerCase(), needsUpgrade: false };
    }

    function createSession(identity, req, refreshToken, sessionId) {
        const payload = buildIdentityPayload(identity);
        return {
            id: sessionId || uuidv4(),
            user_id: payload.userId,
            clinica_id: payload.clinicId,
            tenantId: payload.tenantId,
            role: payload.role,
            user_name: payload.userName,
            user_email: payload.userEmail,
            device_info: {
                userAgent: String(req?.headers?.['user-agent'] || '').slice(0, 240),
                platform: String(req?.headers?.['sec-ch-ua-platform'] || '').slice(0, 120)
            },
            ip: resolveIp(req),
            fingerprint: buildFingerprint(req, req?.body?.fingerprint),
            refresh_token_hash: '',
            refresh_token_fingerprint: sha256Hex(refreshToken),
            previous_refresh_token_fingerprints: [],
            expires_at: new Date(Date.now() + (refreshTokenTtlDays * 24 * 60 * 60 * 1000)).toISOString(),
            created_at: nowIso(),
            last_seen_at: nowIso(),
            last_used_at: nowIso(),
            suspicious: false,
            revoked_at: null
        };
    }

    async function enforceMaxSessions(tenantId, userId) {
        const tenant = getTenantById(tenantId);
        const security = ensureSecurityRoot();
        const maxSessions = Math.max(1, Number(getTenantSettings(tenant).maxSessions || defaultMaxSessions));
        const rows = security.sessions
            .filter((session) => String(session.tenantId || '') === String(tenantId || '') && String(session.user_id || '') === String(userId || '') && !session.revoked_at)
            .sort((a, b) => new Date(b.last_used_at || b.created_at || 0) - new Date(a.last_used_at || a.created_at || 0));
        rows.slice(maxSessions).forEach((session) => {
            session.revoked_at = nowIso();
            session.revocation_reason = 'max_sessions_limit';
        });
    }

    function generateBase32Secret(length = 32) {
        const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
        const bytes = crypto.randomBytes(length);
        return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join('');
    }

    function base32ToBuffer(secret) {
        const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
        const clean = String(secret || '').toUpperCase().replace(/=+$/g, '').replace(/[^A-Z2-7]/g, '');
        let bits = '';
        for (const char of clean) bits += alphabet.indexOf(char).toString(2).padStart(5, '0');
        const bytes = [];
        for (let index = 0; index + 8 <= bits.length; index += 8) bytes.push(Number.parseInt(bits.slice(index, index + 8), 2));
        return Buffer.from(bytes);
    }

    function verifyTotp(secret, code, window = 1) {
        const normalizedCode = String(code || '').replace(/\D/g, '').slice(0, 6);
        if (normalizedCode.length !== 6) return false;
        const key = base32ToBuffer(secret);
        for (let offset = -window; offset <= window; offset += 1) {
            const counter = Math.floor((Date.now() + (offset * 30000)) / 30000);
            const buf = Buffer.alloc(8);
            buf.writeBigUInt64BE(BigInt(counter));
            const hmac = crypto.createHmac('sha1', key).update(buf).digest();
            const pos = hmac[hmac.length - 1] & 0x0f;
            const value = ((hmac.readUInt32BE(pos) & 0x7fffffff) % 1000000).toString().padStart(6, '0');
            if (value === normalizedCode) return true;
        }
        return false;
    }

    async function consumeRecoveryCode(user, code) {
        const normalizedCode = String(code || '').trim().toUpperCase();
        if (!normalizedCode) return false;
        const state = ensureUserSecurity(user);
        const recoveryCodes = Array.isArray(state.mfa.recoveryCodes) ? state.mfa.recoveryCodes : [];
        for (const recovery of recoveryCodes) {
            if (!recovery || recovery.usedAt) continue;
            const valid = await bcrypt.compare(normalizedCode, String(recovery.hash || ''));
            if (!valid) continue;
            recovery.usedAt = nowIso();
            state.mfa.lastUsedAt = nowIso();
            saveDB();
            return true;
        }
        return false;
    }

    async function verifyMfaChallenge(user, code) {
        const state = ensureUserSecurity(user);
        if (!state.mfa.enabled || !state.mfa.secretEncrypted) return { valid: false, method: null };
        const secret = decryptField(state.mfa.secretEncrypted, `totp:${user.id}`);
        if (verifyTotp(secret, code)) {
            state.mfa.lastUsedAt = nowIso();
            return { valid: true, method: 'totp' };
        }
        if (await consumeRecoveryCode(user, code)) {
            return { valid: true, method: 'recovery_code' };
        }
        return { valid: false, method: null };
    }

    function getPasswordAgeDays(user) {
        const state = ensureUserSecurity(user);
        return Math.floor((Date.now() - new Date(state.passwordChangedAt || user.updated_at || user.created_at || Date.now()).getTime()) / 86400000);
    }

    function isPasswordRotationDue(tenant, user) {
        const state = ensureUserSecurity(user);
        return state.forcePasswordChange === true || getPasswordAgeDays(user) >= Math.max(7, Number(getTenantSettings(tenant).passwordMaxAgeDays || defaultPasswordMaxAgeDays));
    }

    async function authenticateTenantLogin(params) {
        const req = params.req || { headers: {}, socket: {} };
        const ip = resolveIp(req);
        const blocked = isIpBlocked(ip);
        if (blocked) return { ok: false, status: 429, error: `IP bloqueado ate ${new Date(blocked.until).toLocaleString('pt-BR')}` };
        const loginIdentifier = normalizeCredentialValue(params.loginUser);
        if (!loginIdentifier) return { ok: false, status: 400, error: 'Campos obrigatorios' };
        const limit = loginLimiter.take(`login:${ip}:${loginIdentifier}`, 10, 60 * 1000);
        if (!limit.allowed) return { ok: false, status: 429, error: 'Muitas tentativas de login. Aguarde alguns instantes.' };
        const identity = findIdentityByLogin(loginIdentifier);
        if (!identity || !identity.tenant || !identity.user) {
            markAuthAttempt({ loginIdentifier, ip, success: false, reason: 'identity_not_found' });
            return { ok: false, status: 401, error: 'Usuario/e-mail ou senha incorretos.' };
        }
        console.log('[AUTH] Identidade localizada para autenticação.');
        ensureTenantSecurity(identity.tenant);
        const state = ensureUserSecurity(identity.user);
        const lockedUntil = isUserLocked(identity.user);
        if (lockedUntil) return { ok: false, status: 423, error: `Conta bloqueada ate ${lockedUntil.toLocaleString('pt-BR')}` };
        // Nunca registre o identificador de acesso: ele pode conter e-mail ou CPF.
        console.log('[AUTH] Tentando autenticar conta...');
        const verification = await verifySubmittedPassword({ password: params.password, passwordHash: params.passwordHash, storedHash: identity.user.passwordHash || identity.tenant.loginPasswordHash });
        if (!verification.valid) {
            state.failedLoginCount = Number(state.failedLoginCount || 0) + 1;
            if (state.failedLoginCount >= 10) {
                state.lockedUntil = new Date(Date.now() + (24 * 60 * 60 * 1000)).toISOString();
                createAlert({
                    tenantId: identity.tenantId,
                    clinicId: identity.tenant.clinicId || null,
                    type: 'account_lockout_24h',
                    severity: 'high',
                    message: `Conta ${identity.user.email || identity.user.username || identity.user.id} bloqueada por 24h`,
                    details: { userId: identity.user.id, attempts: state.failedLoginCount, lockedUntil: state.lockedUntil },
                    ip
                });
            } else if (state.failedLoginCount >= 5) {
                state.lockedUntil = new Date(Date.now() + (15 * 60 * 1000)).toISOString();
                createAlert({
                    tenantId: identity.tenantId,
                    clinicId: identity.tenant.clinicId || null,
                    type: 'account_lockout_15m',
                    severity: 'medium',
                    message: `Conta ${identity.user.email || identity.user.username || identity.user.id} bloqueada por 15 min`,
                    details: { userId: identity.user.id, attempts: state.failedLoginCount, lockedUntil: state.lockedUntil },
                    ip
                });
            }
            markAuthAttempt({ tenantId: identity.tenantId, userId: identity.user.id, loginIdentifier, ip, success: false, reason: 'invalid_password' });
            if (state.failedLoginCount >= 10) blockIp(ip, 30, 'Excesso de falhas de autenticacao', identity.tenantId);
            saveDB();
            return { ok: false, status: 401, error: 'Usuario/e-mail ou senha incorretos.' };
        }
        if (verification.needsUpgrade && params.password) {
            const upgraded = await hashPassword(params.password);
            identity.user.passwordHash = upgraded;
            identity.user.updated_at = nowIso();
            state.passwordChangedAt = nowIso();
            if (normalizeActorRole(identity.role) === ROLE_CHEFE) {
                identity.tenant.loginPasswordHash = upgraded;
                identity.tenant.loginPassword = '';
            }
        }
        const hadFailedLoginState = Number(state.failedLoginCount || 0) > 0 || !!state.lockedUntil;
        state.failedLoginCount = 0;
        state.lockedUntil = null;
        // So revele o estado da conta/assinatura depois de validar a credencial.
        if (identity.tenant.active === false || identity.user.active === false) {
            if (hadFailedLoginState || verification.needsUpgrade) saveDB();
            return { ok: false, status: 403, error: 'Conta desativada.' };
        }
        if (identity.tenant.expiresAt && new Date(identity.tenant.expiresAt).getTime() < Date.now()) {
            if (hadFailedLoginState || verification.needsUpgrade) saveDB();
            return { ok: false, status: 403, error: 'Plano expirado.' };
        }
        identity.tenant.lastActivity = nowIso();
        state.lastSuccessfulLoginAt = nowIso();
        const security = ensureSecurityRoot();
        const refreshSessionId = uuidv4();
        const rawRefreshToken = `rft.${refreshSessionId}.${crypto.randomBytes(32).toString('base64url')}`;
        const session = createSession(identity, req, rawRefreshToken, refreshSessionId);
        session.refresh_token_hash = await bcrypt.hash(rawRefreshToken, bcryptRounds);
        security.sessions.push(session);
        await enforceMaxSessions(identity.tenantId, identity.user.id);
        const payload = buildIdentityPayload(identity);
        const accessToken = createJwt({ role: payload.role, tenantId: payload.tenantId, clinicId: payload.clinicId, userId: payload.userId, loginUser: payload.loginUser, userName: payload.userName, userEmail: payload.userEmail, dentistId: payload.dentistId, dentistName: payload.dentistName, sid: session.id }, accessTokenTtlMinutes * 60, 'access');
        markAuthAttempt({ tenantId: identity.tenantId, userId: identity.user.id, loginIdentifier, ip, success: true, reason: 'login_success' });
        appendAuditLog({ tenantId: identity.tenantId, clinicId: payload.clinicId, userId: payload.userId, action: 'auth_login', target: { sessionId: session.id }, ip, userAgent: String(req.headers?.['user-agent'] || '') });
        saveDB();
        const subscription = identity.tenant?.subscription || {};
        const rawStatus = subscription.status || 'active';
        const trialEndsAt = subscription.trialEndsAt || null;
        const trialExpired = rawStatus === 'trial' && trialEndsAt && new Date(trialEndsAt).getTime() < Date.now();
        const subscriptionStatus = trialExpired ? 'trial_expired' : rawStatus;
        const subscriptionEnd = (rawStatus === 'trial' || trialExpired) ? trialEndsAt : (subscription.currentPeriodEnd || null);
        const subscriptionTrialGraceUntil = trialExpired ?
            new Date(new Date(trialEndsAt).getTime() + 7 * 86400000).toISOString()
            : null;
        return { ok: true, status: 200, data: {
            success: true,
            token: accessToken,
            accessToken,
            refreshToken: rawRefreshToken,
            sessionId: session.id,
            tenantId: identity.tenantId,
            clinicName: identity.tenant.clinicName,
            plan: identity.tenant.plan || 'basic',
            expiresAt: identity.tenant.expiresAt || null,
            actorRole: payload.role,
            actorUserId: payload.userId,
            actorName: payload.userName,
            actorEmail: payload.userEmail,
            actorDentistId: payload.dentistId,
            actorDentistName: payload.dentistName,
            accessTokenExpiresAt: new Date(Date.now() + (accessTokenTtlMinutes * 60 * 1000)).toISOString(),
            refreshTokenExpiresAt: session.expires_at,
            passwordRotationDue: isPasswordRotationDue(identity.tenant, identity.user),
            passwordPolicy: getTenantSettings(identity.tenant).passwordPolicy,
            subscriptionStatus,
            subscriptionEnd,
            subscriptionGraceUntil: subscription.gracePeriodUntil || null,
            subscriptionTrialExpired: trialExpired,
            subscriptionTrialGraceUntil
        } };
    }

    async function rotateRefreshToken(params) {
        const rawRefreshToken = String(params.refreshToken || '').trim();
        const parts = rawRefreshToken.split('.');
        if (parts.length < 3) return { ok: false, status: 401, error: 'Refresh token invalido' };
        const session = getSessionById(parts[1]);
        if (!session || session.revoked_at || new Date(session.expires_at || 0).getTime() < Date.now()) return { ok: false, status: 401, error: 'Sessao expirada. Faca login novamente.' };
        const incomingFingerprint = sha256Hex(rawRefreshToken);
        if ((session.previous_refresh_token_fingerprints || []).includes(incomingFingerprint)) {
            session.revoked_at = nowIso();
            session.revocation_reason = 'refresh_token_reuse';
            createAlert({ tenantId: session.tenantId, clinicId: session.clinica_id, type: 'refresh_token_reuse', severity: 'high', message: 'Tentativa de reutilizacao de refresh token detectada', details: { sessionId: session.id, userId: session.user_id }, ip: resolveIp(params.req || {}) });
            saveDB();
            return { ok: false, status: 401, error: 'Sessao invalidada por uso suspeito do refresh token' };
        }
        const valid = await bcrypt.compare(rawRefreshToken, String(session.refresh_token_hash || ''));
        if (!valid) return { ok: false, status: 401, error: 'Refresh token invalido' };
        const tenant = getTenantById(session.tenantId);
        const user = session.user_id ? getUserById(session.user_id) : null;
        if (!tenant || !user) return { ok: false, status: 401, error: 'Identidade da sessao nao encontrada' };
        const requestIp = resolveIp(params.req || {});
        const requestFingerprint = buildFingerprint(params.req || {}, params.fingerprint);
        if (getTenantSettings(tenant).sessionBindIp === true && session.ip && session.ip !== requestIp) {
            session.suspicious = true;
            session.revoked_at = nowIso();
            session.revocation_reason = 'ip_changed';
            createAlert({ tenantId: session.tenantId, clinicId: session.clinica_id, type: 'session_ip_changed', severity: 'high', message: 'Mudanca anomala de IP detectada na renovacao de sessao', details: { sessionId: session.id, previousIp: session.ip, nextIp: requestIp }, ip: requestIp });
            saveDB();
            return { ok: false, status: 401, error: 'Mudanca de IP detectada. Faca login novamente.' };
        }
        if (getTenantSettings(tenant).sessionBindFingerprint !== false && session.fingerprint && session.fingerprint !== requestFingerprint) {
            session.suspicious = true;
            session.revoked_at = nowIso();
            session.revocation_reason = 'fingerprint_changed';
            createAlert({ tenantId: session.tenantId, clinicId: session.clinica_id, type: 'session_fingerprint_changed', severity: 'high', message: 'Mudanca anomala de dispositivo detectada na renovacao de sessao', details: { sessionId: session.id }, ip: requestIp });
            saveDB();
            return { ok: false, status: 401, error: 'Mudanca de dispositivo detectada. Faca login novamente.' };
        }
        const payload = buildIdentityPayload({ tenantId: session.tenantId, tenant, user, role: session.role || user.role });
        const nextRefreshToken = `rft.${session.id}.${crypto.randomBytes(32).toString('base64url')}`;
        session.previous_refresh_token_fingerprints = [session.refresh_token_fingerprint, ...(session.previous_refresh_token_fingerprints || [])].filter(Boolean).slice(0, 8);
        session.refresh_token_hash = await bcrypt.hash(nextRefreshToken, bcryptRounds);
        session.refresh_token_fingerprint = sha256Hex(nextRefreshToken);
        session.ip = requestIp;
        session.fingerprint = requestFingerprint;
        session.last_used_at = nowIso();
        session.last_seen_at = nowIso();
        const accessToken = createJwt({ role: payload.role, tenantId: payload.tenantId, clinicId: payload.clinicId, userId: payload.userId, loginUser: payload.loginUser, userName: payload.userName, userEmail: payload.userEmail, dentistId: payload.dentistId, dentistName: payload.dentistName, sid: session.id }, accessTokenTtlMinutes * 60, 'access');
        appendAuditLog({ tenantId: session.tenantId, clinicId: session.clinica_id, userId: session.user_id, action: 'auth_refresh', target: { sessionId: session.id }, ip: requestIp, userAgent: String(params.req?.headers?.['user-agent'] || '') });
        saveDB();
        return { ok: true, status: 200, data: { success: true, token: accessToken, accessToken, refreshToken: nextRefreshToken, sessionId: session.id, accessTokenExpiresAt: new Date(Date.now() + (accessTokenTtlMinutes * 60 * 1000)).toISOString(), refreshTokenExpiresAt: session.expires_at } };
    }

    async function revokeSessionById(params) {
        const session = getSessionById(params.sessionId);
        if (!session) return { ok: false, status: 404, error: 'Sessao nao encontrada' };
        session.revoked_at = nowIso();
        session.revocation_reason = params.reason || 'manual_revoke';
        appendAuditLog({ tenantId: session.tenantId, clinicId: session.clinica_id, userId: params.actor?.userId || session.user_id, action: 'session_revoked', target: { sessionId: session.id }, ip: params.ip || null, userAgent: params.userAgent || null });
        saveDB();
        return { ok: true, status: 200, data: { success: true, sessionId: session.id } };
    }

    async function revokeByRefreshToken(params) {
        const parts = String(params.refreshToken || '').trim().split('.');
        if (parts.length < 3) return { ok: true, status: 200, data: { success: true } };
        return revokeSessionById({ sessionId: parts[1], reason: params.reason || 'logout', actor: params.actor, ip: params.ip, userAgent: params.userAgent });
    }

    async function revokeAllSessionsForClinic(params) {
        let count = 0;
        ensureSecurityRoot().sessions.forEach((session) => {
            if (String(session.tenantId || '') !== String(params.tenantId || '') || session.revoked_at) return;
            session.revoked_at = nowIso();
            session.revocation_reason = params.reason || 'revoke_all';
            count += 1;
        });
        appendAuditLog({ tenantId: params.tenantId, clinicId: params.clinicId || getTenantById(params.tenantId)?.clinicId || null, userId: params.actor?.userId || null, action: 'session_revoke_all', target: { tenantId: params.tenantId, count }, ip: params.ip || null, userAgent: params.userAgent || null });
        saveDB();
        return { ok: true, status: 200, data: { success: true, revoked: count } };
    }

    function listSessions(params) {
        const rows = ensureSecurityRoot().sessions
            .filter((session) => String(session.tenantId || '') === String(params.tenantId || ''))
            .filter((session) => params.includeRevoked === true || !session.revoked_at)
            .sort((a, b) => new Date(b.last_used_at || b.created_at || 0) - new Date(a.last_used_at || a.created_at || 0))
            .map((session) => ({
                id: session.id,
                user_id: session.user_id,
                clinica_id: session.clinica_id,
                role: session.role || null,
                user_name: session.user_name || null,
                user_email: session.user_email || null,
                device_info: session.device_info || {},
                ip: session.ip || null,
                expires_at: session.expires_at,
                revoked_at: session.revoked_at || null,
                suspicious: session.suspicious === true,
                created_at: session.created_at,
                last_seen_at: session.last_seen_at || session.last_used_at || session.created_at
            }));
        return { success: true, sessions: rows, total: rows.length };
    }

    async function reauthenticateSensitiveAction(params) {
        const actor = getActorIdentity(params);
        if (!actor.user || !actor.tenant) return { ok: false, status: 404, error: 'Usuario nao encontrado' };
        const verification = await verifySubmittedPassword({ password: params.password, passwordHash: params.passwordHash, storedHash: actor.user.passwordHash || actor.tenant.loginPasswordHash });
        if (!verification.valid) return { ok: false, status: 403, error: 'Senha da conta incorreta' };
        return { ok: true, status: 200, data: { success: true, user: actor.user } };
    }

    async function changeOwnPassword(params) {
        const actor = getActorIdentity(params);
        if (!actor.user || !actor.tenant) return { ok: false, status: 404, error: 'Usuario nao encontrado' };
        const nextPassword = String(params.newPassword || '').trim();
        if (!nextPassword) return { ok: false, status: 400, error: 'Nova senha obrigatoria' };
        const policy = validatePasswordPolicy(nextPassword);
        if (!policy.valid) return { ok: false, status: 400, error: policy.errors.join('. '), details: policy.errors };
        const reauth = await reauthenticateSensitiveAction({ ...params, action: 'password_change', requireMfa: false });
        if (!reauth.ok) return reauth;
        const hash = await hashPassword(nextPassword);
        actor.user.passwordHash = hash;
        actor.user.updated_at = nowIso();
        const state = ensureUserSecurity(actor.user);
        state.passwordChangedAt = nowIso();
        state.forcePasswordChange = false;
        if (normalizeActorRole(actor.role) === ROLE_CHEFE) {
            actor.tenant.loginPasswordHash = hash;
            actor.tenant.loginPassword = '';
        }
        appendAuditLog({ tenantId: actor.tenantId, clinicId: actor.tenant.clinicId || null, userId: actor.user.id, action: 'password_changed', target: { userId: actor.user.id }, ip: params.ip || null, userAgent: params.userAgent || null });
        saveDB();
        return { ok: true, status: 200, data: { success: true } };
    }

    async function setupMfa(params) {
        const actor = getActorIdentity(params);
        if (!actor.user || !actor.tenant) return { ok: false, status: 404, error: 'Usuario nao encontrado' };
        const secret = generateBase32Secret();
        const recoveryCodes = Array.from({ length: 10 }, () => `${crypto.randomBytes(2).toString('hex').toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`);
        const issuer = String(params.issuer || process.env.MFA_ISSUER || 'Zendoc').trim() || 'Zendoc';
        const label = `${actor.tenant.clinicName || issuer} - ${actor.user.email || actor.user.nome || actor.user.id}`;
        const otpAuthUrl = `otpauth://totp/${encodeURIComponent(`${issuer}:${label}`)}?secret=${encodeURIComponent(secret)}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
        const qrCodeDataUri = await QRCode.toDataURL(otpAuthUrl);
        const state = ensureUserSecurity(actor.user);
        state.mfa.pendingSecret = encryptField(secret, `totp:${actor.user.id}`);
        state.mfa.pendingRecoveryCodes = await Promise.all(recoveryCodes.map(async (code) => ({ id: uuidv4(), hash: await hashPassword(String(code).trim().toUpperCase()), usedAt: null })));
        saveDB();
        return { ok: true, status: 200, data: { success: true, qrCodeDataUri, otpAuthUrl, manualSecret: secret, recoveryCodes, mfaEnabled: state.mfa.enabled === true } };
    }

    async function confirmMfa(params) {
        const actor = getActorIdentity(params);
        if (!actor.user) return { ok: false, status: 404, error: 'Usuario nao encontrado' };
        const state = ensureUserSecurity(actor.user);
        if (!state.mfa.pendingSecret) return { ok: false, status: 400, error: 'Nenhum setup MFA pendente' };
        const secret = decryptField(state.mfa.pendingSecret, `totp:${actor.user.id}`);
        if (!verifyTotp(secret, params.code)) return { ok: false, status: 400, error: 'Codigo TOTP invalido' };
        state.mfa.enabled = true;
        state.mfa.secretEncrypted = state.mfa.pendingSecret;
        state.mfa.recoveryCodes = state.mfa.pendingRecoveryCodes || [];
        state.mfa.pendingSecret = '';
        state.mfa.pendingRecoveryCodes = [];
        state.mfa.configuredAt = nowIso();
        state.mfa.lastUsedAt = nowIso();
        appendAuditLog({ tenantId: actor.tenantId, clinicId: actor.tenant?.clinicId || null, userId: actor.user.id, action: 'mfa_enabled', target: { userId: actor.user.id } });
        saveDB();
        return { ok: true, status: 200, data: { success: true, mfaEnabled: true } };
    }

    async function disableMfa(params) {
        const actor = getActorIdentity(params);
        if (!actor.user) return { ok: false, status: 404, error: 'Usuario nao encontrado' };
        const requiredRoles = (getTenantSettings(actor.tenant).mfaRequiredRoles || []).map((role) => normalizeActorRole(role));
        if (requiredRoles.includes(normalizeActorRole(actor.role))) {
            return { ok: false, status: 403, error: 'MFA obrigatorio para este perfil e nao pode ser desativado.' };
        }
        const state = ensureUserSecurity(actor.user);
        if (!state.mfa.enabled || !state.mfa.secretEncrypted) return { ok: false, status: 400, error: 'MFA nao esta habilitado' };
        const reauth = await reauthenticateSensitiveAction({ ...params, action: 'mfa_disable', requireMfa: false });
        if (!reauth.ok) return reauth;
        const challenge = await verifyMfaChallenge(actor.user, params.code);
        if (!challenge.valid) return { ok: false, status: 403, error: 'Codigo TOTP invalido' };
        state.mfa.enabled = false;
        state.mfa.secretEncrypted = '';
        state.mfa.pendingSecret = '';
        state.mfa.recoveryCodes = [];
        state.mfa.pendingRecoveryCodes = [];
        state.mfa.configuredAt = null;
        state.mfa.lastUsedAt = null;
        appendAuditLog({ tenantId: actor.tenantId, clinicId: actor.tenant?.clinicId || null, userId: actor.user.id, action: 'mfa_disabled', target: { userId: actor.user.id } });
        saveDB();
        return { ok: true, status: 200, data: { success: true, mfaEnabled: false } };
    }

    function issueCsrfToken(sessionId) {
        const token = crypto.randomBytes(24).toString('base64url');
        ensureSecurityRoot().csrfTokens.push({ id: uuidv4(), sessionId: String(sessionId || ''), tokenHash: sha256Hex(token), createdAt: nowIso(), expiresAt: new Date(Date.now() + (2 * 60 * 60 * 1000)).toISOString() });
        saveDB();
        return token;
    }

    function verifyCsrfToken(params) {
        return ensureSecurityRoot().csrfTokens.some((row) => String(row.sessionId || '') === String(params.sessionId || '') && String(row.tokenHash || '') === sha256Hex(String(params.token || '')) && new Date(row.expiresAt || 0).getTime() > Date.now());
    }

    function getSecuritySettingsSummary(params) {
        const actor = getActorIdentity(params);
        if (!actor.tenant || !actor.user) return { ok: false, status: 404, error: 'Contexto invalido' };
        return { ok: true, status: 200, data: {
            success: true,
            runtime: {
                rsaGeneratedInMemory: accessKeys.generated === true,
                requireHttps: String(process.env.REQUIRE_HTTPS || '').toLowerCase() === 'true',
                storageKeyConfigured: !!String(process.env.STORAGE_MASTER_KEY || process.env.FILE_ENCRYPTION_KEY || '').trim()
            },
            passwordPolicy: getTenantSettings(actor.tenant).passwordPolicy,
            settings: getTenantSettings(actor.tenant),
            me: {
                userId: actor.user.id,
                role: normalizeActorRole(actor.role),
                email: actor.user.email || null,
                passwordAgeDays: getPasswordAgeDays(actor.user),
                passwordRotationDue: isPasswordRotationDue(actor.tenant, actor.user),
                lockedUntil: ensureUserSecurity(actor.user).lockedUntil || null
            }
        } };
    }

    function updateTenantSettings(params) {
        const actor = getActorIdentity(params);
        if (!actor.tenant) return { ok: false, status: 404, error: 'Clinica nao encontrada' };
        const settings = getTenantSettings(actor.tenant);
        const payload = params.payload || {};
        assertNoDangerousKeys(payload);
        if (payload.maxSessions !== undefined) settings.maxSessions = Math.max(1, Math.min(20, Number(payload.maxSessions) || defaultMaxSessions));
        if (payload.passwordMaxAgeDays !== undefined) settings.passwordMaxAgeDays = Math.max(7, Math.min(365, Number(payload.passwordMaxAgeDays) || defaultPasswordMaxAgeDays));
        if (payload.sessionBindIp !== undefined) settings.sessionBindIp = payload.sessionBindIp === true;
        if (payload.sessionBindFingerprint !== undefined) settings.sessionBindFingerprint = payload.sessionBindFingerprint !== false;
        if (payload.cookieMode !== undefined) settings.cookieMode = payload.cookieMode === true;
        if (payload.purgeWindowDays !== undefined) settings.purgeWindowDays = Math.max(7, Math.min(365, Number(payload.purgeWindowDays) || 30));
        appendAuditLog({ tenantId: actor.tenantId, clinicId: actor.tenant.clinicId || null, userId: actor.user?.id || null, action: 'security_settings_updated', target: { tenantId: actor.tenantId }, after: settings });
        saveDB();
        return { ok: true, status: 200, data: { success: true, settings } };
    }

    function listAlerts(params) {
        const rows = ensureSecurityRoot().alerts
            .filter((alert) => String(alert.tenantId || '') === String(params.tenantId || ''))
            .filter((alert) => params.unreadOnly !== true || alert.read !== true)
            .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))
            .slice(0, Math.max(1, Math.min(200, Number(params.limit || 50) || 50)));
        return { success: true, alerts: rows, total: rows.length };
    }

    function listLockedUsers(params) {
        const rows = listTenantUsers(params.tenantId).filter((user) => {
            const lockedUntil = ensureUserSecurity(user).lockedUntil;
            return !!lockedUntil && new Date(lockedUntil).getTime() > Date.now();
        }).map((user) => ({ id: user.id, nome: user.nome || '', email: user.email || '', role: normalizeActorRole(user.role), lockedUntil: ensureUserSecurity(user).lockedUntil }));
        return { success: true, users: rows, total: rows.length };
    }

    function unlockUser(params) {
        const user = getUserById(params.userId);
        if (!user || String(user.tenantId || '') !== String(params.tenantId || '')) return { ok: false, status: 404, error: 'Usuario nao encontrado' };
        const state = ensureUserSecurity(user);
        state.lockedUntil = null;
        state.failedLoginCount = 0;
        appendAuditLog({ tenantId: params.tenantId, clinicId: params.clinicId || getTenantById(params.tenantId)?.clinicId || null, userId: params.actor?.userId || null, action: 'user_unlock', target: { userId: user.id } });
        saveDB();
        return { ok: true, status: 200, data: { success: true, userId: user.id } };
    }

    function listAuditLogs(params) {
        const from = params.from ? new Date(params.from) : null;
        const to = params.to ? new Date(params.to) : null;
        const page = Math.max(1, Number(params.page || 1) || 1);
        const pageSize = Math.max(1, Math.min(200, Number(params.pageSize || 50) || 50));
        const rows = ensureSecurityRoot().auditLogs
            .filter((row) => String(row.tenantId || '') === String(params.tenantId || ''))
            .filter((row) => {
                const ts = new Date(row.timestamp || 0);
                if (from && ts < from) return false;
                if (to && ts > to) return false;
                return true;
            })
            .sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0));
        const start = (page - 1) * pageSize;
        return { success: true, logs: rows.slice(start, start + pageSize), total: rows.length, page, pageSize, digests: ensureSecurityRoot().logDigests };
    }

    function signTemporaryDownloadToken(payload) {
        const body = { tenantId: payload.tenantId, patientId: payload.patientId, fileId: payload.fileId, exp: Date.now() + Math.min(10 * 60 * 1000, Math.max(30 * 1000, Number(payload.ttlMs || 5 * 60 * 1000))) };
        const base = Buffer.from(JSON.stringify(body)).toString('base64url');
        const sig = crypto.createHmac('sha256', deriveKey(process.env.STORAGE_MASTER_KEY || process.env.FILE_ENCRYPTION_KEY || process.env.MASTER_KEY, 'storage')).update(base).digest('base64url');
        return `${base}.${sig}`;
    }

    function verifyTemporaryDownloadToken(token) {
        if (!token || !String(token).includes('.')) return null;
        const [base, sig] = String(token).split('.');
        const expected = crypto.createHmac('sha256', deriveKey(process.env.STORAGE_MASTER_KEY || process.env.FILE_ENCRYPTION_KEY || process.env.MASTER_KEY, 'storage')).update(base).digest('base64url');
        if (sig !== expected) return null;
        const payload = parseJsonSafe(Buffer.from(base, 'base64url').toString('utf8'));
        if (!payload || Date.now() > Number(payload.exp || 0)) return null;
        return payload;
    }

    function applyGlobalRateLimit(req) {
        const ip = resolveIp(req);
        const disableRateLimit = String(process.env.DISABLE_RATE_LIMIT || '').toLowerCase() === 'true';
        const isDev = String(process.env.NODE_ENV || '').toLowerCase() !== 'production';
        if (disableRateLimit || (isDev && isLocalIp(ip))) {
            return { allowed: true, limit: { allowed: true, count: 0, resetAt: Date.now() + 60000 } };
        }
        const blocked = isIpBlocked(ip);
        if (blocked) return { allowed: false, status: 429, error: `IP bloqueado ate ${new Date(blocked.until).toLocaleString('pt-BR')}` };
        const maxRequests = Math.max(50, Number(process.env.GLOBAL_RATE_LIMIT || 100) || 100);
        const windowMs = Math.max(1000, Number(process.env.GLOBAL_RATE_WINDOW_MS || 60000) || 60000);
        const limit = globalLimiter.take(`global:${ip}`, maxRequests, windowMs);
        if (!limit.allowed) {
            createAlert({ tenantId: req?.tenantId || null, clinicId: req?.tenantData?.clinicId || null, type: 'global_rate_limit', severity: 'medium', message: `Rate limit global acionado para o IP ${ip}`, details: limit, ip });
            if (limit.count >= Math.round(maxRequests * 1.2)) blockIp(ip, 5, 'Global rate limit excedido', req?.tenantId || null);
            return { allowed: false, status: 429, error: 'Muitas requisicoes. Aguarde alguns instantes.' };
        }
        return { allowed: true, limit };
    }

    function applyHttpSecurity(req, res, next) {
        const isDev = String(process.env.NODE_ENV || 'development').toLowerCase() !== 'production';
        const nonce = crypto.randomBytes(18).toString('base64url');
        res.locals.cspNonce = nonce;
        res.setHeader('X-CSP-Nonce', nonce);
        res.setHeader('X-Frame-Options', 'DENY');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
        res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
        res.setHeader('Content-Security-Policy', [
            "default-src 'self'",
            "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://cdn.tailwindcss.com https://cdnjs.cloudflare.com https://cdn.jsdelivr.net",
            "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdnjs.cloudflare.com",
            "font-src 'self' data: https://fonts.gstatic.com https://cdnjs.cloudflare.com",
            "img-src 'self' data: blob:",
            "connect-src 'self' ws: wss: https:",
            "frame-ancestors 'none'",
            "base-uri 'self'",
            "object-src 'none'",
            "form-action 'self'"
        ].join('; '));
        const forwarded = String(req.headers?.['x-forwarded-proto'] || '').toLowerCase();
        const host = String(req.hostname || '').toLowerCase();
        const secure = req.secure || forwarded === 'https' || host === 'localhost' || host === '127.0.0.1' || host === '::1';
        if (secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
        else if (String(process.env.REQUIRE_HTTPS || '').toLowerCase() === 'true') {
            const location = `https://${String(req.headers.host || '').trim()}${req.originalUrl || req.url || '/'}`;
            if (req.method === 'GET' || req.method === 'HEAD') return res.redirect(301, location);
            return res.status(426).json({ error: 'HTTPS obrigatorio' });
        }
        const origin = String(req.headers.origin || '').trim();
        const allowedOrigins = String(process.env.CORS_ALLOWED_ORIGINS || '').trim().split(',').map((item) => item.trim()).filter(Boolean);
        if (origin) {
            if (!isDev && allowedOrigins.length && !allowedOrigins.includes(origin)) return res.status(403).json({ error: 'Origem nao permitida pela politica CORS' });
            res.setHeader('Access-Control-Allow-Origin', origin);
            res.setHeader('Access-Control-Allow-Credentials', 'true');
            res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Tenant-ID, X-User-Role, X-Actor-Employee-Id, X-Actor-Employee-Name, X-Device-Fingerprint, X-CSRF-Token, X-Reauth-Password, X-Reauth-Password-Hash, X-Reauth-Totp');
            res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
            res.setHeader('Vary', 'Origin');
        }
        if (req.method === 'OPTIONS') return res.status(204).end();
        return next();
    }

    function getRuntimeWarnings() {
        const warnings = [];
        if (accessKeys.generated === true) warnings.push('JWT_PRIVATE_KEY/JWT_PUBLIC_KEY nao definidos; chaves RSA foram geradas apenas em memoria.');
        if (!String(process.env.MASTER_KEY || process.env.SECURITY_MASTER_KEY || '').trim()) warnings.push('MASTER_KEY nao definida; dados sensiveis usam chave derivada local.');
        if (!String(process.env.STORAGE_MASTER_KEY || process.env.FILE_ENCRYPTION_KEY || '').trim()) warnings.push('STORAGE_MASTER_KEY nao definida; storage usa fallback local.');
        if (!String(process.env.CORS_ALLOWED_ORIGINS || '').trim()) warnings.push('CORS_ALLOWED_ORIGINS vazio; configure whitelist para producao.');
        return warnings;
    }

    return {
        accessKeys,
        loginLimiter,
        globalLimiter,
        passwordSchema,
        resolveIp,
        buildFingerprint,
        normalizeStoredPasswordHash,
        sanitizeText,
        assertNoDangerousKeys,
        encryptField,
        decryptField,
        ensureSecurityRoot,
        nowIso,
        sha256Hex,
        parseJsonSafe,
        saveDB,
        getDatabase,
        uuidv4,
        ensureChiefUserForTenant,
        appendLegacySecurityLog,
        appendTechnicalLog,
        normalizeCredentialValue,
        normalizeActorRole,
        accessTokenTtlMinutes,
        refreshTokenTtlDays,
        defaultMaxSessions,
        defaultPasswordMaxAgeDays,
        bcryptRounds,
        ensureTenantSecurity,
        ensureUserSecurity,
        getTenantSettings,
        getTenantById,
        getUserById,
        getTenantIdByClinicId,
        listTenantUsers,
        buildPermissions,
        getActorIdentity,
        findIdentityByLogin,
        buildIdentityPayload,
        appendAuditLog,
        createAlert,
        syncDailyLogDigest,
        isIpBlocked,
        blockIp,
        hashPassword,
        verifyPassword,
        validatePasswordPolicy,
        createJwt,
        verifyJwt,
        verifyLegacyJwt,
        getSessionById,
        verifyAccessToken,
        isUserLocked,
        markAuthAttempt,
        verifySubmittedPassword,
        createSession,
        enforceMaxSessions,
        generateBase32Secret,
        verifyTotp,
        getPasswordAgeDays,
        isPasswordRotationDue,
        authenticateTenantLogin,
        rotateRefreshToken,
        revokeSessionById,
        revokeByRefreshToken,
        revokeAllSessionsForClinic,
        listSessions,
        reauthenticateSensitiveAction,
        changeOwnPassword,
        setupMfa,
        confirmMfa,
        disableMfa,
        issueCsrfToken,
        verifyCsrfToken,
        getSecuritySettingsSummary,
        updateTenantSettings,
        listAlerts,
        listLockedUsers,
        unlockUser,
        listAuditLogs,
        signTemporaryDownloadToken,
        verifyTemporaryDownloadToken,
        applyGlobalRateLimit,
        applyHttpSecurity,
        getRuntimeWarnings
    };
}

module.exports = {
    createSecurityService,
    ROLE_SUPER_ADMIN,
    ROLE_CHEFE,
    ROLE_DENTISTA,
    ROLE_SECRETARIA
};
