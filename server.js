// ============================================================
// ZENDOC v4.0 - server.js
// Base: código original que funcionava (JSON + SHA256)
// + MongoDB como persistência extra (opcional)
// + Dark mode, DELETE_SECRET, CPF filter
// ============================================================
'use strict';
const path = require('path');

if (process.cwd() !== __dirname) {
    try {
        process.chdir(__dirname);
    } catch (error) {
        console.warn('[STARTUP] Nao foi possivel ajustar o diretório base:', error?.message || error);
    }
}

require('dotenv').config({ path: path.join(__dirname, '.env') });

// FIX: validar variáveis de segurança obrigatórias
if (!process.env.JWT_SECRET || !process.env.ADMIN_SECRET || !process.env.DELETE_SECRET) {
    console.error('FATAL: variáveis de segurança não configuradas');
    process.exit(1);
}

const express        = require('express');
const http           = require('http');
const { Server }     = require('socket.io');
const fs             = require('fs');
const cors           = require('cors');
const axios          = require('axios');
const crypto         = require('crypto');
const uuidv4         = () => crypto.randomUUID();
const { spawnSync }  = require('child_process');
const bcrypt         = require('bcrypt');
const multer         = require('multer').default || require('multer');
const QRCode         = require('qrcode');
const { body, validationResult } = require('express-validator');
let helmet = null;
try { helmet = require('helmet'); } catch (_) {}
let rateLimit = null;
try { rateLimit = require('express-rate-limit'); } catch (_) {}
let promClient = null;
try { promClient = require('prom-client'); } catch (_) {}
let winston = null;
try { winston = require('winston'); } catch (_) {}
let Sentry = null;
try { Sentry = require('@sentry/node'); } catch (_) {}
// E-mail removido intencionalmente — não reimplementar sem aprovação.
const { initFileManagerModule } = require('./modules/file-manager');
const { LocalEncryptedStorage } = require('./modules/file-manager/storage/localEncryptedStorage');
const { createFileDocumentModel } = require('./modules/file-manager/models/fileDocumentModel');
const fileRepo = require('./modules/file-manager/repositories/fileMetadataRepository');
const { processUploadBuffer } = require('./modules/file-manager/services/fileProcessingService');
const { createFileAiProcessingQueueService } = require('./modules/file-manager/services/fileAiProcessingQueueService');
const { registerBackendRoutes } = require('./backend/src/routes');
const { createAuditDigestJob } = require('./backend/src/tools/audit/digestJob');
const { createPruneDeletedReviewsJob } = require('./backend/src/modules/reviews/jobs/pruneDeletedReviews');
const { startBackupScheduler } = require('./backend/backup/backupScheduler');
const { verifyChecksum: verifyBackupChecksum } = require('./backend/backup/backupVerifier');
const { registerOperationalCenter } = require('./backend/src/operational-center');
const { createValidateClinicAndAuth } = require('./backend/src/middlewares/validateClinicAndAuth');
const { seedEtapasFunil } = require('./backend/src/seeds/seed-etapas-funil');
const { connectMongo, mongoHealthCheck } = require('./mongodb-migration/services/mongoConnection');
const db = require('./mongodb-migration/services/dbAdapter');
const { SignJWT, jwtVerify: joseJwtVerify, errors: joseErrors } = require('jose');
const { validateUploadedFile } = require('./middleware/validateFileType');
const cache = require('./services/cache');
const storage = require('./services/storage');
const HTTP_CLIENT_TIMEOUT_MS = Math.max(3000, Number(process.env.HTTP_CLIENT_TIMEOUT_MS || 15000));
const {
    getReconnectConfig,
    shouldSkipReconnect,
    registerReconnectFailure,
    registerReconnectSuccess,
    isWhatsAppConfigured
} = require('./backend/src/utils/whatsapp-reconnect');

// Rate limiters obrigatorios — independentes do securityModule
function _makeRateLimiter(windowMs, max, message) {
    if (!rateLimit) {
        console.warn('[RateLimit] express-rate-limit não disponível — endpoint sem proteção!');
        return (req, res, next) => next();
    }
    return rateLimit({
        windowMs,
        max,
        standardHeaders: true,
        legacyHeaders: false,
        message: { error: message || 'too_many_requests' },
        keyGenerator: (req) => {
            return req.ip || (req.headers['x-forwarded-for'] || '').split(',')[0] || 'unknown';
        }
    });
}

const RL_LOGIN = _makeRateLimiter(15 * 60 * 1000, 10, 'too_many_login_attempts');
const RL_API_GLOBAL = _makeRateLimiter(60 * 1000, 200, 'too_many_requests');
const RL_API_WRITE = _makeRateLimiter(60 * 1000, 60, 'too_many_write_requests');
const RL_WEBHOOK = _makeRateLimiter(60 * 1000, 30, 'too_many_webhook_requests');

function rateLimitWithLog(limiter, context) {
    return (req, res, next) => {
        const _origJson = res.json.bind(res);
        res.json = function (body) {
            if (res.statusCode === 429) {
                logWarn('[RateLimit] Requisição bloqueada', { context, ip: req.ip, path: req.path });
            }
            return _origJson(body);
        };
        return limiter(req, res, next);
    };
}

// -- Logger (deve vir ANTES de qualquer função que use logInfo/logWarn/logError)
let securityModule = null;
let backupSchedulerProcess = null;
let operationalCenter = null;
const infrastructureHealth = {
    mongo: { configured: !!String(process.env.MONGODB_URI || '').trim(), connected: false, lastCheckAt: null, lastFailureAt: null, error: null },
    redis: { configured: !!String(process.env.REDIS_URL || '').trim(), connected: false, mode: String(process.env.REDIS_URL || '').trim() ? 'redis' : 'memory', lastCheckAt: null, lastFailureAt: null, error: null }
};

const logger = winston
    ? winston.createLogger({
        level: process.env.LOG_LEVEL || 'info',
        format: winston.format.combine(
            winston.format.timestamp(),
            winston.format.json()
        ),
        transports: [
            new winston.transports.Console()
        ] })
    : console;

function logInfo(msg, meta) {
    if (logger?.info) return logger.info(msg, meta || {});
    console.log(msg, meta || '');
}
function logWarn(msg, meta) {
    if (logger?.warn) return logger.warn(msg, meta || {});
    console.warn(msg, meta || '');
}
function logError(msg, meta) {
    if (logger?.error) return logger.error(msg, meta || {});
    console.error(msg, meta || '');
}

async function initMongo() {
    try {
        if (!process.env.MONGODB_URI) {
            infrastructureHealth.mongo = { ...infrastructureHealth.mongo, configured: false, connected: false, lastCheckAt: new Date().toISOString(), error: null };
            logWarn('[MongoDB] MONGODB_URI nao definida — operando em modo JSON fallback');
            return;
        }
        await connectMongo(process.env.MONGODB_URI);
        await db.initDbAdapter({ dbFile: DB_FILE });
        infrastructureHealth.mongo = { ...infrastructureHealth.mongo, configured: true, connected: true, lastCheckAt: new Date().toISOString(), error: null };
        logInfo('[MongoDB] dbAdapter inicializado com sucesso');
    } catch (e) {
        infrastructureHealth.mongo = { ...infrastructureHealth.mongo, configured: true, connected: false, lastCheckAt: new Date().toISOString(), lastFailureAt: new Date().toISOString(), error: String(e.message || e).slice(0, 300) };
        logError('[MongoDB] Falha na conexao — fallback JSON ativo', { error: e.message });
    }
}

function resolveAbacateMethods() {
    const raw = String(process.env.ABACATEPAY_METHODS || '').trim();
    const normalize = (m) => {
        const upper = String(m || '').trim().toUpperCase();
        if (upper === 'CREDIT_CARD' || upper === 'CARTAO' || upper === 'CARTAO_DE_CREDITO') return 'CARD';
        if (upper === 'PIX' || upper === 'CARD' || upper === 'BOLETO') return upper;
        return '';
    };
    const list = raw ?
        raw.split(',').map(normalize).filter(Boolean)
        : ['PIX'];
    const unique = Array.from(new Set(list));
    return unique.length ? unique : ['PIX'];
}

async function createAbacateBilling(abacateBody) {
    const baseUrl = (process.env.ABACATEPAY_BASE_URL || 'https://api.abacatepay.com/v1') + '/billing/create';
    const headers = { Authorization: 'Bearer ' + process.env.ABACATEPAY_TOKEN, 'Content-Type': 'application/json' };
    const attempt = (methods) => axios.post(baseUrl, { ...abacateBody, methods }, { headers, timeout: HTTP_CLIENT_TIMEOUT_MS });
    const preferred = Array.isArray(abacateBody?.methods) && abacateBody.methods.length
        ? abacateBody.methods
        : resolveAbacateMethods();
    try {
        return await attempt(preferred);
    } catch (e) {
        const msg = e?.response?.data?.error || e?.response?.data?.message || e?.message || '';
        if (/methods/i.test(String(msg))) {
            try {
                return await attempt(['PIX']);
            } catch (e2) {
                try {
                    return await attempt('PIX');
                } catch (_) {
                    throw e2;
                }
            }
        }
        throw e;
    }
}

function resolveAbacateApiBase(version = 'v1') {
    const raw = String(process.env.ABACATEPAY_BASE_URL || 'https://api.abacatepay.com/v1').trim() || 'https://api.abacatepay.com/v1';
    if (version === 'v2') {
        return raw.replace(/\/v1\/?$/i, '/v2').replace(/\/+$/g, '');
    }
    return raw.replace(/\/+$/g, '');
}

async function abacateApiRequest(method, endpoint, body = null, version = 'v2') {
    const baseUrl = resolveAbacateApiBase(version);
    const url = `${baseUrl}${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`;
    const headers = {
        Authorization: 'Bearer ' + process.env.ABACATEPAY_TOKEN,
        'Content-Type': 'application/json'
    };
    return axios({
        method,
        url,
        headers,
        data: body,
        timeout: HTTP_CLIENT_TIMEOUT_MS
    });
}

function buildAbacateProductPayload(plan, cycle = 'monthly') {
    const normalizedCycle = String(cycle || 'monthly').toLowerCase() === 'annual' ? 'annual' : 'monthly';
    const amount = Math.round((normalizedCycle === 'annual' ? (plan.annualPrice || (plan.annualMonthly || plan.price) * 12) : plan.price) * 100);
    return {
        name: `Zendoc ${plan.name} ${normalizedCycle === 'annual' ? 'Anual' : 'Mensal'}`,
        description: plan.description || `Assinatura ${normalizedCycle === 'annual' ? 'anual' : 'mensal'} do plano ${plan.name}`,
        externalId: normalizedCycle === 'annual' ? plan.abacate?.annualExternalId : plan.abacate?.monthlyExternalId,
        price: amount,
        currency: 'BRL',
        cycle: normalizedCycle === 'annual' ? 'ANNUALLY' : 'MONTHLY'
    };
}

async function createAbacateCatalogProduct(plan, cycle = 'monthly') {
    const payload = buildAbacateProductPayload(plan, cycle);
    return abacateApiRequest('post', '/products/create', payload, 'v2');
}

function normalizeAbacateSyncErrorMessage(error) {
    const message = error?.response?.data?.error || error?.response?.data?.message || error?.message || 'Erro ao sincronizar com Abacate Pay';
    if (/version mismatch/i.test(String(message))) {
        return 'Sua chave atual da Abacate Pay nao permite usar o catalogo v2. Gere uma chave API v2 para criar produtos de assinatura no gateway.';
    }
    return message;
}

function buildAbacateCheckoutError(error) {
    const gatewayStatus = Number(error?.response?.status || 0);
    if (gatewayStatus === 401 || gatewayStatus === 403) {
        return {
            status: 503,
            body: {
                error: 'O pagamento está temporariamente indisponível. Entre em contato com o suporte.',
                code: 'PAYMENT_GATEWAY_AUTH'
            }
        };
    }
    if (error?.code === 'ECONNABORTED' || error?.code === 'ETIMEDOUT') {
        return {
            status: 504,
            body: {
                error: 'O serviço de pagamento demorou para responder. Tente novamente.',
                code: 'PAYMENT_GATEWAY_TIMEOUT'
            }
        };
    }
    return {
        status: 502,
        body: {
            error: 'Não foi possível iniciar o pagamento. Tente novamente mais tarde.',
            code: 'PAYMENT_GATEWAY_ERROR'
        }
    };
}

function normalizeSubscriptionStatus(status) {
    const normalized = String(status || 'active').trim().toLowerCase();
    if (normalized === 'cancelled') return 'canceled';
    if (normalized === 'grace') return 'grace_period';
    if (normalized === 'suspended' || normalized === 'frozen') return 'restricted';
    return normalized || 'active';
}

function getSubscriptionStatusMeta(status) {
    const normalized = normalizeSubscriptionStatus(status);
    const map = {
        trial: { code: 'trial', label: 'Trial gratuito' },
        active: { code: 'active', label: 'Ativo' },
        past_due: { code: 'past_due', label: 'Pagamento pendente' },
        grace_period: { code: 'grace_period', label: 'Em carencia' },
        restricted: { code: 'restricted', label: 'Acesso restrito' },
        canceled: { code: 'canceled', label: 'Cancelado' }
    };
    return map[normalized] || { code: normalized, label: normalized };
}

function serializePlanForClient(plan) {
    if (!plan) return null;
    return {
        id: plan.id,
        name: plan.name,
        legacyName: plan.legacyName || plan.name,
        price: Number(plan.price || 0),
        annualMonthly: Number(plan.annualMonthly || plan.price || 0),
        annualPrice: Number(plan.annualPrice || 0),
        annualDiscountPercent: Number(plan.annualDiscountPercent || 0),
        monthlyAttendances: Number(plan.monthlyAttendances || 0),
        monthlyAiConversations: Number(plan.monthlyAiConversations || 0),
        estimatedAiCostBrl: Number(plan.estimatedAiCostBrl || 0),
        grossMarginEstimatePercent: Number(plan.grossMarginEstimatePercent || 0),
        description: plan.description || '',
        summary: plan.summary || '',
        targetProfile: plan.targetProfile || '',
        supportLevel: plan.supportLevel || 'Padrao',
        onboardingMode: plan.onboardingMode || 'Guiado',
        recommended: plan.recommended === true,
        badge: plan.badge || '',
        graceDays: Number(plan.graceDays || DEFAULT_PLAN_GRACE_DAYS),
        archiveDays: Number(plan.archiveDays || DEFAULT_PLAN_ARCHIVE_DAYS),
        trialDays: Number(plan.trialDays || DEFAULT_PLAN_TRIAL_DAYS),
        features: clonePlain(plan.features || {}),
        employeeLimits: clonePlain(plan.employeeLimits || {}),
        abacate: clonePlain(plan.abacate || {})
    };
}
// FIX: auditoria de features em arquivo
const FEATURE_AUDIT_LOG_PATH = path.join(__dirname, 'backend', 'logs', 'feature-audit.log');
function getAdminActorFromRequest(req) {
    const auth = req.headers['authorization'];
    if (auth && auth.startsWith('Bearer ')) {
        try {
            if (securityModule?.service?.verifyAccessToken) {
                const payload = securityModule.service.verifyAccessToken(auth.slice(7)) || {};
                return {
                    id: payload.userId || payload.id || payload.sub || payload.uid || null,
                    name: payload.userName || payload.name || payload.email || payload.loginUser || null,
                    role: payload.role || 'admin',
                    source: 'jwt'
                };
            }
            const payload = jwtVerify(auth.slice(7)) || {};
            return {
                id: payload.userId || payload.id || payload.sub || payload.uid || null,
                name: payload.userName || payload.name || payload.email || payload.loginUser || null,
                role: payload.role || 'admin',
                source: 'jwt'
            };
        } catch (_) {}
    }
    const secret = req.headers['x-admin-secret'] || req.query.adminSecret;
    if (secret) {
        return { id: 'admin-secret', name: 'admin-secret', role: 'super_admin', source: 'secret' };
    }
    return { id: null, name: null, role: 'admin', source: 'unknown' };
}
function appendFeatureAuditLog(entry) {
    try {
        fs.mkdirSync(path.dirname(FEATURE_AUDIT_LOG_PATH), { recursive: true });
        fs.appendFileSync(FEATURE_AUDIT_LOG_PATH, JSON.stringify(entry) + '\n');
    } catch (e) {
        console.error('[audit] falha ao gravar log de features:', e.message);
    }
}

// WhatsApp
let Client, LocalAuth, MessageMedia, qrcodeTerminal;
try {
    const ww = require('whatsapp-web.js');
    Client   = ww.Client;
    LocalAuth = ww.LocalAuth;
    MessageMedia = ww.MessageMedia;
    console.log('[WA] whatsapp-web.js carregado OK');
} catch(e) { console.warn('[WA] indisponível:', e.message); }
try { qrcodeTerminal = require('qrcode-terminal'); } catch(e) {}
const WA_RECONNECT_CONFIG = getReconnectConfig(process.env);

// -- JWT com jose ---------------------------------------------
const JWT_SECRET = process.env.JWT_SECRET;

function _getJwtSecret() {
    return new TextEncoder().encode(JWT_SECRET);
}

async function jwtSignAsync(payload, expiresInHours = 12) {
    const exp = Math.floor(Date.now() / 1000) + expiresInHours * 3600;
    return new SignJWT({ ...payload, exp })
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuedAt()
        .sign(_getJwtSecret());
}

function jwtSign(payload, expiresInHours = 12) {
    return jwtSignAsync(payload, expiresInHours);
}

async function jwtVerifyAsync(token) {
    try {
        const { payload } = await joseJwtVerify(token, _getJwtSecret(), {
            algorithms: ['HS256']
        });
        return payload;
    } catch (e) {
        if (e instanceof joseErrors.JWTExpired) return null;
        if (e instanceof joseErrors.JWTInvalid) return null;
        if (e instanceof joseErrors.JWSSignatureVerificationFailed) return null;
        return null;
    }
}

function jwtVerify(token) {
    try {
        const parts = String(token || '').split('.');
        if (parts.length !== 3) return null;
        const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
        if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) return null;
        return payload;
    } catch (_) { return null; }
}
// -- Configurações ---------------------------------------------
const DEFAULT_PORT = Number(process.env.PORT || 3000);
let currentPort = Number.isFinite(DEFAULT_PORT) ? DEFAULT_PORT : 3000;
const ADMIN_SECRET = process.env.ADMIN_SECRET;
const DELETE_SECRET= process.env.DELETE_SECRET;
const GEMINI_KEY   = process.env.GEMINI_API_KEY || '';
const GEMINI_URL = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_KEY}`;
const RAW_DB_FILE  = process.env.DB_FILE || 'database-multi.json';
const DB_FILE = path.isAbsolute(RAW_DB_FILE) ? RAW_DB_FILE : path.join(__dirname, RAW_DB_FILE);
console.log('[STARTUP] DB_FILE path absoluto:', require('path').resolve(DB_FILE));
const UPLOADS_DIR  = path.join(__dirname, 'uploads');
const ADMIN_EMAIL         = process.env.ADMIN_EMAIL || 'admin@zendoc.com';
const ADMIN_PASSWORD_HASH = process.env.ADMIN_PASSWORD_HASH;

if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

// -- App --------------------------------------------------------
const app    = express();
app.set('trust proxy', 1);
const server = http.createServer(app);

function _extractOrigin(url) {
    try {
        return new URL(String(url || '').trim()).origin;
    } catch (_) {
        return '';
    }
}

const _rawAllowedOrigins = String(process.env.CORS_ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

const _appOrigins = [
    _extractOrigin(process.env.APP_BASE_URL),
    _extractOrigin(process.env.APP_URL)
].filter(Boolean);

const _devOrigins = process.env.NODE_ENV === 'production'
    ? []
    : ['http://localhost:3000', 'http://127.0.0.1:3000'];

const _allowedOrigins = new Set([..._rawAllowedOrigins, ..._appOrigins, ..._devOrigins]);

// FIX: fechar CORS do Socket.IO
const io = new Server(server, { cors: { origin: [..._allowedOrigins] } });

// Redis adapter para Socket.IO multi-instancia
async function initSocketIORedis() {
    const REDIS_URL = process.env.REDIS_URL;
    if (!REDIS_URL) {
        infrastructureHealth.redis = { ...infrastructureHealth.redis, configured: false, connected: false, mode: 'memory', lastCheckAt: new Date().toISOString(), error: null };
        logWarn('[Socket.IO] REDIS_URL nao definida — adapter Redis desabilitado (ok em single instance)');
        return;
    }
    try {
        const { createAdapter } = require('@socket.io/redis-adapter');
        const Redis = require('ioredis');

        const pubClient = new Redis(REDIS_URL, { lazyConnect: false });
        const subClient = pubClient.duplicate();

        pubClient.on('error', (e) => logError('[Redis pub] erro:', { error: e.message }));
        subClient.on('error', (e) => logError('[Redis sub] erro:', { error: e.message }));

        await Promise.all([pubClient.connect(), subClient.connect()]);
        io.adapter(createAdapter(pubClient, subClient));
        infrastructureHealth.redis = { ...infrastructureHealth.redis, configured: true, connected: true, mode: 'redis', lastCheckAt: new Date().toISOString(), error: null };
        logInfo('[Socket.IO] Redis adapter ativado');
    } catch (e) {
        infrastructureHealth.redis = { ...infrastructureHealth.redis, configured: true, connected: false, mode: 'memory-fallback', lastCheckAt: new Date().toISOString(), lastFailureAt: new Date().toISOString(), error: String(e.message || e).slice(0, 300) };
        logError('[Socket.IO] Falha no Redis adapter — continuando sem ele', { error: e.message });
    }
}

if (Sentry && String(process.env.SENTRY_DSN || '').trim()) {
    Sentry.init({ dsn: process.env.SENTRY_DSN, tracesSampleRate: 0.1 });
    app.use(Sentry.Handlers.requestHandler());
}

const metrics = (() => {
    if (!promClient) return null;
    const registry = new promClient.Registry();
    promClient.collectDefaultMetrics({ register: registry });
    const httpRequestsTotal = new promClient.Counter({
        name: 'http_requests_total',
        help: 'Total de requisicoes HTTP',
        labelNames: ['method', 'route', 'status']
    });
    const httpErrorsTotal = new promClient.Counter({
        name: 'http_errors_total',
        help: 'Total de erros HTTP',
        labelNames: ['method', 'route', 'status']
    });
    registry.registerMetric(httpRequestsTotal);
    registry.registerMetric(httpErrorsTotal);
    return { registry, httpRequestsTotal, httpErrorsTotal };
})();

const operationalRouteMetrics = new Map();
const criticalBackupDedup = new Map();

function normalizeOperationalRoute(req) {
    const raw = String(req.route?.path || req.path || req.originalUrl || 'unknown').split('?')[0];
    return raw
        .replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, ':id')
        .replace(/\/[0-9]{2,}(?=\/|$)/g, '/:id')
        .slice(0, 240);
}

function createCriticalBackupSnapshot(reason, context = {}) {
    try {
        if (!fs.existsSync(DB_FILE)) return { ok: false, reason: 'database_not_found' };
        const dedupKey = `${String(reason || 'critical-change')}:${String(context.tenantId || 'global')}`;
        const previous = criticalBackupDedup.get(dedupKey) || 0;
        if (Date.now() - previous < 60000) return { ok: true, skipped: true, reason: 'deduplicated' };
        criticalBackupDedup.set(dedupKey, Date.now());
        const backupDir = path.join(__dirname, 'backups', 'critical');
        fs.mkdirSync(backupDir, { recursive: true });
        const safeReason = String(reason || 'critical-change').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 60) || 'critical-change';
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const fileName = `backup-critical-${timestamp}-${safeReason}.json`;
        const target = path.join(backupDir, fileName);
        fs.copyFileSync(DB_FILE, target);
        const checksum = crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex');
        fs.writeFileSync(`${target}.sha256`, checksum, 'utf8');
        return { ok: true, fileName, checksum, createdAt: new Date().toISOString() };
    } catch (error) {
        logError('[backup] Falha no snapshot critico', { reason, error: error.message });
        return { ok: false, reason: 'backup_failed', error: String(error.message || error) };
    }
}

function shouldCreateCriticalBackup(req) {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(String(req.method || '').toUpperCase())) return false;
    if (!String(req.headers.authorization || req.headers['x-admin-secret'] || '').trim()) return false;
    const route = String(req.path || req.originalUrl || '').toLowerCase();
    return [
        '/api/employees', '/api/config', '/api/clinic', '/api/security', '/api/stock',
        '/api/patients', '/api/procedures', '/admin/api/tenants', '/admin/api/contas',
        '/admin/api/profile', '/admin/api/security', '/admin/api/operations'
    ].some((prefix) => route.startsWith(prefix));
}

const corsOptions = {
    origin: (origin, callback) => {
        if (!origin) return callback(null, true);
        if (_allowedOrigins.has(origin) || _allowedOrigins.size === 0) {
            return callback(null, true);
        }
        return callback(new Error(`CORS bloqueado: ${origin}`));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With']
};
app.use(cors(corsOptions));
app.options('*', cors(corsOptions));
app.use((req, res, next) => {
    const requestId = String(req.headers['x-request-id'] || uuidv4());
    req.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);
    next();
});
app.use((req, res, next) => {
    if (req.method === 'OPTIONS') return next();
    if (req.path && req.path.startsWith('/api/public')) return next();
    // applyHttpSecurity desativado — o CSP do módulo bloqueia eval usado pelo script.js
    // Segurança HTTP gerenciada pelo Helmet configurado abaixo
    return next();
});
const crypto_module = crypto;
app.use((req, res, next) => {
    res.locals.cspNonce = crypto_module.randomBytes(16).toString('base64');
    next();
});
if (helmet) {
    app.use(helmet({
        contentSecurityPolicy: {
            useDefaults: false,
            directives: {
                defaultSrc:      ["'self'"],
                scriptSrc:       ["'self'", "'unsafe-inline'", "'unsafe-eval'",
                                  "https://cdn.tailwindcss.com",
                                  "https://cdnjs.cloudflare.com",
                                  "https://cdn.jsdelivr.net"],
                styleSrc:        ["'self'", "'unsafe-inline'",
                                  "https://cdnjs.cloudflare.com",
                                  "https://fonts.googleapis.com"],
                imgSrc:          ["'self'", "data:", "blob:"],
                connectSrc:      ["'self'", "ws:", "wss:",
                                  "https://cdnjs.cloudflare.com",
                                  "https://cdn.jsdelivr.net",
                                  "https://generativelanguage.googleapis.com"],
                fontSrc:         ["'self'", "data:",
                                  "https://fonts.gstatic.com",
                                  "https://cdnjs.cloudflare.com"],
                objectSrc:       ["'none'"],
                frameAncestors:  ["'self'"]
            }
        },
        crossOriginEmbedderPolicy: false,
        crossOriginResourcePolicy: { policy: "cross-origin" }
    }));
}
app.use('/api/webhook/abacatepay', express.raw({ type: 'application/json' }));
app.use(express.json({ limit: '10mb' }));
app.use('/api/', RL_API_GLOBAL);
app.use('/api/', (req, res, next) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(String(req.method).toUpperCase())) {
        return RL_API_WRITE(req, res, next);
    }
    return next();
});
app.use((req, res, next) => {
    const isTracked = String(req.path || '').startsWith('/api/') || String(req.path || '').startsWith('/admin/api/');
    if (!isTracked) return next();
    const startedAt = Date.now();
    if (shouldCreateCriticalBackup(req)) {
        req.criticalBackup = createCriticalBackupSnapshot(normalizeOperationalRoute(req), {
            tenantId: req.headers['x-tenant-id'] || null
        });
        if (req.criticalBackup?.ok === false) {
            return res.status(503).json({ error: 'Nao foi possivel criar o backup de seguranca antes da alteracao.' });
        }
    }
    res.on('finish', () => {
        const route = normalizeOperationalRoute(req);
        const key = `${String(req.method || 'GET').toUpperCase()} ${route}`;
        const current = operationalRouteMetrics.get(key) || {
            method: String(req.method || 'GET').toUpperCase(), route, requests: 0, errors: 0,
            totalDurationMs: 0, maxDurationMs: 0, lastStatus: null, lastErrorAt: null, lastRequestAt: null
        };
        const durationMs = Date.now() - startedAt;
        current.requests += 1;
        current.totalDurationMs += durationMs;
        current.maxDurationMs = Math.max(current.maxDurationMs, durationMs);
        current.lastStatus = res.statusCode;
        current.lastRequestAt = new Date().toISOString();
        if (res.statusCode >= 400) {
            current.errors += 1;
            current.lastErrorAt = current.lastRequestAt;
        }
        operationalRouteMetrics.set(key, current);

        const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(current.method);
        const isSensitiveAuth = route.includes('/auth/login') || route.includes('/auth/admin') || route.includes('/auth/refresh');
        if (isMutation && !isSensitiveAuth && res.statusCode < 400 && typeof multiTenantDB === 'object' && multiTenantDB) {
            try {
                if (!Array.isArray(multiTenantDB.operationalAudit)) multiTenantDB.operationalAudit = [];
                const actor = req.actor || req.adminActor || {};
                multiTenantDB.operationalAudit.unshift({
                    id: uuidv4(), timestamp: new Date().toISOString(), requestId: req.requestId || null,
                    tenantId: req.tenantId || null, clinicId: req.tenantData?.clinicId || null,
                    userId: actor.userId || actor.id || req.authPayload?.userId || null,
                    userName: actor.userName || actor.name || req.authPayload?.email || 'system',
                    role: actor.role || req.authPayload?.role || null,
                    action: `${current.method} ${route}`, status: res.statusCode,
                    backup: req.criticalBackup?.fileName || null,
                    ip: String(req.ip || '').slice(0, 80), userAgent: String(req.headers['user-agent'] || '').slice(0, 240)
                });
                if (multiTenantDB.operationalAudit.length > 20000) multiTenantDB.operationalAudit.length = 20000;
                saveDB();
            } catch (_) {}
        }
    });
    return next();
});
app.use('/api/webhook', RL_WEBHOOK);
if (metrics) {
    app.use((req, res, next) => {
        const start = Date.now();
        res.on('finish', () => {
            const route = req.route?.path || req.path || 'unknown';
            const labels = { method: req.method, route, status: String(res.statusCode) };
            metrics.httpRequestsTotal.inc(labels);
            if (res.statusCode >= 400) metrics.httpErrorsTotal.inc(labels);
            if (Date.now() - start > 5000) logWarn('slow_request', { route, ms: Date.now() - start });
        });
        next();
    });
}
app.use((req, res, next) => {
    if (securityModule?.middlewares?.applyGlobalRateLimit) {
        return securityModule.middlewares.applyGlobalRateLimit(req, res, next);
    }
    return next();
});
app.use((req, res, next) => {
    if (securityModule?.middlewares?.rejectDangerousPayload) {
        return securityModule.middlewares.rejectDangerousPayload(req, res, next);
    }
    return next();
});
function sendHtmlWithNonce(filePath, res) {
    const html = fs.readFileSync(filePath, 'utf8').replace(/{{CSP_NONCE}}/g, res.locals.cspNonce || '');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
}
const FRONTEND_ROOT = path.join(__dirname, 'frontend');
const MARKETING_ROOT = path.join(FRONTEND_ROOT, 'marketing');
const CLINIC_APP_ROOT = path.join(FRONTEND_ROOT, 'clinic-app');
const SHARED_FRONTEND_ROOT = path.join(FRONTEND_ROOT, 'shared');
const CLINIC_APP_PAGE = path.join(CLINIC_APP_ROOT, 'index.html');

const PUBLIC_ROUTE_ALIASES = Object.freeze({
    plans: '/acesso/portal-zendoc-r3v9k',
    howItWorks: '/como-funciona',
    trial: '/acesso/iniciar-teste-zd7m2q',
    signup: '/acesso/assinar-plano-zd4x8n',
    onboarding: '/acesso/configurar-clinica-zd2h6p',
    paymentPending: '/pagamento/aguardando',
    login: '/acesso/entrar-zendoc-zd8c1t',
    privacy: '/acesso/politica-zd1p7k',
    terms: '/acesso/termos-zd6u3m',
    lgpd: '/acesso/lgpd-zd5n8r',
    app: '/workspace/clinic-hub-zd9q4s'
});
const PUBLIC_ALIAS_FILES = Object.freeze({
    [PUBLIC_ROUTE_ALIASES.plans]: path.join(MARKETING_ROOT, 'pages', 'index.html'),
    [PUBLIC_ROUTE_ALIASES.howItWorks]: path.join(MARKETING_ROOT, 'pages', 'how-it-works.html'),
    [PUBLIC_ROUTE_ALIASES.trial]: path.join(MARKETING_ROOT, 'pages', 'trial.html'),
    [PUBLIC_ROUTE_ALIASES.signup]: path.join(MARKETING_ROOT, 'pages', 'signup.html'),
    [PUBLIC_ROUTE_ALIASES.onboarding]: path.join(MARKETING_ROOT, 'pages', 'onboarding.html'),
    [PUBLIC_ROUTE_ALIASES.paymentPending]: path.join(MARKETING_ROOT, 'pages', 'payment-pending.html'),
    [PUBLIC_ROUTE_ALIASES.login]: path.join(CLINIC_APP_ROOT, 'login.html'),
    [PUBLIC_ROUTE_ALIASES.privacy]: path.join(MARKETING_ROOT, 'pages', 'legal', 'privacy.html'),
    [PUBLIC_ROUTE_ALIASES.terms]: path.join(MARKETING_ROOT, 'pages', 'legal', 'terms.html'),
    [PUBLIC_ROUTE_ALIASES.lgpd]: path.join(MARKETING_ROOT, 'pages', 'legal', 'lgpd.html'),
    [PUBLIC_ROUTE_ALIASES.app]: CLINIC_APP_PAGE
});
const RAW_PUBLIC_ROUTE_REDIRECTS = Object.freeze({
    '/planos.html': PUBLIC_ROUTE_ALIASES.plans,
    '/como-funciona.html': PUBLIC_ROUTE_ALIASES.howItWorks,
    '/trial.html': PUBLIC_ROUTE_ALIASES.trial,
    '/cadastro.html': PUBLIC_ROUTE_ALIASES.signup,
    '/cadastro-clinica.html': PUBLIC_ROUTE_ALIASES.onboarding,
    '/aguardando-pagamento.html': PUBLIC_ROUTE_ALIASES.paymentPending,
    '/login.html': PUBLIC_ROUTE_ALIASES.login,
    '/politica-privacidade.html': PUBLIC_ROUTE_ALIASES.privacy,
    '/termos-de-uso.html': PUBLIC_ROUTE_ALIASES.terms,
    '/lgpd.html': PUBLIC_ROUTE_ALIASES.lgpd,
    '/index.html': PUBLIC_ROUTE_ALIASES.app
});
// URLs curtas e legíveis para compartilhamento. Os aliases internos continuam
// estáveis para não quebrar links já enviados a clientes.
const FRIENDLY_PUBLIC_ROUTE_REDIRECTS = Object.freeze({
    '/planos': PUBLIC_ROUTE_ALIASES.plans,
    '/teste-gratis': PUBLIC_ROUTE_ALIASES.trial,
    '/cadastro': PUBLIC_ROUTE_ALIASES.signup,
    '/cadastro-clinica': PUBLIC_ROUTE_ALIASES.onboarding,
    '/login': PUBLIC_ROUTE_ALIASES.login,
    '/privacidade': PUBLIC_ROUTE_ALIASES.privacy,
    '/termos': PUBLIC_ROUTE_ALIASES.terms,
    '/lgpd': PUBLIC_ROUTE_ALIASES.lgpd,
    '/avaliar': '/reviews/submit',
    '/app': PUBLIC_ROUTE_ALIASES.app
});
function withOriginalQuery(req, destination) {
    const queryIndex = String(req.originalUrl || '').indexOf('?');
    return queryIndex >= 0 ? `${destination}${req.originalUrl.slice(queryIndex)}` : destination;
}
Object.entries(RAW_PUBLIC_ROUTE_REDIRECTS).forEach(([rawPath, aliasPath]) => {
    app.get(rawPath, (req, res) => res.redirect(302, withOriginalQuery(req, aliasPath)));
});
Object.entries(FRIENDLY_PUBLIC_ROUTE_REDIRECTS).forEach(([friendlyPath, aliasPath]) => {
    app.get(friendlyPath, (req, res) => res.redirect(302, withOriginalQuery(req, aliasPath)));
});
app.get(['/acesso', '/acesso/'], (req, res) => {
    return res.redirect(302, withOriginalQuery(req, PUBLIC_ROUTE_ALIASES.login));
});
Object.entries(PUBLIC_ALIAS_FILES).forEach(([aliasPath, filePath]) => {
    app.get(aliasPath, (req, res) => sendHtmlWithNonce(filePath, res));
});
app.get('/reviews-submit.html', (req, res) => {
    return sendHtmlWithNonce(path.join(MARKETING_ROOT, 'pages', 'review-submit.html'), res);
});

const LEGACY_FRONTEND_ASSET_REDIRECTS = Object.freeze({
    '/favicon-zendoc.svg': '/assets/shared/assets/zendoc-logo.svg',
    '/clinica-imagem.avif': '/assets/shared/assets/clinic-team.avif',
    '/public/tailwind.min.css': '/assets/shared/css/tailwind.min.css',
    '/login.css': '/assets/clinic/css/login.css',
    '/login.js': '/assets/clinic/js/login.js',
    '/auth_patch.js': '/assets/clinic/js/auth-patch.js',
    '/script.js': '/assets/clinic/js/app.js',
    '/tutorial.js': '/assets/clinic/js/tutorial.js',
    '/patient-profile-view.js': '/assets/clinic/js/patient-profile.js',
    '/reviews-submit.js': '/assets/marketing/js/review-submit.js',
    '/acesso/login.css': '/assets/clinic/css/login.css',
    '/acesso/login.js': '/assets/clinic/js/login.js',
    '/acesso/favicon-zendoc.svg': '/assets/shared/assets/zendoc-logo.svg',
    '/acesso/clinica-imagem.avif': '/assets/shared/assets/clinic-team.avif'
});
Object.entries(LEGACY_FRONTEND_ASSET_REDIRECTS).forEach(([legacyPath, assetPath]) => {
    app.get(legacyPath, (req, res) => res.redirect(302, assetPath));
});

const setFrontendAssetHeaders = (res, filePath) => {
    if (filePath.endsWith('.js')) {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    } else if (filePath.endsWith('.css')) {
        res.setHeader('Content-Type', 'text/css; charset=utf-8');
    } else if (filePath.endsWith('.avif')) {
        res.setHeader('Content-Type', 'image/avif');
    }
};
const frontendStaticOptions = { index: false, dotfiles: 'deny', setHeaders: setFrontendAssetHeaders };

app.use('/assets/shared', express.static(SHARED_FRONTEND_ROOT, frontendStaticOptions));
app.use('/assets/marketing', express.static(path.join(MARKETING_ROOT, 'assets'), frontendStaticOptions));
app.use('/assets/clinic', express.static(path.join(CLINIC_APP_ROOT, 'assets'), frontendStaticOptions));

// Compatibility while cached clients migrate from /public/js and /js.
app.use('/public/js', express.static(path.join(CLINIC_APP_ROOT, 'assets', 'js', 'modules'), {
    index: false,
    dotfiles: 'deny',
    setHeaders: setFrontendAssetHeaders
}));
app.use('/js', express.static(path.join(CLINIC_APP_ROOT, 'assets', 'js', 'modules'), {
    index: false,
    dotfiles: 'deny',
    setHeaders: setFrontendAssetHeaders
}));
app.use('/uploads', (req, res, next) => {
    const dangerousExts = /\.(js|mjs|cjs|ts|php|py|rb|sh|bat|exe|dll|so|bin)$/i;
    if (dangerousExts.test(req.path)) {
        return res.status(403).json({ error: 'forbidden' });
    }
    next();
}, express.static(UPLOADS_DIR, {
    dotfiles: 'deny',
    index: false
}));

// -- Multer -----------------------------------------------------
const multerStorage = multer.diskStorage({
    destination: (req, file, cb) => {
        const dir = path.join(UPLOADS_DIR, req.tenantId || 'tmp');
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        cb(null, dir);
    },
    filename: (req, file, cb) => cb(null, `${uuidv4()}${path.extname(file.originalname)}`)
});
const upload = multer({ storage: multerStorage, limits: { fileSize: 10 * 1024 * 1024 } });

// -- Helpers ----------------------------------------------------
function sha256(str) {
    return crypto.createHash('sha256').update(str).digest('hex');
}
const delay = ms => new Promise(r => setTimeout(r, ms));

function normalizeCredentialValue(value) {
    return String(value || '').trim().toLowerCase();
}

function normalizeSha256Hash(value) {
    const normalized = normalizeCredentialValue(value);
    return /^[a-f0-9]{64}$/.test(normalized) ? normalized : '';
}

function normalizeStoredPasswordHash(value) {
    const raw = String(value || '').trim();
    if (!raw) return '';
    if (raw.startsWith('$2') || raw.startsWith('$argon2')) return raw;
    return normalizeSha256Hash(raw);
}

function normalizeEmployeeRoleLimit(value) {
    if (value === undefined || value === null || value === '') return null;
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return null;
    return Math.max(0, Math.floor(parsed));
}

function getEmployeeRoleLimit(tenantData, role) {
    const limits = tenantData?.employeeLimits || {};
    const plan = PLANS[tenantData?.plan || 'basic'] || DEFAULT_PLANS.basic;
    const planLimits = plan?.employeeLimits || {};
    if (tenantData?.followPlan === true) {
        return normalizeEmployeeRoleLimit(planLimits?.[role]);
    }
    const hasOverride = limits && typeof limits === 'object' && Object.prototype.hasOwnProperty.call(limits, role) && limits[role] !== null && limits[role] !== undefined;
    if (hasOverride) return normalizeEmployeeRoleLimit(limits[role]);
    return normalizeEmployeeRoleLimit(planLimits?.[role]);
}

function countActiveEmployeesByRole(tenantData, role) {
    return (tenantData?.employees || [])
        .filter((e) => e && e.active !== false && normalizeEmployeeRole(e.role, e.specialty) === role)
        .length;
}

function hashPasswordForStorageSync(value) {
    const plain = String(value || '').trim();
    if (!plain) return '';
    try {
        return bcrypt.hashSync(plain, Math.max(10, Number(process.env.BCRYPT_ROUNDS || 12) || 12));
    } catch (_) {
        return sha256(plain);
    }
}

// ==============================================================
// BANCO DE DADOS - JSON (exatamente como o original)
// ==============================================================
const DEFAULT_PLAN_ORDER = ['starter', 'basic', 'pro', 'enterprise'];
const DEFAULT_PLAN_GRACE_DAYS = Math.max(3, Number(process.env.SUBSCRIPTION_GRACE_DAYS || 3));
const DEFAULT_PLAN_ARCHIVE_DAYS = Math.max(30, Number(process.env.SUBSCRIPTION_ARCHIVE_DAYS || 90));
const DEFAULT_PLAN_TRIAL_DAYS = Math.max(1, Number(process.env.TRIAL_DAYS || 7));
const DEFAULT_GEMINI_COSTS_USD = {
    inputPerMillion: 0.3,
    outputPerMillion: 2.5
};
const PRICING_HEDGE_BRL = Math.max(5.5, Number(process.env.PRICING_HEDGE_BRL || 6));

function clonePlain(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
}

function estimateAiConversationCostBrl(inputTokens, outputTokens) {
    const inputCostUsd = (Math.max(0, Number(inputTokens) || 0) / 1000000) * DEFAULT_GEMINI_COSTS_USD.inputPerMillion;
    const outputCostUsd = (Math.max(0, Number(outputTokens) || 0) / 1000000) * DEFAULT_GEMINI_COSTS_USD.outputPerMillion;
    return Number(((inputCostUsd + outputCostUsd) * PRICING_HEDGE_BRL).toFixed(4));
}

function estimateMonthlyAiCostBrl(conversations, inputTokens, outputTokens) {
    const perConversation = estimateAiConversationCostBrl(inputTokens, outputTokens);
    return Number((perConversation * Math.max(0, Number(conversations) || 0)).toFixed(2));
}

function buildDefaultPlanDefinition(config) {
    const monthlyPrice = Number(config.price || 0);
    const annualMonthly = Number(config.annualMonthly || monthlyPrice);
    const estimatedAiCostBrl = estimateMonthlyAiCostBrl(
        config.monthlyAiConversations,
        config.estimatedInputTokensPerConversation,
        config.estimatedOutputTokensPerConversation
    );
    return {
        id: config.id,
        legacyName: config.legacyName || config.name,
        name: config.name,
        price: monthlyPrice,
        annualMonthly,
        annualPrice: Number((annualMonthly * 12).toFixed(2)),
        annualDiscountPercent: Number((100 - ((annualMonthly / Math.max(monthlyPrice, 1)) * 100)).toFixed(1)),
        monthlyAttendances: Number(config.monthlyAttendances || 0),
        monthlyAiConversations: Number(config.monthlyAiConversations || 0),
        estimatedInputTokensPerConversation: Number(config.estimatedInputTokensPerConversation || 0),
        estimatedOutputTokensPerConversation: Number(config.estimatedOutputTokensPerConversation || 0),
        estimatedAiCostBrl,
        grossMarginEstimatePercent: monthlyPrice > 0
            ? Number((((monthlyPrice - estimatedAiCostBrl) / monthlyPrice) * 100).toFixed(1))
            : 0,
        active: config.active !== false,
        recommended: config.recommended === true,
        badge: config.badge || '',
        description: config.description || '',
        summary: config.summary || '',
        targetProfile: config.targetProfile || '',
        supportLevel: config.supportLevel || 'Padrao',
        onboardingMode: config.onboardingMode || 'Guiado',
        graceDays: Math.max(1, Number(config.graceDays || DEFAULT_PLAN_GRACE_DAYS)),
        archiveDays: Math.max(30, Number(config.archiveDays || DEFAULT_PLAN_ARCHIVE_DAYS)),
        trialDays: Math.max(1, Number(config.trialDays || DEFAULT_PLAN_TRIAL_DAYS)),
        checkoutMethods: Array.isArray(config.checkoutMethods) && config.checkoutMethods.length
            ? config.checkoutMethods.map((method) => String(method).toUpperCase())
            : ['PIX', 'CARD'],
        employeeLimits: {
            dentista: normalizeEmployeeRoleLimit(config.employeeLimits?.dentista ?? null),
            secretaria: normalizeEmployeeRoleLimit(config.employeeLimits?.secretaria ?? null)
        },
        features: clonePlain(config.features || {}),
        abacate: {
            monthlyExternalId: config.abacate?.monthlyExternalId || `zendoc-${config.id}-monthly`,
            annualExternalId: config.abacate?.annualExternalId || `zendoc-${config.id}-annual`,
            monthlyProductId: config.abacate?.monthlyProductId || null,
            annualProductId: config.abacate?.annualProductId || null,
            lastSyncAt: config.abacate?.lastSyncAt || null,
            lastSyncStatus: config.abacate?.lastSyncStatus || null,
            lastSyncError: config.abacate?.lastSyncError || null
        }
    };
}

// Precificacao com margem de seguranca baseada no Gemini 2.5 Flash e posicionamento de mercado
const DEFAULT_PLANS = {
    starter: buildDefaultPlanDefinition({
        id: 'starter',
        legacyName: 'Starter',
        name: 'Essencial',
        price: 129,
        annualMonthly: 109,
        monthlyAttendances: 350,
        monthlyAiConversations: 1200,
        estimatedInputTokensPerConversation: 5000,
        estimatedOutputTokensPerConversation: 900,
        recommended: false,
        badge: 'Entrada inteligente',
        description: 'Organiza agenda, pacientes e WhatsApp com IA sem pesar na rotina.',
        summary: 'Para clinicas pequenas que precisam sair do improviso.',
        targetProfile: 'Clinicas em fase inicial ou consultorios individuais.',
        supportLevel: 'Prioridade padrão',
        onboardingMode: 'Configuracao guiada',
        employeeLimits: { dentista: 1, secretaria: 2 },
        abacate: {
            monthlyProductId: String(process.env.ABACATEPAY_PLAN_STARTER || '').startsWith('prod_') ? process.env.ABACATEPAY_PLAN_STARTER : null
        },
        features: {
            iaWhatsapp: true,
            agendamento: true,
            livechat: true,
            odontograma: true,
            tratamentos: true,
            relatorioFinanceiro: false,
            exportacaoDados: false,
            campanhas: false,
            dashboardAvancado: false,
            multiUsuarios: false,
            financeiro: true,
            estoque: false,
            consultas: true,
            pacientes: true,
            avaliacoes: true,
            iaPainel: true,
            configuracoes: true
        }
    }),
    basic: buildDefaultPlanDefinition({
        id: 'basic',
        legacyName: 'Basic',
        name: 'Profissional',
        price: 249,
        annualMonthly: 209,
        monthlyAttendances: 900,
        monthlyAiConversations: 4000,
        estimatedInputTokensPerConversation: 5200,
        estimatedOutputTokensPerConversation: 1000,
        recommended: true,
        badge: 'Mais escolhido',
        description: 'Une agenda, IA, prontuario, financeiro e equipe em uma operacao redonda.',
        summary: 'Para clinicas que querem crescer com processo e previsibilidade.',
        targetProfile: 'Clinicas em crescimento com equipe enxuta e alto volume de agenda.',
        supportLevel: 'Prioridade intermediaria',
        onboardingMode: 'Assistido',
        employeeLimits: { dentista: 3, secretaria: 4 },
        abacate: {
            monthlyProductId: String(process.env.ABACATEPAY_PLAN_BASIC || '').startsWith('prod_') ? process.env.ABACATEPAY_PLAN_BASIC : null
        },
        features: {
            iaWhatsapp: true,
            agendamento: true,
            livechat: true,
            odontograma: true,
            tratamentos: true,
            relatorioFinanceiro: true,
            exportacaoDados: true,
            campanhas: false,
            dashboardAvancado: true,
            multiUsuarios: true,
            financeiro: true,
            estoque: true,
            consultas: true,
            pacientes: true,
            avaliacoes: true,
            iaPainel: true,
            configuracoes: true
        }
    }),
    pro: buildDefaultPlanDefinition({
        id: 'pro',
        legacyName: 'Pro',
        name: 'Performance',
        price: 449,
        annualMonthly: 379,
        monthlyAttendances: 2200,
        monthlyAiConversations: 12000,
        estimatedInputTokensPerConversation: 5400,
        estimatedOutputTokensPerConversation: 1100,
        recommended: false,
        badge: 'Escala com controle',
        description: 'Destravado para operacao forte, automacoes, campanhas e analise de resultado.',
        summary: 'Para clinicas que ja dependem da agenda girando o dia inteiro.',
        targetProfile: 'Clinicas estabelecidas com varias cadeiras e foco em crescimento.',
        supportLevel: 'Prioridade alta',
        onboardingMode: 'Assistido com checklist',
        employeeLimits: { dentista: 8, secretaria: 10 },
        abacate: {
            monthlyProductId: String(process.env.ABACATEPAY_PLAN_PRO || '').startsWith('prod_') ? process.env.ABACATEPAY_PLAN_PRO : null
        },
        features: {
            iaWhatsapp: true,
            agendamento: true,
            livechat: true,
            odontograma: true,
            tratamentos: true,
            relatorioFinanceiro: true,
            exportacaoDados: true,
            campanhas: true,
            dashboardAvancado: true,
            multiUsuarios: true,
            financeiro: true,
            estoque: true,
            consultas: true,
            pacientes: true,
            avaliacoes: true,
            iaPainel: true,
            configuracoes: true
        }
    }),
    enterprise: buildDefaultPlanDefinition({
        id: 'enterprise',
        legacyName: 'Enterprise',
        name: 'Escala',
        price: 899,
        annualMonthly: 759,
        monthlyAttendances: 6000,
        monthlyAiConversations: 35000,
        estimatedInputTokensPerConversation: 5600,
        estimatedOutputTokensPerConversation: 1200,
        recommended: false,
        badge: 'Operacao premium',
        description: 'Para redes e clinicas grandes com necessidade de volume, governanca e folga operacional.',
        summary: 'Controle total da operacao com maior capacidade e atendimento prioritario.',
        targetProfile: 'Clinicas com alto volume, multiplos profissionais e metas de expansao.',
        supportLevel: 'Prioridade maxima',
        onboardingMode: 'Implantacao assistida',
        employeeLimits: { dentista: 20, secretaria: 30 },
        abacate: {
            monthlyProductId: String(process.env.ABACATEPAY_PLAN_ENTERPRISE || '').startsWith('prod_') ? process.env.ABACATEPAY_PLAN_ENTERPRISE : null
        },
        features: {
            iaWhatsapp: true,
            agendamento: true,
            livechat: true,
            odontograma: true,
            tratamentos: true,
            relatorioFinanceiro: true,
            exportacaoDados: true,
            campanhas: true,
            dashboardAvancado: true,
            multiUsuarios: true,
            financeiro: true,
            estoque: true,
            consultas: true,
            pacientes: true,
            avaliacoes: true,
            iaPainel: true,
            configuracoes: true
        }
    }),
    unlimited: buildDefaultPlanDefinition({
        id: 'unlimited',
        legacyName: 'Unlimited',
        name: 'Sob consulta',
        price: 1497,
        annualMonthly: 1297,
        monthlyAttendances: 99999,
        monthlyAiConversations: 99999,
        estimatedInputTokensPerConversation: 5600,
        estimatedOutputTokensPerConversation: 1200,
        recommended: false,
        badge: 'Customizado',
        description: 'Estrutura customizada para operacoes fora da curva e demandas especiais.',
        summary: 'Plano customizavel para casos que fogem do catalogo padrao.',
        targetProfile: 'Redes, franquias ou operacoes com integracoes especificas.',
        supportLevel: 'Dedicado',
        onboardingMode: 'Implantacao customizada',
        employeeLimits: { dentista: null, secretaria: null },
        features: {
            iaWhatsapp: true,
            agendamento: true,
            livechat: true,
            odontograma: true,
            tratamentos: true,
            relatorioFinanceiro: true,
            exportacaoDados: true,
            campanhas: true,
            dashboardAvancado: true,
            multiUsuarios: true,
            financeiro: true,
            estoque: true,
            consultas: true,
            pacientes: true,
            avaliacoes: true,
            iaPainel: true,
            configuracoes: true
        }
    })
};

const DEFAULT_ODONTOLOGY_PROCEDURES = [
    {
        id: 'proc-avaliacao',
        nome_procedimento: 'Avaliacao',
        duracao_padrao: 45,
        descricao: 'Consulta inicial para diagnostico odontologico e definicao de plano.',
        requer_retorno: false,
        dias_retorno_sugerido: 0,
        ativa_fluxo_pos_consulta: false
    },
    {
        id: 'proc-limpeza',
        nome_procedimento: 'Limpeza',
        duracao_padrao: 60,
        descricao: 'Profilaxia e remocao de placa/biofilme.',
        requer_retorno: false,
        dias_retorno_sugerido: 0,
        ativa_fluxo_pos_consulta: false
    },
    {
        id: 'proc-restauracao',
        nome_procedimento: 'Restauracao',
        duracao_padrao: 75,
        descricao: 'Reconstrucao de estrutura dental com resina.',
        requer_retorno: true,
        dias_retorno_sugerido: 15,
        ativa_fluxo_pos_consulta: true
    },
    {
        id: 'proc-canal',
        nome_procedimento: 'Canal',
        duracao_padrao: 90,
        descricao: 'Tratamento endodontico para remocao de infeccao pulpar.',
        requer_retorno: true,
        dias_retorno_sugerido: 7,
        ativa_fluxo_pos_consulta: true
    },
    {
        id: 'proc-extracao',
        nome_procedimento: 'Extracao',
        duracao_padrao: 60,
        descricao: 'Remocao cirurgica de dente comprometido.',
        requer_retorno: true,
        dias_retorno_sugerido: 7,
        ativa_fluxo_pos_consulta: true
    },
    {
        id: 'proc-implante',
        nome_procedimento: 'Implante',
        duracao_padrao: 120,
        descricao: 'Instalacao de implante osseointegrado.',
        requer_retorno: true,
        dias_retorno_sugerido: 7,
        ativa_fluxo_pos_consulta: true
    },
    {
        id: 'proc-ortodontia',
        nome_procedimento: 'Ortodontia',
        duracao_padrao: 50,
        descricao: 'Consulta de instalacao, ajuste ou acompanhamento ortodontico.',
        requer_retorno: true,
        dias_retorno_sugerido: 30,
        ativa_fluxo_pos_consulta: false
    },
    {
        id: 'proc-clareamento',
        nome_procedimento: 'Clareamento',
        duracao_padrao: 60,
        descricao: 'Sessao de clareamento dental supervisionado.',
        requer_retorno: true,
        dias_retorno_sugerido: 14,
        ativa_fluxo_pos_consulta: true
    },
    {
        id: 'proc-manutencao',
        nome_procedimento: 'Manutencao',
        duracao_padrao: 45,
        descricao: 'Revisao preventiva e ajustes de tratamento.',
        requer_retorno: true,
        dias_retorno_sugerido: 180,
        ativa_fluxo_pos_consulta: false
    }
];

const TREATMENT_STATUSES = new Set([
    'avaliacao',
    'em_tratamento',
    'pausado',
    'finalizado',
    'pendente',
    'em_andamento',
    'concluido',
    'cancelado'
]);
const DENTAL_TOOTH_NUMBERS = [
    18, 17, 16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26, 27, 28,
    48, 47, 46, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35, 36, 37, 38
];
const ROLE_SUPER_ADMIN = 'super_admin';
const ROLE_CHEFE = 'chefe';
const ROLE_DENTISTA = 'dentista';
const ROLE_SECRETARIA = 'secretaria';
const EMPLOYEE_ALLOWED_ROLES = new Set([ROLE_DENTISTA, ROLE_SECRETARIA]);
const ACTOR_PERMISSION_KEYS = Object.freeze([
    'canManageUsers', 'canManageSettings', 'canManageAI', 'canManageWhatsApp',
    'canExport', 'canViewStrategicMetrics', 'canAccessLiveChat', 'canEditClinical',
    'canSchedule', 'canManagePatients', 'canManageStock', 'canViewAudit'
]);

function buildDefaultServicesFromProcedures() {
    return DEFAULT_ODONTOLOGY_PROCEDURES.map((proc) => ({
        id: `svc-${String(proc.nome_procedimento || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()}`,
        name: proc.nome_procedimento,
        durationMin: Math.max(15, Number(proc.duracao_padrao) || 60),
        active: true
    }));
}

function buildDefaultProcedureDurations() {
    const map = {};
    DEFAULT_ODONTOLOGY_PROCEDURES.forEach((proc) => {
        const key = String(proc.nome_procedimento || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .trim();
        if (!key) return;
        map[key] = Math.max(15, Number(proc.duracao_padrao) || 60);
    });
    map.consulta = map.avaliacao || 45;
    map.retorno = map.manutencao || 45;
    return map;
}

function buildDefaultHomeQuickProfiles() {
    return {
        chefe: {
            widgets: ['operacao-hoje', 'financeiro-periodo', 'pacientes-oportunidade', 'configuracao-clinica'],
            actions: ['appointments', 'patients', 'finance', 'settings']
        },
        dentista: {
            widgets: ['agenda-clinica', 'tratamentos-ativos', 'retornos-clinicos', 'permissoes-operacionais'],
            actions: ['appointments', 'patients', 'treatments']
        },
        secretaria: {
            widgets: ['agenda-secretaria', 'confirmacoes-pendentes', 'pacientes-sem-retorno', 'permissoes-operacionais'],
            actions: ['appointments', 'patients', 'livechat', 'reviews']
        }
    };
}

const DEFAULT_CONFIG = {
    appointmentInterval: 60,
    maxAppointmentsPerDay: 20,
    minAppointmentNotice: 30,
    autoConfirmAppointments: true,
    sendReminders: true,
    reminderTime: 24,
    blockHolidays: true,
    services: buildDefaultServicesFromProcedures(),
    procedureDurations: buildDefaultProcedureDurations(),
    homeQuickAccess: {
        profiles: buildDefaultHomeQuickProfiles()
    }
};

function buildDefaultAiConfig() {
    return {
        tone: 'friendly',
        detail: 'medium',
        useEmojis: true,
        confirmBeforeSchedule: true,
        assistantName: 'Clara',
        primaryGoal: 'schedule',
        collectPatientNameFirst: true,
        offerHumanHandoff: true,
        mentionPriceWhenAsked: true,
        closeWithSignature: true,
        afterHoursMode: 'assist',
        maxSuggestions: 3
    };
}

function normalizeAiTone(value) {
    const raw = String(value || '').trim().toLowerCase();
    if (raw === 'professional' || raw === 'formal') return 'professional';
    if (raw === 'direct') return 'direct';
    if (raw === 'calm') return 'calm';
    return 'friendly';
}

function normalizeAiDetail(value) {
    const raw = String(value || '').trim().toLowerCase();
    if (raw === 'low' || raw === 'brief') return 'low';
    if (raw === 'high' || raw === 'detailed') return 'high';
    return 'medium';
}

function normalizeAiGoal(value) {
    const raw = String(value || '').trim().toLowerCase();
    if (raw === 'support' || raw === 'relationship') return 'support';
    if (raw === 'conversion' || raw === 'sales') return 'conversion';
    return 'schedule';
}

function normalizeAiConfig(input) {
    const base = buildDefaultAiConfig();
    const source = input && typeof input === 'object' ? input : {};
    return {
        ...base,
        ...source,
        tone: normalizeAiTone(source.tone ?? base.tone),
        detail: normalizeAiDetail(source.detail ?? base.detail),
        useEmojis: source.useEmojis !== false,
        confirmBeforeSchedule: source.confirmBeforeSchedule !== false,
        assistantName: String(source.assistantName || base.assistantName).trim().slice(0, 40) || base.assistantName,
        primaryGoal: normalizeAiGoal(source.primaryGoal ?? base.primaryGoal),
        collectPatientNameFirst: source.collectPatientNameFirst !== false,
        offerHumanHandoff: source.offerHumanHandoff !== false,
        mentionPriceWhenAsked: source.mentionPriceWhenAsked !== false,
        closeWithSignature: source.closeWithSignature !== false,
        afterHoursMode: String(source.afterHoursMode || base.afterHoursMode).trim().toLowerCase() === 'handoff_only' ? 'handoff_only' : 'assist',
        maxSuggestions: Math.max(1, Math.min(5, Number(source.maxSuggestions) || base.maxSuggestions))
    };
}

let multiTenantDB = {
    tenants: {},
    users: {},
    clinicas: {},
    whatsappSessions: {},
    exportLogs: [],
    pendingSignups: {},
    frozenTenants: {},
    deletionLog: [],
    plans: {},
    metadata: {
        version: '3.2.0',
        lastUpdate: new Date().toISOString(),
        totalTenants: 0,
        universalPrompt: ''
    }
};

function getPlans() { return Object.keys(multiTenantDB.plans||{}).length ? multiTenantDB.plans : DEFAULT_PLANS; }
let PLANS = DEFAULT_PLANS;

function mergePlanWithDefaults(currentPlan, basePlan) {
    const existing = currentPlan && typeof currentPlan === 'object' ? currentPlan : {};
    const merged = clonePlain(basePlan) || {};
    merged.id = String(existing.id || basePlan.id || '').trim().toLowerCase() || basePlan.id;
    merged.name = String(existing.name || basePlan.name || '').trim() || basePlan.name;
    merged.legacyName = String(existing.legacyName || basePlan.legacyName || merged.name).trim() || merged.name;
    merged.price = Number.isFinite(Number(existing.price)) ? Number(existing.price) : Number(basePlan.price || 0);
    merged.annualMonthly = Number.isFinite(Number(existing.annualMonthly)) ? Number(existing.annualMonthly) : Number(basePlan.annualMonthly || merged.price);
    merged.annualPrice = Number.isFinite(Number(existing.annualPrice))
        ? Number(existing.annualPrice)
        : Number((merged.annualMonthly * 12).toFixed(2));
    merged.annualDiscountPercent = Number.isFinite(Number(existing.annualDiscountPercent))
        ? Number(existing.annualDiscountPercent)
        : Number(basePlan.annualDiscountPercent || 0);
    merged.monthlyAttendances = Number.isFinite(Number(existing.monthlyAttendances))
        ? Number(existing.monthlyAttendances)
        : Number(basePlan.monthlyAttendances || 0);
    merged.monthlyAiConversations = Number.isFinite(Number(existing.monthlyAiConversations))
        ? Number(existing.monthlyAiConversations)
        : Number(basePlan.monthlyAiConversations || 0);
    merged.estimatedInputTokensPerConversation = Number.isFinite(Number(existing.estimatedInputTokensPerConversation))
        ? Number(existing.estimatedInputTokensPerConversation)
        : Number(basePlan.estimatedInputTokensPerConversation || 0);
    merged.estimatedOutputTokensPerConversation = Number.isFinite(Number(existing.estimatedOutputTokensPerConversation))
        ? Number(existing.estimatedOutputTokensPerConversation)
        : Number(basePlan.estimatedOutputTokensPerConversation || 0);
    merged.estimatedAiCostBrl = Number.isFinite(Number(existing.estimatedAiCostBrl))
        ? Number(existing.estimatedAiCostBrl)
        : Number(basePlan.estimatedAiCostBrl || 0);
    merged.grossMarginEstimatePercent = Number.isFinite(Number(existing.grossMarginEstimatePercent))
        ? Number(existing.grossMarginEstimatePercent)
        : Number(basePlan.grossMarginEstimatePercent || 0);
    merged.active = existing.active !== false;
    merged.recommended = existing.recommended === true || basePlan.recommended === true;
    merged.badge = String(existing.badge || basePlan.badge || '').trim();
    merged.description = String(existing.description || basePlan.description || '').trim();
    merged.summary = String(existing.summary || basePlan.summary || '').trim();
    merged.targetProfile = String(existing.targetProfile || basePlan.targetProfile || '').trim();
    merged.supportLevel = String(existing.supportLevel || basePlan.supportLevel || 'Padrao').trim();
    merged.onboardingMode = String(existing.onboardingMode || basePlan.onboardingMode || 'Guiado').trim();
    merged.graceDays = Math.max(1, Number(existing.graceDays || basePlan.graceDays || DEFAULT_PLAN_GRACE_DAYS));
    merged.archiveDays = Math.max(30, Number(existing.archiveDays || basePlan.archiveDays || DEFAULT_PLAN_ARCHIVE_DAYS));
    merged.trialDays = Math.max(1, Number(existing.trialDays || basePlan.trialDays || DEFAULT_PLAN_TRIAL_DAYS));
    merged.checkoutMethods = Array.isArray(existing.checkoutMethods) && existing.checkoutMethods.length
        ? existing.checkoutMethods.map((method) => String(method).toUpperCase())
        : clonePlain(basePlan.checkoutMethods || ['PIX', 'CARD']);
    merged.features = { ...(clonePlain(basePlan.features || {})), ...(existing.features || {}) };
    merged.employeeLimits = {
        dentista: normalizeEmployeeRoleLimit(existing.employeeLimits?.dentista ?? basePlan.employeeLimits?.dentista ?? null),
        secretaria: normalizeEmployeeRoleLimit(existing.employeeLimits?.secretaria ?? basePlan.employeeLimits?.secretaria ?? null)
    };
    merged.abacate = {
        ...(clonePlain(basePlan.abacate || {})),
        ...(existing.abacate || {})
    };
    return merged;
}

function syncPlansWithDefaults() {
    if (!multiTenantDB.plans || typeof multiTenantDB.plans !== 'object' || Array.isArray(multiTenantDB.plans)) {
        multiTenantDB.plans = {};
    }
    let updated = false;
    ['starter','basic','pro','enterprise','unlimited'].forEach((key) => {
        const base = DEFAULT_PLANS[key];
        if (!base) return;
        if (!multiTenantDB.plans[key]) {
            multiTenantDB.plans[key] = clonePlain(base);
            updated = true;
            return;
        }
        const mergedPlan = mergePlanWithDefaults(multiTenantDB.plans[key], base);
        if (JSON.stringify(multiTenantDB.plans[key]) !== JSON.stringify(mergedPlan)) {
            multiTenantDB.plans[key] = mergedPlan;
            updated = true;
        }
    });
    if (updated) {
        PLANS = getPlans();
        saveDB();
    }
}

// Carregar banco de dados
async function loadDB() {
    try {
        if (fs.existsSync(DB_FILE)) {
            const data = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
            multiTenantDB = data;
            PLANS = getPlans();
            syncPlansWithDefaults();
            ensureSaaSCollections();
            repairTenantClinicRegistry();
            console.log(`DB carregado: ${Object.keys(multiTenantDB.tenants).length} tenants`);
        } else {
            console.log('DB novo criado');
            saveDB();
        }
    } catch(e) {
        console.error('Erro ao carregar DB:', e.message);
    }
    await initMongo();
    if (String(process.env.MONGO_ONLY || '').toLowerCase() === 'true' && typeof db.loadSnapshot === 'function') {
        try {
            const snapshot = await db.loadSnapshot();
            if (snapshot && typeof snapshot === 'object') {
                multiTenantDB = snapshot;
                PLANS = getPlans();
                syncPlansWithDefaults();
                ensureSaaSCollections();
                repairTenantClinicRegistry();
                logInfo('[MongoDB] Snapshot carregado como fonte principal');
            } else {
                logWarn('[MongoDB] Snapshot nao encontrado — mantendo JSON');
            }
        } catch (e) {
            logWarn('[MongoDB] Falha ao carregar snapshot — mantendo JSON', { error: e.message });
        }
    }
}

function refreshDBFromDisk() {
    try {
        if (!fs.existsSync(DB_FILE)) return false;
        const data = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
        if (!data || typeof data !== 'object') return false;
        multiTenantDB = data;
        PLANS = getPlans();
        syncPlansWithDefaults();
        return true;
    } catch (e) {
        console.error('Erro ao recarregar DB:', e.message);
        return false;
    }
}

function saveDB() {
    try {
        multiTenantDB.metadata.lastUpdate = new Date().toISOString();
        fs.writeFileSync(DB_FILE, JSON.stringify(multiTenantDB, null, 2));
    } catch(e) {
        console.error('Erro ao salvar DB:', e.message);
    }
    if (typeof db.writeSnapshot === 'function') {
        db.writeSnapshot(multiTenantDB).catch(() => {});
    }
    if (cache && cache.cacheDelPattern) {
        setImmediate(() => {
            cache.cacheDelPattern('tenant:*:dashboard:*').catch(() => {});
        });
    }
}


// Criar dados padrão do tenant
function createDefaultTenantData(tenantId, clinicName) {
    return {
        tenantId,
        clinicId: null,
        ownerUserId: null,
        clinicName,
        subscription: {
            status: 'active',
            plan: null,
            trialUsed: false,
            trialEndsAt: null,
            trialFingerprint: null,
            trialEmail: null,
            abacateCustomerId: null,
            abacateSubscriptionId: null,
            currentPeriodStart: null,
            currentPeriodEnd: null,
            gracePeriodUntil: null,
            frozenAt: null,
            cancelledAt: null,
            cancelAtPeriodEnd: false,
            lastWebhookEvent: null,
            lastWebhookAt: null
        },
        systemPrompt: `Voce e o assistente virtual da ${clinicName}, uma clinica odontologica. Use sempre linguagem odontologica, auxilie no agendamento de procedimentos dentarios e nunca responda como clinica generica.`,
        botActive: true,
        botMode: 'hours', // 'always' | 'hours' | 'off'
        waAutoConnect: false, // reconectar automaticamente no startup
        whatsappConfigured: false, // evita auto-reconnect quando clinic ainda nao configurou WA
        darkMode: false,
        modules: { conversao: false, crescimento: false, inteligencia: false },
        handoffs: {},
        reminderContexts: {},
        rebookingContexts: {},
        scheduleContexts: {},
        securityLogs: [],
        waActivationDate: null,
        activityLogs: [],
        clinicInfo: { name: clinicName, address: '', phone: '', email: '' },
        hours: {
            seg: { active: true, start: '08:00', end: '18:00' },
            ter: { active: true, start: '08:00', end: '18:00' },
            qua: { active: true, start: '08:00', end: '18:00' },
            qui: { active: true, start: '08:00', end: '18:00' },
            sex: { active: true, start: '08:00', end: '17:00' },
            sab: { active: true, start: '09:00', end: '13:00' },
            dom: { active: false, start: '00:00', end: '00:00' }
        },
        config: JSON.parse(JSON.stringify(DEFAULT_CONFIG)),
        aiConfig: buildDefaultAiConfig(),
        funnelSettings: {
            allowAiFileRead: false,
            allowEmojis: true,
            resumeHours: Number(process.env.FUNNEL_RESUME_HOURS || 24),
            maxResumeAttempts: Number(process.env.FUNNEL_MAX_RESUME_ATTEMPTS || 3),
            dedupeHours: 24
        },
        funnelPrompt: { clinicPrompt: '', useUniversal: true },
        funnelTemplates: [],
        funnelScheduledSends: [],
        funnelConversations: [],
        funnelFileConsents: [],
        defaultActorRole: 'chefe',
        odontologyContextTerms: [
            'canal',
            'restauracao',
            'raio-x panoramico',
            'aparelho',
            'placa',
            'clareamento',
            'implante'
        ],
        procedimentosOdontologicos: JSON.parse(JSON.stringify(DEFAULT_ODONTOLOGY_PROCEDURES)),
        tratamentos: [],
        odontograma: [],
        postConsultationContexts: {},
        postConsultationLogs: [],
        employees: [],
        appointments: [],
        patients: [],
        fileDocuments: [],
        fileAccessLogs: [],
        fileEmbeddings: [],
        fileDocumentIndexes: { byPatient: {}, byCategory: {}, byDate: [] },
        chatMessages: [],
        chatConfig: { retentionHours: 48 },
        holidays: [],
        aiFeedback: [],
        monthlyUsed: 0,
        exportLogs: [],
        notifications: [],
        notificationCursor: {},
        lastActivity: new Date().toISOString(),
        createdAt: new Date().toISOString()
    };
}

function ensureSaaSCollections() {
    if (!multiTenantDB.users || typeof multiTenantDB.users !== 'object' || Array.isArray(multiTenantDB.users)) {
        multiTenantDB.users = {};
    }
    if (!multiTenantDB.clinicas || typeof multiTenantDB.clinicas !== 'object' || Array.isArray(multiTenantDB.clinicas)) {
        multiTenantDB.clinicas = {};
    }
    if (!multiTenantDB.whatsappSessions || typeof multiTenantDB.whatsappSessions !== 'object' || Array.isArray(multiTenantDB.whatsappSessions)) {
        multiTenantDB.whatsappSessions = {};
    }
    if (!Array.isArray(multiTenantDB.exportLogs)) multiTenantDB.exportLogs = [];
    if (!Array.isArray(multiTenantDB.notifications)) multiTenantDB.notifications = [];
}

function ensureTenantExportData(tenantData) {
    if (!Array.isArray(tenantData.exportLogs)) tenantData.exportLogs = [];
}

function ensureTenantNotificationData(tenantData) {
    if (!Array.isArray(tenantData.notifications)) tenantData.notifications = [];
    if (!tenantData.notificationCursor || typeof tenantData.notificationCursor !== 'object') {
        tenantData.notificationCursor = {};
    }
}

function ensureClinicRegistryForTenant(tenantId, tenantData) {
    ensureSaaSCollections();
    if (!tenantData.clinicId) tenantData.clinicId = `clinica-${tenantId}`;
    const clinicId = tenantData.clinicId;
    const existing = multiTenantDB.clinicas[clinicId] || {};
    multiTenantDB.clinicas[clinicId] = {
        id: clinicId,
        nome: tenantData.clinicName || tenantData.clinicInfo?.name || existing.nome || 'Clinica',
        tenantId,
        created_by: existing.created_by || 'super_admin',
        active: tenantData.active !== false,
        created_at: existing.created_at || tenantData.createdAt || new Date().toISOString(),
        updated_at: new Date().toISOString()
    };
    return clinicId;
}

function repairTenantClinicRegistry() {
    const tenants = multiTenantDB.tenants || {};
    let repaired = 0;
    Object.keys(tenants).forEach((tenantId) => {
        const td = tenants[tenantId];
        if (!td) return;
        const hadClinicId = !!td.clinicId;
        const clinicId = ensureClinicRegistryForTenant(tenantId, td);
        const owner = ensureChiefUserForTenant(tenantId, td);
        if (!hadClinicId || (owner && !owner.clinica_id)) {
            repaired += 1;
            if (owner && !owner.clinica_id) owner.clinica_id = clinicId;
        }
    });
    if (repaired > 0) {
        console.log(`[STARTUP] repairTenantClinicRegistry: ${repaired} tenant(s) ajustado(s).`);
        saveDB();
    }
}

function upsertTenantUserRecord(rawUser) {
    ensureSaaSCollections();
    const userId = rawUser.id || uuidv4();
    const existing = multiTenantDB.users[userId] && typeof multiTenantDB.users[userId] === 'object'
        ? multiTenantDB.users[userId]
        : {};
    const role = normalizeActorRole(rawUser.role || ROLE_DENTISTA);
    const normalized = {
        ...existing,
        id: userId,
        nome: String(rawUser.nome || '').trim() || 'Usuario',
        email: String(rawUser.email || '').trim().toLowerCase(),
        username: String(rawUser.username || '').trim().toLowerCase(),
        passwordHash: normalizeStoredPasswordHash(rawUser.passwordHash || rawUser.senha_hash || rawUser.loginPasswordHash || ''),
        role: role || ROLE_DENTISTA,
        clinica_id: rawUser.clinica_id || null,
        tenantId: rawUser.tenantId || null,
        dentista_id: rawUser.dentista_id || null,
        active: rawUser.active !== false,
        status: normalizeEmployeeStatus(rawUser.status, rawUser.active !== false),
        owner: rawUser.owner === true,
        created_at: rawUser.created_at || existing.created_at || new Date().toISOString(),
        updated_at: new Date().toISOString(),
        permissions: normalizeActorPermissionOverrides(rawUser.permissions !== undefined ? rawUser.permissions : existing.permissions),
        security: existing.security && typeof existing.security === 'object' ? existing.security : undefined
    };
    if (!normalized.username) {
        const emailLocal = normalized.email.includes('@') ? normalized.email.split('@')[0] : '';
        const fromName = normalizeProcedureName(normalized.nome).replace(/\s+/g, '.');
        normalized.username = normalizeCredentialValue(emailLocal || fromName || `user_${String(Date.now()).slice(-6)}`);
    }
    if (!normalized.email) {
        normalized.email = `${normalized.username || userId}@local.zendoc`;
    }
    if (!normalized.passwordHash && rawUser.password) {
        normalized.passwordHash = hashPasswordForStorageSync(rawUser.password);
    }
    multiTenantDB.users[userId] = normalized;
    return normalized;
}

function ensureChiefUserForTenant(tenantId, tenantData) {
    const clinicId = ensureClinicRegistryForTenant(tenantId, tenantData);
    const existingOwner = Object.values(multiTenantDB.users || {}).find((u) =>
        String(u?.tenantId || '') === String(tenantId) &&
        normalizeActorRole(u.role) === ROLE_CHEFE &&
        u.owner === true
    );

    if (existingOwner) {
        tenantData.ownerUserId = existingOwner.id;
        if (!existingOwner.clinica_id) existingOwner.clinica_id = clinicId;
        if (!existingOwner.tenantId) existingOwner.tenantId = tenantId;
        if (!existingOwner.passwordHash && tenantData.loginPasswordHash) existingOwner.passwordHash = tenantData.loginPasswordHash;
        existingOwner.status = normalizeEmployeeStatus(existingOwner.status, tenantData.active !== false);
        existingOwner.active = tenantData.active !== false;
        existingOwner.updated_at = new Date().toISOString();
        return existingOwner;
    }

    const chiefUser = upsertTenantUserRecord({
        id: tenantData.ownerUserId || uuidv4(),
        nome: tenantData.ownerName || tenantData.loginUser || tenantData.clinicInfo?.name || tenantData.clinicName || 'Chefe',
        email: tenantData.loginEmail || '',
        username: tenantData.loginUser || '',
        passwordHash: tenantData.loginPasswordHash || (tenantData.loginPassword ? hashPasswordForStorageSync(tenantData.loginPassword) : ''),
        role: ROLE_CHEFE,
        clinica_id: clinicId,
        tenantId,
        status: tenantData.active === false ? 'inativo' : 'ativo',
        active: tenantData.active !== false,
        owner: true,
        created_at: tenantData.createdAt || new Date().toISOString()
    });

    tenantData.ownerUserId = chiefUser.id;
    return chiefUser;
}

function syncTenantEmployeeIdentities(tenantId, tenantData) {
    if (!Array.isArray(tenantData.employees)) tenantData.employees = [];
    tenantData.employees = tenantData.employees.map((employee) => {
        if (!employee || typeof employee !== 'object') return null;
        const active = employee.active !== false;
        const role = normalizeEmployeeRole(employee.role, employee.specialty);
        if (!employee.id) employee.id = uuidv4();
        employee.role = role;
        employee.active = active;
        employee.status = normalizeEmployeeStatus(employee.status, active);
        employee.permissions = normalizeActorPermissionOverrides(employee.permissions);
        employee.specialty = String(employee.specialty || '').trim() || (role === ROLE_DENTISTA ? 'Dentista Clinico Geral' : 'Secretaria');
        employee.email = String(employee.email || '').trim().toLowerCase();
        if (role === ROLE_DENTISTA) employee.dentista_id = employee.dentista_id || employee.id;
        if (role !== ROLE_DENTISTA) employee.dentista_id = null;
        if (employee.passwordHash && !normalizeStoredPasswordHash(employee.passwordHash)) {
            employee.passwordHash = '';
        }
        if (!employee.passwordHash && employee.password) {
            employee.passwordHash = hashPasswordForStorageSync(employee.password);
        }

        if (employee.userId || employee.email) {
            const existingById = employee.userId ? multiTenantDB.users?.[employee.userId] : null;
            const existingByEmail = !existingById
                ? Object.values(multiTenantDB.users || {}).find((u) =>
                    String(u?.tenantId || '') === String(tenantId) &&
                    normalizeCredentialValue(u?.email) === normalizeCredentialValue(employee.email)
                )
                : null;
            const identityUser = upsertTenantUserRecord({
                id: existingById?.id || existingByEmail?.id || employee.userId || uuidv4(),
                nome: employee.name || existingById?.nome || existingByEmail?.nome || '',
                email: employee.email || existingById?.email || existingByEmail?.email || '',
                username: existingById?.username || existingByEmail?.username || employee.email || employee.name || '',
                passwordHash: employee.passwordHash || existingById?.passwordHash || existingByEmail?.passwordHash || '',
                role,
                clinica_id: tenantData.clinicId || null,
                tenantId,
                dentista_id: role === ROLE_DENTISTA ? (employee.dentista_id || employee.id) : null,
                status: employee.status,
                active,
                permissions: employee.permissions,
                owner: false,
                created_at: existingById?.created_at || existingByEmail?.created_at || employee.createdAt || new Date().toISOString()
            });
            employee.userId = identityUser.id;
            if (!employee.email) employee.email = identityUser.email;
            if (!employee.passwordHash) employee.passwordHash = identityUser.passwordHash || '';
        }
        return employee;
    }).filter(Boolean);
}

function ensureWhatsAppSessionRegistry(tenantId, tenantData) {
    ensureSaaSCollections();
    const clinicId = tenantData.clinicId || `clinica-${tenantId}`;
    const state = getWAState(tenantId);
    const current = multiTenantDB.whatsappSessions[clinicId] || {};
    multiTenantDB.whatsappSessions[clinicId] = {
        id: current.id || `wa-${clinicId}`,
        clinica_id: clinicId,
        tenantId,
        status: state.status || current.status || 'disconnected',
        numero: state.phoneNumber || current.numero || null,
        ultima_conexao: state.status === 'ready' ? new Date().toISOString() : (current.ultima_conexao || null),
        created_at: current.created_at || tenantData.createdAt || new Date().toISOString(),
        updated_at: new Date().toISOString()
    };
}

function ensureWhatsAppConfigFlag(tenantId, tenantData) {
    if (!tenantData || typeof tenantData !== 'object') return;
    const clinicId = tenantData.clinicId || `clinica-${tenantId}`;
    const sessionEntry = multiTenantDB.whatsappSessions?.[clinicId] || null;
    const configured = isWhatsAppConfigured(tenantData, sessionEntry);
    if (tenantData.whatsappConfigured !== configured) {
        tenantData.whatsappConfigured = configured;
    }
}

function ensureAdminProfileStore() {
    if (!multiTenantDB.metadata || typeof multiTenantDB.metadata !== 'object') multiTenantDB.metadata = {};
    if (!multiTenantDB.metadata.adminProfile || typeof multiTenantDB.metadata.adminProfile !== 'object' || Array.isArray(multiTenantDB.metadata.adminProfile)) {
        multiTenantDB.metadata.adminProfile = {};
    }
    return multiTenantDB.metadata.adminProfile;
}

function getAdminAuthProfile() {
    const stored = multiTenantDB?.metadata?.adminProfile && typeof multiTenantDB.metadata.adminProfile === 'object'
        ? multiTenantDB.metadata.adminProfile
        : {};
    const email = normalizeCredentialValue(stored.email || ADMIN_EMAIL || 'admin@zendoc.com') || 'admin@zendoc.com';
    const passwordHash = normalizeStoredPasswordHash(stored.passwordHash || ADMIN_PASSWORD_HASH || '');
    const fallbackPlainPassword = String(process.env.ADMIN_PASSWORD || '').trim();
    return {
        email,
        passwordHash,
        fallbackPlainPassword,
        updatedAt: stored.updatedAt || null,
        usingCustomEmail: !!stored.email,
        usingCustomPassword: !!stored.passwordHash
    };
}

function issueAdminAccessToken(extra = {}) {
    const profile = getAdminAuthProfile();
    const payload = { role: ROLE_SUPER_ADMIN, email: profile.email, ...extra };
    if (securityModule?.service?.createJwt) return securityModule.service.createJwt(payload, 8 * 60 * 60, 'access');
    return jwtSign(payload, 8);
}

async function verifyAdminPasswordCandidate(params = {}) {
    const profile = getAdminAuthProfile();
    const rawPassword = String(params.password || '').trim();
    const providedHash = normalizeSha256Hash(params.passwordHash || '');
    const storedHash = normalizeStoredPasswordHash(profile.passwordHash || '');

    if (storedHash && (storedHash.startsWith('$2') || storedHash.startsWith('$argon2'))) {
        if (!rawPassword || !securityModule?.service?.verifyPassword) return false;
        try {
            const result = await securityModule.service.verifyPassword(rawPassword, storedHash);
            return result?.valid === true;
        } catch (_) {
            return false;
        }
    }

    if (storedHash) {
        const candidate = providedHash || normalizeStoredPasswordHash(rawPassword) || sha256(rawPassword);
        return !!candidate && candidate === storedHash;
    }

    if (rawPassword) {
        return rawPassword === profile.fallbackPlainPassword;
    }

    if (providedHash && profile.fallbackPlainPassword) {
        return providedHash === sha256(profile.fallbackPlainPassword);
    }

    return false;
}

async function buildStoredAdminPasswordHash(params = {}) {
    const explicitHash = normalizeStoredPasswordHash(params.passwordHash || '');
    if (explicitHash) return explicitHash;
    const plain = String(params.password || '').trim();
    if (!plain) return '';
    if (securityModule?.service?.hashPassword) {
        try {
            return await securityModule.service.hashPassword(plain);
        } catch (_) {}
    }
    return hashPasswordForStorageSync(plain);
}

function bootstrapSaaSIdentityData() {
    ensureSaaSCollections();
    Object.keys(multiTenantDB.tenants || {}).forEach((tenantId) => {
        const td = multiTenantDB.tenants[tenantId];
        if (!td || typeof td !== 'object') return;
        if (!td.tenantId) td.tenantId = tenantId;
        ensureTenantExportData(td);
        ensureClinicRegistryForTenant(tenantId, td);
        ensureChiefUserForTenant(tenantId, td);
        syncTenantEmployeeIdentities(tenantId, td);
        ensureWhatsAppSessionRegistry(tenantId, td);
        ensureWhatsAppConfigFlag(tenantId, td);
    });
}

function getTenantData(tenantId) {
    return multiTenantDB.tenants[tenantId];
}

const fileManagerStorage = new LocalEncryptedStorage(path.join(UPLOADS_DIR, 'file-manager'));
const fileAiQueue = createFileAiProcessingQueueService({
    getTenantData,
    storage: fileManagerStorage,
    saveDB
});

function ensureTenantChatData(tenantData) {
    if (!tenantData.chatMessages) tenantData.chatMessages = [];
    if (!tenantData.chatConfig) tenantData.chatConfig = { retentionHours: 48 };
    if (!tenantData.chatConfig.retentionHours || Number(tenantData.chatConfig.retentionHours) < 1) {
        tenantData.chatConfig.retentionHours = 48;
    }
}

function normalizeChatPhone(raw) {
    const s = String(raw || '').replace(/@c\.us$/, '').replace(/@.*$/, '');
    const digits = s.replace(/\D/g, '');
    return digits || s;
}

function appendChatMessage(tenantId, phoneRaw, text, role, timestamp, meta) {
    const td = getTenantData(tenantId);
    if (!td) return null;
    ensureTenantChatData(td);
    const metadata = meta && typeof meta === 'object' ? meta : {};
    const msg = {
        id: uuidv4(),
        phone: normalizeChatPhone(phoneRaw),
        text: String(text || ''),
        role: role || 'user',
        timestamp: timestamp || new Date().toISOString(),
        intencao_detectada: normalizeDetectedIntent(metadata.intencao_detectada || (role === 'user' ? detectBasicIntent(text) : 'duvida')),
        message_type: String(metadata.message_type || 'text').trim().toLowerCase() || 'text',
        media_url: String(metadata.media_url || '').trim(),
        mime_type: String(metadata.mime_type || '').trim(),
        file_name: String(metadata.file_name || '').trim()
    };
    td.chatMessages.push(msg);
    // Limite duro para evitar crescimento infinito entre podas
    if (td.chatMessages.length > 20000) td.chatMessages = td.chatMessages.slice(-20000);
    return msg;
}

function pruneTenantChatMessages(tenantId) {
    const td = getTenantData(tenantId);
    if (!td) return;
    ensureTenantChatData(td);
    const retention = Math.max(1, Number(td.chatConfig.retentionHours) || 48);
    const cutoff = Date.now() - retention * 60 * 60 * 1000;
    td.chatMessages = td.chatMessages.filter(m => new Date(m.timestamp || 0).getTime() >= cutoff);
}

function ensureTenantAutomationData(tenantData) {
    if (!tenantData.handoffs) tenantData.handoffs = {};
    if (!tenantData.reminderContexts) tenantData.reminderContexts = {};
    if (!tenantData.rebookingContexts) tenantData.rebookingContexts = {};
    if (!tenantData.scheduleContexts) tenantData.scheduleContexts = {};
    if (!tenantData.funnelFileRequestContexts) tenantData.funnelFileRequestContexts = {};
    if (!tenantData.returnAlertsSent || typeof tenantData.returnAlertsSent !== 'object') tenantData.returnAlertsSent = {};
}

function parseBRDate(dateStr) {
    const [dd, mm, yy] = String(dateStr || '').split('/').map(Number);
    if (!dd || !mm || !yy) return null;
    return new Date(yy, mm - 1, dd);
}

function parseBRDateTime(dateStr, timeStr) {
    const d = parseBRDate(dateStr);
    if (!d) return null;
    const [hh, mi] = String(timeStr || '').split(':').map(Number);
    if (Number.isNaN(hh) || Number.isNaN(mi)) return null;
    d.setHours(hh, mi, 0, 0);
    return d;
}

function formatBRDateTime(d) {
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const yy = d.getFullYear();
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return { date: `${dd}/${mm}/${yy}`, time: `${hh}:${mi}` };
}

const APPOINTMENT_NOTICE_TYPES = new Set(['reminder', 'tomorrow', 'late', 'custom']);

function normalizeAppointmentNoticeType(rawType) {
    const type = String(rawType || '').toLowerCase().trim();
    return APPOINTMENT_NOTICE_TYPES.has(type) ? type : 'reminder';
}

function getAppointmentNoticeTypeLabel(type) {
    if (type === 'tomorrow') return 'Consulta amanha';
    if (type === 'late') return 'Aviso de ausencia';
    if (type === 'custom') return 'Mensagem personalizada';
    return 'Lembrete curto';
}

function getAppointmentNoticeTriggerDate(apt, rawType) {
    const type = normalizeAppointmentNoticeType(rawType);
    const base = parseBRDateTime(apt?.date, apt?.time);
    if (!base) return null;
    const trigger = new Date(base.getTime());
    if (type === 'tomorrow') trigger.setHours(trigger.getHours() - 24);
    else if (type === 'late') trigger.setMinutes(trigger.getMinutes() + 30);
    else trigger.setHours(trigger.getHours() - 2);
    return trigger;
}

function getAppointmentNoticeFallback(tenantData, apt, rawType, rawInstructions) {
    const type = normalizeAppointmentNoticeType(rawType);
    const name = String(apt?.patientName || 'Paciente').trim() || 'Paciente';
    const date = String(apt?.date || '').trim();
    const time = String(apt?.time || '').trim();
    const clinic = String(tenantData?.clinicName || tenantData?.clinicInfo?.name || 'nossa clinica').trim() || 'nossa clinica';
    const instructions = String(rawInstructions || '').trim();

    if (type === 'late') {
        return `Ola, ${name}! Notamos que seu atendimento de ${date} as ${time} nao foi realizado. Se quiser, podemos ajudar com um novo horario aqui na ${clinic}.`;
    }
    if (type === 'tomorrow') {
        return `Ola, ${name}! Seu atendimento na ${clinic} esta marcado para amanha, ${date} as ${time}. Chegue com 10 minutos de antecedencia, por favor.`;
    }
    if (type === 'custom') {
        const extra = instructions ? `${instructions} ` : '';
        return `Ola, ${name}! ${extra}Seu atendimento segue marcado para ${date} as ${time}.`;
    }
    return `Ola, ${name}! Passando para lembrar que seu atendimento na ${clinic} esta marcado para ${date} as ${time}. Se precisar ajustar algo, nos avise por aqui.`;
}

function sanitizeAppointmentNoticeText(rawText, fallbackText) {
    let text = String(rawText || '')
        .replace(/\r/g, '')
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/^\s*(mensagem|texto)\s*:\s*/i, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    text = text.replace(/^["'`]+|["'`]+$/g, '').trim();
    if (!text) return fallbackText;
    if (text.length > 520) text = `${text.slice(0, 517).trimEnd()}...`;
    return text;
}

async function generateAppointmentNoticeText(tenantData, apt, rawType, rawInstructions) {
    const type = normalizeAppointmentNoticeType(rawType);
    const fallback = getAppointmentNoticeFallback(tenantData, apt, type, rawInstructions);
    if (!GEMINI_KEY) return { text: fallback, source: 'fallback' };

    const clinic = String(tenantData?.clinicName || tenantData?.clinicInfo?.name || 'Clinica').trim() || 'Clinica';
    const patientName = String(apt?.patientName || 'Paciente').trim() || 'Paciente';
    const dentistName = String(apt?.doctor || apt?.dentistName || 'equipe da clinica').trim() || 'equipe da clinica';
    const instructions = String(rawInstructions || '').trim();
    const objective = type === 'tomorrow' ?
        'Lembrar a consulta de amanha e pedir 10 minutos de antecedencia.'
        : type === 'late' ?
            'Avisar sobre a ausencia e abrir espaco para reagendamento com cuidado.'
            : type === 'custom' ?
                'Seguir as instrucoes extras do usuario e soar humano.'
                : 'Lembrar a consulta do mesmo dia e deixar o canal aberto para duvidas.';
    const emojiRule = tenantData?.aiConfig?.useEmojis === false
        ? 'Nao use emojis.'
        : 'Se achar natural, use no maximo 1 emoji.';

    const systemContext = [
        'Voce escreve mensagens curtas de WhatsApp para pacientes de clinicas odontologicas.',
        'Nunca diga que e IA, bot ou assistente virtual.',
        'Responda apenas com a mensagem final, sem markdown, sem aspas e sem assinatura tecnica.',
        'Use portugues do Brasil e no maximo 3 frases curtas.',
        emojiRule
    ].join(' ');

    const prompt = [
        `Tipo: ${getAppointmentNoticeTypeLabel(type)}`,
        `Clinica: ${clinic}`,
        `Paciente: ${patientName}`,
        `Data: ${apt?.date || '-'}`,
        `Hora: ${apt?.time || '-'}`,
        `Dentista: ${dentistName}`,
        `Objetivo: ${objective}`,
        `Tom configurado: ${tenantData?.aiConfig?.tone || 'friendly'}`,
        instructions ? `Instrucoes extras: ${instructions}` : ''
    ].filter(Boolean).join('\n');

    const aiText = await callGeminiAPI(systemContext, [{ role: 'user', content: prompt }], tenantData?.aiConfig || {});
    const finalText = sanitizeAppointmentNoticeText(aiText, fallback);
    return { text: finalText, source: aiText ? 'ai' : 'fallback' };
}

async function executeAppointmentAINotice(tenantId, tenantData, client, apt) {
    const cfg = apt?.aiNoticeAutomation;
    if (!cfg?.enabled || cfg?.sentAt) return false;

    const type = normalizeAppointmentNoticeType(cfg.type);
    if (type === 'custom') return false;

    const status = String(apt?.status || '').toLowerCase();
    if (!apt?.phone || ['cancelado', 'realizado', 'concluido'].includes(status)) return false;

    const triggerAt = getAppointmentNoticeTriggerDate(apt, type);
    if (!triggerAt || triggerAt.getTime() > Date.now()) return false;

    const to = normalizeChatPhone(apt.phone) + '@c.us';
    const generated = await generateAppointmentNoticeText(tenantData, apt, type, cfg.instructions || '');
    await enqueueWASend(tenantId, client, to, generated.text, { source: 'automation' });

    const sentAt = new Date().toISOString();
    apt.aiNoticeAutomation = {
        ...cfg,
        enabled: false,
        type,
        lastType: type,
        source: generated.source,
        lastMessage: generated.text,
        sentAt,
        updatedAt: sentAt
    };
    if (type === 'tomorrow') apt.reminder24hSentAt = sentAt;

    logActivity(tenantId, `ai_notice_sent:${type}:${apt.id}`, 'system');
    emitRoleScopedNotification(tenantId, {
        tenantId,
        type: 'ai_notice_sent',
        title: 'Aviso automatico enviado',
        body: `${apt.patientName || apt.phone} - ${getAppointmentNoticeTypeLabel(type)}`
    }, {
        includeAssignedDentist: true,
        appointment: apt
    });
    return true;
}

function normalizeProcedureName(name) {
    return String(name || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();
}

function normalizeActorRole(rawRole) {
    const role = String(rawRole || '').toLowerCase().trim();
    if (!role) return '';
    if (role === 'clinic') return ROLE_CHEFE;
    if (role === 'atendente') return ROLE_SECRETARIA;
    if (role === 'admin') return ROLE_SUPER_ADMIN;
    if (role === ROLE_SUPER_ADMIN || role === ROLE_CHEFE || role === ROLE_DENTISTA || role === ROLE_SECRETARIA || role === 'ia') return role;
    return '';
}

function isChiefRole(role) {
    return role === ROLE_CHEFE;
}

function isSuperAdminRole(role) {
    return role === ROLE_SUPER_ADMIN;
}

function normalizeEmployeeRole(rawRole, specialty) {
    const fromRole = normalizeActorRole(rawRole);
    if (fromRole === ROLE_CHEFE || fromRole === ROLE_DENTISTA || fromRole === ROLE_SECRETARIA) return fromRole;
    const specialtyNorm = normalizeProcedureName(specialty || '');
    if (!specialtyNorm) return ROLE_DENTISTA;
    if (specialtyNorm.includes('secret') || specialtyNorm.includes('recepc') || specialtyNorm.includes('atend')) return ROLE_SECRETARIA;
    return ROLE_DENTISTA;
}

function normalizeEmployeeStatus(rawStatus, fallbackActive) {
    const statusNorm = String(rawStatus || '').toLowerCase().trim();
    if (statusNorm === 'ativo' || statusNorm === 'active') return 'ativo';
    if (statusNorm === 'inativo' || statusNorm === 'inactive') return 'inativo';
    return fallbackActive === false ? 'inativo' : 'ativo';
}

function normalizeUserLoginIdentifier(user) {
    const candidates = [
        user?.email,
        user?.username,
        user?.loginUser,
        user?.nome
    ].map(normalizeCredentialValue).filter(Boolean);
    return candidates;
}

function getTenantIdByClinicId(clinicId) {
    if (!clinicId) return null;
    const match = Object.keys(multiTenantDB.tenants || {}).find((tenantId) => {
        const td = multiTenantDB.tenants[tenantId];
        return String(td?.clinicId || '') === String(clinicId);
    });
    return match || null;
}

function findTenantUserByLoginIdentifier(loginIdentifier) {
    const users = Object.values(multiTenantDB.users || {});
    return users.find((user) => {
        if (!user || user.active === false) return false;
        const statusNorm = normalizeEmployeeStatus(user.status, user.active !== false);
        if (statusNorm !== 'ativo') return false;
        if (normalizeActorRole(user.role) === ROLE_SUPER_ADMIN) return false;
        return normalizeUserLoginIdentifier(user).includes(loginIdentifier);
    }) || null;
}

function findEmployeeByTenantAndDentist(tenantData, dentistId, dentistName) {
    const employees = Array.isArray(tenantData?.employees) ? tenantData.employees : [];
    if (dentistId) {
        const byId = employees.find((e) => String(e.id) === String(dentistId));
        if (byId) return byId;
    }
    if (dentistName) {
        const byName = employees.find((e) => normalizeProcedureName(e.name) === normalizeProcedureName(dentistName));
        if (byName) return byName;
    }
    return null;
}

function normalizeActorPermissionOverrides(value) {
    const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    return ACTOR_PERMISSION_KEYS.reduce((result, key) => {
        if (typeof source[key] === 'boolean') result[key] = source[key];
        return result;
    }, {});
}

function buildActorPermissions(role, overrides) {
    const normalizedRole = normalizeActorRole(role);
    const isChief = normalizedRole === ROLE_CHEFE;
    const isDentist = normalizedRole === ROLE_DENTISTA;
    const isSecretary = normalizedRole === ROLE_SECRETARIA;
    const defaults = {
        canManageUsers: isChief,
        canManageSettings: isChief,
        canManageAI: isChief,
        canManageWhatsApp: isChief,
        canExport: isChief,
        canViewStrategicMetrics: isChief,
        canAccessLiveChat: isChief || isSecretary,
        canEditClinical: isChief || isDentist,
        canSchedule: isChief || isDentist || isSecretary,
        canManagePatients: isChief || isDentist || isSecretary,
        canManageStock: isChief,
        canViewAudit: isChief
    };
    // O chefe conserva as permissoes essenciais; overrides individuais valem para funcionarios.
    return isChief ? defaults : { ...defaults, ...normalizeActorPermissionOverrides(overrides) };
}

function resolveActorContext(req, tenantData) {
    const payload = req.authPayload || req.user || {};
    const payloadRole = normalizeActorRole(payload?.role);
    let role = payloadRole || '';
    const headerRole = normalizeActorRole(req.headers['x-user-role'] || req.headers['x-role'] || '');

    const usersStore = multiTenantDB.users || {};
    let user = null;
    if (payload?.userId && usersStore[payload.userId]) {
        user = usersStore[payload.userId];
    } else if (payload?.loginUser) {
        const loginNorm = normalizeCredentialValue(payload.loginUser);
        user = Object.values(usersStore).find((u) =>
            String(u?.tenantId || '') === String(req.tenantId || tenantData?.tenantId || '') &&
            normalizeUserLoginIdentifier(u).includes(loginNorm)
        ) || null;
    }

    const dentistIdHeader = String(req.headers['x-actor-employee-id'] || req.headers['x-dentist-id'] || '').trim();
    const dentistNameHeader = String(req.headers['x-actor-employee-name'] || req.headers['x-dentist-name'] || '').trim();
    let dentistId = String(payload?.dentistId || user?.dentista_id || dentistIdHeader || '').trim();
    let dentistName = String(payload?.dentistName || dentistNameHeader || '').trim();

    const employees = Array.isArray(tenantData?.employees) ? tenantData.employees : [];
    const employee = employees.find((item) =>
        (user?.id && String(item?.userId || '') === String(user.id)) ||
        (user?.email && normalizeCredentialValue(item?.email) === normalizeCredentialValue(user.email))
    ) || findEmployeeByTenantAndDentist(tenantData, dentistId, dentistName);
    if (employee) {
        if (!dentistId) dentistId = employee.id;
        if (!dentistName) dentistName = employee.name || '';
    }
    if (!dentistName && dentistId) {
        const byId = findEmployeeByTenantAndDentist(tenantData, dentistId, '');
        if (byId) dentistName = byId.name || '';
    }

    if (!role) role = normalizeActorRole(user?.role) || '';
    if (!role && headerRole) role = headerRole;
    let userName = String(payload?.userName || user?.nome || '').trim();
    if (!userName) {
        if (role === ROLE_CHEFE) userName = String(tenantData?.ownerName || tenantData?.loginUser || tenantData?.clinicName || 'Chefe');
        if (role === ROLE_DENTISTA) userName = dentistName || String(payload?.loginUser || 'Dentista');
        if (role === ROLE_SECRETARIA) userName = String(payload?.loginUser || 'Secretaria');
    }

    const clinicId = String(tenantData?.clinicId || user?.clinica_id || payload?.clinicId || '').trim() || null;
    return {
        role,
        tenantId: req.tenantId || tenantData?.tenantId || null,
        clinicId,
        userId: user?.id || payload?.userId || null,
        userName: userName || null,
        userEmail: String(user?.email || payload?.userEmail || '').trim() || null,
        dentistId: dentistId || null,
        dentistName: dentistName || null,
        dentistNameNorm: normalizeProcedureName(dentistName || ''),
        permissions: buildActorPermissions(role, employee?.permissions || user?.permissions)
    };
}

function isTreatmentStatusValid(status) {
    return TREATMENT_STATUSES.has(String(status || '').toLowerCase());
}

function normalizeProcedureDefinition(raw) {
    const name = String(raw?.nome_procedimento || raw?.name || '').trim();
    if (!name) return null;
    const duration = Math.max(15, Number(raw?.duracao_padrao || raw?.durationMin || 60) || 60);
    const normalizedName = normalizeProcedureName(name);
    return {
        id: raw?.id || `proc-${normalizedName.replace(/\s+/g, '-')}`,
        nome_procedimento: name,
        duracao_padrao: duration,
        descricao: String(raw?.descricao || '').trim(),
        requer_retorno: raw?.requer_retorno === true || String(raw?.requer_retorno || '').toLowerCase() === 'true',
        dias_retorno_sugerido: Math.max(0, Number(raw?.dias_retorno_sugerido) || 0),
        ativa_fluxo_pos_consulta: raw?.ativa_fluxo_pos_consulta === true || String(raw?.ativa_fluxo_pos_consulta || '').toLowerCase() === 'true'
    };
}

function normalizeProcedureCatalog(rawList) {
    const list = Array.isArray(rawList) ? rawList : [];
    const out = [];
    const seen = new Set();
    list.forEach((item) => {
        const normalized = normalizeProcedureDefinition(item);
        if (!normalized) return;
        const key = normalizeProcedureName(normalized.nome_procedimento);
        if (!key || seen.has(key)) return;
        seen.add(key);
        out.push(normalized);
    });
    if (!out.length) {
        return DEFAULT_ODONTOLOGY_PROCEDURES.map((item) => ({ ...item }));
    }
    return out;
}

function syncConfigFromOdontologyProcedures(tenantData) {
    tenantData.config = { ...DEFAULT_CONFIG, ...(tenantData.config || {}) };
    const procedures = normalizeProcedureCatalog(tenantData.procedimentosOdontologicos);
    tenantData.procedimentosOdontologicos = procedures;
    tenantData.config.services = procedures.map((proc) => ({
        id: `svc-${normalizeProcedureName(proc.nome_procedimento).replace(/\s+/g, '-')}`,
        name: proc.nome_procedimento,
        durationMin: Math.max(15, Number(proc.duracao_padrao) || 60),
        active: true
    }));
    const durations = {};
    procedures.forEach((proc) => {
        durations[normalizeProcedureName(proc.nome_procedimento)] = Math.max(15, Number(proc.duracao_padrao) || 60);
    });
    durations.consulta = durations.avaliacao || 45;
    durations.retorno = durations.manutencao || 45;
    tenantData.config.procedureDurations = durations;
}

function getProcedureDefinition(tenantData, procedureName) {
    const procedures = normalizeProcedureCatalog(tenantData?.procedimentosOdontologicos);
    const key = normalizeProcedureName(procedureName);
    return procedures.find((proc) => normalizeProcedureName(proc.nome_procedimento) === key) || null;
}

function appointmentMatchesDentist(apt, actor) {
    if (!apt || !actor) return false;
    if (isChiefRole(actor.role) || actor.role === 'secretaria') return true;
    if (actor.role !== 'dentista') return true;
    if (actor.dentistId && String(apt.dentista_id || '') === String(actor.dentistId)) return true;
    if (actor.dentistNameNorm && normalizeProcedureName(apt.doctor) === actor.dentistNameNorm) return true;
    return false;
}

function patientMatchesDentist(patient, appointments, actor) {
    if (!patient || !actor) return false;
    if (isChiefRole(actor.role) || actor.role === 'secretaria') return true;
    if (actor.role !== 'dentista') return true;
    if (actor.dentistId && String(patient.dentista_id || '') === String(actor.dentistId)) return true;
    if (!Array.isArray(appointments)) return false;
    return appointments.some((apt) => normalizeChatPhone(apt.phone) === normalizeChatPhone(patient.phone) && appointmentMatchesDentist(apt, actor));
}

function ensureTenantOdontologyData(tenantData) {
    if (!tenantData || typeof tenantData !== 'object') return;
    ensureTenantNotificationData(tenantData);
    if (!Array.isArray(tenantData.odontologyContextTerms) || !tenantData.odontologyContextTerms.length) {
        tenantData.odontologyContextTerms = ['canal', 'restauracao', 'raio-x panoramico', 'aparelho', 'placa', 'clareamento', 'implante'];
    }
    tenantData.procedimentosOdontologicos = normalizeProcedureCatalog(tenantData.procedimentosOdontologicos);
    syncConfigFromOdontologyProcedures(tenantData);
    if (!Array.isArray(tenantData.tratamentos)) tenantData.tratamentos = [];
    if (!Array.isArray(tenantData.odontograma)) tenantData.odontograma = [];
    if (!Array.isArray(tenantData.lancamentosFinanceiros)) tenantData.lancamentosFinanceiros = [];
    if (!tenantData.postConsultationContexts || typeof tenantData.postConsultationContexts !== 'object') {
        tenantData.postConsultationContexts = {};
    }
    if (!Array.isArray(tenantData.postConsultationLogs)) tenantData.postConsultationLogs = [];
    (tenantData.patients || []).forEach((patient) => {
        if (!patient || typeof patient !== 'object') return;
        if (patient.anamnese === undefined) patient.anamnese = '';
        if (patient.observacoes_clinicas === undefined) patient.observacoes_clinicas = '';
        if (patient.status_tratamento === undefined) patient.status_tratamento = 'avaliacao';
        if (patient.retorno_recomendado_em === undefined) patient.retorno_recomendado_em = null;
        if (patient.medicacao_pos_consulta === undefined) patient.medicacao_pos_consulta = '';
        ensurePatientClinicalRecord(patient);
    });
    (tenantData.tratamentos || []).forEach((t) => {
        if (!t || typeof t !== 'object') return;
        if (!t.id) t.id = uuidv4();
        if (!isTreatmentStatusValid(t.status)) t.status = 'avaliacao';
        if (t.paciente_id === undefined) t.paciente_id = t.patientId || null;
        if (t.dentista_id === undefined) t.dentista_id = t.doctorId || null;
        if (t.orcamento_id === undefined) t.orcamento_id = t.orcamentoId || null;
        if (t.especialidade === undefined) t.especialidade = '';
        if (t.plano_tratamento === undefined) t.plano_tratamento = '';
        if (t.retorno_recomendado_em === undefined) t.retorno_recomendado_em = null;
        if (t.observacoes_clinicas === undefined) t.observacoes_clinicas = '';
        if (t.repetir_manutencao === undefined) t.repetir_manutencao = false;
        if (t.qtd_repeticoes === undefined) t.qtd_repeticoes = null;
        if (t.valor_mensalidade === undefined) t.valor_mensalidade = null;
        if (t.data_primeira_mensalidade === undefined) t.data_primeira_mensalidade = null;
        if (t.valor_total_calculado === undefined) t.valor_total_calculado = null;
        if (!Array.isArray(t.datas_manutencao)) t.datas_manutencao = [];
        if (!Array.isArray(t.evolucoes)) t.evolucoes = [];
        const treatmentTooth = Number(t.dente_numero);
        t.dente_numero = DENTAL_TOOTH_NUMBERS.includes(treatmentTooth) ? treatmentTooth : null;
        if (!t.createdAt) t.createdAt = new Date().toISOString();
    });
    (tenantData.odontograma || []).forEach((item) => {
        if (!item || typeof item !== 'object') return;
        if (!item.id) item.id = uuidv4();
        Object.assign(item, serializeOdontogramEntry(item));
        if (!item.dente_numero) item.dente_numero = 11;
        if (!item.tooth_number) item.tooth_number = item.dente_numero;
    });
    (tenantData.appointments || []).forEach((apt) => {
        if (!apt || typeof apt !== 'object') return;
        const def = getProcedureDefinition(tenantData, apt.procedure);
        if (!apt.procedure && def) apt.procedure = def.nome_procedimento;
        apt.status = normalizeAppointmentStatus(apt.status || 'Agendado');
        if (!apt.durationMin || Number(apt.durationMin) <= 0) {
            apt.durationMin = getProcedureDurationMinutes(tenantData, apt.procedure || 'Avaliacao');
        }
        if (apt.requer_retorno === undefined) apt.requer_retorno = !!def?.requer_retorno;
        if (apt.dias_retorno_sugerido === undefined) apt.dias_retorno_sugerido = Number(def?.dias_retorno_sugerido || 0) || 0;
        if (apt.ativa_fluxo_pos_consulta === undefined) apt.ativa_fluxo_pos_consulta = !!def?.ativa_fluxo_pos_consulta;
        apt.compareceu = inferAttendanceByStatus(apt.status, apt.compareceu);
        apt.intencao_detectada = normalizeDetectedIntent(apt.intencao_detectada || (apt.createdBy === 'ai' ? 'schedule' : 'duvida'));
        if (!apt.dentista_id && apt.doctor) {
            const byName = (tenantData.employees || []).find((e) => normalizeProcedureName(e.name) === normalizeProcedureName(apt.doctor));
            if (byName) apt.dentista_id = byName.id;
        }
    });
}

function getPatientActiveTreatmentSummary(tenantData, patientId) {
    const treatments = (tenantData?.tratamentos || [])
        .filter((t) => String(t.paciente_id) === String(patientId))
        .sort((a, b) => new Date(b.updatedAt || b.createdAt || 0) - new Date(a.updatedAt || a.createdAt || 0));
    const active = treatments.find((t) => String(t.status) !== 'finalizado');
    return {
        activeTreatment: active || treatments[0] || null,
        allTreatments: treatments
    };
}

function getProcedureDurationMinutes(tenantData, procedure) {
    const definition = getProcedureDefinition(tenantData, procedure);
    if (definition) return Math.max(15, Number(definition.duracao_padrao) || 60);
    const cfg = tenantData?.config || {};
    const services = Array.isArray(cfg.services) ? cfg.services : [];
    const normalizedProcedure = normalizeProcedureName(procedure);
    if (normalizedProcedure && services.length) {
        const svc = services.find(s => {
            if (!s || s.active === false) return false;
            const name = normalizeProcedureName(s.name);
            return name === normalizedProcedure;
        });
        if (svc) return Math.max(15, Number(svc.durationMin) || 60);
    }
    const map = cfg.procedureDurations || DEFAULT_CONFIG.procedureDurations;
    if (procedure) {
        const key = normalizedProcedure;
        if (map[key]) return Math.max(15, Number(map[key]) || 60);
        if (key.includes('retorno')) return Math.max(15, Number(map.retorno) || 30);
        if (key.includes('avali')) return Math.max(15, Number(map.avaliacao) || 45);
        if (key.includes('limpeza')) return Math.max(15, Number(map.limpeza) || 60);
        if (key.includes('urg')) return Math.max(15, Number(map.urgencia) || 30);
        if (key.includes('consulta')) return Math.max(15, Number(map.consulta) || 60);
    }
    return Math.max(15, Number(cfg.appointmentInterval) || 60);
}

function isMinNoticeSatisfied(tenantData, date, time) {
    const notice = Math.max(0, Number(tenantData?.config?.minAppointmentNotice) || 0);
    const target = parseBRDateTime(date, time);
    if (!target) return false;
    return (target.getTime() - Date.now()) >= (notice * 60 * 1000);
}

function isSlotInsideWorkingHours(tenantData, date, time, durationMin) {
    const d = parseBRDate(date);
    if (!d) return false;
    const days = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sab'];
    const dayKey = days[d.getDay()];
    const h = tenantData?.hours?.[dayKey];
    if (!h || !h.active) return false;
    const toMin = (v) => {
        const [hh, mm] = String(v || '').split(':').map(Number);
        return (hh * 60) + mm;
    };
    const start = toMin(h.start);
    const end = toMin(h.end);
    const slot = toMin(time);
    return slot >= start && (slot + durationMin) <= end;
}

function normalizeIntentText(text) {
    return String(text || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();
}

function detectBasicIntent(text) {
    const t = normalizeIntentText(text);
    if (!t) return 'unknown';
    // Menu e saudacoes
    if (['menu', 'inicio', 'iniciar', 'voltar', 'principal', '0', 'oi', 'ola',
        'bom dia', 'boa tarde', 'boa noite', 'hello', 'hi'].some((k) => t === k || t.startsWith(k + ' '))) {
        return t.match(/^(oi|ola|bom|boa|hello|hi)/) ? 'greeting' : 'menu';
    }

    // Confirmacao de consulta (resposta a lembrete)
    if (/^(sim|s|confirmo|confirmado|confirmar|vou|estarei|ok|okay|certo|tudo certo|pode confirmar|confirmei)$/.test(t)
        || /\b(confirmo|vou estar|estarei la|estarei la|vou comparecer|confirmar consulta)\b/.test(t)) {
        return 'confirm';
    }

    // Cancelamento
    if (/\b(cancelar|cancela|cancelamento|nao vou|não vou|não posso|nao posso|desmarcar|quero cancelar)\b/.test(t)) {
        return 'cancel';
    }

    // Reagendamento
    if (/\b(reagendar|remarcar|mudar horario|mudar data|outro horario|outra data|adiar|trocar|muda para)\b/.test(t)) {
        return 'reschedule';
    }

    // Agendamento
    if (/\b(agendar|marcar|consulta|horario|horario disponivel|disponibilidade|quero marcar|quero agendar|preciso de consulta)\b/.test(t)) {
        return 'schedule';
    }
    if (/\b(canal|restauracao|limpeza|extracao|implante|ortodontia|clareamento|manutencao|avaliacao|bruxismo|aparelho|protese)\b/.test(t)) {
        return 'schedule';
    }

    // Preco
    if (/\b(valor|preco|quanto|orcamento|custa|cobram|tabela|consulta custa)\b/.test(t)) {
        return 'pricing';
    }

    // Humano
    if (/\b(falar com|atendente|pessoa|secretaria|humano|responsavel|nao e bot|nao quero bot)\b/.test(t)) {
        return 'human';
    }

    // Status da consulta
    if (/\b(minha consulta|meu agendamento|horario marcado|quando e|tenho consulta|confirmei)\b/.test(t)) {
        return 'status';
    }

    // Documentos
    if (/\b(arquivo|pdf|documento|guia|preparo|receita|atestado|laudo|raio.?x|radiografia)\b/.test(t)) {
        return 'file_request';
    }

    return 'doubt';
}

function buildBotContext(tenantData, phone) {
    const phoneNorm = normalizeChatPhone(phone);
    const patient = (tenantData.patients || []).find((p) => normalizeChatPhone(p.phone) === phoneNorm);
    const patientApts = (tenantData.appointments || []).filter((a) => normalizeChatPhone(a.phone) === phoneNorm);
    const now = new Date();

    const nextApt = patientApts
        .filter((a) => {
            const dt = parseBRDateTime(a.date, a.time);
            return dt && dt > now && !['Cancelado', 'Faltou'].includes(normalizeAppointmentStatus(a.status));
        })
        .sort((a, b) => parseBRDateTime(a.date, a.time) - parseBRDateTime(b.date, b.time))[0];

    const { activeTreatment } = patient
        ? getPatientActiveTreatmentSummary(tenantData, patient.id)
        : { activeTreatment: null };

    const availableSlots = findNextAvailableSlots(tenantData, { daysAhead: 7, maxSlots: 5 });

    const clinicName = tenantData.clinicName || tenantData.clinicInfo?.name || 'nossa clinica';
    const phoneClinic = tenantData.clinicInfo?.phone || '';

    let context = `Voce e o assistente virtual da ${clinicName}.\n`;
    context += `Horario atual: ${now.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long' })} as ${now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}.\n\n`;

    if (patient) {
        context += `PACIENTE IDENTIFICADO: ${patient.name}\n`;
        if (activeTreatment) {
            context += `Tratamento em andamento: ${activeTreatment.plano_tratamento || activeTreatment.nome_procedimento || 'Em tratamento'} (status: ${activeTreatment.status})\n`;
        }
    }

    if (nextApt) {
        context += `\nPROXIMA CONSULTA AGENDADA:\n`;
        context += `- Data: ${nextApt.date} as ${nextApt.time}\n`;
        context += `- Procedimento: ${nextApt.procedure || 'Consulta'}\n`;
        context += `- Dentista: ${nextApt.doctor || 'a ser definido'}\n`;
        context += `- Status: ${nextApt.status}\n`;
        context += `Se o paciente confirmar a consulta, responda confirmando e registre a confirmacao.\n`;
    }

    if (availableSlots.length) {
        context += `\nHORARIOS DISPONIVEIS (proximos 7 dias):\n`;
        availableSlots.forEach((slot, i) => {
            context += `${i + 1}. ${slot.date} as ${slot.time}\n`;
        });
        context += `Ao sugerir horarios, apresente APENAS estes slots disponiveis.\n`;
    }

    context += `\nREGRAS IMPORTANTES:\n`;
    context += `- Nunca invente horarios fora da lista acima\n`;
    context += `- Nunca diga que e IA ou bot\n`;
    context += `- Se nao souber responder, diga que vai verificar com a equipe\n`;
    context += `- Responda sempre em portugues do Brasil, de forma natural e acolhedora\n`;
    context += `- Maximo 3 frases por resposta\n`;
    if (tenantData.systemPrompt) context += `\nINSTRUCOES DA CLINICA:\n${tenantData.systemPrompt}\n`;
    if (phoneClinic) context += `\nTelefone da clinica: ${phoneClinic}\n`;

    return context;
}

async function autoConfirmAppointment(tenantId, tenantData, phone) {
    const phoneNorm = normalizeChatPhone(phone);
    const now = new Date();
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 2);

    const apt = (tenantData.appointments || [])
        .filter((a) => {
            const dt = parseBRDateTime(a.date, a.time);
            const status = normalizeAppointmentStatus(a.status);
            return normalizeChatPhone(a.phone) === phoneNorm
                && dt && dt >= now && dt <= tomorrow
                && status === 'Agendado';
        })
        .sort((a, b) => parseBRDateTime(a.date, a.time) - parseBRDateTime(b.date, b.time))[0];

    if (!apt) return false;

    apt.status = 'Confirmado';
    apt.confirmedAt = new Date().toISOString();
    apt.confirmSource = 'whatsapp_auto';

    logActivity(tenantId, `appointment_confirmed_auto:${apt.id}`, 'bot');
    saveDB();

    emitRoleScopedNotification(tenantId, {
        tenantId,
        type: 'appointment_confirmed',
        title: 'Consulta confirmada pelo paciente',
        body: `${apt.patientName || phone} confirmou a consulta de ${apt.date} as ${apt.time}`
    }, { includeAssignedDentist: true, appointment: apt });

    return apt;
}

const _npsScheduled = new Map();

function scheduleNPSSend(tenantId, appointmentId, sendAt) {
    const key = `${tenantId}:${appointmentId}`;
    if (_npsScheduled.has(key)) return;
    const delay = sendAt.getTime() - Date.now();
    if (delay > 24 * 3600000) return;
    const timer = setTimeout(async () => {
        _npsScheduled.delete(key);
        const td = getTenantData(tenantId);
        const apt = (td?.appointments || []).find((a) => a.id === appointmentId);
        if (apt && !apt.npsSentAt) {
            await dispatchNPSSurvey(tenantId, td, apt);
        }
    }, Math.max(0, delay));
    _npsScheduled.set(key, timer);
    logInfo(`[NPS] Survey de ${appointmentId} agendado para ${sendAt.toLocaleString('pt-BR')}`);
}

async function dispatchNPSSurvey(tenantId, tenantData, appointment) {
    const npsConfig = tenantData.npsConfig || {};
    if (npsConfig.enabled === false) return false;
    if (appointment.npsSentAt) return false;

    const phone = normalizeChatPhone(appointment.phone);
    if (!phone) return false;

    const delayHours = Number(npsConfig.delayHours || 2);
    const aptDt = parseBRDateTime(appointment.date, appointment.time);
    if (!aptDt) return false;
    const sendAt = new Date(aptDt.getTime() + delayHours * 3600000);
    if (sendAt > new Date()) {
        scheduleNPSSend(tenantId, appointment.id, sendAt);
        return false;
    }

    if (!reviewsModule?.service?.generateToken) return false;
    const baseUrl = process.env.APP_URL || process.env.APP_BASE_URL || `http://localhost:${process.env.PORT || 3000}`;
    const req = { tenantId, tenantData, actor: { userId: 'system', role: 'system' } };
    const tokenInfo = await reviewsModule.service.generateToken(req, {
        appointment_id: appointment.id,
        description: 'NPS pos consulta',
        single_use: true,
        ttl_days: 7,
        base_url: baseUrl
    });
    const reviewUrl = tokenInfo?.review_url;

    const patientName = appointment.patientName || 'Paciente';
    const clinicName = tenantData.clinicName || tenantData.clinicInfo?.name || 'nossa clinica';
    const dentistName = appointment.doctor || '';

    let message = `Ola, ${patientName.split(' ')[0]}!\\n\\n`;
    message += `Esperamos que tenha gostado do atendimento`;
    if (dentistName) message += ` com ${dentistName}`;
    message += ` na ${clinicName}.\\n\\n`;
    message += `Sua opiniao e muito importante pra nos! Leva menos de 1 minuto:\\n`;
    message += reviewUrl;

    if (npsConfig.customMessage) {
        message = String(npsConfig.customMessage).slice(0, 500) + `\\n\\n${reviewUrl}`;
    }

    appointment.npsSentAt = new Date().toISOString();
    appointment.npsToken = tokenInfo?.token || null;
    appointment.npsReviewUrl = reviewUrl || null;
    saveDB();

    const client = whatsappClients[tenantId];
    if (client) {
        try {
            await enqueueWASend(tenantId, client, phone + '@c.us', message, { source: 'nps_survey' });
            logActivity(tenantId, `nps_sent:${appointment.id}`, 'system');
            logInfo(`[NPS] Survey enviado para ${phone} (consulta ${appointment.id})`);
            return true;
        } catch (e) {
            logError(`[NPS] Falha ao enviar survey`, { error: e.message, tenantId, phone });
            return false;
        }
    }

    return false;
}

function detectFileRequest(text) {
    const t = normalizeIntentText(text);
    if (!t) return null;
    if (!/(arquivo|pdf|documento|guia|anexo|preparo|preparacao|ficha|download)/.test(t)) return null;
    const query = t.replace(/(me manda|envia|enviar|pdf|arquivo|documento|guia|anexo|preparo|preparacao|ficha|download)/g, '').trim();
    return { query: query || t };
}

function normalizeDetectedIntent(intent) {
    const raw = String(intent || '').toLowerCase().trim();
    if (!raw) return 'duvida';
    if (raw === 'schedule') return 'agendamento';
    if (raw === 'pricing') return 'orcamento';
    if (raw === 'cancel') return 'cancelamento';
    if (raw === 'reschedule') return 'agendamento';
    if (raw === 'confirm') return 'agendamento';
    if (raw === 'human') return 'duvida';
    if (raw === 'doubt') return 'duvida';
    if (raw === 'menu' || raw === 'greeting') return 'duvida';
    if (raw === 'agendamento' || raw === 'orcamento' || raw === 'duvida' || raw === 'cancelamento') return raw;
    return 'duvida';
}

const FILE_CATEGORY_CANONICAL = Object.freeze([
    'radiografia',
    'foto_inicial',
    'foto_final',
    'exame_laboratorial',
    'documento',
    'outro'
]);

const FILE_CATEGORY_ALIASES = Object.freeze({
    geral: 'documento',
    imagem: 'foto_inicial',
    foto: 'foto_inicial',
    foto_inicial: 'foto_inicial',
    foto_final: 'foto_final',
    pdf: 'documento',
    documento: 'documento',
    planilha: 'exame_laboratorial',
    texto: 'documento',
    'raio-x': 'radiografia',
    raio_x: 'radiografia',
    radiografia: 'radiografia',
    exame_laboratorial: 'exame_laboratorial',
    outro: 'outro'
});

function normalizeDocumentCategory(value, fallback = 'documento') {
    const raw = String(value || '').toLowerCase().trim();
    if (!raw) return fallback;
    if (FILE_CATEGORY_CANONICAL.includes(raw)) return raw;
    return FILE_CATEGORY_ALIASES[raw] || fallback;
}

function inferDocumentCategoryFromMime(mimeType) {
    const mime = String(mimeType || '').toLowerCase();
    if (!mime) return 'documento';
    if (mime.includes('dicom')) return 'radiografia';
    if (mime.startsWith('image/')) return 'foto_inicial';
    if (mime.includes('spreadsheetml') || mime.includes('ms-excel') || mime.includes('csv')) return 'exame_laboratorial';
    if (mime.includes('pdf') || mime.includes('word') || mime.startsWith('text/')) return 'documento';
    return 'outro';
}

function normalizeStringList(value) {
    if (Array.isArray(value)) {
        return value
            .map((item) => String(item || '').trim())
            .filter(Boolean)
            .slice(0, 120);
    }
    const raw = String(value || '').trim();
    if (!raw) return [];
    return raw
        .split(/[,;\n]/)
        .map((item) => String(item || '').trim())
        .filter(Boolean)
        .slice(0, 120);
}

function normalizeAnamneseStructured(payload, previous) {
    const base = previous && typeof previous === 'object' ?
        { ...previous }
        : {
            queixa_principal: '',
            historico_doenca_atual: '',
            habitos_relevantes: '',
            observacoes: ''
        };
    if (!payload || typeof payload !== 'object') return base;
    if (payload.queixa_principal !== undefined) base.queixa_principal = String(payload.queixa_principal || '').trim();
    if (payload.historico_doenca_atual !== undefined) base.historico_doenca_atual = String(payload.historico_doenca_atual || '').trim();
    if (payload.habitos_relevantes !== undefined) base.habitos_relevantes = String(payload.habitos_relevantes || '').trim();
    if (payload.observacoes !== undefined) base.observacoes = String(payload.observacoes || '').trim();
    return base;
}

function normalizeClinicalRecordPayload(payload, previous) {
    const base = previous && typeof previous === 'object' ?
        { ...previous }
        : {
            historico_medico: '',
            alergias: [],
            doencas_preexistentes: [],
            medicamentos_em_uso: [],
            cirurgias_anteriores: [],
            observacoes_medicas: '',
            anotacoes_dentista: ''
        };
    if (!payload || typeof payload !== 'object') {
        base.historico_medico = String(base.historico_medico || '').trim();
        base.alergias = normalizeStringList(base.alergias);
        base.doencas_preexistentes = normalizeStringList(base.doencas_preexistentes);
        base.medicamentos_em_uso = normalizeStringList(base.medicamentos_em_uso);
        base.cirurgias_anteriores = normalizeStringList(base.cirurgias_anteriores);
        base.observacoes_medicas = String(base.observacoes_medicas || '').trim();
        base.anotacoes_dentista = String(base.anotacoes_dentista || '').trim();
        return base;
    }
    if (payload.historico_medico !== undefined) base.historico_medico = String(payload.historico_medico || '').trim();
    if (payload.alergias !== undefined) base.alergias = normalizeStringList(payload.alergias);
    if (payload.doencas_preexistentes !== undefined) base.doencas_preexistentes = normalizeStringList(payload.doencas_preexistentes);
    if (payload.medicamentos_em_uso !== undefined) base.medicamentos_em_uso = normalizeStringList(payload.medicamentos_em_uso);
    if (payload.cirurgias_anteriores !== undefined) base.cirurgias_anteriores = normalizeStringList(payload.cirurgias_anteriores);
    if (payload.observacoes_medicas !== undefined) base.observacoes_medicas = String(payload.observacoes_medicas || '').trim();
    if (payload.anotacoes_dentista !== undefined) base.anotacoes_dentista = String(payload.anotacoes_dentista || '').trim();
    base.historico_medico = String(base.historico_medico || '').trim();
    base.alergias = normalizeStringList(base.alergias);
    base.doencas_preexistentes = normalizeStringList(base.doencas_preexistentes);
    base.medicamentos_em_uso = normalizeStringList(base.medicamentos_em_uso);
    base.cirurgias_anteriores = normalizeStringList(base.cirurgias_anteriores);
    base.observacoes_medicas = String(base.observacoes_medicas || '').trim();
    base.anotacoes_dentista = String(base.anotacoes_dentista || '').trim();
    return base;
}

function normalizeEvolutionStatus(value) {
    const raw = normalizeIntentText(value).replace(/\s+/g, '_');
    if (raw === 'concluido' || raw === 'concluida') return 'concluido';
    if (raw === 'cancelado' || raw === 'cancelada') return 'cancelado';
    if (raw === 'em_andamento' || raw === 'andamento') return 'em_andamento';
    return 'em_andamento';
}

function normalizeAppointmentStatus(rawStatus) {
    const key = normalizeIntentText(rawStatus).replace(/\s+/g, ' ');
    if (!key) return 'Agendado';
    if (['agendado', 'nao confirmada', 'nao confirmado', 'pendente'].includes(key)) return 'Agendado';
    if (['confirmado', 'confirmada'].includes(key)) return 'Confirmado';
    if (['cancelado', 'cancelada'].includes(key)) return 'Cancelado';
    if (['faltou', 'nao compareceu'].includes(key)) return 'Faltou';
    if (['realizado', 'concluido', 'concluida'].includes(key)) return 'Realizado';
    return 'Agendado';
}

function inferAttendanceByStatus(status, previousValue) {
    const normalized = normalizeAppointmentStatus(status);
    if (normalized === 'Realizado') return true;
    if (normalized === 'Faltou') return false;
    if (normalized === 'Cancelado') return false;
    if (normalized === 'Agendado' || normalized === 'Confirmado') {
        if (previousValue === true || previousValue === false) return previousValue;
        return null;
    }
    return previousValue === true || previousValue === false ? previousValue : null;
}

function ensurePatientClinicalRecord(patient) {
    if (!patient || typeof patient !== 'object') return;
    patient.clinicalRecord = normalizeClinicalRecordPayload(patient.clinicalRecord, null);
    patient.anamnese_estruturada = normalizeAnamneseStructured(patient.anamnese_estruturada, null);
    patient.anamnese_historico = Array.isArray(patient.anamnese_historico)
        ? patient.anamnese_historico
            .filter((item) => item && typeof item === 'object')
            .map((item) => ({
                id: item.id || uuidv4(),
                data_hora: item.data_hora || item.createdAt || new Date().toISOString(),
                usuario: String(item.usuario || item.user || '').trim(),
                resumo: String(item.resumo || item.observacao || '').trim() }))
        : [];
    patient.evolucao_clinica = Array.isArray(patient.evolucao_clinica)
        ? patient.evolucao_clinica
            .filter((item) => item && typeof item === 'object')
            .map((item) => ({
                id: item.id || uuidv4(),
                data: item.data || (item.data_hora ? formatBRDateTime(new Date(item.data_hora)).date : new Date().toLocaleDateString('pt-BR')),
                data_hora: item.data_hora || item.createdAt || new Date().toISOString(),
                dentista_id: item.dentista_id || null,
                dentista_nome: item.dentista_nome || '',
                procedimento: String(item.procedimento || '').trim(),
                observacao: String(item.observacao || '').trim(),
                status: normalizeEvolutionStatus(item.status),
                anexos: Array.isArray(item.anexos) ? item.anexos.slice(0, 12) : []
            }))
        : [];
}

function sanitizeClinicalRecordForActor(clinicalRecord, actor) {
    const normalized = normalizeClinicalRecordPayload(clinicalRecord, null);
    const role = normalizeActorRole(actor?.role);
    if (role !== ROLE_SECRETARIA) return normalized;
    return {
        historico_medico: normalized.historico_medico,
        alergias: normalized.alergias,
        doencas_preexistentes: normalized.doencas_preexistentes,
        medicamentos_em_uso: normalized.medicamentos_em_uso,
        cirurgias_anteriores: normalized.cirurgias_anteriores,
        observacoes_medicas: normalized.observacoes_medicas,
        anotacoes_dentista: ''
    };
}

function sanitizePatientForActor(patient, actor) {
    if (!patient || typeof patient !== 'object') return null;
    const role = normalizeActorRole(actor?.role);
    const { cpfHash, ...safePatient } = patient;
    ensurePatientClinicalRecord(safePatient);
    safePatient.clinicalRecord = sanitizeClinicalRecordForActor(safePatient.clinicalRecord, actor);
    if (role === ROLE_SECRETARIA) {
        safePatient.observacoes_clinicas = '';
        safePatient.medicacao_pos_consulta = '';
        safePatient.evolucao_clinica = [];
    }
    return safePatient;
}

function toMonthKey(date) {
    const d = date instanceof Date ? date : new Date(date || 0);
    if (Number.isNaN(d.getTime())) return '';
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function safeDateFromBR(date, time) {
    return parseBRDateTime(date, time || '00:00') || parseBRDate(date) || null;
}

function findNextAvailableSlots(tenantData, opts) {
    const options = opts || {};
    const daysAhead = Math.max(1, Number(options.daysAhead) || 7);
    const maxSlots = Math.max(1, Number(options.maxSlots) || 8);
    const procedure = options.procedure || 'Avaliacao';
    const durationMin = getProcedureDurationMinutes(tenantData, procedure);
    const interval = Math.max(15, Number(tenantData?.config?.appointmentInterval) || 60);
    const out = [];
    const now = new Date();
    const days = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sab'];

    for (let i = 0; i < daysAhead && out.length < maxSlots; i++) {
        const d = new Date(now);
        d.setDate(d.getDate() + i);
        const dayKey = days[d.getDay()];
        const h = tenantData?.hours?.[dayKey];
        if (!h || !h.active) continue;
        const toMin = (v) => {
            const [hh, mm] = String(v || '').split(':').map(Number);
            return (hh * 60) + mm;
        };
        const start = toMin(h.start);
        const end = toMin(h.end);
        for (let t = start; t + durationMin <= end; t += interval) {
            const hh = String(Math.floor(t / 60)).padStart(2, '0');
            const mi = String(t % 60).padStart(2, '0');
            const slotDt = new Date(d);
            slotDt.setHours(Number(hh), Number(mi), 0, 0);
            const slot = formatBRDateTime(slotDt);
            if (!isMinNoticeSatisfied(tenantData, slot.date, slot.time)) continue;
            if (!checkAppointmentConflict(tenantData, slot.date, slot.time, durationMin)) {
                out.push({ date: slot.date, time: slot.time, durationMin });
            }
            if (out.length >= maxSlots) break;
        }
    }
    return out;
}

function derivePatientStatus(appointments) {
    if (!appointments || !appointments.length) return 'Novo lead';
    const parse = (a) => parseBRDateTime(a.date, a.time) || new Date(0);
    const last = [...appointments].sort((a, b) => parse(b) - parse(a))[0];
    const s = normalizeAppointmentStatus(last?.status);
    if (s === 'Confirmado') return 'Confirmado';
    if (s === 'Agendado') return 'Nao confirmado';
    if (s === 'Cancelado') return 'Cancelado';
    if (s === 'Faltou') return 'Faltou';
    if (s === 'Realizado') return 'Concluido';
    return 'Novo lead';
}

function calcAverageResponseSeconds(chatMessages) {
    const byPhone = {};
    (chatMessages || []).forEach(m => {
        const p = normalizeChatPhone(m.phone);
        if (!byPhone[p]) byPhone[p] = [];
        byPhone[p].push(m);
    });
    const deltas = [];
    Object.values(byPhone).forEach(msgs => {
        msgs.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
        for (let i = 0; i < msgs.length; i++) {
            const m = msgs[i];
            if (m.role !== 'user') continue;
            const uTs = new Date(m.timestamp || 0).getTime();
            for (let j = i + 1; j < msgs.length; j++) {
                const r = msgs[j];
                if (r.role === 'bot' || r.role === 'human') {
                    const rTs = new Date(r.timestamp || 0).getTime();
                    if (rTs > uTs) deltas.push((rTs - uTs) / 1000);
                    break;
                }
            }
        }
    });
    if (!deltas.length) return 0;
    return Math.round((deltas.reduce((s, v) => s + v, 0) / deltas.length) * 10) / 10;
}

function isCanceledAppointment(status) {
    return normalizeAppointmentStatus(status) === 'Cancelado';
}

function isMissedAppointment(status) {
    return normalizeAppointmentStatus(status) === 'Faltou';
}

function isConcludedAppointment(status) {
    return normalizeAppointmentStatus(status) === 'Realizado';
}

function isConfirmedAppointment(status) {
    return normalizeAppointmentStatus(status) === 'Confirmado';
}

function hasAppointmentAttendance(appointment) {
    if (appointment?.compareceu === true) return true;
    return isConcludedAppointment(appointment?.status);
}

function formatRate(percentValue) {
    const value = Number(percentValue) || 0;
    return `${Math.round(value * 10) / 10}%`;
}

function buildStrategicInsights(tenantData, actor, options) {
    const opts = options || {};
    const inactiveMonths = Math.max(1, Number(opts.inactiveMonths || 6));
    const budgetOpenDays = Math.max(1, Number(opts.budgetOpenDays || 30));
    const scopedAppointments = (tenantData.appointments || []).filter((apt) => appointmentMatchesDentist(apt, actor));
    const scopedPatients = (tenantData.patients || [])
        .filter((p) => p.active !== false)
        .filter((p) => patientMatchesDentist(p, scopedAppointments, actor));
    const scopedTreatments = (tenantData.tratamentos || []).filter((t) => {
        if (isChiefRole(actor.role) || actor.role === ROLE_SECRETARIA) return true;
        if (actor.role !== ROLE_DENTISTA) return true;
        return actor.dentistId && String(t.dentista_id || '') === String(actor.dentistId);
    });
    const now = new Date();
    const inactiveCutoff = new Date(now);
    inactiveCutoff.setMonth(inactiveCutoff.getMonth() - inactiveMonths);
    const budgetCutoff = new Date(now.getTime() - budgetOpenDays * 86400000);
    const todayStart = new Date(now);
    todayStart.setHours(0, 0, 0, 0);

    const appointmentsByPhone = {};
    scopedAppointments.forEach((apt) => {
        const phone = normalizeChatPhone(apt.phone || '');
        if (!phone) return;
        if (!appointmentsByPhone[phone]) appointmentsByPhone[phone] = [];
        appointmentsByPhone[phone].push(apt);
    });
    Object.values(appointmentsByPhone).forEach((rows) => {
        rows.sort((a, b) => (safeDateFromBR(b.date, b.time) || 0) - (safeDateFromBR(a.date, a.time) || 0));
    });

    const coldPatients = scopedPatients
        .map((patient) => {
            const rows = appointmentsByPhone[normalizeChatPhone(patient.phone || '')] || [];
            const last = rows[0] || null;
            const lastDate = last ? safeDateFromBR(last.date, last.time) : null;
            return { patient, last, lastDate };
        })
        .filter((item) => item.lastDate && item.lastDate < inactiveCutoff)
        .sort((a, b) => (a.lastDate || 0) - (b.lastDate || 0))
        .map((item) => ({
            id: item.patient.id,
            nome: item.patient.name,
            phone: item.patient.phone,
            ultima_consulta: item.last?.date || item.patient.lastAppointment || null,
            meses_inativo: Math.max(0, Math.floor((now.getTime() - item.lastDate.getTime()) / (30 * 86400000)))
        }));

    const pendingReturns = scopedPatients
        .map((patient) => {
            const retornoDate = parseBRDate(patient.retorno_recomendado_em);
            if (!retornoDate) return null;
            retornoDate.setHours(0, 0, 0, 0);
            const rows = appointmentsByPhone[normalizeChatPhone(patient.phone || '')] || [];
            const hasUpcoming = rows.some((apt) => {
                const aptDt = safeDateFromBR(apt.date, apt.time);
                if (!aptDt) return false;
                if (isCanceledAppointment(apt.status)) return false;
                return aptDt >= todayStart;
            });
            if (retornoDate >= todayStart || hasUpcoming) return null;
            return {
                id: patient.id,
                nome: patient.name,
                phone: patient.phone,
                retorno_recomendado_em: patient.retorno_recomendado_em,
                dias_atraso: Math.max(1, Math.floor((todayStart.getTime() - retornoDate.getTime()) / 86400000))
            };
        })
        .filter(Boolean)
        .sort((a, b) => b.dias_atraso - a.dias_atraso);

    const budgetOpen = scopedTreatments
        .filter((t) => ['avaliacao', 'pausado'].includes(String(t.status || '').toLowerCase()))
        .filter((t) => new Date(t.updatedAt || t.createdAt || 0) < budgetCutoff)
        .map((t) => ({
            id: t.id,
            paciente_id: t.paciente_id,
            dentista_id: t.dentista_id,
            plano_tratamento: t.plano_tratamento || '',
            status: t.status || 'avaliacao',
            updatedAt: t.updatedAt || t.createdAt || null
        }));

    return {
        pacientes_frios: coldPatients,
        retornos_pendentes: pendingReturns,
        orcamentos_nao_fechados: budgetOpen,
        resumo: {
            pacientes_frios: coldPatients.length,
            retornos_pendentes: pendingReturns.length,
            orcamentos_nao_fechados: budgetOpen.length
        }
    };
}

function buildRoleDashboard(tenantData, actor) {
    const now = new Date();
    const monthKey = toMonthKey(now);
    const today = now.toLocaleDateString('pt-BR');
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const tomorrowStr = tomorrow.toLocaleDateString('pt-BR');
    const weekAgo = new Date(now.getTime() - 7 * 86400000);
    const scopedAppointments = (tenantData.appointments || []).filter((apt) => appointmentMatchesDentist(apt, actor));
    const monthAppointments = scopedAppointments.filter((apt) => toMonthKey(safeDateFromBR(apt.date, apt.time)) === monthKey);
    const nonCanceledMonthAppointments = monthAppointments.filter((apt) => !isCanceledAppointment(apt.status));
    const attendanceCount = nonCanceledMonthAppointments.filter((apt) => hasAppointmentAttendance(apt)).length;
    const cancellationCount = monthAppointments.filter((apt) => isCanceledAppointment(apt.status)).length;
    const missedCount = monthAppointments.filter((apt) => isMissedAppointment(apt.status)).length;
    const attendanceRate = nonCanceledMonthAppointments.length ?
        (attendanceCount / nonCanceledMonthAppointments.length) * 100
        : 0;
    const cancellationRate = monthAppointments.length ?
        (cancellationCount / monthAppointments.length) * 100
        : 0;

    const strategic = buildStrategicInsights(tenantData, actor, { inactiveMonths: 6, budgetOpenDays: 30 });
    const todayAppointments = scopedAppointments.filter((apt) => apt.date === today);
    const tomorrowAppointments = scopedAppointments.filter((apt) => apt.date === tomorrowStr);
    const weekCanceled = scopedAppointments.filter((apt) => {
        if (!isCanceledAppointment(apt.status)) return false;
        const d = safeDateFromBR(apt.date, apt.time);
        return d && d >= weekAgo;
    });
    const pendingConfirmations = scopedAppointments.filter((apt) => normalizeAppointmentStatus(apt.status) === 'Agendado');
    const treatmentsScoped = (tenantData.tratamentos || []).filter((t) => {
        if (isChiefRole(actor.role) || actor.role === ROLE_SECRETARIA) return true;
        if (actor.role !== ROLE_DENTISTA) return true;
        return actor.dentistId && String(t.dentista_id || '') === String(actor.dentistId);
    });
    const activeTreatmentPatients = new Set(
        treatmentsScoped
            .filter((t) => String(t.status || '').toLowerCase() === 'em_tratamento')
            .map((t) => String(t.paciente_id || ''))
            .filter(Boolean)
    );

    const proceduresCounter = {};
    monthAppointments.forEach((apt) => {
        const key = String(apt.procedure || 'Avaliacao').trim();
        proceduresCounter[key] = (proceduresCounter[key] || 0) + 1;
    });
    const procedureMost = Object.entries(proceduresCounter).sort((a, b) => b[1] - a[1])[0] || ['-', 0];

    const dentistCounter = {};
    monthAppointments.forEach((apt) => {
        const label = String(apt.doctor || 'Nao definido').trim();
        dentistCounter[label] = (dentistCounter[label] || 0) + 1;
    });
    const dentistMost = Object.entries(dentistCounter).sort((a, b) => b[1] - a[1])[0] || ['-', 0];

    if (isChiefRole(actor.role)) {
        return {
            perfil: 'chefe',
            cards: {
                atendimentos_mes: monthAppointments.length,
                taxa_comparecimento: formatRate(attendanceRate),
                taxa_cancelamento: formatRate(cancellationRate),
                procedimento_mais_realizado: procedureMost[0],
                dentista_mais_atendimentos: dentistMost[0],
                retornos_pendentes: strategic.resumo.retornos_pendentes,
                pacientes_ativos: (tenantData.patients || []).filter((p) => p.active !== false).length
            },
            listas: {
                pendentes_confirmacao: pendingConfirmations.slice(0, 20),
                consultas_hoje: todayAppointments.slice(0, 20),
                pacientes_frios: strategic.pacientes_frios.slice(0, 20)
            },
            strategic
        };
    }

    if (actor.role === ROLE_DENTISTA) {
        const recentEvolutions = (tenantData.patients || [])
            .flatMap((p) => (p.evolucao_clinica || []).map((ev) => ({ ...ev, paciente_nome: p.name, paciente_id: p.id })))
            .filter((ev) => {
                if (actor.dentistId && String(ev.dentista_id || '') === String(actor.dentistId)) return true;
                if (actor.dentistNameNorm && normalizeProcedureName(ev.dentista_nome) === actor.dentistNameNorm) return true;
                return false;
            })
            .sort((a, b) => new Date(b.data_hora || 0) - new Date(a.data_hora || 0))
            .slice(0, 15);
        return {
            perfil: 'dentista',
            cards: {
                consultas_hoje: todayAppointments.length,
                pacientes_em_tratamento: activeTreatmentPatients.size,
                retornos_pendentes: strategic.resumo.retornos_pendentes,
                taxa_comparecimento: formatRate(attendanceRate),
                atendimentos_mes: monthAppointments.length
            },
            listas: {
                proximas_consultas_dia: todayAppointments.slice(0, 20),
                evolucoes_recentes: recentEvolutions,
                pacientes_tratamento_ativo: (tenantData.patients || [])
                    .filter((p) => activeTreatmentPatients.has(String(p.id)))
                    .slice(0, 20)
            },
            strategic
        };
    }

    return {
        perfil: 'secretaria',
        cards: {
            consultas_hoje: todayAppointments.length,
            consultas_amanha: tomorrowAppointments.length,
            cancelamentos_semana: weekCanceled.length,
            aguardando_confirmacao: pendingConfirmations.length
        },
        listas: {
            pendentes_confirmacao: pendingConfirmations.slice(0, 30),
            consultas_hoje: todayAppointments.slice(0, 30),
            pacientes_sem_retorno_6m: strategic.pacientes_frios.slice(0, 30)
        },
        strategic
    };
}

// -- Helpers de agendamento -------------------------------------
function checkAppointmentConflict(tenantData, date, time, duration, ignoreAppointmentId) {
    duration = duration || tenantData.config?.appointmentInterval || 60;
    const apts = tenantData.appointments.filter(a => a.date === date && !isCanceledAppointment(a.status));
    if (!apts.length) return null;
    const toMin = s => { const [h,m] = s.split(':').map(Number); return h*60+m; };
    const ns = toMin(time), ne = ns + duration;
    return apts.find(a => {
        if (ignoreAppointmentId && a.id === ignoreAppointmentId) return false;
        const existingDuration = Number(a.durationMin) || tenantData.config?.appointmentInterval || 60;
        const es = toMin(a.time), ee = es + existingDuration;
        return ns < ee && ne > es;
    }) || null;
}

function isWithinHours(hours) {
    if (!hours) return true;
    const days = ['dom','seg','ter','qua','qui','sex','sab'];
    const now  = new Date();
    const cfg  = hours[days[now.getDay()]];
    if (!cfg || !cfg.active) return false;
    const [sh,sm] = cfg.start.split(':').map(Number);
    const [eh,em] = cfg.end.split(':').map(Number);
    const cur = now.getHours()*60 + now.getMinutes();
    return cur >= sh*60+sm && cur <= eh*60+em;
}

// ==============================================================
// WHATSAPP - lógica EXATA do original que funcionava
// ==============================================================
const whatsappClients    = {};
const waClientStates     = {};
const conversationHistory = {};
const lastReplyTime      = {};
const processedIncomingMessages = new Map();
const customerOnboardingState = {};
const afterHoursNoticeState = new Map();
const waSafetyStates = {};
const QR_CODE_TTL_MS = 60 * 1000;

const WA_FIXED_LIMITS = Object.freeze({
    minDelayMs: 2000,
    maxDelayMs: 5000,
    perMinute: 20,
    perHour: 200,
    perDay: 800
});

const WA_MAX_SESSIONS = Number(process.env.WA_MAX_SESSIONS || 10);
const WA_MIN_SEND_INTERVAL = Number(process.env.WA_MIN_SEND_INTERVAL_MS || 1500);
const WA_HEARTBEAT_INTERVAL = 5 * 60 * 1000;

const WA_SPAM_KEYWORDS = ['promocao', 'promoção', 'oferta', 'desconto', 'gratis', 'grátis', 'cupom', 'imperdivel', 'black friday'];
const WA_SHORTENER_DOMAINS = ['bit.ly', 'tinyurl.com', 't.co', 'cutt.ly', 'rebrand.ly', 'shorturl.at', 'goo.gl', 'ow.ly', 'is.gd'];

let _waExecutablePath = null;
function resolvePuppeteerExecutablePath() {
    if (_waExecutablePath) return _waExecutablePath;
    const envPath = String(process.env.PUPPETEER_EXECUTABLE_PATH || '').trim();
    if (envPath && fs.existsSync(envPath)) {
        _waExecutablePath = envPath;
        return _waExecutablePath;
    }
    const candidates = [
        'C:\\\\Program Files\\\\Google\\\\Chrome\\\\Application\\\\chrome.exe',
        'C:\\\\Program Files (x86)\\\\Google\\\\Chrome\\\\Application\\\\chrome.exe',
        'C:\\\\Program Files\\\\Chromium\\\\Application\\\\chrome.exe',
        'C:\\\\Program Files (x86)\\\\Chromium\\\\Application\\\\chrome.exe'
    ];
    const found = candidates.find((p) => fs.existsSync(p));
    if (found) _waExecutablePath = found;
    return _waExecutablePath;
}

function countActiveSessions() {
    return Object.keys(whatsappClients).filter((tenantId) => {
        const state = getWAState(tenantId);
        return state && state.status && state.status !== 'disconnected';
    }).length;
}

async function canCreateSession(tenantId) {
    if (whatsappClients[tenantId]) return true;
    const active = countActiveSessions();
    if (active >= WA_MAX_SESSIONS) {
        logWarn(`[WA] Limite de sessões atingido (${WA_MAX_SESSIONS}). Tenant ${tenantId} na fila.`);
        return false;
    }
    return true;
}

function normalizeTextForSafety(text) {
    return String(text || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();
}

function ensureTenantSecurityLog(tenantData) {
    if (!tenantData.securityLogs) tenantData.securityLogs = [];
}

function appendSecurityLog(tenantId, type, details) {
    const td = getTenantData(tenantId);
    if (!td) return;
    ensureTenantSecurityLog(td);
    td.securityLogs.push({
        id: uuidv4(),
        timestamp: new Date().toISOString(),
        type,
        details: details || {}
    });
    if (td.securityLogs.length > 3000) td.securityLogs = td.securityLogs.slice(-3000);
}

function getWASafetyState(tenantId) {
    if (!waSafetyStates[tenantId]) {
        const td = getTenantData(tenantId);
        const inboundSeen = {};
        (td?.chatMessages || []).forEach(m => {
            if (String(m.role || '').toLowerCase() !== 'user') return;
            const p = normalizeChatPhone(m.phone);
            const ts = new Date(m.timestamp || 0).getTime() || Date.now();
            if (!inboundSeen[p] || ts > inboundSeen[p].lastAt) {
                inboundSeen[p] = { lastAt: ts, lastTextLength: String(m.text || '').length };
            }
        });
        waSafetyStates[tenantId] = {
            queue: [],
            processing: false,
            inboundSeen,
            sendTimestamps: [],
            sendMinute: [],
            sendHour: [],
            sendDay: [],
            attemptTimestamps: [],
            failureTimestamps: [],
            textHashes: [],
            delayedUntil: 0,
            lastSentAt: 0,
            protectionMode: false,
            protectionSince: null
        };
    }
    return waSafetyStates[tenantId];
}

function pruneWindow(arr, windowMs, nowMs) {
    while (arr.length && (nowMs - arr[0]) > windowMs) arr.shift();
}

function recordInboundSeen(tenantId, phone, textLength) {
    const state = getWASafetyState(tenantId);
    const normalizedPhone = normalizeChatPhone(phone);
    state.inboundSeen[normalizedPhone] = {
        lastAt: Date.now(),
        lastTextLength: Number(textLength) || 0
    };
}

function detectContentRisk(text, source) {
    const msg = String(text || '');
    const lowered = normalizeTextForSafety(msg);
    const links = msg.match(/https?:\/\/[^\s]+/gi) || [];
    if (links.length > 2) return { blocked: true, reason: 'Mais de 2 links na mensagem' };
    if (links.some(l => WA_SHORTENER_DOMAINS.some(d => l.toLowerCase().includes(d)))) {
        return { blocked: true, reason: 'URL encurtada bloqueada' };
    }
    if (source !== 'human' && WA_SPAM_KEYWORDS.some(w => lowered.includes(w))) {
        return { blocked: true, reason: 'Conteudo promocional automatico bloqueado' };
    }
    return { blocked: false };
}

function getWarmupDailyLimit(tenantData) {
    const activatedAt = tenantData?.waActivationDate ? new Date(tenantData.waActivationDate).getTime() : 0;
    if (!activatedAt) return WA_FIXED_LIMITS.perDay;
    const ageDays = Math.floor((Date.now() - activatedAt) / 86400000);
    if (ageDays < 7) return 50;
    if (ageDays < 14) return 200;
    if (ageDays < 21) return 400;
    if (ageDays < 28) return 600;
    return WA_FIXED_LIMITS.perDay;
}

function getActiveSafetyLimits(tenantId, tenantData) {
    const state = getWASafetyState(tenantId);
    const warmupDaily = getWarmupDailyLimit(tenantData);
    if (!state.protectionMode) {
        return {
            perMinute: WA_FIXED_LIMITS.perMinute,
            perHour: WA_FIXED_LIMITS.perHour,
            perDay: Math.min(WA_FIXED_LIMITS.perDay, warmupDaily),
            delayFactor: 1
        };
    }
    return {
        perMinute: Math.max(5, Math.floor(WA_FIXED_LIMITS.perMinute / 2)),
        perHour: Math.max(40, Math.floor(WA_FIXED_LIMITS.perHour / 2)),
        perDay: Math.max(100, Math.floor(Math.min(WA_FIXED_LIMITS.perDay, warmupDaily) / 2)),
        delayFactor: 2
    };
}

function activateProtectionMode(tenantId, reason) {
    const state = getWASafetyState(tenantId);
    if (state.protectionMode) return;
    state.protectionMode = true;
    state.protectionSince = new Date().toISOString();
    appendSecurityLog(tenantId, 'protection_mode_on', { reason });
    logActivity(tenantId, 'wa_protection_mode_on', 'system', reason);
    emitRoleScopedNotification(tenantId, {
        tenantId,
        type: 'wa_protection_mode',
        title: 'Modo Protecao ativado',
        body: `Risco detectado: ${reason}`
    }, {
        roles: [ROLE_CHEFE]
    });
}

function evaluateRiskAndMaybeProtect(tenantId) {
    const state = getWASafetyState(tenantId);
    const now = Date.now();
    pruneWindow(state.sendTimestamps, 24 * 60 * 60 * 1000, now);
    pruneWindow(state.attemptTimestamps, 60 * 60 * 1000, now);
    pruneWindow(state.failureTimestamps, 60 * 60 * 1000, now);
    state.textHashes = state.textHashes.filter(entry => (now - Number(entry?.at || 0)) <= 60 * 60 * 1000);

    const sendsLast10min = state.sendTimestamps.filter(ts => now - ts <= 10 * 60 * 1000).length;
    const avgPer10min = Math.max(1, state.sendTimestamps.length / 144);
    if (sendsLast10min >= 15 && sendsLast10min > avgPer10min * 3) {
        activateProtectionMode(tenantId, 'Pico de envio fora do padrao');
    }

    const repeated = {};
    for (const entry of state.textHashes) {
        repeated[entry.hash] = (repeated[entry.hash] || 0) + 1;
    }
    const maxRepeat = Object.values(repeated).reduce((a, b) => Math.max(a, b), 0);
    if (maxRepeat >= 5) activateProtectionMode(tenantId, 'Repeticao excessiva de mensagens');

    const attempts = state.attemptTimestamps.length;
    const failures = state.failureTimestamps.length;
    if (attempts >= 10 && (failures / Math.max(1, attempts)) >= 0.2) {
        activateProtectionMode(tenantId, 'Alta taxa de falha/bloqueio');
    }
}

function canSendByLimits(tenantId, tenantData) {
    const now = Date.now();
    const state = getWASafetyState(tenantId);
    pruneWindow(state.sendMinute, 60 * 1000, now);
    pruneWindow(state.sendHour, 60 * 60 * 1000, now);
    pruneWindow(state.sendDay, 24 * 60 * 60 * 1000, now);
    const limits = getActiveSafetyLimits(tenantId, tenantData);
    if (state.sendMinute.length >= limits.perMinute) return { ok: false, reason: 'Limite por minuto atingido' };
    if (state.sendHour.length >= limits.perHour) return { ok: false, reason: 'Limite por hora atingido' };
    if (state.sendDay.length >= limits.perDay) return { ok: false, reason: 'Limite diario atingido' };
    return { ok: true };
}

function recordSentMetrics(tenantId, text) {
    const state = getWASafetyState(tenantId);
    const now = Date.now();
    state.sendTimestamps.push(now);
    state.sendMinute.push(now);
    state.sendHour.push(now);
    state.sendDay.push(now);
    state.lastSentAt = now;
    const hash = sha256(normalizeTextForSafety(text));
    state.textHashes.push({ at: now, hash });
}

function computeHumanDelayMs(tenantId, toPhone, text, options) {
    const state = getWASafetyState(tenantId);
    const tenantData = getTenantData(tenantId);
    const limits = getActiveSafetyLimits(tenantId, tenantData);
    const delayFactor = limits.delayFactor || 1;
    const now = Date.now();
    const baseGap = Math.floor(Math.random() * (WA_FIXED_LIMITS.maxDelayMs - WA_FIXED_LIMITS.minDelayMs + 1)) + WA_FIXED_LIMITS.minDelayMs;
    const remainingGap = Math.max(0, baseGap - (now - state.lastSentAt));
    const minIntervalGap = Math.max(0, WA_MIN_SEND_INTERVAL - (now - state.lastSentAt));
    const inbound = state.inboundSeen[normalizeChatPhone(toPhone)];
    const readDelay = inbound ? Math.min(6000, 700 + Math.max(0, inbound.lastTextLength || 0) * 35) : 0;
    const typingDelay = Math.min(9000, 400 + String(text || '').length * 30);
    const inboundFactor = options?.source === 'bot' || options?.source === 'automation' || options?.source === 'human' ? 1 : 1;
    return Math.floor((remainingGap + minIntervalGap + readDelay + typingDelay * inboundFactor) * delayFactor);
}

function enqueueWASend(tenantId, client, toRaw, text, options) {
    const opts = options || {};
    const source = opts.source || 'bot';
    const normalizedPhone = normalizeChatPhone(toRaw);
    const to = normalizedPhone + '@c.us';
    const state = getWASafetyState(tenantId);
    const tenantData = getTenantData(tenantId);
    if (!tenantData) return Promise.reject(new Error('Tenant inválido'));

    if (toRaw.includes('@g.us') || toRaw.includes('broadcast') || /[,;|]/.test(String(toRaw || ''))) {
        appendSecurityLog(tenantId, 'send_blocked_list', { toRaw, source });
        return Promise.reject(new Error('Envio para listas/grupos bloqueado'));
    }
    const normalizedText = String(text || '').trim();
    const contentRisk = detectContentRisk(normalizedText, source);
    if (contentRisk.blocked) {
        appendSecurityLog(tenantId, 'send_blocked_content', { to: normalizedPhone, reason: contentRisk.reason, source });
        return Promise.reject(new Error(contentRisk.reason));
    }
    if (!state.inboundSeen[normalizedPhone]) {
        appendSecurityLog(tenantId, 'send_blocked_inbound', { to: normalizedPhone, source });
        return Promise.reject(new Error('Envio permitido apenas para contatos com mensagem inbound'));
    }
    evaluateRiskAndMaybeProtect(tenantId);

    return new Promise((resolve, reject) => {
        state.queue.push({
            tenantId,
            client,
            to,
            toPhone: normalizedPhone,
            text: normalizedText,
            media: opts.media || null,
            sendOptions: opts.sendOptions && typeof opts.sendOptions === 'object' ? { ...opts.sendOptions } : {},
            source,
            resolve,
            reject,
            enqueuedAt: Date.now()
        });
        processWAQueue(tenantId).catch(() => {});
    });
}

async function processWAQueue(tenantId) {
    const state = getWASafetyState(tenantId);
    if (state.processing) return;
    state.processing = true;
    try {
        while (state.queue.length) {
            const item = state.queue[0];
            const tenantData = getTenantData(tenantId);
            if (!tenantData) {
                state.queue.shift();
                item.reject(new Error('Tenant inválido'));
                continue;
            }
            const canSend = canSendByLimits(tenantId, tenantData);
            if (!canSend.ok) {
                appendSecurityLog(tenantId, 'send_blocked_rate_limit', { reason: canSend.reason, to: item.toPhone });
                state.queue.shift();
                item.reject(new Error(canSend.reason));
                continue;
            }
            const now = Date.now();
            state.attemptTimestamps.push(now);
            if (state.protectionMode) {
                const safetyText = item.text || item.media?.filename || item.media?.mimetype || 'midia';
                const textHash = sha256(normalizeTextForSafety(safetyText));
                const repeatedInHour = state.textHashes.filter(h => h.hash === textHash).length;
                if (repeatedInHour >= 3) {
                    appendSecurityLog(tenantId, 'protection_repetition_block', { to: item.toPhone, source: item.source });
                    state.queue.shift();
                    item.reject(new Error('Modo proteção bloqueou mensagem repetitiva'));
                    continue;
                }
            }
            const delaySeed = item.text || item.media?.filename || item.media?.mimetype || 'midia';
            const delayMs = computeHumanDelayMs(tenantId, item.toPhone, delaySeed, { source: item.source });
            appendSecurityLog(tenantId, 'send_delay_applied', { to: item.toPhone, delayMs, source: item.source });
            if (delayMs > 0) await delay(delayMs);
            try {
                if (item.media) {
                    await item.client.sendMessage(item.to, item.media, item.sendOptions || {});
                } else {
                    await item.client.sendMessage(item.to, item.text);
                }
                recordSentMetrics(tenantId, item.text || item.media?.filename || '[midia]');
                appendSecurityLog(tenantId, 'message_sent', {
                    to: item.toPhone,
                    source: item.source,
                    messageType: item.media ? 'media' : 'text',
                    delayMs,
                    queueWaitMs: Date.now() - item.enqueuedAt
                });
                state.queue.shift();
                item.resolve({ success: true, delayMs });
            } catch (err) {
                state.failureTimestamps.push(Date.now());
                appendSecurityLog(tenantId, 'message_failed', { to: item.toPhone, error: err.message, source: item.source });
                evaluateRiskAndMaybeProtect(tenantId);
                state.queue.shift();
                item.reject(err);
            }
            saveDB();
        }
    } finally {
        state.processing = false;
    }
}

function getWAState(tenantId) {
    if (!waClientStates[tenantId]) {
        waClientStates[tenantId] = {
            status: 'disconnected',
            qrCode: null,
            qrGeneratedAt: null,
            qrExpiresAt: null,
            phoneNumber: null,
            retries: 0,
            manualDisconnect: false,
            lastInitAttemptAt: 0,
            lastError: null,
            lastErrorAt: null,
            errorStreak: 0,
            reconnectAttempts: 0,
            nextReconnectAt: 0,
            circuitOpenUntil: 0,
            lastSkipReason: null,
            lastSkipLoggedAt: 0
        };
    }
    return waClientStates[tenantId];
}

function resetWAReconnectState(state) {
    if (!state || typeof state !== 'object') return;
    state.retries = 0;
    state.errorStreak = 0;
    state.reconnectAttempts = 0;
    state.nextReconnectAt = 0;
    state.circuitOpenUntil = 0;
    state.lastSkipReason = null;
    state.lastSkipLoggedAt = 0;
    state.lastError = null;
    state.lastErrorAt = null;
}

function emitWAStatus(tenantId, status, extra) {
    const payload = { tenantId, status, ...(extra || {}) };
    io.to(`${tenantId}:role:${ROLE_CHEFE}`).emit('status', payload);
    io.to(`${tenantId}:role:${ROLE_CHEFE}`).emit('wa:status', payload);
    const td = getTenantData(tenantId);
    if (td) ensureWhatsAppSessionRegistry(tenantId, td);
}

function emitQrCodeToChiefOnly(tenantId, qrCodeDataUrl, qrExpiresAt) {
    io.to(`${tenantId}:chefe`).emit('qr_code', {
        tenantId,
        qrCode: qrCodeDataUrl,
        qrExpiresAt: qrExpiresAt || null
    });
}

function getActiveTenantUsers(tenantId) {
    ensureSaaSCollections();
    return Object.values(multiTenantDB.users || {}).filter((user) => {
        if (!user || user.active === false) return false;
        if (normalizeEmployeeStatus(user.status, user.active !== false) !== 'ativo') return false;
        return String(user.tenantId || '') === String(tenantId);
    });
}

function persistNotificationsForRecipients(tenantId, payload, recipients) {
    const tenantData = getTenantData(tenantId);
    if (!tenantData || !Array.isArray(recipients) || !recipients.length) return [];
    ensureTenantNotificationData(tenantData);
    ensureSaaSCollections();

    const message = String(payload?.mensagem || payload?.body || '').trim();
    const title = String(payload?.title || '').trim();
    const tipo = String(payload?.type || 'system').trim() || 'system';
    const createdAt = payload?.timestamp || new Date().toISOString();
    const dedupeKey = `${tipo}|${title}|${message}`;
    const created = [];

    recipients.forEach((userId) => {
        const uid = String(userId || '').trim();
        if (!uid) return;
        const cursorKey = `${uid}:${dedupeKey}`;
        const lastAt = tenantData.notificationCursor[cursorKey];
        if (lastAt && (Date.now() - new Date(lastAt).getTime()) < 3000) return;

        const entry = {
            id: uuidv4(),
            user_id: uid,
            clinica_id: tenantData.clinicId || null,
            tenantId,
            tipo,
            titulo: title || 'Notificacao',
            mensagem: message || title || 'Nova notificacao',
            lida: false,
            created_at: createdAt
        };
        tenantData.notifications.unshift(entry);
        multiTenantDB.notifications.unshift(entry);
        tenantData.notificationCursor[cursorKey] = createdAt;
        created.push(entry);
    });

    if (tenantData.notifications.length > 8000) tenantData.notifications = tenantData.notifications.slice(0, 8000);
    if (multiTenantDB.notifications.length > 50000) multiTenantDB.notifications = multiTenantDB.notifications.slice(0, 50000);
    const cursorEntries = Object.entries(tenantData.notificationCursor || {});
    if (cursorEntries.length > 5000) {
        tenantData.notificationCursor = Object.fromEntries(cursorEntries.slice(-3000));
    }
    return created;
}

function emitRoleScopedNotification(tenantId, notification, options) {
    const opts = options || {};
    const payload = { tenantId, ...(notification || {}) };
    const rawRoles = Array.isArray(opts.roles) && opts.roles.length ?
        opts.roles
        : [ROLE_CHEFE, ROLE_SECRETARIA];
    const roles = [...new Set(rawRoles.map((r) => normalizeActorRole(r)).filter(Boolean))];
    const activeUsers = getActiveTenantUsers(tenantId);
    const recipientUserIds = new Set();

    roles.forEach((role) => {
        io.to(`${tenantId}:role:${role}`).emit('notification', payload);
        activeUsers
            .filter((u) => normalizeActorRole(u.role) === role)
            .forEach((u) => recipientUserIds.add(String(u.id)));
    });

    if (opts.includeAssignedDentist) {
        const appointment = opts.appointment || payload.appointment || null;
        const dentistId = String(appointment?.dentista_id || '').trim();
        if (dentistId) {
            io.to(`${tenantId}:dentist:${dentistId}`).emit('notification', payload);
            activeUsers
                .filter((u) => normalizeActorRole(u.role) === ROLE_DENTISTA && String(u.dentista_id || '') === dentistId)
                .forEach((u) => recipientUserIds.add(String(u.id)));
        } else {
            const dentistName = normalizeProcedureName(appointment?.doctor || '');
            if (dentistName) {
                io.to(`${tenantId}:dentist-name:${dentistName}`).emit('notification', payload);
                activeUsers
                    .filter((u) => normalizeActorRole(u.role) === ROLE_DENTISTA && normalizeProcedureName(u.nome) === dentistName)
                    .forEach((u) => recipientUserIds.add(String(u.id)));
            }
        }
    }

    if (opts.persist !== false) {
        persistNotificationsForRecipients(tenantId, payload, Array.from(recipientUserIds));
        saveDB();
    }
}

function emitWhatsAppReconnectAlert(tenantId, payload) {
    const safePayload = { tenantId, ...(payload || {}) };
    io.to(`${tenantId}:role:${ROLE_CHEFE}`).emit('whatsapp_reconnect_alert', safePayload);
    io.to(`${tenantId}:role:${ROLE_SECRETARIA}`).emit('whatsapp_reconnect_alert', safePayload);
}

function notifyWhatsAppReconnectStatus(tenantId, payload) {
    const safePayload = { ...(payload || {}) };
    emitRoleScopedNotification(tenantId, {
        type: safePayload.type || 'whatsapp_reconnect',
        title: safePayload.title || 'Status do WhatsApp',
        body: safePayload.body || '',
        attempts: safePayload.attempts || 0,
        priority: safePayload.priority || 'medium'
    }, {
        roles: [ROLE_CHEFE, ROLE_SECRETARIA]
    });
    emitWhatsAppReconnectAlert(tenantId, safePayload);
}

function emitScopedAppointmentEvent(tenantId, eventName, appointment) {
    const payload = { tenantId, appointment };
    io.to(`${tenantId}:role:${ROLE_CHEFE}`).emit(eventName, payload);
    io.to(`${tenantId}:role:${ROLE_SECRETARIA}`).emit(eventName, payload);

    const dentistId = String(appointment?.dentista_id || '').trim();
    if (dentistId) {
        io.to(`${tenantId}:dentist:${dentistId}`).emit(eventName, payload);
        return;
    }
    const dentistName = normalizeProcedureName(appointment?.doctor || '');
    if (dentistName) {
        io.to(`${tenantId}:dentist-name:${dentistName}`).emit(eventName, payload);
    }
}

function emitLiveChatMessage(tenantId, payload) {
    io.to(`${tenantId}:role:${ROLE_CHEFE}`).emit('new_message', payload);
    io.to(`${tenantId}:role:${ROLE_SECRETARIA}`).emit('new_message', payload);
}

async function destroyWhatsAppClient(tenantId, options) {
    const opts = options || {};
    const client = whatsappClients[tenantId];
    const state = getWAState(tenantId);
    state.manualDisconnect = true;

    if (client) {
        try { client.removeAllListeners(); } catch(e) {}
        try {
            if (opts.logoutFirst && typeof client.logout === 'function') await client.logout();
        } catch(e) {}
        try {
            if (typeof client.destroy === 'function') await client.destroy();
        } catch(e) {}
    }

    delete whatsappClients[tenantId];
    state.status = 'disconnected';
    state.qrCode = null;
    state.qrGeneratedAt = null;
    state.qrExpiresAt = null;
    state.phoneNumber = null;
    if (!opts.keepRetries) state.retries = 0;
    if (!opts.keepRetries) resetWAReconnectState(state);

    const safety = getWASafetyState(tenantId);
    while (safety.queue.length) {
        const item = safety.queue.shift();
        try { item.reject(new Error('WhatsApp desconectado')); } catch (_) {}
    }
    safety.processing = false;
}

function resolveVirtualAttendantName(tenantData) {
    const raw = String(normalizeAiConfig(tenantData?.aiConfig).assistantName || '').trim();
    if (!raw) return 'Clara';
    return raw.slice(0, 40);
}

function hasEmojiCharacter(text) {
    return /[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u.test(String(text || ''));
}

function applyStaticBotStyle(tenantData, text) {
    const raw = String(text || '').trim();
    if (!raw) return '';
    const cfg = normalizeAiConfig(tenantData?.aiConfig);
    const useEmojis = cfg.useEmojis !== false;
    if (!useEmojis || hasEmojiCharacter(raw)) return raw;
    const tone = String(cfg.tone || 'friendly').toLowerCase();
    const prefix = tone === 'professional' ? '?? ' : tone === 'direct' ? '? ' : '?? ';
    return `${prefix}${raw}`;
}

function shouldSendAfterHoursNotice(tenantId, from) {
    const key = `${tenantId}:${from}`;
    const now = Date.now();
    const cooldownMs = 20 * 60 * 1000;
    const lastAt = afterHoursNoticeState.get(key) || 0;
    if ((now - lastAt) < cooldownMs) return false;
    afterHoursNoticeState.set(key, now);
    if (afterHoursNoticeState.size > 5000) {
        const cutoff = now - (2 * 60 * 60 * 1000);
        for (const [k, ts] of afterHoursNoticeState.entries()) {
            if (ts < cutoff) afterHoursNoticeState.delete(k);
        }
    }
    return true;
}

function buildSystemContext(tenantData, customerPhone, options) {
    const opts = options || {};
    const cleanPhone = customerPhone.replace(/@c\.us$/, '');
    ensureTenantOdontologyData(tenantData);
    const aiConfig = normalizeAiConfig(tenantData?.aiConfig);
    const assistantName = resolveVirtualAttendantName(tenantData);
    const aiTone = String(aiConfig.tone || 'friendly').toLowerCase();
    const aiDetail = String(aiConfig.detail || 'medium').toLowerCase();
    const useEmojis = aiConfig.useEmojis !== false;
    const confirmBeforeSchedule = aiConfig.confirmBeforeSchedule !== false;
    const primaryGoal = aiConfig.primaryGoal || 'schedule';
    const maxSuggestions = Math.max(1, Math.min(5, Number(aiConfig.maxSuggestions) || 3));
    const toneRule = aiTone === 'professional' ?
        'Tom profissional, acolhedor e seguro.'
        : aiTone === 'direct' ?
            'Tom direto, claro e objetivo.'
            : aiTone === 'calm' ?
                'Tom calmo, seguro e tranquilizador.'
                : 'Tom amigavel, humano e acolhedor.';
    const detailRule = aiDetail === 'high' ?
        'Detalhe alto: explique com contexto e passos praticos.'
        : aiDetail === 'low' ?
            'Detalhe baixo: respostas curtas e simples.'
            : 'Detalhe medio: objetivo com breve contexto.';
    const emojiRule = useEmojis ?
        'Use 1 ou 2 emojis relevantes por resposta, sem exagero.'
        : 'Nao use emojis.';
    const outsideHumanHours = opts.outsideHumanHours === true;
    const patient    = tenantData.patients?.find(p => normalizeChatPhone(p.phone) === normalizeChatPhone(cleanPhone));
    const patientId = patient?.id || null;
    const existingApts = (tenantData.appointments || [])
        .filter(a => normalizeChatPhone(a.phone) === normalizeChatPhone(cleanPhone))
        .sort((a, b) => (parseBRDateTime(b.date, b.time) || 0) - (parseBRDateTime(a.date, a.time) || 0))
        .slice(0, 8)
        .map(a => `- ${a.date} ${a.time} | ${a.procedure || 'Avaliacao'} | ${a.status}`)
        .join('\n');

    const treatmentSummary = patientId ? getPatientActiveTreatmentSummary(tenantData, patientId) : { activeTreatment: null, allTreatments: [] };
    const activeTreatment = treatmentSummary.activeTreatment;
    const recentOdontogram = patientId
        ? (tenantData.odontograma || [])
            .filter(o => String(o.paciente_id) === String(patientId))
            .sort((a, b) => new Date(b.data || 0) - new Date(a.data || 0))
            .slice(0, 10)
        : [];
    const lastAppointment = (tenantData.appointments || [])
        .filter(a => normalizeChatPhone(a.phone) === normalizeChatPhone(cleanPhone))
        .sort((a, b) => (parseBRDateTime(b.date, b.time) || 0) - (parseBRDateTime(a.date, a.time) || 0))[0] || null;
    const proceduresCatalog = normalizeProcedureCatalog(tenantData.procedimentosOdontologicos);
    const procedureList = proceduresCatalog
        .map((p) => `- ${p.nome_procedimento} (${p.duracao_padrao}min)${p.requer_retorno ? ` | retorno sugerido: ${p.dias_retorno_sugerido} dias` : ''}`)
        .join('\n');
    const contextTerms = (tenantData.odontologyContextTerms || []).join(', ');

    const nextSlots = findNextAvailableSlots(tenantData, { daysAhead: 10, maxSlots: 8, procedure: 'Avaliacao' })
        .map(s => `- ${s.date} ${s.time}`)
        .join('\n');
    return `${tenantData.systemPrompt || ''}

INFORMAÇÕES DA CLÍNICA:
Nome: ${tenantData.clinicInfo?.name || tenantData.clinicName}
Endereço: ${tenantData.clinicInfo?.address || 'Não informado'}
Telefone: ${tenantData.clinicInfo?.phone || 'Não informado'}
Email: ${tenantData.clinicInfo?.email || 'Não informado'}

PROFISSIONAIS DISPONÍVEIS:
${(tenantData.employees || []).filter(e => e.active !== false).map(e => `- ${e.name} (${e.specialty || 'Profissional'})`).join('\n') || 'Nenhum profissional cadastrado'}

CATALOGO DE PROCEDIMENTOS ODONTOLOGICOS:
${procedureList || '- Nenhum procedimento cadastrado'}

HORÁRIOS DE FUNCIONAMENTO:
${Object.entries(tenantData.hours || {}).map(([day, h]) =>
    h.active ? `${day}: ${h.start} - ${h.end}` : `${day}: Fechado`
).join('\n')}

${patient ? `HISTÓRICO DO PACIENTE:
Nome: ${patient.name || 'Não informado'}
Email: ${patient.email || 'Não informado'}
Total de Consultas: ${patient.totalAppointments || 0}
Anamnese: ${patient.anamnese || 'Nao informada'}
Observacoes clinicas: ${patient.observacoes_clinicas || patient.notes || 'Nenhuma'}
Status do tratamento: ${activeTreatment?.status || patient.status_tratamento || 'avaliacao'}
Retorno recomendado: ${activeTreatment?.retorno_recomendado_em || patient.retorno_recomendado_em || 'Nao definido'}
Ultima consulta: ${lastAppointment ? `${lastAppointment.date} ${lastAppointment.time} (${lastAppointment.procedure || 'Avaliacao'})` : 'Sem consultas'}
Plano de tratamento: ${activeTreatment?.plano_tratamento || 'Nao definido'}` : 'PACIENTE: Novo cliente (sem historico)'}

${existingApts ? `AGENDAMENTOS ANTERIORES:\n${existingApts}` : 'Nenhum agendamento anterior.'}

${recentOdontogram.length ? `ULTIMOS REGISTROS DE ODONTOGRAMA:\n${recentOdontogram.map(o => `- Dente ${o.dente_numero}: ${o.procedimento_realizado || 'Sem procedimento'} (${o.status_dente || 'saudavel'}) em ${o.data || '-'}`).join('\n')}` : 'ODONTOGRAMA: sem registros recentes.'}

CONFIGURAÇÕES:
- Intervalo entre consultas: ${tenantData.config?.appointmentInterval || 60} minutos
- Máximo por dia: ${tenantData.config?.maxAppointmentsPerDay || 20}
- Antecedência mínima: ${tenantData.config?.minAppointmentNotice || 30} minutos
- Serviços: ${((tenantData.config?.services || []).filter(s => s.active !== false).map(s => `${s.name} (${s.durationMin}min)`).join(', ')) || 'Não configurados'}
- Tom de voz: ${aiConfig.tone}
- Nivel de detalhe: ${aiConfig.detail}
- Usar emojis: ${aiConfig.useEmojis !== false ? 'Sim' : 'Nao'}
- Confirmar antes de agendar: ${aiConfig.confirmBeforeSchedule !== false ? 'Sim' : 'Nao'}
 - Objetivo principal: ${primaryGoal}
 - Coletar nome antes de avancar: ${aiConfig.collectPatientNameFirst !== false ? 'Sim' : 'Nao'}
- Oferecer atendente humano: ${aiConfig.offerHumanHandoff !== false ? 'Sim' : 'Nao'}
- Informar valores quando perguntarem: ${aiConfig.mentionPriceWhenAsked !== false ? 'Sim' : 'Nao'}
- Assinar respostas com nome do atendente: ${aiConfig.closeWithSignature !== false ? 'Sim' : 'Nao'}
- Modo fora do horario: ${aiConfig.afterHoursMode}
- Maximo de opcoes por vez: ${maxSuggestions}

PRÓXIMOS HORÁRIOS DISPONÍVEIS (reais):
${nextSlots || '- Sem disponibilidade imediata'}

IDENTIDADE E ESTILO:
- Seu nome e ${assistantName}.
- Apresente-se como atendente virtual da clinica, nunca como IA, bot ou modelo.
- ${toneRule}
- ${detailRule}
- ${emojiRule}
- Sempre chame o paciente pelo nome quando ele informar.
- Se o paciente ainda nao tiver nome salvo e ${aiConfig.collectPatientNameFirst !== false ? 'nao informar o nome, peca isso cedo na conversa' : 'nao informar o nome, siga a conversa sem travar por isso'}.
- Quando oferecer horarios, mostre no maximo ${maxSuggestions} opcao(oes) por vez.
- ${primaryGoal === 'conversion' ? 'Priorize converter interesse em agendamento, sempre com clareza e sem pressionar demais.' : primaryGoal === 'support' ? 'Priorize orientar com calma, tirar duvidas e encaminhar para humano quando fizer sentido.' : 'Priorize descobrir procedimento, confirmar horario e concluir o agendamento com seguranca.'}
- ${aiConfig.mentionPriceWhenAsked !== false ? 'Se perguntarem valores, responda com base no catalogo ou explique que a avaliacao define o valor final quando nao houver preco fechado.' : 'Se perguntarem valores e nao houver preco claro, prefira orientar avaliacao e nao chute valores.'}
- ${aiConfig.offerHumanHandoff !== false ? 'Quando houver sinal de urgencia, insatisfacao ou pedido explicito, ofereca atendimento humano sem atrito.' : 'So mencione atendimento humano quando o paciente pedir ou quando houver risco real.'}
- ${aiConfig.closeWithSignature !== false ? `Quando fizer sentido, encerre como ${assistantName}, atendente virtual da clinica.` : 'Nao assine as respostas automaticamente.'}

${outsideHumanHours ? `ATENDIMENTO HUMANO FORA DO HORARIO: informe com clareza que a equipe humana atende em horario comercial, mas siga ajudando pelo chat com agendamento e duvidas.` : ''}
${outsideHumanHours && aiConfig.afterHoursMode === 'handoff_only' ? 'Fora do horario humano, nao prometa retorno imediato e priorize registrar interesse, orientar e preparar o atendimento para a equipe.' : ''}

DIRETRIZ ODONTOLOGICA:
- Sempre responda como clinica odontologica especializada.
- Use termos odontologicos quando apropriado: ${contextTerms || 'canal, restauracao, implante'}.
- Nunca trate o atendimento como clinica generica.
- Quando houver plano de tratamento, use esse contexto na resposta.
- Considere procedimentos realizados, ultima consulta e retorno recomendado para orientar o paciente.

MENU E INTENÇÃO:
- Detecte saudação e responda acolhendo.
- Identifique intenção principal: agendar, valores, dúvida geral ou falar com humano.
- Aceite texto aproximado (ex.: "quero marcar", "agendar consulta", "preço").
- Se o paciente pedir humano, confirme transferência e não force automação.

FLUXO DE CONVERSA:
- Conduza a conversa em blocos curtos: acolher, entender objetivo, responder o principal, sugerir próximo passo.
- Faça uma pergunta por vez quando estiver coletando dados.
- Se faltar contexto para agendar, descubra primeiro procedimento desejado, periodo preferido e nome do paciente.
- Quando houver mais de uma possibilidade, ofereça até ${maxSuggestions} opcao(oes) claras em formato facil de escolher.
- Se o paciente demonstrar ansiedade, dor, urgencia ou inseguranca, responda com calma, priorize seguranca e acelere o encaminhamento humano.
- Nunca invente disponibilidade, valores, profissionais ou tratamentos.

INSTRUÇÃO IMPORTANTE PARA AGENDAMENTOS:
${confirmBeforeSchedule ? '- Antes de confirmar o agendamento, confirme data e horario com o paciente.' : '- Se o paciente aprovar um horario, finalize sem pedir dupla confirmacao.'}
Quando confirmar um agendamento, SEMPRE inclua na sua resposta a frase exata "agendamento confirmado" seguida dos detalhes:
- Data: DD/MM/YYYY
- Horário: HH:MM
- Dentista: [nome]
- Procedimento: [tipo]
Isso é necessário para que o sistema registre o agendamento automaticamente.`;
}

async function callGeminiAPI(systemContext, history, aiConfig) {
    try {
        const normalized = normalizeAiConfig(aiConfig);
        const detail = String(normalized.detail || 'medium').toLowerCase();
        const tone = String(normalized.tone || 'friendly').toLowerCase();
        const maxOutputTokens = detail === 'low' ? 420 : detail === 'high' ? 1300 : 900;
        const temperature = tone === 'direct' ? 0.4 : tone === 'professional' ? 0.5 : tone === 'calm' ? 0.45 : 0.7;
        const messages = history.map(m => ({
            role: m.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: m.content }]
        }));
        const payload = {
            contents: messages,
            systemInstruction: { parts: [{ text: systemContext }] },
            generationConfig: { temperature, topK: 40, topP: 0.95, maxOutputTokens }
        };
        const r = await axios.post(GEMINI_URL, payload, {
            headers: { 'Content-Type': 'application/json' },
            timeout: HTTP_CLIENT_TIMEOUT_MS
        });
        return r.data?.candidates?.[0]?.content?.parts?.[0]?.text || null;
    } catch(e) {
        console.error('Gemini API:', e.response?.data?.error?.message || e.message);
        return null;
    }
}

async function processAppointmentFromAI(tenantId, phone, aiResponse) {
    const tenantData = getTenantData(tenantId);
    const keywords = ['agendamento confirmado','consulta agendada','agendado com sucesso',
        'sua consulta foi marcada','confirmei seu agendamento','agendamento realizado',
        'sua consulta está confirmada','marcado para','agendada para',
        'consulta confirmada','agendamento efetuado'];
    if (!keywords.some(k => aiResponse.toLowerCase().includes(k))) return;

    console.log(`[${tenantId}] Confirmação detectada, extraindo dados...`);
    try {
        const extractPrompt = `Analise o texto de confirmação e extraia os dados em JSON puro (sem markdown, sem blocos de código).

Texto: "${aiResponse}"

Retorne EXATAMENTE neste formato:
{"date":"DD/MM/YYYY","time":"HH:MM","doctor":"nome ou null","procedure":"tipo ou null","patientName":"nome ou null"}

Se não conseguir extrair um campo use null. Data em DD/MM/YYYY, hora em HH:MM (24h).`;

        const payload = {
            contents: [{ role: 'user', parts: [{ text: extractPrompt }] }],
            generationConfig: { temperature: 0.1, maxOutputTokens: 256 }
        };
        const r = await axios.post(GEMINI_URL, payload, {
            headers: { 'Content-Type': 'application/json' },
            timeout: HTTP_CLIENT_TIMEOUT_MS
        });
        let raw = r.data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '';
        raw = raw.replace(/```json\n?/g,'').replace(/```\n?/g,'').trim();

        let extracted;
        try { extracted = JSON.parse(raw); } catch(e) {
            console.warn(`[${tenantId}] JSON inválido:`, raw);
            return;
        }

        if (!extracted.date || !extracted.time) return;
        if (!/^\d{2}\/\d{2}\/\d{4}$/.test(extracted.date) || !/^\d{2}:\d{2}$/.test(extracted.time)) return;
        const durationMin = getProcedureDurationMinutes(tenantData, extracted.procedure || 'Avaliacao');
        if (!isMinNoticeSatisfied(tenantData, extracted.date, extracted.time)) {
            console.warn(`[${tenantId}] Horário não atende antecedência mínima`);
            return;
        }
        if (!isSlotInsideWorkingHours(tenantData, extracted.date, extracted.time, durationMin)) {
            console.warn(`[${tenantId}] Horário fora da jornada`);
            return;
        }
        if (checkAppointmentConflict(tenantData, extracted.date, extracted.time, durationMin)) {
            console.warn(`[${tenantId}] Conflito de horário`);
            return;
        }

        const cleanPhone = phone.replace(/@c\.us$/, '');
        let patient = tenantData.patients.find(p => p.phone === cleanPhone || p.phone === phone);
        let patientName = extracted.patientName || patient?.name || `Paciente ${cleanPhone.slice(-4)}`;
        let doctor = extracted.doctor && extracted.doctor !== 'null' ?
            extracted.doctor
            : (tenantData.employees.filter(e => e.active !== false)[0]?.name || 'A definir');

        const procedureName = extracted.procedure && extracted.procedure !== 'null' ? extracted.procedure : 'Avaliacao';
        const procedureDef = getProcedureDefinition(tenantData, procedureName);
        const doctorEmployee = (tenantData.employees || []).find(e => normalizeProcedureName(e.name) === normalizeProcedureName(doctor));
        const appointment = {
            id: uuidv4(),
            date: extracted.date,
            time: extracted.time,
            patientName,
            phone: cleanPhone,
            doctor,
            procedure: procedureDef?.nome_procedimento || procedureName,
            notes: 'Agendamento via IA (WhatsApp)',
            status: tenantData.config?.autoConfirmAppointments !== false ? 'Confirmado' : 'Agendado',
            durationMin,
            createdBy: 'ai',
            createdAt: new Date().toISOString(),
            dentista_id: doctorEmployee?.id || null,
            requer_retorno: procedureDef?.requer_retorno === true,
            dias_retorno_sugerido: Number(procedureDef?.dias_retorno_sugerido || 0) || 0,
            ativa_fluxo_pos_consulta: procedureDef?.ativa_fluxo_pos_consulta === true,
            retorno_agendado: false
        };

        tenantData.appointments.push(appointment);

        // Upsert paciente
        if (!patient) {
            patient = {
                id: uuidv4(),
                phone: cleanPhone,
                name: patientName,
                totalAppointments: 0,
                firstAppointment: extracted.date,
                active: true,
                anamnese: '',
                observacoes_clinicas: '',
                medicacao_pos_consulta: '',
                status_tratamento: 'avaliacao',
                retorno_recomendado_em: null,
                createdAt: new Date().toISOString()
            };
            tenantData.patients.push(patient);
        }
        patient.name = patientName;
        if (appointment.dentista_id) patient.dentista_id = appointment.dentista_id;
        patient.totalAppointments = (patient.totalAppointments || 0) + 1;
        patient.lastAppointment   = extracted.date;

        saveDB();
        emitScopedAppointmentEvent(tenantId, 'appointment_created', appointment);
        emitRoleScopedNotification(tenantId, {
            tenantId, type: 'ai_appointment',
            title: 'Novo Agendamento via IA',
            body: `${patientName} - ${extracted.date} às ${extracted.time} com ${doctor}`,
            appointment
        }, {
            includeAssignedDentist: true,
            appointment
        });
        console.log(`[${tenantId}] Agendamento IA: ${patientName} ${extracted.date} ${extracted.time}`);
    } catch(e) {
        console.error(`[${tenantId}] processAppointmentFromAI:`, e.message);
    }
}

async function sendTrackedBotMessage(tenantId, from, client, text, options) {
    const opts = options || {};
    const tenantData = getTenantData(tenantId);
    const finalText = opts.skipStyle ? String(text || '') : applyStaticBotStyle(tenantData, text);
    await enqueueWASend(tenantId, client, from, finalText, { source: 'bot' });
    const botMsg = appendChatMessage(tenantId, from, finalText, 'bot', new Date().toISOString());
    emitLiveChatMessage(tenantId, {
        tenantId,
        from: botMsg?.phone || normalizeChatPhone(from),
        text: finalText,
        role: 'bot',
        timestamp: botMsg?.timestamp || new Date().toISOString()
    });
}

function hasReportedPain(text) {
    const t = normalizeIntentText(text);
    if (!t) return false;
    if (isNegative(t)) return false;
    if (/(nao|não)\s+(estou|tenho)\s+com\s+dor/.test(t)) return false;
    return /(dor|doendo|doi|dói|inchaco|incha|sangramento|sensibilidade)/.test(t) || isAffirmative(t);
}

function pickAutomaticReturnSlot(tenantData, daysSuggested) {
    const slots = findNextAvailableSlots(tenantData, { daysAhead: 60, maxSlots: 80, procedure: 'Manutencao' });
    if (!slots.length) return null;
    const minDate = new Date();
    minDate.setHours(0, 0, 0, 0);
    minDate.setDate(minDate.getDate() + Math.max(0, Number(daysSuggested) || 0));
    return slots.find((slot) => {
        const slotDate = parseBRDate(slot.date);
        if (!slotDate) return false;
        slotDate.setHours(0, 0, 0, 0);
        return slotDate.getTime() >= minDate.getTime();
    }) || slots[0];
}

function queuePostConsultationFlow(tenantId, tenantData, appointment, options) {
    const apt = appointment || {};
    const previousStatus = String(options?.previousStatus || '').toLowerCase();
    const currentStatus = String(apt.status || '').toLowerCase();
    if (previousStatus === 'realizado' || currentStatus !== 'realizado') return;
    const procedureDef = getProcedureDefinition(tenantData, apt.procedure);
    const flowActive = apt.ativa_fluxo_pos_consulta === true || !!procedureDef?.ativa_fluxo_pos_consulta;
    if (!flowActive) return;

    const phone = normalizeChatPhone(apt.phone);
    if (!phone) return;
    const patient = (tenantData.patients || []).find((p) => normalizeChatPhone(p.phone) === phone) || null;
    const dentistName = apt.doctor || options?.dentistName || 'sua dentista';
    const requiresReturn = apt.requer_retorno === true || !!procedureDef?.requer_retorno;
    const daysSuggested = Number(apt.dias_retorno_sugerido || procedureDef?.dias_retorno_sugerido || 0) || 0;

    let createdReturn = null;
    if (requiresReturn) {
        const slot = pickAutomaticReturnSlot(tenantData, daysSuggested);
        if (slot) {
            createdReturn = {
                id: uuidv4(),
                date: slot.date,
                time: slot.time,
                patientName: apt.patientName || patient?.name || `Paciente ${phone.slice(-4)}`,
                phone,
                doctor: apt.doctor || patient?.dentista_nome || 'A definir',
                dentista_id: apt.dentista_id || patient?.dentista_id || null,
                procedure: 'Manutencao',
                notes: `Retorno automatico pos-consulta (${apt.procedure || 'procedimento odontologico'})`,
                status: 'Agendado',
                durationMin: getProcedureDurationMinutes(tenantData, 'Manutencao'),
                createdBy: 'system',
                createdAt: new Date().toISOString(),
                isAutomaticReturn: true,
                sourceAppointmentId: apt.id
            };
            tenantData.appointments.push(createdReturn);
            apt.retorno_agendado = true;
            if (patient) {
                patient.retorno_recomendado_em = slot.date;
                patient.status_tratamento = patient.status_tratamento || 'em_tratamento';
            }
        }
    }

    tenantData.postConsultationContexts[phone] = {
        appointmentId: apt.id,
        returnAppointmentId: createdReturn?.id || null,
        procedure: apt.procedure || procedureDef?.nome_procedimento || 'procedimento odontologico',
        createdAt: new Date().toISOString(),
        medication: String(patient?.medicacao_pos_consulta || '').trim()
    };
    tenantData.postConsultationLogs.unshift({
        id: uuidv4(),
        phone,
        appointmentId: apt.id,
        procedure: tenantData.postConsultationContexts[phone].procedure,
        createdAt: new Date().toISOString(),
        returnAppointmentId: createdReturn?.id || null
    });
    if (tenantData.postConsultationLogs.length > 1000) {
        tenantData.postConsultationLogs = tenantData.postConsultationLogs.slice(0, 1000);
    }
    saveDB();
    if (createdReturn) {
        emitScopedAppointmentEvent(tenantId, 'appointment_created', createdReturn);
    }

    const msgParts = [
        `Pos-consulta de ${apt.procedure || 'tratamento odontologico'} finalizada com sucesso.`,
        `Oi, ${apt.patientName || patient?.name || 'paciente'}! Tudo bem?`,
        'Voce esta com dor ou sensibilidade apos o procedimento? Responda com "sim" ou "nao".'
    ];
    if (tenantData.postConsultationContexts[phone].medication) {
        msgParts.push(`Lembrete de medicacao: ${tenantData.postConsultationContexts[phone].medication}.`);
    }
    if (createdReturn) {
        msgParts.push(`Retorno preventivo agendado automaticamente para ${createdReturn.date} as ${createdReturn.time} com ${dentistName}.`);
    }
    const client = whatsappClients[tenantId];
    if (!client) return;
    sendTrackedBotMessage(tenantId, `${phone}@c.us`, client, msgParts.join('\n')).catch(() => {});
}

async function processPostConsultationReply(tenantId, tenantData, from, text, client) {
    const phone = normalizeChatPhone(from);
    const ctx = tenantData.postConsultationContexts?.[phone];
    if (!ctx) return false;

    const normalized = normalizeIntentText(text);
    if (!normalized) return false;
    if (!hasReportedPain(normalized) && !isNegative(normalized)) {
        await sendTrackedBotMessage(tenantId, from, client, 'Entendido. Para eu finalizar esse acompanhamento, responda apenas "sim" (com dor) ou "nao" (sem dor).');
        return true;
    }

    if (hasReportedPain(normalized)) {
        tenantData.handoffs[phone] = { active: true, since: new Date().toISOString(), by: 'pos_consulta_dor' };
        delete tenantData.postConsultationContexts[phone];
        saveDB();
        emitRoleScopedNotification(tenantId, {
            tenantId,
            type: 'post_consultation_pain',
            title: 'Paciente reportou dor no pos-consulta',
            body: `${phone} reportou dor apos procedimento odontologico`
        });
        await sendTrackedBotMessage(
            tenantId,
            from,
            client,
            'Obrigada por avisar. Vou priorizar seu atendimento e encaminhar agora para a equipe clinica avaliar sua dor.'
        );
        return true;
    }

    delete tenantData.postConsultationContexts[phone];
    saveDB();
    await sendTrackedBotMessage(
        tenantId,
        from,
        client,
        'Perfeito, fico feliz em saber. Seguimos monitorando seu tratamento odontologico. Se precisar, responda esta conversa a qualquer momento.'
    );
    return true;
}

function getNearestOpenAppointmentByPhone(tenantData, fromRaw) {
    const phone = normalizeChatPhone(fromRaw);
    const parseTs = (a) => (parseBRDateTime(a.date, a.time) || new Date(0)).getTime();
    return (tenantData.appointments || [])
        .filter(a => normalizeChatPhone(a.phone) === phone)
        .filter(a => !['cancelado', 'realizado', 'concluido'].includes(String(a.status || '').toLowerCase()))
        .sort((a, b) => parseTs(a) - parseTs(b))[0] || null;
}

async function processReminderOrRebookReply(tenantId, tenantData, from, text, client) {
    ensureTenantAutomationData(tenantData);
    const phone = normalizeChatPhone(from);
    const t = normalizeIntentText(text);
    const reminderCtx = tenantData.reminderContexts[phone];
    if (reminderCtx && ['1', '2', 'confirmar', 'cancelar'].includes(t)) {
        const apt = (tenantData.appointments || []).find(a => a.id === reminderCtx.appointmentId);
        if (!apt) {
            delete tenantData.reminderContexts[phone];
            saveDB();
            return false;
        }
        if (t === '1' || t === 'confirmar') {
            apt.status = 'Confirmado';
            apt.confirmedAt = new Date().toISOString();
            delete tenantData.reminderContexts[phone];
            saveDB();
            emitScopedAppointmentEvent(tenantId, 'appointment_updated', apt);
            await sendTrackedBotMessage(tenantId, from, client, `Consulta confirmada com sucesso para ${apt.date} às ${apt.time}.`);
            return true;
        }
        apt.status = 'Cancelado';
        apt.cancelledAt = new Date().toISOString();
        const options = findNextAvailableSlots(tenantData, { daysAhead: 14, maxSlots: 5, procedure: apt.procedure || 'Avaliacao' });
        tenantData.rebookingContexts[phone] = { appointmentId: apt.id, options, createdAt: new Date().toISOString() };
        delete tenantData.reminderContexts[phone];
        saveDB();
        emitScopedAppointmentEvent(tenantId, 'appointment_updated', apt);
        emitRoleScopedNotification(tenantId, {
            tenantId,
            type: 'appointment_canceled_ai',
            title: 'Consulta cancelada automaticamente',
            body: `${apt.patientName || phone} cancelou ${apt.date} ${apt.time}`
        }, {
            includeAssignedDentist: true,
            appointment: apt
        });
        if (!options.length) {
            await sendTrackedBotMessage(tenantId, from, client, 'Cancelamento realizado. No momento não encontrei horários para reagendamento. Deseja falar com atendente?');
            return true;
        }
        const msg = [
            'Cancelamento realizado. Podemos reagendar agora.',
            'Responda com o número do novo horário:',
            ...options.map((s, i) => `${i + 1}) ${s.date} às ${s.time}`),
            'Ou responda "menu" para voltar ao menu principal.'
        ].join('\n');
        await sendTrackedBotMessage(tenantId, from, client, msg);
        return true;
    }

    const rbCtx = tenantData.rebookingContexts[phone];
    if (rbCtx && /^\d+$/.test(t)) {
        const idx = Number(t) - 1;
        const slot = rbCtx.options?.[idx];
        if (!slot) {
            await sendTrackedBotMessage(tenantId, from, client, 'Opção inválida. Envie um número da lista de horários.');
            return true;
        }
        const apt = (tenantData.appointments || []).find(a => a.id === rbCtx.appointmentId);
        if (!apt) {
            delete tenantData.rebookingContexts[phone];
            saveDB();
            return false;
        }
        const durationMin = getProcedureDurationMinutes(tenantData, apt.procedure || 'Avaliacao');
        if (checkAppointmentConflict(tenantData, slot.date, slot.time, durationMin, apt.id)) {
            await sendTrackedBotMessage(tenantId, from, client, 'Esse horário acabou de ficar indisponível. Envie "menu" para novas opções.');
            return true;
        }
        apt.date = slot.date;
        apt.time = slot.time;
        apt.status = tenantData.config?.autoConfirmAppointments !== false ? 'Confirmado' : 'Agendado';
        apt.rebookedAt = new Date().toISOString();
        apt.durationMin = durationMin;
        delete tenantData.rebookingContexts[phone];
        saveDB();
        emitScopedAppointmentEvent(tenantId, 'appointment_updated', apt);
        emitRoleScopedNotification(tenantId, {
            tenantId,
            type: 'appointment_rebooked_ai',
            title: 'Consulta reagendada automaticamente',
            body: `${apt.patientName || phone} => ${apt.date} ${apt.time}`
        }, {
            includeAssignedDentist: true,
            appointment: apt
        });
        await sendTrackedBotMessage(tenantId, from, client, `Reagendamento concluído: ${apt.date} às ${apt.time}.`);
        return true;
    }

    if (rbCtx && t === 'menu') {
        delete tenantData.rebookingContexts[phone];
        saveDB();
        return false;
    }

    return false;
}

async function handleIncomingMessage(tenantId, message) {
    try {
        const tenantData = getTenantData(tenantId);
        const client     = whatsappClients[tenantId];
        if (!client) return;
        ensureTenantAutomationData(tenantData);

        // Evita respostas duplicadas quando o mesmo evento chega mais de uma vez
        const msgId =
            message?.id?._serialized ||
            `${tenantId}:${message?.from || ''}:${message?.timestamp || ''}:${message?.body || ''}`;
        if (msgId) {
            const nowMs = Date.now();
            const seenAt = processedIncomingMessages.get(msgId);
            if (seenAt && (nowMs - seenAt) < 10 * 60 * 1000) return;
            processedIncomingMessages.set(msgId, nowMs);

            // Limpeza simples para evitar crescimento infinito
            if (processedIncomingMessages.size > 5000) {
                const cutoff = nowMs - 10 * 60 * 1000;
                for (const [k, v] of processedIncomingMessages.entries()) {
                    if (v < cutoff) processedIncomingMessages.delete(k);
                }
            }
        }

        const from = message.from;
        const rawText = String(message.body || '').trim();
        const text = redactSensitiveText(rawText);
        if (message.fromMe) return;
        if (from === 'status@broadcast' || from.includes('broadcast')) return;
        if (from.includes('@g.us')) return;
        const key = `${tenantId}:${from}`;
        const phone = normalizeChatPhone(from);

        if (message.hasMedia) {
            try {
                await handleIncomingWhatsappMedia(tenantId, tenantData, message, phone);
            } catch (error) {
                logWarn(`[${tenantId}] falha ao processar arquivo WhatsApp`, error?.message || error);
            }
        }

        if (!rawText) return;
        recordInboundSeen(tenantId, from, rawText.length);

        // -- Bot mode check -------------------------------------
        const botMode = tenantData?.botMode || (tenantData?.botActive ? 'hours' : 'off');
        if (botMode === 'off' || !tenantData?.botActive) return;

        let userPersisted = false;
        const persistIncomingUser = () => {
            if (userPersisted) return;
            if (!conversationHistory[key]) conversationHistory[key] = [];
            conversationHistory[key].push({ role: 'user', content: text, timestamp: new Date().toISOString() });
            if (conversationHistory[key].length > 20) conversationHistory[key] = conversationHistory[key].slice(-20);
            const userMsg = appendChatMessage(tenantId, from, text, 'user', new Date().toISOString());
            if (funnelModule?.conversationService?.recordMessage) {
                funnelModule.conversationService.recordMessage(tenantData, {
                    phone,
                    content: text,
                    role: 'user',
                    timestamp: userMsg?.timestamp || new Date().toISOString()
                });
            }
            emitLiveChatMessage(tenantId, {
                tenantId,
                from: userMsg?.phone || phone,
                text,
                role: 'user',
                timestamp: userMsg?.timestamp || new Date().toISOString()
            });
            userPersisted = true;
        };

        const menuText = [
            'Menu principal:',
            '1) Agendar consulta',
            '2) Valores e formas de atendimento',
            '3) Tirar dúvida',
            '4) Falar com atendente humano'
        ].join('\n');

        const intent = detectBasicIntent(rawText);

        // Handoff humano ativo para este número: apenas repassa para painel
        if (tenantData.handoffs[phone]?.active) {
            persistIncomingUser();
            saveDB();
            emitRoleScopedNotification(tenantId, {
                tenantId,
                type: 'handoff_message',
                title: 'Mensagem em atendimento humano',
                body: `${phone} enviou nova mensagem`
            });
            return;
        }

        // Onboarding inicial obrigatório antes de seguir para a IA
        const onboarding = await processOnboardingFlow(tenantId, tenantData, from, rawText, client);
        if (onboarding.handled) {
            persistIncomingUser();
            saveDB();
            return;
        }

        // Fluxo de confirmação/cancelamento/reagendamento de lembrete 24h
        if (await processReminderOrRebookReply(tenantId, tenantData, from, rawText, client)) {
            persistIncomingUser();
            saveDB();
            return;
        }

        if (await processPostConsultationReply(tenantId, tenantData, from, rawText, client)) {
            persistIncomingUser();
            return;
        }

        if (intent === 'confirm') {
            persistIncomingUser();
            const confirmed = await autoConfirmAppointment(tenantId, tenantData, phone);
            if (confirmed) {
                const response = `Perfeito! Sua consulta de ${confirmed.date} as ${confirmed.time} esta confirmada. Te esperamos!`;
                await sendTrackedBotMessage(tenantId, from, client, response);
                saveDB();
                return;
            }
        }

        const fileCtx = tenantData.funnelFileRequestContexts[phone];
        if (fileCtx && funnelModule?.scheduler) {
            const ctxAge = Date.now() - new Date(fileCtx.createdAt || 0).getTime();
            if (ctxAge > 2 * 3600000) {
                delete tenantData.funnelFileRequestContexts[phone];
            } else if (fileCtx.mode === 'consent') {
                if (isAffirmative(rawText)) {
                    recordPatientFileConsent(tenantData, fileCtx.patientId, fileCtx.fileId, null);
                    try {
                        const mockReq = { tenantData, tenantId, actor: { userId: 'system' } };
                        const scheduled = funnelModule.scheduler.scheduleSend(mockReq, {
                            patient_id: fileCtx.patientId,
                            file_id: fileCtx.fileId,
                            scheduled_at: new Date().toISOString(),
                            generate_by_ai: true
                        });
                        await funnelModule.scheduler.sendScheduledItem(tenantId, tenantData, scheduled, { actorId: 'system' });
                        await sendTrackedBotMessage(tenantId, from, client, 'Perfeito. Estou enviando o arquivo agora.');
                    } catch (e) {
                        await sendTrackedBotMessage(tenantId, from, client, 'Nao consegui enviar o arquivo agora. Nossa equipe vai te ajudar em seguida.');
                    }
                } else if (isNegative(rawText)) {
                    await sendTrackedBotMessage(tenantId, from, client, 'Tudo bem. Se precisar, posso enviar quando voce quiser.');
                }
                delete tenantData.funnelFileRequestContexts[phone];
                saveDB();
                return;
            } else if (fileCtx.mode === 'confirm') {
                if (isAffirmative(rawText)) {
                    try {
                        const mockReq = { tenantData, tenantId, actor: { userId: 'system' } };
                        const scheduled = funnelModule.scheduler.scheduleSend(mockReq, {
                            patient_id: fileCtx.patientId,
                            file_id: fileCtx.fileId,
                            scheduled_at: new Date().toISOString(),
                            generate_by_ai: true
                        });
                        await funnelModule.scheduler.sendScheduledItem(tenantId, tenantData, scheduled, { actorId: 'system' });
                        await sendTrackedBotMessage(tenantId, from, client, 'Arquivo enviado. Se precisar de mais alguma coisa, estou aqui.');
                    } catch (e) {
                        if (String(e.message || '').toLowerCase().includes('consentimento')) {
                            tenantData.funnelFileRequestContexts[phone] = {
                                mode: 'consent',
                                patientId: fileCtx.patientId,
                                fileId: fileCtx.fileId,
                                createdAt: new Date().toISOString()
                            };
                            await sendTrackedBotMessage(tenantId, from, client, 'Preciso do seu consentimento para enviar este arquivo. Posso enviar? 1) Sim 2) Nao');
                        } else {
                            await sendTrackedBotMessage(tenantId, from, client, 'Nao consegui enviar o arquivo agora. Vou acionar a equipe.');
                        }
                    }
                } else if (isNegative(rawText)) {
                    await sendTrackedBotMessage(tenantId, from, client, 'Certo. Se precisar de outro arquivo, e so me falar.');
                }
                delete tenantData.funnelFileRequestContexts[phone];
                saveDB();
                return;
            } else if (fileCtx.mode === 'select' && /^\d+$/.test(rawText)) {
                const idx = Number(rawText) - 1;
                const candidate = fileCtx.candidates?.[idx];
                if (!candidate) {
                    await sendTrackedBotMessage(tenantId, from, client, 'Opcao invalida. Responda com o numero do arquivo.');
                    return;
                }
                try {
                    const mockReq = { tenantData, tenantId, actor: { userId: 'system' } };
                    const scheduled = funnelModule.scheduler.scheduleSend(mockReq, {
                        patient_id: fileCtx.patientId,
                        file_id: candidate.id,
                        scheduled_at: new Date().toISOString(),
                        generate_by_ai: true
                    });
                    await funnelModule.scheduler.sendScheduledItem(tenantId, tenantData, scheduled, { actorId: 'system' });
                    await sendTrackedBotMessage(tenantId, from, client, 'Arquivo enviado. Se precisar de mais alguma coisa, estou aqui.');
                } catch (e) {
                    if (String(e.message || '').toLowerCase().includes('consentimento')) {
                        tenantData.funnelFileRequestContexts[phone] = {
                            mode: 'consent',
                            patientId: fileCtx.patientId,
                            fileId: candidate.id,
                            createdAt: new Date().toISOString()
                        };
                        await sendTrackedBotMessage(tenantId, from, client, 'Preciso do seu consentimento para enviar este arquivo. Posso enviar? 1) Sim 2) Nao');
                    } else {
                        await sendTrackedBotMessage(tenantId, from, client, 'Nao consegui enviar o arquivo agora. Vou acionar a equipe.');
                    }
                }
                delete tenantData.funnelFileRequestContexts[phone];
                saveDB();
                return;
            }
        }

        if (funnelModule?.fileSearchService && detectFileRequest(rawText)) {
            const intentFile = detectFileRequest(rawText);
            if (intentFile) {
                const clinicAllow = tenantData.funnelSettings?.allowAiFileRead === true;
                const search = await funnelModule.fileSearchService.searchFiles(tenantId, intentFile.query, {
                    tenantData,
                    forAI: true,
                    clinicAllowAI: clinicAllow,
                    actorRole: 'ia',
                    actorName: 'funnel-bot',
                    queryText: intentFile.query
                });
                if (!clinicAllow) {
                    await sendTrackedBotMessage(tenantId, from, client, 'No momento nao posso acessar arquivos da clinica. Vou solicitar liberacao a equipe.');
                    return;
                }
                if (!search.results?.length) {
                    await sendTrackedBotMessage(tenantId, from, client, 'Nao encontrei este arquivo. Posso criar um documento generico ou acionar a equipe?');
                    return;
                }
                const candidates = search.results.slice(0, 3);
                const patient = (tenantData.patients || []).find(p => normalizeChatPhone(p.phone) === phone) || null;
                if (candidates.length === 1 || (candidates[0].score || 0) >= 0.75) {
                    const file = candidates[0];
                    tenantData.funnelFileRequestContexts[phone] = {
                        mode: 'confirm',
                        patientId: patient?.id || null,
                        fileId: file.id,
                        createdAt: new Date().toISOString()
                    };
                    await sendTrackedBotMessage(tenantId, from, client, `Encontrei este arquivo: ${file.originalName}. Quer que eu envie agora?\n1) Sim\n2) Nao`);
                } else {
                    tenantData.funnelFileRequestContexts[phone] = {
                        mode: 'select',
                        patientId: patient?.id || null,
                        candidates: candidates.map(c => ({ id: c.id, originalName: c.originalName })),
                        createdAt: new Date().toISOString()
                    };
                    const options = candidates.map((c, i) => `${i + 1}) ${c.originalName}`).join('\n');
                    await sendTrackedBotMessage(tenantId, from, client, `Encontrei alguns arquivos. Qual deles voce quer?\n${options}`);
                }
                saveDB();
                return;
            }
        }

        // Menu interativo (número + texto aproximado)
        if (intent === 'human' || rawText === '4') {
            persistIncomingUser();
            tenantData.handoffs[phone] = { active: true, since: new Date().toISOString(), by: 'bot_request' };
            saveDB();
            emitRoleScopedNotification(tenantId, {
                tenantId,
                type: 'handoff_started',
                title: 'Paciente solicitou atendente humano',
                body: `${phone} pediu transferência para equipe`
            });
            await sendTrackedBotMessage(tenantId, from, client, 'Perfeito. Encaminhei você para um atendente humano agora.');
            return;
        }

        if (intent === 'menu' || intent === 'greeting') {
            persistIncomingUser();
            await sendTrackedBotMessage(tenantId, from, client, `Olá! ${menuText}`);
            saveDB();
            return;
        }

        if (intent === 'schedule' || rawText === '1') {
            persistIncomingUser();
            const options = findNextAvailableSlots(tenantData, { daysAhead: 14, maxSlots: 6, procedure: 'Avaliacao' });
            tenantData.scheduleContexts[phone] = { options, createdAt: new Date().toISOString() };
            if (!options.length) {
                await sendTrackedBotMessage(tenantId, from, client, 'No momento não há horários livres na agenda. Quer falar com atendente?');
            } else {
                const msg = [
                    'Perfeito. Estes são os próximos horários disponíveis:',
                    ...options.map((s, i) => `${i + 1}) ${s.date} às ${s.time}`),
                    'Responda com o número do horário desejado.'
                ].join('\n');
                await sendTrackedBotMessage(tenantId, from, client, msg);
            }
            saveDB();
            return;
        }

        if (intent === 'pricing' || rawText === '2') {
            persistIncomingUser();
            await sendTrackedBotMessage(tenantId, from, client, 'Claro. Posso te explicar valores e opções de atendimento. Se quiser, também posso te encaminhar para um atendente humano (digite 4).');
            saveDB();
            return;
        }

        if (rawText === '3') {
            persistIncomingUser();
            await sendTrackedBotMessage(tenantId, from, client, 'Perfeito. Me envie sua dúvida que eu respondo agora.');
            saveDB();
            return;
        }

        if (tenantData.scheduleContexts[phone] && /^\d+$/.test(rawText)) {
            persistIncomingUser();
            const idx = Number(rawText) - 1;
            const slot = tenantData.scheduleContexts[phone].options?.[idx];
            if (!slot) {
                await sendTrackedBotMessage(tenantId, from, client, 'Opção inválida. Envie um número da lista.');
                return;
            }
            const durationMin = getProcedureDurationMinutes(tenantData, 'Avaliacao');
            if (checkAppointmentConflict(tenantData, slot.date, slot.time, durationMin)) {
                await sendTrackedBotMessage(tenantId, from, client, 'Esse horário acabou de ser ocupado. Envie "1" para ver novos horários.');
                return;
            }
            const cleanPhone = phone;
            let patient = tenantData.patients.find(p => normalizeChatPhone(p.phone) === cleanPhone);
            const patientName = patient?.name || `Paciente ${cleanPhone.slice(-4)}`;
            const doctor = (tenantData.employees || []).find(e => e.active !== false)?.name || 'A definir';
            const procedureDef = getProcedureDefinition(tenantData, 'Avaliacao');
            const doctorEmployee = (tenantData.employees || []).find(e => normalizeProcedureName(e.name) === normalizeProcedureName(doctor));
            const apt = {
                id: uuidv4(),
                date: slot.date,
                time: slot.time,
                patientName,
                phone: cleanPhone,
                doctor,
                procedure: procedureDef?.nome_procedimento || 'Avaliacao',
                notes: 'Agendamento via menu interativo',
                durationMin,
                status: tenantData.config?.autoConfirmAppointments !== false ? 'Confirmado' : 'Agendado',
                createdBy: 'ai',
                createdAt: new Date().toISOString(),
                dentista_id: doctorEmployee?.id || null,
                requer_retorno: procedureDef?.requer_retorno === true,
                dias_retorno_sugerido: Number(procedureDef?.dias_retorno_sugerido || 0) || 0,
                ativa_fluxo_pos_consulta: procedureDef?.ativa_fluxo_pos_consulta === true,
                retorno_agendado: false
            };
            tenantData.appointments.push(apt);
            if (!patient) {
                patient = {
                    id: uuidv4(),
                    phone: cleanPhone,
                    name: patientName,
                    totalAppointments: 0,
                    firstAppointment: slot.date,
                    active: true,
                    anamnese: '',
                    observacoes_clinicas: '',
                    medicacao_pos_consulta: '',
                    status_tratamento: 'avaliacao',
                    retorno_recomendado_em: null
                };
                tenantData.patients.push(patient);
            }
            if (apt.dentista_id) patient.dentista_id = apt.dentista_id;
            patient.totalAppointments = (patient.totalAppointments || 0) + 1;
            patient.lastAppointment = slot.date;
            delete tenantData.scheduleContexts[phone];
            saveDB();
            emitScopedAppointmentEvent(tenantId, 'appointment_created', apt);
            await sendTrackedBotMessage(tenantId, from, client, `Agendamento confirmado: ${slot.date} às ${slot.time}.`);
            return;
        }

        if (intent === 'cancel' || intent === 'reschedule') {
            persistIncomingUser();
            const apt = getNearestOpenAppointmentByPhone(tenantData, from);
            if (!apt) {
                await sendTrackedBotMessage(tenantId, from, client, 'Não encontrei consulta ativa para este número. Se quiser, envio o menu de agendamento.');
                saveDB();
                return;
            }
            if (intent === 'cancel') {
                apt.status = 'Cancelado';
                apt.cancelledAt = new Date().toISOString();
                const options = findNextAvailableSlots(tenantData, { daysAhead: 14, maxSlots: 5, procedure: apt.procedure || 'Avaliacao' });
                tenantData.rebookingContexts[phone] = { appointmentId: apt.id, options, createdAt: new Date().toISOString() };
                emitScopedAppointmentEvent(tenantId, 'appointment_updated', apt);
                emitRoleScopedNotification(tenantId, {
                    tenantId,
                    type: 'appointment_canceled_ai',
                    title: 'Consulta cancelada automaticamente',
                    body: `${apt.patientName || phone} cancelou ${apt.date} ${apt.time}`
                }, {
                    includeAssignedDentist: true,
                    appointment: apt
                });
                if (!options.length) {
                    await sendTrackedBotMessage(tenantId, from, client, 'Sua consulta foi cancelada e o horário já foi liberado. No momento não há horários para reagendamento.');
                } else {
                    const msg = [
                        'Sua consulta foi cancelada e o horário já foi liberado.',
                        'Para reagendar, responda com o número:',
                        ...options.map((s, i) => `${i + 1}) ${s.date} às ${s.time}`)
                    ].join('\n');
                    await sendTrackedBotMessage(tenantId, from, client, msg);
                }
                saveDB();
                return;
            }
            const options = findNextAvailableSlots(tenantData, { daysAhead: 14, maxSlots: 5, procedure: apt.procedure || 'Avaliacao' });
            tenantData.rebookingContexts[phone] = { appointmentId: apt.id, options, createdAt: new Date().toISOString() };
            const msg = options.length ?
                ['Certo, vamos reagendar. Escolha um horário:', ...options.map((s, i) => `${i + 1}) ${s.date} às ${s.time}`)].join('\n')
                : 'No momento não encontrei horários para reagendamento.';
            await sendTrackedBotMessage(tenantId, from, client, msg);
            saveDB();
            return;
        }

        // Verificar limite mensal
        const limit = tenantData.monthlyLimit || PLANS[tenantData.plan||'basic']?.monthlyAttendances || 300;
        if ((tenantData.monthlyUsed || 0) >= limit) {
            console.log(`[${tenantId}] Limite mensal atingido`);
            return;
        }

        const outsideHumanHours = botMode === 'hours' && !isWithinHours(tenantData.hours);
        // Fora do horário humano: avisa de forma controlada e segue com IA para evitar loop de resposta fixa.
        if (outsideHumanHours && shouldSendAfterHoursNotice(tenantId, from)) {
            persistIncomingUser();
            const days = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sab'];
            const now = new Date();
            const dayKey = days[now.getDay()];
            const h = tenantData.hours?.[dayKey];
            const extra = h.active ?
                `Hoje o atendimento humano é de ${h.start} às ${h.end}.`
                : 'Hoje não há atendimento humano.';
            await sendTrackedBotMessage(
                tenantId,
                from,
                client,
                `${extra} Mesmo assim, posso te ajudar por aqui com agendamento e duvidas.`
            );
        }

        console.log(`[${tenantId}] Msg de ${from}: ${text}`);
        persistIncomingUser();
        saveDB();

        // Anti-spam leve (não sacrifica SLA de 2s)
        const now = Date.now();
        const timeSince = now - (lastReplyTime[key] || 0);
        if (timeSince < 350) await delay(350 - timeSince);

        // Reagir com ?
        try { await message.react('?'); } catch(e) {}

        // Chamar Gemini com ACK automático em até ~2s se houver demora
        const richContext = buildBotContext(tenantData, phone);
        const systemCtx = `${buildSystemContext(tenantData, from, { outsideHumanHours })}\n\n${richContext}`;
        let sentFastAck = false;
        const ackTimer = setTimeout(() => {
            sentFastAck = true;
            sendTrackedBotMessage(tenantId, from, client, 'Recebi sua mensagem e já estou verificando para você.')
                .catch(() => {});
        }, 1800);
        const response  = await callGeminiAPI(systemCtx, conversationHistory[key], tenantData.aiConfig || {});
        clearTimeout(ackTimer);

        if (response) {
            // Mascarar CPF na resposta da IA
            const safeResponse = response.replace(/\b(\d{3})\.\d{3}\.\d{3}-(\d{2})\b/g, '$1.***.***-$2');
            await enqueueWASend(tenantId, client, from, safeResponse, { source: 'bot' });

            try { await message.react('?'); } catch(e) {}

            conversationHistory[key].push({ role: 'assistant', content: response, timestamp: new Date().toISOString() });
            lastReplyTime[key] = Date.now();

            // Persistir + emitir resposta da IA para o painel
            const botMsg = appendChatMessage(tenantId, from, safeResponse, 'bot', new Date().toISOString());
            if (funnelModule?.conversationService?.recordMessage) {
                funnelModule.conversationService.recordMessage(tenantData, {
                    phone,
                    content: safeResponse,
                    role: 'assistant',
                    timestamp: botMsg?.timestamp || new Date().toISOString()
                });
            }
            emitLiveChatMessage(tenantId, {
                tenantId,
                from: botMsg?.phone || normalizeChatPhone(from),
                text: safeResponse,
                role: 'bot',
                timestamp: botMsg?.timestamp || new Date().toISOString()
            });

            tenantData.monthlyUsed = (tenantData.monthlyUsed || 0) + 1;
            tenantData.lastActivity = new Date().toISOString();
            saveDB();

            await processAppointmentFromAI(tenantId, from, response);
            if (sentFastAck) {
                logActivity(tenantId, 'fast_ack_sent', 'system');
            }
        } else {
            try { await message.react('??'); } catch(e) {}
        }
    } catch(e) {
        console.error(`[${tenantId}] handleIncomingMessage:`, e.message);
        if (message.from !== 'status@broadcast') {
            try { await message.react('??'); } catch(re) {}
        }
    }
}

async function initializeWhatsAppClient(tenantId, options) {
    const opts = options || {};
    if (!Client) { console.warn('[WA] whatsapp-web.js nao disponivel'); return null; }

    const state = getWAState(tenantId);
    const nowTs = Date.now();
    const minRetryMs = Number(process.env.WA_RETRY_MIN_INTERVAL_MS || 15000);
    if (state.lastInitAttemptAt && nowTs - state.lastInitAttemptAt < minRetryMs && !opts.forceNew) {
        logWarn(`[${tenantId}] WA init ignorado (throttle ${minRetryMs}ms)`);
        return whatsappClients[tenantId] || null;
    }
    state.lastInitAttemptAt = nowTs;
    const existing = whatsappClients[tenantId];

    if (existing && !opts.forceNew) {
        if (['ready', 'authenticated', 'initializing', 'qr'].includes(state.status)) {
            console.log(`[${tenantId}] Cliente WA ja existe (${state.status})`);
            return existing;
        }
    }

    if (existing) await destroyWhatsAppClient(tenantId, { keepRetries: true });

    if (!existing && !(await canCreateSession(tenantId))) {
        state.status = 'queued';
        emitWAStatus(tenantId, 'Fila de espera');
        return null;
    }

    state.status = 'initializing';
    state.qrCode = null;
    state.qrGeneratedAt = null;
    state.qrExpiresAt = null;
    state.phoneNumber = null;
    state.manualDisconnect = false;
    emitWAStatus(tenantId, 'Inicializando');

    console.log(`[${tenantId}] Inicializando WhatsApp...`);
    const resolvedExecutablePath = resolvePuppeteerExecutablePath();
    if (!resolvedExecutablePath) {
        logWarn('[WA] Nenhum Chromium/Chrome detectado. Defina PUPPETEER_EXECUTABLE_PATH para evitar falhas.');
    }
    const waClientOptions = {
        authStrategy: new LocalAuth({ clientId: tenantId, dataPath: './wa-sessions' }),
        puppeteer: {
            headless: true,
            protocolTimeout: 120000,
            args: [
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--disable-dev-shm-usage',
                '--disable-accelerated-2d-canvas',
                '--disable-gpu',
                '--no-first-run',
                '--no-zygote',
                '--disable-extensions',
                '--disable-background-networking',
                '--disable-default-apps',
                '--disable-sync',
                '--disable-translate',
                '--hide-scrollbars',
                '--metrics-recording-only',
                '--mute-audio',
                '--safebrowsing-disable-auto-update'
            ],
            timeout: 60000,
            executablePath: resolvedExecutablePath || undefined
        },
        qrMaxRetries: 3,
        restartOnAuthFail: true
    };
    const client = new Client({
        ...waClientOptions
    });

    whatsappClients[tenantId] = client;

    client.on('qr', (qr) => {
        if (whatsappClients[tenantId] !== client) return;
        state.status = 'qr';
        const generatedAt = new Date();
        const expiresAt = new Date(generatedAt.getTime() + QR_CODE_TTL_MS);
        state.qrGeneratedAt = generatedAt.toISOString();
        state.qrExpiresAt = expiresAt.toISOString();
        if (qrcodeTerminal) qrcodeTerminal.generate(qr, { small: true });
        QRCode.toDataURL(qr, (err, url) => {
            if (!err) {
                state.qrCode = url;
                emitQrCodeToChiefOnly(tenantId, url, state.qrExpiresAt);
                emitWAStatus(tenantId, 'Aguardando Leitura do QR', { qrExpiresAt: state.qrExpiresAt });
            }
        });
    });

    client.on('ready', () => {
        if (whatsappClients[tenantId] !== client) return;
        const info = client.info;
        state.status = 'ready';
        state.qrCode = null;
        state.qrGeneratedAt = null;
        state.qrExpiresAt = null;
        state.phoneNumber = info?.wid?.user || null;
        state.retries = 0;
        state.errorStreak = 0;
        state.lastError = null;
        state.lastErrorAt = null;
        registerReconnectSuccess(state);
        const td = getTenantData(tenantId);
        if (td) {
            td.lastActivity = new Date().toISOString();
            if (!td.waActivationDate) td.waActivationDate = new Date().toISOString();
            if (td.whatsappConfigured !== true) td.whatsappConfigured = true;
            saveDB();
        }
        emitWAStatus(tenantId, 'Conectado', { phoneNumber: state.phoneNumber });
        io.to(`${tenantId}:chefe`).emit('whatsapp_info', { tenantId, number: info?.wid?.user, name: info?.pushname });
    });

    client.on('authenticated', () => {
        if (whatsappClients[tenantId] !== client) return;
        state.status = 'authenticated';
        state.qrCode = null;
        state.qrGeneratedAt = null;
        state.qrExpiresAt = null;
        emitWAStatus(tenantId, 'Autenticado');
    });

    client.on('auth_failure', async (msg) => {
        if (whatsappClients[tenantId] !== client) return;
        state.status = 'error';
        emitWAStatus(tenantId, 'Falha na Autenticacao', { message: msg });
        await destroyWhatsAppClient(tenantId, { keepRetries: true });
    });

    client.on('disconnected', async (reason) => {
        if (whatsappClients[tenantId] !== client) return;
        emitWAStatus(tenantId, 'Desconectado', { reason });

        const manual = state.manualDisconnect || reason === 'LOGOUT';
        await destroyWhatsAppClient(tenantId, { keepRetries: true });

        if (!manual && state.retries < 3) {
            state.retries += 1;
            notifyWhatsAppReconnectStatus(tenantId, {
                type: 'whatsapp_reconnect_attempt',
                title: `Tentando reconectar o WhatsApp (${state.retries}/3)`,
                body: 'A conexão caiu. O sistema está tentando restabelecer automaticamente.',
                attempts: state.retries,
                priority: 'medium'
            });
            setTimeout(() => {
                initializeWhatsAppClient(tenantId, { forceNew: true, fromRetry: true })
                    .catch(e => console.error(`[${tenantId}] Retry WA:`, e.message));
            }, 10000);
            return;
        }

        if (!manual) {
            const tenantData = getTenantData(tenantId);
            state.status = 'disconnected';
            state.manualDisconnect = true;
            if (tenantData) {
                tenantData.waAutoConnect = false;
                saveDB();
            }
            notifyWhatsAppReconnectStatus(tenantId, {
                type: 'whatsapp_reconnect_failed',
                title: 'Reconexão do WhatsApp falhou',
                body: 'Após 3 tentativas sem sucesso, o WhatsApp foi desconectado. Gere um novo QR Code para reconectar.',
                attempts: state.retries || 3,
                priority: 'high'
            });
            emitWAStatus(tenantId, 'Desconectado', {
                reason,
                reconnectFailed: true,
                attempts: state.retries || 3
            });
        }
    });

    client.on('message', async (msg) => {
        try {
            if (msg.fromMe) return;
            if (msg.from === 'status@broadcast' || msg.from.includes('broadcast')) return;
            if (!msg.body?.trim()) return;
            if (msg.from.includes('@c.us')) await handleIncomingMessage(tenantId, msg);
        } catch(e) {
            console.error(`Erro [${tenantId}] message event:`, e.message);
        }
    });

    try {
        await client.initialize();
    } catch(e) {
        state.lastError = e.message || String(e);
        state.lastErrorAt = new Date().toISOString();
        state.errorStreak = (state.errorStreak || 0) + 1;
        if (whatsappClients[tenantId] === client) {
            state.status = 'error';
            emitWAStatus(tenantId, 'Erro ao Inicializar', { message: e.message });
            await destroyWhatsAppClient(tenantId, { keepRetries: true });
        }
        const msg = String(e.message || '').toLowerCase();
        if (
            msg.includes('navigating frame was detached') ||
            msg.includes('requesting main frame too early') ||
            msg.includes('session closed') ||
            msg.includes('target closed') ||
            msg.includes('page.addscripttoevaluate') ||
            msg.includes('protocol error') ||
            msg.includes('browser is already running')
        ) {
            const failure = registerReconnectFailure(state, Date.now(), WA_RECONNECT_CONFIG);
            const retryDelay = failure.delayMs;
            if (failure.circuitOpen) {
                const tenantData = getTenantData(tenantId);
                if (tenantData) {
                    tenantData.waAutoConnect = false;
                    saveDB();
                }
                logWarn(`[${tenantId}] WA circuito aberto apos ${failure.attempt} tentativas — pausa ${Math.round(WA_RECONNECT_CONFIG.circuitOpenMs / 1000)}s`);
                return null;
            }
            logWarn(`[${tenantId}] WA falha transitória — tentando reconectar em ${Math.round(retryDelay / 1000)}s`);
            setTimeout(() => {
                initializeWhatsAppClient(tenantId, { forceNew: true, fromRetry: true })
                    .catch(err => console.error(`[${tenantId}] Retry WA:`, err.message));
            }, retryDelay);
            return null;
        }
        throw e;
    }

    return client;
}

setInterval(async () => {
    for (const [tenantId, client] of Object.entries(whatsappClients)) {
        if (!client) continue;

        const pupPage = client.pupPage;
        if (!pupPage || pupPage.isClosed()) {
            logWarn(`[WA Heartbeat] ${tenantId} sem pupPage valida — removendo client invalido`);
            const tenantData = getTenantData(tenantId);
            const state = getWAState(tenantId);
            state.status = 'disconnected';
            state.qrCode = null;
            state.qrGeneratedAt = null;
            state.qrExpiresAt = null;
            if (tenantData) {
                tenantData.waAutoConnect = false;
                saveDB();
            }
            delete whatsappClients[tenantId];
            continue;
        }

        try {
            const state = await client.getState();
            if (String(state).toUpperCase() !== 'CONNECTED') {
                logWarn(`[WA Heartbeat] Sessao ${tenantId} em estado ${state} — tentando reconectar`);
                io.to(tenantId).emit('wa_status', { status: 'reconnecting', tenantId });
                try {
                    await initializeWhatsAppClient(tenantId, { forceNew: true, fromRetry: true });
                } catch (e) {
                    logError(`[WA Heartbeat] Falha na reconexao de ${tenantId}:`, { error: e.message });
                }
            }
        } catch (e) {
            logError(`[WA Heartbeat] Erro ao verificar ${tenantId}:`, { error: e.message });
            delete whatsappClients[tenantId];
        }
    }
}, WA_HEARTBEAT_INTERVAL);

function emitStats(tenantId) {
    const td  = getTenantData(tenantId);
    if (!td) return;
    const today = new Date().toLocaleDateString('pt-BR');
    const key = `${tenantId}:`;
    const stats = {
        tenantId,
        appToday: td.appointments.filter(a => a.date === today).length,
        activeChats: Object.keys(conversationHistory).filter(k => k.startsWith(key)).length,
        employees: td.employees.filter(e => e.active !== false).length,
        weekAppointments: td.appointments.filter(a => {
            const [d,m,y] = a.date.split('/').map(Number);
            return new Date(y,m-1,d) >= new Date(Date.now() - 7*86400000);
        }).length
    };
    io.to(`${tenantId}:role:${ROLE_CHEFE}`).emit('stats', stats);
    return stats;
}


// ==============================================================
// SISTEMA DE MÓDULOS
// ==============================================================
const MODULE_DEFS = {
    conversao: {
        name: 'Módulo Conversão', color: 'blue', icon: 'fa-rotate',
        features: ['Recuperação de pacientes que abandonaram','Reengajamento automático após X horas',
                   'Mensagem para pacientes inativos','Relatório de taxa de recuperação'],
        benefit: '+15% de conversão estimada'
    },
    crescimento: {
        name: 'Módulo Crescimento', color: 'green', icon: 'fa-arrow-trend-up',
        features: ['Pedido de avaliação pós-consulta automático','Campanhas para pacientes antigos',
                   'Mensagem automática de aniversário','Segmentação básica de pacientes'],
        benefit: '+20% de retenção estimada'
    },
    inteligencia: {
        name: 'Módulo Inteligência', color: 'red', icon: 'fa-brain',
        features: ['Dashboard avançado (conversão, receita, pico)','Taxa de redução de faltas',
                   'Comparativo mensal','Exportação completa de relatórios'],
        benefit: '+30% de visibilidade do negócio'
    }
};

// FIX: helpers de features por plano
function hasModule(tenantData, moduleKey) {
    return !!(tenantData?.modules?.[moduleKey]);
}

// FIX: retorna features ativas do tenant (plano base + overrides individuais)
function getTenantFeatures(tenantData) {
    const plan = PLANS[tenantData?.plan || 'basic'] || DEFAULT_PLANS.basic;
    const base = { ...(DEFAULT_PLANS[tenantData?.plan || 'basic']?.features || {}), ...(plan?.features || {}) };
    if (tenantData?.followPlan === true) return { ...base };
    const overrides = tenantData?.featureOverrides || {};
    return { ...base, ...overrides };
}

// FIX: middleware que bloqueia rota se feature não está ativa no plano do tenant
function requireFeature(featureName) {
    return (req, res, next) => {
        const features = getTenantFeatures(req.tenantData);
        if (!features[featureName]) {
            return res.status(403).json({ error: 'Funcionalidade não disponível no seu plano', feature: featureName, locked: true });
        }
        next();
    };
}

// ==============================================================
// LOGS DE ATIVIDADE
// ==============================================================
function logActivity(tenantId, action, user, details) {
    const td = getTenantData(tenantId);
    if (!td) return;
    if (!td.activityLogs) td.activityLogs = [];
    td.activityLogs.unshift({
        id: uuidv4(), action, user: user || 'system',
        details: details || null, timestamp: new Date().toISOString(),
        ip: null
    });
    // Manter apenas 500 logs por tenant
    if (td.activityLogs.length > 500) td.activityLogs = td.activityLogs.slice(0, 500);
}

// ==============================================================
// MIDDLEWARES
// ==============================================================
function resolveRoutePermission(req) {
    const route = String(req.originalUrl || req.path || '').split('?')[0].toLowerCase();
    const isWrite = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(String(req.method || '').toUpperCase());
    if (route.includes('/export')) return 'canExport';
    if ((route.startsWith('/api/audit') || route.startsWith('/api/security/logs')) && !isWrite) return 'canViewAudit';
    if (route.startsWith('/api/whatsapp/status')) return 'canManageWhatsApp';
    if (!isWrite) return null;
    if (route.startsWith('/api/employees')) return 'canManageUsers';
    if (route.startsWith('/api/whatsapp/send-message') || route.startsWith('/api/whatsapp/send-audio')) return 'canAccessLiveChat';
    if (route.startsWith('/api/whatsapp')) return 'canManageWhatsApp';
    if (route.startsWith('/api/stock') || route.startsWith('/api/materials')) return 'canManageStock';
    if (route.startsWith('/api/appointments') || route.startsWith('/api/agenda')) return 'canSchedule';
    if (route.startsWith('/api/patients')) return 'canManagePatients';
    if (route.startsWith('/api/treatments') || route.startsWith('/api/odontogram') || route.startsWith('/api/odontograma')) return 'canEditClinical';
    if (route.startsWith('/api/ai') || route.startsWith('/api/prompt')) return 'canManageAI';
    if (route.startsWith('/api/config') || route.startsWith('/api/clinic') || route.startsWith('/api/procedures') || route.startsWith('/api/security/settings')) return 'canManageSettings';
    return null;
}

function validateTenant(req, res, next) {
    const path = String(req.originalUrl || req.path || '').split('?')[0];
    if (
        path.startsWith('/api/public') ||
        path.startsWith('/public') ||
        path.startsWith('/api/reviews/public') ||
        path.startsWith('/api/reviews/submit') ||
        path === '/api/session/ping' ||
        path === '/api/session/logout'
    ) {
        return next();
    }
    const baseValidator = createValidateClinicAndAuth({
        verifyAccessToken: (token) => (
            securityModule?.service?.verifyAccessToken ? securityModule.service.verifyAccessToken(token) : jwtVerify(token)
        ),
        getTenantById: (tenantId) => multiTenantDB.tenants?.[tenantId] || null,
        resolveActor: resolveActorContext
    });
    return baseValidator(req, res, () => {
        req.authPayload = req.user || null;
        if (isSuperAdminRole(normalizeActorRole(req.authPayload?.role))) {
            return res.status(403).json({ error: 'Super Admin nao pode acessar dados internos da clinica' });
        }
        ensureTenantOdontologyData(req.tenantData);
        ensureTenantExportData(req.tenantData);
        if (!req.actor?.role) return res.status(403).json({ error: 'Perfil invalido para esta sessao' });
        if (req.actor?.clinicId && req.tenantData?.clinicId && String(req.actor.clinicId) !== String(req.tenantData.clinicId)) {
            appendSecurityLog(req.tenantId, 'cross_clinic_access_blocked', {
                actorUserId: req.actor?.userId || null,
                actorClinicId: req.actor?.clinicId || null,
                tenantClinicId: req.tenantData.clinicId
            });
            return res.status(403).json({ error: 'Acesso cruzado entre clinicas bloqueado' });
        }
        // Bloqueio por assinatura expirada
        const _subStatus = normalizeSubscriptionStatus(req.tenantData?.subscription?.status || 'active');
        const _isProtected = !String(req.path || '').startsWith('/api/subscription') &&
                             !String(req.path || '').startsWith('/api/auth') &&
                             !String(req.path || '').startsWith('/api/public');
        if (_isProtected && (_subStatus === 'restricted' || _subStatus === 'canceled')) {
            const _frozenAt = req.tenantData?.subscription?.frozenAt;
            const _daysFrozen = _frozenAt ? Math.floor((Date.now() - new Date(_frozenAt).getTime()) / 86400000) : 0;
            const _archiveDays = Number(PLANS[req.tenantData?.plan || 'basic']?.archiveDays || DEFAULT_PLAN_ARCHIVE_DAYS);
            const _daysUntilDelete = Math.max(0, _archiveDays - _daysFrozen);
            return res.status(403).json({
                error: 'subscription_expired',
                message: 'Assinatura expirada ou suspensa',
                daysUntilDelete: _daysUntilDelete,
                frozenAt: _frozenAt || null,
                status: _subStatus
            });
        }
        const requiredPermission = resolveRoutePermission(req);
        if (requiredPermission && req.actor?.permissions?.[requiredPermission] !== true) {
            appendSecurityLog(req.tenantId, 'permission_denied', {
                actorUserId: req.actor?.userId || null,
                permission: requiredPermission,
                route: String(req.path || '').slice(0, 240)
            });
            return res.status(403).json({ error: 'Perfil sem permissao para esta acao', permission: requiredPermission });
        }
        return next();
    });
}

function sanitizeFileName(value, fallback) {
    const raw = String(value || '').trim();
    if (!raw) return fallback || `arquivo_${Date.now()}`;
    const cleaned = raw.replace(/[<>:"/\\|?*\x00-\x1F]/g, '').replace(/\s+/g, ' ').trim();
    if (!cleaned) return fallback || `arquivo_${Date.now()}`;
    return cleaned.length > 160 ? cleaned.slice(0, 160) : cleaned;
}

function inferExtensionFromMime(mimeType) {
    const mime = String(mimeType || '').toLowerCase();
    if (mime === 'image/png') return 'png';
    if (mime === 'image/jpeg') return 'jpg';
    if (mime === 'image/webp') return 'webp';
    if (mime === 'application/pdf') return 'pdf';
    if (mime === 'application/dicom') return 'dcm';
    if (mime === 'application/msword') return 'doc';
    if (mime.includes('wordprocessingml')) return 'docx';
    if (mime === 'application/vnd.ms-excel') return 'xls';
    if (mime.includes('spreadsheetml')) return 'xlsx';
    if (mime === 'text/plain') return 'txt';
    if (mime === 'text/csv') return 'csv';
    return '';
}

function ensurePatientForWhatsappFile(tenantData, phone, contactName) {
    ensureTenantOdontologyData(tenantData);
    const cleanPhone = normalizeChatPhone(phone);
    let patient = (tenantData.patients || []).find((p) => normalizeChatPhone(p.phone) === cleanPhone) || null;
    if (!patient) {
        patient = {
            id: uuidv4(),
            phone: cleanPhone,
            name: contactName || `Paciente ${cleanPhone.slice(-4)}`,
            totalAppointments: 0,
            firstAppointment: null,
            active: true,
            anamnese: '',
            observacoes_clinicas: '',
            medicacao_pos_consulta: '',
            status_tratamento: 'avaliacao',
            retorno_recomendado_em: null,
            createdAt: new Date().toISOString()
        };
        tenantData.patients.push(patient);
    }
    return patient;
}

async function handleIncomingWhatsappMedia(tenantId, tenantData, message, phone) {
    if (!message?.hasMedia) return null;
    const media = await message.downloadMedia().catch(() => null);
    if (!media?.data) return null;
    const contact = await message.getContact().catch(() => null);
    const contactName = contact?.pushname || contact?.name || '';
    const patient = ensurePatientForWhatsappFile(tenantData, phone, contactName);
    if (!patient) return null;

    const mimeType = media.mimetype || 'application/octet-stream';
    const extension = inferExtensionFromMime(mimeType);
    const baseName = sanitizeFileName(media.filename, `whatsapp_${Date.now()}`);
    const originalName = path.extname(baseName) ? baseName : (extension ? `${baseName}.${extension}` : baseName);
    const buffer = Buffer.from(media.data, 'base64');

    const processed = await processUploadBuffer({
        buffer,
        mimetype: mimeType,
        originalname: originalName
    });
    let categoria = processed.category;
    if (processed.detectedType === 'raio_x' || processed.detectedType === 'raio_x_dicom') {
        categoria = 'raio-x';
    }

    fileRepo.ensureCollections(tenantData);
    const fileId = uuidv4();
    const ext = processed.ext || path.extname(originalName).replace('.', '') || 'bin';
    const storageKey = `${tenantId}/${patient.id}/${fileId}_v1.${ext}.enc`;
    fileManagerStorage.putBuffer(storageKey, processed.optimizedBuffer);
    let thumbnailStorageKey = null;
    if (processed.thumbnailBuffer) {
        thumbnailStorageKey = `${tenantId}/${patient.id}/${fileId}_thumb.webp.enc`;
        fileManagerStorage.putBuffer(thumbnailStorageKey, processed.thumbnailBuffer);
    }

    const doc = createFileDocumentModel({
        id: fileId,
        patientId: patient.id,
        tenantId,
        fileType: processed.realMime,
        mimeType: processed.realMime,
        originalName,
        hash: processed.hash,
        size: Number(processed.optimizedBuffer.length || 0),
        secureUrl: `/api/file-manager/download/${fileId}`,
        categoria,
        status: 'ativo',
        version: 1,
        versionGroupId: fileId,
        storageKey,
        thumbnailStorageKey,
        permitir_acesso_ia: true,
        permitir_exibir_para_cliente: false,
        tipo_detectado_por_ia: processed.detectedType,
        status_processamento: 'pendente',
        uploadedByRole: 'whatsapp',
        uploadedByName: contactName || 'WhatsApp'
    });

    fileRepo.insertFileDocument(tenantData, doc);
    fileRepo.appendAccessLog(tenantData, {
        id: uuidv4(),
        fileId: doc.id,
        patientId: patient.id,
        action: 'upload_whatsapp',
        actorRole: 'whatsapp',
        actor: contactName || 'whatsapp',
        createdAt: new Date().toISOString(),
        details: { categoria: doc.categoria, mime: processed.realMime }
    });
    saveDB();
    if (fileAiQueue) fileAiQueue.enqueue({ tenantId, patientId: patient.id, fileId: doc.id });

    const chatMsg = appendChatMessage(tenantId, phone, `Arquivo recebido: ${originalName}`, 'user', new Date().toISOString(), {
        intencao_detectada: 'arquivo',
        message_type: 'file',
        file_name: originalName
    });
    emitLiveChatMessage(tenantId, {
        tenantId,
        from: chatMsg?.phone || phone,
        text: `Arquivo recebido: ${originalName}`,
        role: 'user',
        timestamp: chatMsg?.timestamp || new Date().toISOString(),
        messageType: 'file',
        fileName: originalName
    });
    emitRoleScopedNotification(tenantId, {
        tenantId,
        type: 'whatsapp_file',
        title: 'Arquivo recebido no WhatsApp',
        body: `${patient.name || 'Paciente'} enviou ${originalName}`,
        file: doc
    }, {
        includeAssignedDentist: true,
        patient
    });

    return doc;
}

function handleValidation(req, res, next) {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
        return res.status(400).json({ error: 'Dados inválidos', details: errors.array() });
    }
    return next();
}

async function validateAdmin(req, res, next) {
    const auth = req.headers['authorization'];
    if (auth && auth.startsWith('Bearer ')) {
        // FIX: aceitar JWT RSA do modulo de seguranca
        if (securityModule?.service?.verifyAccessToken) {
            const payload = securityModule.service.verifyAccessToken(auth.slice(7));
            const role = normalizeActorRole(payload?.role);
            if (role === ROLE_SUPER_ADMIN) {
                req.adminAuthPayload = payload;
                req.adminActor = { id: payload.userId || 'super-admin', name: payload.email || 'Administrador', role };
                return next();
            }
        }
        const payload = await jwtVerifyAsync(auth.slice(7));
        const role = normalizeActorRole(payload?.role);
        if (role === ROLE_SUPER_ADMIN) {
            req.adminAuthPayload = payload;
            req.adminActor = { id: payload.userId || 'super-admin', name: payload.email || 'Administrador', role };
            return next();
        }
    }
    const secret = req.headers['x-admin-secret'] || req.query.adminSecret;
    if (secret && secret === ADMIN_SECRET) {
        req.adminActor = { id: 'admin-secret', name: 'admin-secret', role: ROLE_SUPER_ADMIN };
        return next();
    }
    return res.status(403).json({ error: 'Acesso negado. Credenciais de Super Admin invalidas.' });
}

function verifyDelete(req, res, next) {
    const s = req.body?.deleteSecret || req.headers['x-delete-secret'];
    if (s && s === DELETE_SECRET) return next();
    const rawPassword = req.body?.password || req.body?.reauth_password || '';
    const passwordHash = normalizeStoredPasswordHash(req.body?.passwordHash || '');
    const adminHash = normalizeStoredPasswordHash(ADMIN_PASSWORD_HASH);
    if (rawPassword || passwordHash) {
        try {
            if (adminHash && adminHash.startsWith('$2') && bcrypt?.compareSync) {
                if (rawPassword && bcrypt.compareSync(String(rawPassword), adminHash)) return next();
            } else if (adminHash) {
                const candidate = passwordHash || normalizeStoredPasswordHash(rawPassword) || sha256(String(rawPassword || ''));
                if (candidate === adminHash) return next();
            }
        } catch (_) {}
    }
    if (!securityModule?.service?.reauthenticateSensitiveAction) {
        return res.status(403).json({ error: 'Senha de exclusão incorreta' });
    }
    Promise.resolve(securityModule.service.reauthenticateSensitiveAction({
        tenantId: req.tenantId,
        actor: req.actor || null,
        password: req.body?.password || null,
        passwordHash: req.body?.passwordHash || null,
        action: 'delete',
        ip: securityModule.service.resolveIp(req),
        userAgent: String(req.headers['user-agent'] || '')
    }))
        .then((result) => {
            if (!result?.ok) return res.status(result?.status || 403).json({ error: result?.error || 'Senha de exclusão incorreta' });
            return next();
        })
        .catch((error) => {
            console.error('[delete reauth]', error);
            return res.status(500).json({ error: 'Erro interno' });
        });
}

function verifyClinicExportPassword(req, res, next) {
    if (!securityModule?.service?.reauthenticateSensitiveAction) {
        return res.status(503).json({ error: 'Módulo de segurança indisponível' });
    }
    Promise.resolve(securityModule.service.reauthenticateSensitiveAction({
        tenantId: req.tenantId,
        actor: req.actor || null,
        password: req.body?.password || null,
        passwordHash: req.body?.passwordHash || null,
        action: 'export',
        ip: securityModule.service.resolveIp(req),
        userAgent: String(req.headers['user-agent'] || '')
    }))
        .then((result) => {
            if (!result?.ok) {
                appendSecurityLog(req.tenantId, 'export_password_invalid', {
                    actorUserId: req.actor?.userId || null,
                    actorRole: req.actor?.role || null
                });
                return res.status(result?.status || 403).json({ error: result?.error || 'Senha da conta incorreta' });
            }
            return next();
        })
        .catch((error) => {
            console.error('[export reauth]', error);
            return res.status(500).json({ error: 'Erro interno' });
        });
}

function requireRoles(allowedRoles) {
    const allowed = new Set((allowedRoles || []).map((r) => normalizeActorRole(r)).filter(Boolean));
    return (req, res, next) => {
        const role = normalizeActorRole(req.actor?.role);
        if (isSuperAdminRole(role)) return res.status(403).json({ error: 'Super Admin sem acesso ao painel clinico' });
        const permission = resolveRoutePermission(req);
        if (permission && req.actor?.permissions?.[permission] === true) return next();
        if (allowed.has(role)) return next();
        return res.status(403).json({ error: 'Perfil sem permissao para esta acao' });
    };
}

function ensureDentistScopeAccess(req, res, next) {
    const role = normalizeActorRole(req.actor?.role);
    if (isChiefRole(role) || role === ROLE_SECRETARIA) return next();
    if (role !== ROLE_DENTISTA) {
        return res.status(403).json({ error: 'Perfil sem permissao para este recurso clinico' });
    }
    if (!req.actor?.dentistId && !req.actor?.dentistNameNorm) {
        return res.status(403).json({ error: 'Dentista sem identificacao de escopo' });
    }
    return next();
}

function requireClinicalEditor(req, res, next) {
    const role = normalizeActorRole(req.actor?.role);
    if (isChiefRole(role) || role === ROLE_DENTISTA) return next();
    return res.status(403).json({ error: 'Apenas dentista ou chefe podem editar campos clinicos' });
}

function requireChief(req, res, next) {
    return requireRoles([ROLE_CHEFE])(req, res, next);
}

function requireChiefOrSecretary(req, res, next) {
    return requireRoles([ROLE_CHEFE, ROLE_SECRETARIA])(req, res, next);
}

function getActorAuditName(req) {
    return req.actor?.userName || req.actor?.userEmail || req.authPayload?.loginUser || req.tenantData?.loginUser || 'system';
}

function resolveActorUserId(req) {
    if (req.actor?.userId) return String(req.actor.userId);
    if (req.authPayload?.userId) return String(req.authPayload.userId);
    if (isChiefRole(req.actor?.role) && req.tenantData?.ownerUserId) return String(req.tenantData.ownerUserId);
    return '';
}

function logSensitiveAction(req, action, details) {
    appendSecurityLog(req.tenantId, action, {
        actorUserId: req.actor?.userId || null,
        actorRole: req.actor?.role || null,
        actorName: getActorAuditName(req),
        details: details || {}
    });
    logActivity(req.tenantId, action, getActorAuditName(req), details || null);
}

function registerExportLog(req, exportType, quantity) {
    const tenant = req.tenantData;
    ensureTenantExportData(tenant);
    ensureSaaSCollections();
    const entry = {
        id: uuidv4(),
        user_id: req.actor?.userId || null,
        clinica_id: tenant?.clinicId || null,
        tenantId: req.tenantId,
        tipo_exportacao: exportType,
        data_hora: new Date().toISOString(),
        quantidade_registros: Number(quantity || 0)
    };
    tenant.exportLogs.push(entry);
    if (tenant.exportLogs.length > 2000) tenant.exportLogs = tenant.exportLogs.slice(-2000);
    multiTenantDB.exportLogs.push(entry);
    if (multiTenantDB.exportLogs.length > 20000) multiTenantDB.exportLogs = multiTenantDB.exportLogs.slice(-20000);
    logSensitiveAction(req, 'export_generated', {
        tipo_exportacao: exportType,
        quantidade_registros: Number(quantity || 0)
    });
}

const fileManagerModule = initFileManagerModule({
    app,
    uploadsDir: UPLOADS_DIR,
    saveDB,
    validateTenant,
    getTenantData
});

// ==============================================================
// SOCKET.IO - igual ao original
// ==============================================================
const activeSessions = {};

io.on('connection', (socket) => {
    console.log('Socket conectado:', socket.id);

    socket.on('authenticate', async ({ tenantId, token }) => {
        const payload = token ? await jwtVerifyAsync(token) : null;
        if (!payload || !payload.tenantId) {
            socket.emit('auth_error', { message: 'Sessao invalida para socket' });
            socket.disconnect(true);
            return;
        }
        if (String(payload.tenantId) !== String(tenantId)) {
            socket.emit('auth_error', { message: 'Tenant mismatch na autenticacao socket' });
            socket.disconnect(true);
            return;
        }
        const role = normalizeActorRole(payload.role);
        if (!role || isSuperAdminRole(role)) {
            socket.emit('error', { message: 'Perfil sem acesso ao socket da clinica' });
            return;
        }
        if (!multiTenantDB.tenants[tenantId]) {
            socket.emit('error', { message: 'Tenant nao encontrado' });
            return;
        }

        socket.tenantId = tenantId;
        socket.actorRole = role;
        socket.userId = payload.userId || null;
        socket.join(tenantId);
        socket.join(`${tenantId}:role:${role}`);
        if (role === ROLE_CHEFE) socket.join(`${tenantId}:chefe`);
        if (role === ROLE_DENTISTA) {
            if (payload.dentistId) socket.join(`${tenantId}:dentist:${payload.dentistId}`);
            if (payload.dentistName) socket.join(`${tenantId}:dentist-name:${normalizeProcedureName(payload.dentistName)}`);
        }
        socket.emit('init', {
            tenantId,
            actor: {
                role,
                userId: payload.userId || null,
                userName: payload.userName || null,
                dentistId: payload.dentistId || null,
                dentistName: payload.dentistName || null
            }
        });
        console.log(`Socket ${socket.id} -> tenant ${tenantId} (${role})`);
    });

    socket.on('request_stats', () => {
        if (socket.tenantId && socket.actorRole === ROLE_CHEFE) emitStats(socket.tenantId);
    });

    socket.on('disconnect', () => {
        console.log('Socket desconectado:', socket.id);
    });
});

// ==============================================================
// ROTAS - AUTH (igual ao original)
// ==============================================================
async function buildRateLimiter(windowMs, max) {
    if (rateLimit && process.env.REDIS_URL) {
        try {
            const { RedisStore } = require('rate-limit-redis');
            const Redis = require('ioredis');
            const client = new Redis(process.env.REDIS_URL, { lazyConnect: false });
            await client.connect();
            return rateLimit({
                windowMs,
                max,
                standardHeaders: true,
                legacyHeaders: false,
                skip: () => process.env.NODE_ENV !== 'production' || process.env.DISABLE_LOGIN_RATE_LIMIT === 'true',
                handler: (req, res) => {
                    return res.status(429).json({
                        success: false,
                        error: 'Muitas tentativas de login. Aguarde alguns instantes.'
                    });
                },
                store: new RedisStore({ sendCommand: (...args) => client.sendCommand(args) })
            });
        } catch (_) {}
    }
    if (rateLimit) {
        return rateLimit({
            windowMs,
            max,
            standardHeaders: true,
            legacyHeaders: false,
            skip: () => process.env.NODE_ENV !== 'production' || process.env.DISABLE_LOGIN_RATE_LIMIT === 'true',
            handler: (req, res) => {
                return res.status(429).json({
                    success: false,
                    error: 'Muitas tentativas de login. Aguarde alguns instantes.'
                });
            }
        });
    }
    return (req, res, next) => next();
}

let loginRateLimiter = (req, res, next) => next();
buildRateLimiter(15 * 60 * 1000, 5).then((rl) => { loginRateLimiter = rl; });

app.post(
    '/api/auth/login',
    rateLimitWithLog(RL_LOGIN, 'login'),
    loginRateLimiter,
    [
        body('loginUser').isString().trim().isLength({ min: 3 }),
        body('password').optional().isString().isLength({ min: 6 }),
        body('passwordHash').optional().isString().isLength({ min: 6 })
    ],
    handleValidation,
    (req, res) => {
    try {
        if (!securityModule?.service?.authenticateTenantLogin) {
            return res.status(503).json({ success: false, error: 'Módulo de segurança indisponível' });
        }
        const password = String(req.body?.password || '').trim();
        const passwordHash = String(req.body?.passwordHash || '').trim();
        const result = securityModule.service.authenticateTenantLogin({
            loginUser: req.body?.loginUser,
            password: password || null,
            passwordHash: passwordHash || null,
            fingerprint: req.body?.fingerprint || req.headers['x-device-fingerprint'] || null,
            req
        });
        Promise.resolve(result)
            .then((resolved) => {
                if (!resolved?.ok) {
                    return res.status(resolved?.status || 400).json({
                        success: false,
                        error: resolved?.error || 'Falha ao autenticar'
                    });
                }
                return res.json(resolved.data);
            })
            .catch((error) => {
                console.error('[security login]', error);
                return res.status(500).json({ success: false, error: 'Erro interno' });
            });
        return;
    } catch(e) { return res.status(500).json({ success: false, error: 'Erro interno' }); }
    }
);

app.post(
    '/api/auth/admin',
    rateLimitWithLog(RL_LOGIN, 'admin_login'),
    loginRateLimiter,
    [
        body('email').isString().trim().isEmail(),
        body('password').optional().isString().isLength({ min: 6 }),
        body('passwordHash').optional().isString().isLength({ min: 6 })
    ],
    handleValidation,
    async (req, res) => {
    try {
        const email = normalizeCredentialValue(req.body?.email);
        const profile = getAdminAuthProfile();
        const validPassword = await verifyAdminPasswordCandidate({
            password: req.body?.password,
            passwordHash: req.body?.passwordHash
        });
        if (email !== profile.email || !validPassword) {
            return res.status(401).json({ success: false, error: 'Credenciais inválidas.' });
        }
        const token = await Promise.resolve(issueAdminAccessToken());
        return res.json({
            success: true, token, accessToken: token, email: profile.email,
            accessTokenExpiresAt: new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString()
        });
    } catch(e) { return res.status(500).json({ success: false, error: 'Erro interno' }); }
    }
);

app.get('/api/users/me', validateTenant, (req, res) => {
    const actor = req.actor || resolveActorContext(req, req.tenantData);
    res.json({
        id: actor.userId || null,
        nome: actor.userName || null,
        email: actor.userEmail || null,
        role: actor.role,
        clinicId: actor.clinicId || req.tenantData.clinicId || null,
        dentistId: actor.dentistId || null,
        dentistName: actor.dentistName || null,
        permissions: actor.permissions || buildActorPermissions(actor.role)
    });
});

app.post('/api/users/me/password', validateTenant, (req, res) => {
    if (!securityModule?.service?.changeOwnPassword) {
        return res.status(503).json({ error: 'Módulo de segurança indisponível' });
    }
    Promise.resolve(securityModule.service.changeOwnPassword({
        tenantId: req.tenantId,
        actor: req.actor || resolveActorContext(req, req.tenantData),
        currentPassword: req.body?.currentPassword || null,
        currentPasswordHash: req.body?.currentPasswordHash || null,
        newPassword: req.body?.newPassword || null,
        ip: securityModule.service.resolveIp(req),
        userAgent: String(req.headers['user-agent'] || '')
    }))
        .then((result) => {
            if (!result?.ok) return res.status(result?.status || 400).json({ error: result?.error || 'Falha ao alterar senha', details: result?.details || undefined });
            const actor = req.actor || resolveActorContext(req, req.tenantData);
            if (actor.userId && Array.isArray(req.tenantData.employees)) {
                const idx = req.tenantData.employees.findIndex((employee) => String(employee.userId || '') === String(actor.userId));
                if (idx >= 0 && multiTenantDB.users?.[actor.userId]) {
                    req.tenantData.employees[idx].passwordHash = multiTenantDB.users[actor.userId].passwordHash;
                    req.tenantData.employees[idx].updatedAt = new Date().toISOString();
                }
            }
            saveDB();
            return res.json(result.data);
        })
        .catch((error) => {
            console.error('[password change]', error);
            return res.status(500).json({ error: 'Erro interno' });
        });
});

// ==============================================================
// ROTAS - TENANT INFO
// ==============================================================
app.get('/api/tenant/info', validateTenant, async (req, res) => {
    const actor = req.actor || resolveActorContext(req, req.tenantData);
    const cacheKey = `tenant:${req.tenantId}:tenant_info`;
    const cached = await cache.cacheGet(cacheKey);
    if (cached) return res.json(cached);
    const payload = {
        tenantId: req.tenantId,
        clinicId: req.tenantData.clinicId || null,
        clinicName: req.tenantData.clinicName,
        clinicInfo: req.tenantData.clinicInfo,
        whatsappConnected: !!whatsappClients[req.tenantId],
        whatsappConfigured: !!req.tenantData.whatsappConfigured,
        plan: req.tenantData.plan || 'basic',
        active: req.tenantData.active !== false,
        expiresAt: req.tenantData.expiresAt || null,
        darkMode: req.tenantData.darkMode || false,
        // FIX: expor features ativas para o frontend
        features: getTenantFeatures(req.tenantData),
        actor: {
            role: actor.role,
            userId: actor.userId || null,
            userName: actor.userName || null,
            userEmail: actor.userEmail || null,
            clinicId: actor.clinicId || req.tenantData.clinicId || null,
            dentistId: actor.dentistId || null,
            dentistName: actor.dentistName || null,
            permissions: actor.permissions || buildActorPermissions(actor.role)
        },
        permissions: actor.permissions || buildActorPermissions(actor.role)
    };
    await cache.cacheSet(cacheKey, payload, 60);
    res.json(payload);
});

// Telemetria leve do frontend (fallback seguro para diagnostico)
app.post('/api/telemetry', validateTenant, (req, res) => {
    const event = String(req.body?.event || '').trim();
    if (!event) return res.status(400).json({ error: 'event_required' });
    const details = req.body?.data && typeof req.body.data === 'object' ? req.body.data : { value: req.body?.data || null };
    logActivity(req.tenantId, `telemetry:${event}`, req.actor?.userName || req.actor?.role || 'system', {
        event,
        details,
        actor: req.actor?.role || null,
        requestId: req.requestId || null
    });
    res.json({ ok: true });
});

app.get('/api/tenants', validateAdmin, (req, res) => {
    const list = Object.keys(multiTenantDB.tenants).map(id => ({
        tenantId: id,
        clinicName: multiTenantDB.tenants[id].clinicName,
        lastActivity: multiTenantDB.tenants[id].lastActivity,
        whatsappConnected: !!whatsappClients[id]
    }));
    res.json({ tenants: list });
});

function normalizeAnalyticsPeriod(rawPeriod) {
    const period = String(rawPeriod || '30d').toLowerCase().trim();
    if (['today', '7d', '30d', '3m', '6m'].includes(period)) return period;
    return '30d';
}

function getAnalyticsStartDate(period, now) {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    if (period === 'today') return start;
    if (period === '7d') {
        start.setDate(start.getDate() - 6);
        return start;
    }
    if (period === '30d') {
        start.setDate(start.getDate() - 29);
        return start;
    }
    if (period === '3m') {
        start.setMonth(start.getMonth() - 3);
        return start;
    }
    start.setMonth(start.getMonth() - 6);
    return start;
}

function toLocalDayKey(date) {
    const d = date instanceof Date ? date : new Date(date || 0);
    if (Number.isNaN(d.getTime())) return '';
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function buildTimelineSeries(startDate, endDate, counterByDay) {
    const timeline = [];
    const cursor = new Date(startDate);
    cursor.setHours(0, 0, 0, 0);
    while (cursor <= endDate) {
        const key = toLocalDayKey(cursor);
        timeline.push({
            key,
            label: cursor.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }),
            value: Number(counterByDay[key] || 0)
        });
        cursor.setDate(cursor.getDate() + 1);
    }
    return timeline;
}

function getAppointmentDateForAnalytics(appointment) {
    return safeDateFromBR(appointment?.date, appointment?.time) || parseBRDate(appointment?.date) || null;
}

function roundMoney(value) {
    return Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;
}

function isDateWithinRange(value, start, end) {
    const date = value instanceof Date ? value : new Date(value || 0);
    if (Number.isNaN(date.getTime())) return false;
    return date >= start && date <= end;
}

function getTenantFinanceCollections(tenantData) {
    const finance = tenantData?.finance && typeof tenantData.finance === 'object' ? tenantData.finance : {};
    return {
        contasReceber: Array.isArray(finance.contasReceber) ? finance.contasReceber : [],
        parcelas: Array.isArray(finance.parcelas) ? finance.parcelas : [],
        pagamentos: Array.isArray(finance.pagamentos) ? finance.pagamentos : [],
        despesas: Array.isArray(finance.despesas) ? finance.despesas : []
    };
}

function buildChiefStrategicAnalytics(tenantData, periodStart, periodEnd) {
    const { contasReceber, parcelas, pagamentos } = getTenantFinanceCollections(tenantData);
    const patientMap = new Map((tenantData.patients || []).map((patient) => [String(patient.id), patient]));
    const treatmentMap = new Map((tenantData.tratamentos || []).map((treatment) => [String(treatment.id), treatment]));
    const employeeMap = new Map((tenantData.employees || []).map((employee) => [String(employee.id), employee]));
    const parcelaMap = new Map(parcelas.map((parcela) => [String(parcela.id), parcela]));
    const contaMap = new Map(contasReceber.map((conta) => [String(conta.id), conta]));

    const paymentRows = (pagamentos || [])
        .filter((payment) => payment && payment.estornado !== true)
        .map((payment) => {
            const createdAt = new Date(payment.criado_em || payment.createdAt || 0);
            if (Number.isNaN(createdAt.getTime())) return null;
            const parcela = parcelaMap.get(String(payment.parcela_id || '')) || null;
            const conta = parcela ? (contaMap.get(String(parcela.conta_receber_id || '')) || null) : null;
            const patient = conta ? (patientMap.get(String(conta.paciente_id || '')) || null) : null;
            const treatment = conta ? (treatmentMap.get(String(conta.tratamento_id || '')) || null) : null;
            const employee = treatment?.dentista_id
                ? (employeeMap.get(String(treatment.dentista_id)) || null)
                : (patient?.dentista_id ? (employeeMap.get(String(patient.dentista_id)) || null) : null);
            const dentistName = String(employee?.name || treatment?.doctor || treatment?.dentista_nome || patient?.dentista_nome || 'Sem dentista').trim() || 'Sem dentista';
            return {
                amount: roundMoney(payment.valor),
                createdAt,
                patientId: String(conta?.paciente_id || ''),
                patientName: String(patient?.name || 'Paciente').trim() || 'Paciente',
                dentistName
            };
        })
        .filter(Boolean);

    const periodPayments = paymentRows.filter((row) => isDateWithinRange(row.createdAt, periodStart, periodEnd));
    const totalRevenuePeriod = roundMoney(periodPayments.reduce((sum, row) => sum + Number(row.amount || 0), 0));

    const dentistRevenueMap = {};
    periodPayments.forEach((row) => {
        dentistRevenueMap[row.dentistName] = roundMoney((dentistRevenueMap[row.dentistName] || 0) + Number(row.amount || 0));
    });
    const faturamentoPorDentista = Object.entries(dentistRevenueMap)
        .sort((a, b) => b[1] - a[1])
        .map(([label, value]) => ({ label, value }));

    const revenueMonthStart = new Date();
    revenueMonthStart.setDate(1);
    revenueMonthStart.setHours(0, 0, 0, 0);
    revenueMonthStart.setMonth(revenueMonthStart.getMonth() - 5);
    const revenueMonthLabels = [];
    const revenueMonthMap = {};
    for (let i = 0; i < 6; i += 1) {
        const ref = new Date(revenueMonthStart.getFullYear(), revenueMonthStart.getMonth() + i, 1);
        const key = `${ref.getFullYear()}-${String(ref.getMonth() + 1).padStart(2, '0')}`;
        revenueMonthLabels.push({
            key,
            label: ref.toLocaleDateString('pt-BR', { month: 'short', year: '2-digit' })
        });
        revenueMonthMap[key] = 0;
    }
    paymentRows.forEach((row) => {
        const key = `${row.createdAt.getFullYear()}-${String(row.createdAt.getMonth() + 1).padStart(2, '0')}`;
        if (!(key in revenueMonthMap)) return;
        revenueMonthMap[key] = roundMoney(revenueMonthMap[key] + Number(row.amount || 0));
    });
    const faturamentoPorMes = revenueMonthLabels.map((item) => ({
        label: item.label,
        value: revenueMonthMap[item.key] || 0
    }));

    const spendingByPatient = {};
    paymentRows.forEach((row) => {
        const key = row.patientId || row.patientName;
        if (!key) return;
        if (!spendingByPatient[key]) {
            spendingByPatient[key] = { label: row.patientName || 'Paciente', value: 0 };
        }
        spendingByPatient[key].value = roundMoney(spendingByPatient[key].value + Number(row.amount || 0));
    });
    const rankingPacientesGasto = Object.values(spendingByPatient)
        .sort((a, b) => b.value - a.value)
        .slice(0, 50);

    const periodAppointments = (tenantData.appointments || [])
        .map((apt) => {
            const dt = getAppointmentDateForAnalytics(apt);
            return dt ? { ...apt, __dt: dt, __status: normalizeAppointmentStatus(apt.status) } : null;
        })
        .filter(Boolean)
        .filter((apt) => apt.__dt >= periodStart && apt.__dt <= periodEnd);

    const frequentPatientsMap = {};
    periodAppointments.forEach((apt) => {
        if (!hasAppointmentAttendance(apt)) return;
        const label = String(apt.patientName || apt.phone || 'Paciente').trim() || 'Paciente';
        frequentPatientsMap[label] = (frequentPatientsMap[label] || 0) + 1;
    });
    const pacientesFrequentes = Object.entries(frequentPatientsMap)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([label, value]) => ({ label, value }));

    return {
        cards: {
            faturamentoPeriodo: totalRevenuePeriod,
            dentistasFaturando: faturamentoPorDentista.filter((row) => Number(row.value || 0) > 0).length,
            procedimentosRealizados: periodAppointments.filter((apt) => hasAppointmentAttendance(apt)).length,
            pacientesFrequentes: Object.keys(frequentPatientsMap).length,
            topPacienteGasto: Number(rankingPacientesGasto[0]?.value || 0)
        },
        charts: {
            faturamentoPorMes,
            faturamentoPorDentista,
            pacientesFrequentes,
            rankingPacientesGasto
        }
    };
}

function buildPatientHistoryTimeline(tenantData, patient, actor) {
    const role = normalizeActorRole(actor?.role);
    const patientId = String(patient?.id || '');
    const patientPhone = normalizeChatPhone(patient?.phone || '');
    const timeline = [];

    (tenantData.appointments || [])
        .filter((apt) => normalizeChatPhone(apt.phone) === patientPhone)
        .forEach((apt) => {
            const dt = parseBRDateTime(apt.date, apt.time) || parseBRDate(apt.date) || null;
            timeline.push({
                id: `apt-${apt.id}`,
                type: 'procedimento',
                date: dt ? dt.toISOString() : null,
                title: String(apt.procedure || 'Procedimento').trim() || 'Procedimento',
                subtitle: String(apt.doctor || 'Dentista nao definido').trim() || 'Dentista nao definido',
                detail: String(apt.status || 'Agendado').trim()
            });
        });

    (patient?.evolucao_clinica || []).forEach((entry) => {
        timeline.push({
            id: `evolution-${entry.id || uuidv4()}`,
            type: 'evolucao',
            date: entry.data_hora || null,
            title: String(entry.procedimento || 'Evolucao clinica').trim() || 'Evolucao clinica',
            subtitle: String(entry.dentista_nome || 'Equipe clinica').trim() || 'Equipe clinica',
            detail: role === ROLE_SECRETARIA ? 'Registro clinico interno' : (String(entry.observacao || '').trim() || 'Registro clinico')
        });
    });

    (patient?.anamnese_historico || []).forEach((entry) => {
        timeline.push({
            id: `record-${entry.id || uuidv4()}`,
            type: 'prontuario',
            date: entry.data_hora || null,
            title: 'Prontuario atualizado',
            subtitle: String(entry.usuario || 'Equipe').trim() || 'Equipe',
            detail: String(entry.resumo || '').trim() || 'Atualizacao clinica'
        });
    });

    (tenantData.odontograma || [])
        .filter((item) => String(item.paciente_id || '') === patientId)
        .forEach((item) => {
            timeline.push({
                id: `odontogram-${item.id || uuidv4()}`,
                type: 'odontograma',
                date: safeDateFromBR(item.data) ? safeDateFromBR(item.data).toISOString() : (item.updatedAt || null),
                title: `Dente ${item.dente_numero} - ${item.procedimento_realizado || 'avaliacao'}`,
                subtitle: String(item.dentista_nome || 'Equipe clinica').trim() || 'Equipe clinica',
                detail: role === ROLE_SECRETARIA ? 'Atualizacao do odontograma' : (String(item.observacao || '').trim() || `Status ${item.status_dente || 'saudavel'}`)
            });
        });

    (tenantData.fileDocuments || [])
        .filter((doc) => String(doc.patientId || '') === patientId && String(doc.status || '').toLowerCase() !== 'excluido_logico')
        .forEach((doc) => {
            timeline.push({
                id: `document-${doc.id || uuidv4()}`,
                type: 'documento',
                date: doc.uploadedAt || doc.createdAt || null,
                title: String(doc.originalName || 'Documento').trim() || 'Documento',
                subtitle: String(doc.uploadedByName || 'Upload da equipe').trim() || 'Upload da equipe',
                detail: String(doc.categoria || 'documento').trim() || 'documento'
            });
        });

    return timeline
        .filter((item) => item.date)
        .sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0))
        .slice(0, 80);
}

function buildDashboardAnalyticsPayload(tenantData, actor, periodRaw) {
    const now = new Date();
    const period = normalizeAnalyticsPeriod(periodRaw);
    const periodStart = getAnalyticsStartDate(period, now);
    const periodEnd = new Date(now);
    periodEnd.setHours(23, 59, 59, 999);

    const scopedAppointments = (tenantData.appointments || [])
        .filter((apt) => appointmentMatchesDentist(apt, actor))
        .map((apt) => {
            const dt = getAppointmentDateForAnalytics(apt);
            return dt ? { ...apt, __dt: dt, __status: normalizeAppointmentStatus(apt.status) } : null;
        })
        .filter(Boolean);

    const periodAppointments = scopedAppointments.filter((apt) => apt.__dt >= periodStart && apt.__dt <= periodEnd);

    const attendedByDay = {};
    periodAppointments.forEach((apt) => {
        if (!hasAppointmentAttendance(apt)) return;
        const key = toLocalDayKey(apt.__dt);
        attendedByDay[key] = (attendedByDay[key] || 0) + 1;
    });
    const atendimentosPorPeriodo = buildTimelineSeries(periodStart, periodEnd, attendedByDay);

    const comparecimento = {
        compareceu: periodAppointments.filter((apt) => hasAppointmentAttendance(apt)).length,
        cancelou: periodAppointments.filter((apt) => isCanceledAppointment(apt.__status)).length,
        faltou: periodAppointments.filter((apt) => isMissedAppointment(apt.__status)).length
    };

    const procedureCounter = {};
    periodAppointments.forEach((apt) => {
        if (!hasAppointmentAttendance(apt)) return;
        const label = String(apt.procedure || 'Avaliacao').trim() || 'Avaliacao';
        procedureCounter[label] = (procedureCounter[label] || 0) + 1;
    });
    const procedimentos = Object.entries(procedureCounter)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([label, value]) => ({ label, value }));

    const dentistCounter = {};
    periodAppointments.forEach((apt) => {
        if (!hasAppointmentAttendance(apt)) return;
        const label = String(apt.doctor || 'Nao definido').trim() || 'Nao definido';
        dentistCounter[label] = (dentistCounter[label] || 0) + 1;
    });
    const porDentista = Object.entries(dentistCounter)
        .sort((a, b) => b[1] - a[1])
        .map(([label, value]) => ({ label, value }));

    const nonCanceledByDay = {};
    periodAppointments.forEach((apt) => {
        if (isCanceledAppointment(apt.__status)) return;
        const key = toLocalDayKey(apt.__dt);
        nonCanceledByDay[key] = (nonCanceledByDay[key] || 0) + 1;
    });
    const consultasSemana = buildTimelineSeries(periodStart, periodEnd, nonCanceledByDay);

    const treatmentsScoped = (tenantData.tratamentos || []).filter((t) => {
        if (isChiefRole(actor.role) || actor.role === ROLE_SECRETARIA) return true;
        if (actor.role !== ROLE_DENTISTA) return true;
        if (actor.dentistId && String(t.dentista_id || '') === String(actor.dentistId)) return true;
        if (actor.dentistNameNorm && normalizeProcedureName(t.dentista_nome || t.dentista || '') === actor.dentistNameNorm) return true;
        return false;
    });
    const statusPacientes = { em_tratamento: 0, avaliacao: 0, pausado: 0, finalizado: 0 };
    treatmentsScoped.forEach((t) => {
        const raw = String(t.status || '').toLowerCase().trim();
        if (raw === 'em_tratamento' || raw === 'em tratamento') statusPacientes.em_tratamento += 1;
        else if (raw === 'avaliacao') statusPacientes.avaliacao += 1;
        else if (raw === 'pausado') statusPacientes.pausado += 1;
        else if (raw === 'finalizado') statusPacientes.finalizado += 1;
    });

    const secretaryStatusOrder = ['Agendado', 'Confirmado', 'Realizado', 'Cancelado', 'Faltou'];
    const secretaryStatusCounter = {
        Agendado: 0,
        Confirmado: 0,
        Realizado: 0,
        Cancelado: 0,
        Faltou: 0
    };
    periodAppointments.forEach((apt) => {
        const status = normalizeAppointmentStatus(apt.__status);
        if (!secretaryStatusCounter[status] && secretaryStatusCounter[status] !== 0) return;
        secretaryStatusCounter[status] += 1;
    });
    const consultasPorStatusSemana = secretaryStatusOrder.map((label) => ({
        label,
        value: secretaryStatusCounter[label] || 0
    }));

    const hourCounter = {};
    periodAppointments.forEach((apt) => {
        const hour = Number(String(apt.time || '').split(':')[0]);
        if (!Number.isFinite(hour) || hour < 0 || hour > 23) return;
        const label = `${String(hour).padStart(2, '0')}:00`;
        hourCounter[label] = (hourCounter[label] || 0) + 1;
    });
    const distribuicaoHorario = Object.entries(hourCounter)
        .sort((a, b) => Number(a[0].slice(0, 2)) - Number(b[0].slice(0, 2)))
        .map(([label, value]) => ({ label, value }));

    const chiefStrategic = isChiefRole(actor.role) ?
        buildChiefStrategicAnalytics(tenantData, periodStart, periodEnd)
        : null;

    return {
        period,
        startDate: periodStart.toISOString(),
        endDate: periodEnd.toISOString(),
        atendimentosPorPeriodo,
        comparecimento,
        procedimentos,
        porDentista,
        consultasSemana,
        statusPacientes,
        consultasPorStatusSemana,
        distribuicaoHorario,
        faturamentoPorMes: chiefStrategic?.charts?.faturamentoPorMes || [],
        faturamentoPorDentista: chiefStrategic?.charts?.faturamentoPorDentista || [],
        pacientesFrequentes: chiefStrategic?.charts?.pacientesFrequentes || [],
        rankingPacientesGasto: chiefStrategic?.charts?.rankingPacientesGasto || [],
        strategicCards: chiefStrategic?.cards || {
            faturamentoPeriodo: 0,
            dentistasFaturando: 0,
            procedimentosRealizados: 0,
            pacientesFrequentes: 0,
            topPacienteGasto: 0
        }
    };
}

async function handleDashboardAnalytics(req, res) {
    const td = req.tenantData;
    const actor = req.actor || resolveActorContext(req, td);
    const periodKey = String(req.query.period || '30d');
    const cacheKey = `tenant:${req.tenantId}:dashboard:analytics:${periodKey}`;
    const cached = await cache.cacheGet(cacheKey);
    if (cached) return res.json(cached);

    const analytics = buildDashboardAnalyticsPayload(td, actor, periodKey);
    const payload = {
        tenantId: req.tenantId,
        clinicId: td.clinicId || null,
        role: actor.role,
        period: analytics.period,
        ...analytics
    };
    await cache.cacheSet(cacheKey, payload, 60);
    res.json(payload);
}

// ==============================================================
// ROTAS - DASHBOARD & STATS
// ==============================================================
app.get('/api/dashboard/analytics', validateTenant, handleDashboardAnalytics);
app.get('/dashboard/analytics', validateTenant, handleDashboardAnalytics);

app.get('/api/dashboard', validateTenant, async (req, res) => {
    const td      = req.tenantData;
    const actor = req.actor || resolveActorContext(req, td);
    const planKey = td.plan || 'basic';
    const plan = PLANS[planKey] || DEFAULT_PLANS[planKey] || DEFAULT_PLANS.basic;
    const monthlyLimit = td.monthlyLimit || plan.monthlyAttendances || 0;
    const monthlyUsed = td.monthlyUsed || 0;
    const periodKey = String(req.query.period || '30d');
    const cacheKey = `tenant:${req.tenantId}:dashboard:summary:${periodKey}`;
    const cached = await cache.cacheGet(cacheKey);
    if (cached) return res.json(cached);

    const reportAnalytics = buildDashboardAnalyticsPayload(td, actor, periodKey);
    const scopedAppointments = (td.appointments || []).filter((apt) => appointmentMatchesDentist(apt, actor));
    const scopedPatients = (td.patients || []).filter((p) => p.active !== false).filter((p) => patientMatchesDentist(p, scopedAppointments, actor));
    const treatmentsScoped = (td.tratamentos || []).filter((t) => {
        if (isChiefRole(actor.role) || actor.role === 'secretaria') return true;
        if (actor.role !== 'dentista') return true;
        return (actor.dentistId && String(t.dentista_id) === String(actor.dentistId));
    });
    const today   = new Date().toLocaleDateString('pt-BR');
    const weekAgo = new Date(Date.now() - 7*86400000);
    const monthAgo= new Date(Date.now() - 30*86400000);
    const key = `${req.tenantId}:`;

    const parseDate = d => { const [dd,mm,yy] = d.split('/').map(Number); return new Date(yy,mm-1,dd); };

    const todayApts   = scopedAppointments.filter(a => a.date === today && !isCanceledAppointment(a.status));
    const weekApts    = scopedAppointments.filter(a => parseDate(a.date) >= weekAgo && !isCanceledAppointment(a.status));
    const monthApts   = scopedAppointments.filter(a => parseDate(a.date) >= monthAgo && !isCanceledAppointment(a.status));
    const aiApts      = scopedAppointments.filter(a => a.createdBy === 'ai' && !isCanceledAppointment(a.status));
    const aiMonth     = aiApts.filter(a => parseDate(a.date) >= monthAgo);
    const totalConv   = Object.keys(conversationHistory).filter(k => k.startsWith(key)).length;
    const convRate = totalConv > 0 ? ((aiApts.length / totalConv) * 100).toFixed(1) : 0;
    const msgToday    = Object.values(conversationHistory)
        .filter((_,i) => Object.keys(conversationHistory)[i].startsWith(key))
        .reduce((s, h) => s + h.length, 0);
    const totalAgendamentos = scopedAppointments.length;
    const totalCancelamentos = scopedAppointments.filter(a => isCanceledAppointment(a.status)).length;
    const totalFaltas = scopedAppointments.filter(a => isMissedAppointment(a.status)).length;
    const totalPacientesEmTratamento = treatmentsScoped.filter(t => t.status === 'em_tratamento').length;
    const totalRetornosPendentes = scopedAppointments.filter((a) => {
        if (isCanceledAppointment(a.status)) return false;
        if (String(a.procedure || '').toLowerCase().includes('manutencao')) return false;
        return a.requer_retorno === true && !a.retorno_agendado;
    }).length;
    const avgResponseSeconds = calcAverageResponseSeconds(td.chatMessages || []);
    const canViewStrategicMetrics = isChiefRole(actor.role);
    const aiMetrics = canViewStrategicMetrics ?
        { totalConversations: totalConv, conversionRate: `${convRate}%`, satisfactionRate: '0%', aiAppointments: aiApts.length }
        : { totalConversations: 0, conversionRate: '0%', satisfactionRate: '0%', aiAppointments: 0 };
    const systemMetrics = canViewStrategicMetrics ?
        { employees: td.employees.filter(e => e.active !== false).length, activeChats: totalConv, messagesToday: msgToday, patients: scopedPatients.length }
        : { employees: 0, activeChats: 0, messagesToday: 0, patients: scopedPatients.length };
    const reportMetrics = canViewStrategicMetrics
        ? {
            faturamentoPeriodo: reportAnalytics?.strategicCards?.faturamentoPeriodo || 0,
            dentistasFaturando: reportAnalytics?.strategicCards?.dentistasFaturando || 0,
            procedimentosRealizados: reportAnalytics?.strategicCards?.procedimentosRealizados || 0,
            pacientesFrequentes: reportAnalytics?.strategicCards?.pacientesFrequentes || 0,
            topPacienteGasto: reportAnalytics?.strategicCards?.topPacienteGasto || 0
        }
        : {
            faturamentoPeriodo: 0,
            dentistasFaturando: 0,
            procedimentosRealizados: 0,
            pacientesFrequentes: 0,
            topPacienteGasto: 0
        };

    const upcoming = scopedAppointments
        .filter(a => {
            const normalized = normalizeAppointmentStatus(a.status);
            return normalized === 'Confirmado' || normalized === 'Agendado';
        })
        .sort((a,b) => parseDate(a.date) - parseDate(b.date))
        .slice(0, 8)
        .map(a => ({ id:a.id, patientName:a.patientName, date:a.date, time:a.time, doctor:a.doctor, phone:a.phone, procedure: a.procedure }));
    const roleDashboard = buildRoleDashboard(td, actor);

    const payload = {
        tenantId: req.tenantId,
        actor: {
            role: actor.role,
            dentistId: actor.dentistId || null,
            dentistName: actor.dentistName || null
        },
        monthlyUsed,
        monthlyLimit,
        metrics: {
            appointments: {
                today: todayApts.length, week: weekApts.length,
                month: monthApts.length, aiMonth: aiMonth.length,
                total: scopedAppointments.filter(a => !isCanceledAppointment(a.status)).length
            },
            patients: {
                total: scopedPatients.length,
                aiPatients: [...new Set(aiApts.map(a=>a.phone))].length,
                newThisMonth: [...new Set(monthApts.map(a=>a.phone))].length
            },
            ai: aiMetrics,
            system: systemMetrics,
            odontology: {
                patientsInTreatment: totalPacientesEmTratamento,
                pendingReturns: totalRetornosPendentes
            },
            report: reportMetrics
        },
        upcomingAppointments: upcoming,
        todayAppointments: todayApts,
        roleDashboard
    };
    await cache.cacheSet(cacheKey, payload, 60);
    res.json(payload);
});

// FIX: exigir feature relatorioFinanceiro nos relatórios básicos
app.get('/api/reports/basic', validateTenant, requireFeature('relatorioFinanceiro'), requireChief, (req, res) => {
    const td = req.tenantData;
    const actor = req.actor || resolveActorContext(req, td);
    const scopedAppointments = (td.appointments || []).filter((apt) => appointmentMatchesDentist(apt, actor));
    const now = new Date();
    const monthAgo = new Date(now.getTime() - 30 * 86400000);
    const parseDate = d => { const [dd, mm, yy] = String(d || '').split('/').map(Number); return new Date(yy, mm - 1, dd); };
    const apptsMonth = scopedAppointments.filter(a => parseDate(a.date) >= monthAgo);
    const key = `${req.tenantId}:`;
    const totalAtendimentos = Object.keys(conversationHistory).filter(k => k.startsWith(key)).length;
    res.json({
        totalAtendimentos,
        totalAgendamentos: apptsMonth.length,
        cancelamentos: apptsMonth.filter(a => isCanceledAppointment(a.status)).length,
        faltas: apptsMonth.filter(a => isMissedAppointment(a.status)).length,
        tempoMedioRespostaSegundos: calcAverageResponseSeconds(td.chatMessages || [])
    });
});

app.get('/api/reports/strategic', validateTenant, requireFeature('dashboardAvancado'), requireChief, (req, res) => {
    const td = req.tenantData;
    const period = normalizeAnalyticsPeriod(req.query.period || '30d');
    const now = new Date();
    const startDate = getAnalyticsStartDate(period, now);
    const endDate = new Date(now);
    endDate.setHours(23, 59, 59, 999);
    const analytics = buildDashboardAnalyticsPayload(td, req.actor || resolveActorContext(req, td), period);
    const strategic = buildChiefStrategicAnalytics(td, startDate, endDate);
    res.json({
        period,
        startDate: startDate.toISOString(),
        endDate: endDate.toISOString(),
        cards: strategic.cards,
        charts: {
            faturamentoPorMes: strategic.charts.faturamentoPorMes,
            faturamentoPorDentista: strategic.charts.faturamentoPorDentista,
            procedimentosMaisRealizados: analytics.procedimentos,
            pacientesMaisFrequentes: strategic.charts.pacientesFrequentes,
            rankingPacientesGasto: strategic.charts.rankingPacientesGasto
        }
    });
});

app.get('/api/stats', validateTenant, requireFeature('dashboardAvancado'), requireChief, (req, res) => {
    res.json(emitStats(req.tenantId));
});

app.get('/api/insights/strategic', validateTenant, requireFeature('dashboardAvancado'), requireChief, (req, res) => {
    ensureTenantOdontologyData(req.tenantData);
    const actor = req.actor || resolveActorContext(req, req.tenantData);
    const inactiveMonths = Math.max(1, Number(req.query.inactiveMonths) || 6);
    const data = buildStrategicInsights(req.tenantData, actor, { inactiveMonths, budgetOpenDays: 30 });
    res.json(data);
});

app.get('/api/relatorio/dentista/:id', validateTenant, requireChief, (req, res) => {
    ensureTenantOdontologyData(req.tenantData);
    const dentistId = String(req.params.id || '').trim();
    if (!dentistId) return res.status(400).json({ error: 'Dentista invalido' });
    const dentist = (req.tenantData.employees || []).find((e) => String(e.id) === dentistId);
    if (!dentist) return res.status(404).json({ error: 'Dentista nao encontrado' });

    const dentistAppointments = (req.tenantData.appointments || [])
        .filter((apt) => String(apt.dentista_id || '') === dentistId);
    const nonCanceled = dentistAppointments.filter((apt) => !isCanceledAppointment(apt.status));
    const comparecimentos = dentistAppointments.filter((apt) => hasAppointmentAttendance(apt)).length;
    const cancelamentos = dentistAppointments.filter((apt) => isCanceledAppointment(apt.status)).length;
    const procedimentos = {};
    dentistAppointments.forEach((apt) => {
        const proc = String(apt.procedure || 'Avaliacao').trim();
        procedimentos[proc] = (procedimentos[proc] || 0) + 1;
    });
    const monthGroups = {};
    dentistAppointments.forEach((apt) => {
        const key = toMonthKey(safeDateFromBR(apt.date, apt.time));
        if (!key) return;
        monthGroups[key] = (monthGroups[key] || 0) + 1;
    });
    const mediaMensal = Object.keys(monthGroups).length ?
        (dentistAppointments.length / Object.keys(monthGroups).length)
        : 0;

    const activePatientSet = new Set(
        (req.tenantData.tratamentos || [])
            .filter((t) => String(t.dentista_id || '') === dentistId)
            .filter((t) => String(t.status || '').toLowerCase() === 'em_tratamento')
            .map((t) => String(t.paciente_id || ''))
            .filter(Boolean)
    );

    res.json({
        dentista: {
            id: dentist.id,
            nome: dentist.name || 'Dentista',
            especialidade: dentist.specialty || ''
        },
        total_consultas: dentistAppointments.length,
        comparecimentos,
        cancelamentos,
        pacientes_ativos: activePatientSet.size,
        procedimentos_realizados: procedimentos,
        media_mensal: Math.round(mediaMensal * 10) / 10,
        taxa_comparecimento: formatRate(nonCanceled.length ? (comparecimentos / nonCanceled.length) * 100 : 0)
    });
});

// ==============================================================
// ROTAS - CONFIGURAÇÕES
// ==============================================================
app.get('/api/clinic', validateTenant, requireChief, (req, res) => {
    const td = req.tenantData;
    ensureTenantOdontologyData(td);
    res.json({
        clinicInfo: td.clinicInfo || {},
        hours: td.hours || {},
        systemPrompt: td.systemPrompt || '',
        botActive: td.botActive !== false,
        botMode: td.botMode || 'hours',
        aiConfig: td.aiConfig || {},
        config: td.config || {},
        employees: td.employees || [],
        holidays: td.holidays || [],
        darkMode: td.darkMode || false,
        modules: td.modules || {},
        waAutoConnect: td.waAutoConnect || false,
        procedimentosOdontologicos: td.procedimentosOdontologicos || [],
        odontologyContextTerms: td.odontologyContextTerms || []
    });
});

app.post('/api/clinic', validateTenant, requireChief, (req, res) => {
    const td = req.tenantData;
    const allowed = ['clinicInfo','hours','systemPrompt','botActive','botMode','aiConfig','config','holidays','darkMode','procedimentosOdontologicos','odontologyContextTerms'];
    for (const k of allowed) if (req.body[k] !== undefined) td[k] = req.body[k];
    ensureTenantOdontologyData(td);
    td.lastActivity = new Date().toISOString();
    saveDB();
    res.json({ success: true });
});

// /api/save - compatível com o script.js original (type + data)
app.post('/api/save', validateTenant, requireChief, (req, res) => {
    const td = req.tenantData;
    // Novo formato: campo direto
    const allowed = ['clinicInfo','hours','systemPrompt','botActive','botMode','aiConfig','config','holidays','darkMode','procedimentosOdontologicos','odontologyContextTerms'];
    let updated = false;
    for (const k of allowed) {
        if (req.body[k] !== undefined) { td[k] = req.body[k]; updated = true; }
    }
    // Formato legado: { type, data }
    if (!updated && req.body.type && req.body.data !== undefined) {
        const map = { clinicInfo:'clinicInfo', hours:'hours', prompt:'systemPrompt' };
        const field = map[req.body.type];
        if (field) { td[field] = req.body.type === 'clinicInfo' ? {...td.clinicInfo, ...req.body.data} : req.body.data; updated = true; }
    }
    if (!updated) return res.status(400).json({ error: 'Nenhum campo válido' });
    ensureTenantOdontologyData(td);
    td.lastActivity = new Date().toISOString();
    saveDB();
    res.json({ success: true });
});

function normalizeServicesList(inputServices) {
    const base = Array.isArray(inputServices) ? inputServices : [];
    const cleaned = [];
    const seen = new Set();
    for (const raw of base) {
        const name = String(raw?.name || '').trim();
        if (!name) continue;
        const key = normalizeTextForSafety(name);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        cleaned.push({
            id: raw?.id || uuidv4(),
            name,
            durationMin: Math.max(15, Number(raw?.durationMin) || 60),
            active: raw?.active !== false
        });
    }
    return cleaned.length ? cleaned : DEFAULT_CONFIG.services.map(s => ({ ...s }));
}

app.get('/api/config', validateTenant, (req, res) => {
    ensureTenantOdontologyData(req.tenantData);
    const merged = { ...DEFAULT_CONFIG, ...(req.tenantData.config || {}) };
    merged.services = normalizeServicesList(merged.services);
    merged.procedimentosOdontologicos = req.tenantData.procedimentosOdontologicos || [];
    res.json(merged);
});
app.post('/api/config', validateTenant, requireChief, (req, res) => {
    req.tenantData.config = { ...DEFAULT_CONFIG, ...req.body };
    req.tenantData.config.services = normalizeServicesList(req.tenantData.config.services);
    if (Array.isArray(req.body.procedimentosOdontologicos)) {
        req.tenantData.procedimentosOdontologicos = normalizeProcedureCatalog(req.body.procedimentosOdontologicos);
    } else {
        const existing = normalizeProcedureCatalog(req.tenantData.procedimentosOdontologicos);
        const byName = new Map(existing.map((p) => [normalizeProcedureName(p.nome_procedimento), p]));
        req.tenantData.procedimentosOdontologicos = req.tenantData.config.services.map((service) => {
            const key = normalizeProcedureName(service.name);
            const prev = byName.get(key);
            return normalizeProcedureDefinition({
                id: prev?.id || `proc-${key}`,
                nome_procedimento: service.name,
                duracao_padrao: service.durationMin,
                descricao: prev?.descricao || '',
                requer_retorno: prev?.requer_retorno || false,
                dias_retorno_sugerido: prev?.dias_retorno_sugerido || 0,
                ativa_fluxo_pos_consulta: prev?.ativa_fluxo_pos_consulta || false
            });
        }).filter(Boolean);
    }
    ensureTenantOdontologyData(req.tenantData);
    saveDB();
    res.json({ success: true, config: req.tenantData.config });
});

app.get('/api/ai/config', validateTenant, requireChief, (req, res) => res.json(normalizeAiConfig(req.tenantData.aiConfig)));
app.post('/api/ai/config', validateTenant, requireChief, (req, res) => {
    req.tenantData.aiConfig = normalizeAiConfig({ ...req.tenantData.aiConfig, ...req.body });
    saveDB();
    res.json({ success: true, aiConfig: req.tenantData.aiConfig });
});
app.post('/api/ai/config/reset', validateTenant, requireChief, (req, res) => {
    req.tenantData.aiConfig = buildDefaultAiConfig();
    saveDB();
    res.json({ success: true, aiConfig: req.tenantData.aiConfig });
});

function computeNPSByDentist(reviews, employees) {
    const byDentist = {};
    reviews.forEach((r) => {
        const id = r.targetId || r.dentista_id || 'clinica';
        if (!byDentist[id]) byDentist[id] = { ratings: [], name: '' };
        byDentist[id].ratings.push(Number(r.rating));
        if (!byDentist[id].name) {
            const emp = employees.find((e) => e.id === id || e.dentista_id === id);
            byDentist[id].name = emp?.name || 'Clinica';
        }
    });
    return Object.entries(byDentist).map(([id, { ratings, name }]) => ({
        id,
        name,
        count: ratings.length,
        avgRating: ratings.length ? Math.round((ratings.reduce((s, v) => s + v, 0) / ratings.length) * 10) / 10 : 0
    }));
}

app.get('/api/nps/dashboard', validateTenant, requireChief, (req, res) => {
    const td = getTenantData(req.tenantId);
    if (!td) return res.status(404).json({ error: 'not_found' });

    const reviews = td.reviews || [];
    const period = Number(req.query.days || 30);
    const since = new Date(Date.now() - period * 86400000);

    const recentReviews = reviews.filter((r) => new Date(r.createdAt || 0) >= since);
    const ratings = recentReviews.map((r) => Number(r.rating)).filter((n) => n >= 1 && n <= 5);
    const avgRating = ratings.length ? ratings.reduce((s, v) => s + v, 0) / ratings.length : 0;

    const promoters = ratings.filter((r) => r === 5).length;
    const detractors = ratings.filter((r) => r <= 2).length;
    const npsScore = ratings.length ? Math.round(((promoters - detractors) / ratings.length) * 100) : null;

    const surveySent = (td.appointments || []).filter((a) => a.npsSentAt &&
        new Date(a.npsSentAt) >= since).length;
    const surveyAnswered = recentReviews.filter((r) => r.source === 'auto_post_consultation').length;
    const responseRate = surveySent > 0 ? Math.round((surveyAnswered / surveySent) * 100) : 0;

    res.json({
        period,
        totalReviews: recentReviews.length,
        avgRating: Math.round(avgRating * 10) / 10,
        npsScore,
        promoters,
        detractors,
        neutrals: ratings.length - promoters - detractors,
        surveySent,
        surveyAnswered,
        responseRate,
        byDentist: computeNPSByDentist(recentReviews, td.employees || [])
    });
});

app.patch('/api/settings/nps', validateTenant, requireChief, (req, res) => {
    const td = getTenantData(req.tenantId);
    if (!td) return res.status(404).json({ error: 'not_found' });

    const { enabled, delayHours, customMessage } = req.body;
    td.npsConfig = {
        ...td.npsConfig,
        enabled: enabled !== false,
        delayHours: Math.max(0, Math.min(48, Number(delayHours || 2))),
        customMessage: String(customMessage || '').slice(0, 500)
    };
    saveDB();
    res.json({ ok: true, npsConfig: td.npsConfig });
});

app.post('/api/darkmode', validateTenant, (req, res) => {
    req.tenantData.darkMode = !!req.body.darkMode;
    saveDB();
    res.json({ success: true });
});

// ==============================================================
// ROTAS - WHATSAPP
// ==============================================================
app.post('/api/whatsapp/connect', validateTenant, requireChief, async (req, res) => {
    try {
        const tenantId = req.tenantId;
        const state = getWAState(tenantId);
        const existing = whatsappClients[tenantId];
        req.tenantData.waAutoConnect = false;
        logSensitiveAction(req, 'whatsapp_connect_request', { waStatus: state.status });
        saveDB();

        if (existing && state.status === 'ready') {
            return res.json({ success: true, status: 'ready', phoneNumber: state.phoneNumber });
        }
        if (existing && (state.status === 'initializing' || state.status === 'qr' || state.status === 'authenticated')) {
            return res.json({
                success: true,
                status: state.status,
                qrCode: state.qrCode || null,
                qrGeneratedAt: state.qrGeneratedAt || null,
                qrExpiresAt: state.qrExpiresAt || null
            });
        }

        const forceNew = existing && ['error', 'disconnected'].includes(state.status);
        initializeWhatsAppClient(tenantId, { forceNew: !!forceNew })
            .catch(e => console.error(`[${tenantId}] Erro ao conectar WA:`, e.message));

        res.json({ success: true, status: 'initializing', message: 'Cliente WhatsApp iniciado' });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/whatsapp/generate-qr', validateTenant, requireChief, async (req, res) => {
    try {
        const tenantId = req.tenantId;
        const state = getWAState(tenantId);
        const existing = whatsappClients[tenantId];
        req.tenantData.waAutoConnect = false;
        logSensitiveAction(req, 'whatsapp_generate_qr', { waStatus: state.status });
        saveDB();

        if (existing && state.status === 'ready') {
            return res.json({ success: true, status: 'ready', phoneNumber: state.phoneNumber || null });
        }

        if (existing && ['initializing', 'authenticated'].includes(state.status)) {
            return res.json({
                success: true,
                status: state.status,
                message: 'A conexão do WhatsApp já está sendo preparada.'
            });
        }

        const qrExpiresAtMs = state.qrExpiresAt ? new Date(state.qrExpiresAt).getTime() : 0;
        if (existing && state.status === 'qr' && state.qrCode && qrExpiresAtMs > (Date.now() + 10000)) {
            return res.json({
                success: true,
                status: 'qr',
                qrCode: state.qrCode || null,
                qrGeneratedAt: state.qrGeneratedAt || null,
                qrExpiresAt: state.qrExpiresAt || null
            });
        }

        state.status = 'initializing';
        state.qrCode = null;
        state.qrGeneratedAt = null;
        state.qrExpiresAt = null;
        emitWAStatus(tenantId, 'Inicializando');

        (async () => {
            if (existing) {
                await destroyWhatsAppClient(tenantId, { keepRetries: false });
            } else {
                resetWAReconnectState(state);
            }
            const freshState = getWAState(tenantId);
            freshState.manualDisconnect = false;
            await initializeWhatsAppClient(tenantId, { forceNew: true, manualQr: true });
        })().catch((error) => {
            const failedState = getWAState(tenantId);
            failedState.status = 'error';
            failedState.lastError = error?.message || String(error);
            failedState.lastErrorAt = new Date().toISOString();
            emitWAStatus(tenantId, 'Erro ao Inicializar', { message: failedState.lastError });
            console.error(`[${tenantId}] Erro ao gerar QR do WhatsApp:`, failedState.lastError);
        });

        return res.json({
            success: true,
            status: 'initializing',
            qrCode: null,
            qrGeneratedAt: null,
            qrExpiresAt: null,
            message: 'Gerando novo QR Code.'
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/whatsapp/disconnect', validateTenant, requireChief, async (req, res) => {
    try {
        const tenantId = req.tenantId;
        await destroyWhatsAppClient(tenantId, { logoutFirst: true });
        emitWAStatus(tenantId, 'Desconectado');
        req.tenantData.waAutoConnect = false;
        logSensitiveAction(req, 'whatsapp_disconnect', {});
        saveDB();
        res.json({ success: true });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/whatsapp/status', validateTenant, requireChief, (req, res) => {
    const state     = getWAState(req.tenantId);
    const client    = whatsappClients[req.tenantId];
    const connected = state.status === 'ready' || !!(client && client.info);
    res.json({
        connected,
        status: state.status,
        qrCode: state.qrCode || null,
        qrGeneratedAt: state.qrGeneratedAt || null,
        qrExpiresAt: state.qrExpiresAt || null,
        number: connected ? (state.phoneNumber || client?.info?.wid?.user || null) : null,
        name: connected ? (client?.info?.pushname || null) : null
    });
});

app.get('/api/security/logs', validateTenant, requireChief, (req, res) => {
    ensureTenantSecurityLog(req.tenantData);
    const limit = Math.max(20, Math.min(500, Number(req.query.limit) || 200));
    const logs = req.tenantData.securityLogs.slice(-limit).reverse();
    res.json({ logs, protectionMode: !!getWASafetyState(req.tenantId).protectionMode });
});

app.get('/api/export/logs', validateTenant, requireChief, (req, res) => {
    ensureTenantExportData(req.tenantData);
    const limit = Math.max(20, Math.min(1000, Number(req.query.limit) || 200));
    const logs = req.tenantData.exportLogs.slice(-limit).reverse();
    res.json({ logs });
});

app.get('/api/notifications', validateTenant, (req, res) => {
    ensureTenantNotificationData(req.tenantData);
    const actorUserId = resolveActorUserId(req);
    const actorRole = normalizeActorRole(req.actor?.role);
    const limit = Math.max(20, Math.min(400, Number(req.query.limit) || 120));
    const rows = (req.tenantData.notifications || [])
        .filter((n) => {
            if (isChiefRole(actorRole)) return String(n.user_id || '') === actorUserId || !n.user_id;
            return String(n.user_id || '') === actorUserId;
        })
        .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0))
        .slice(0, limit);
    res.json({ notifications: rows });
});

app.patch('/api/notifications/:id/read', validateTenant, (req, res) => {
    ensureTenantNotificationData(req.tenantData);
    const actorUserId = resolveActorUserId(req);
    const idx = (req.tenantData.notifications || []).findIndex((n) => String(n.id) === String(req.params.id));
    if (idx === -1) return res.status(404).json({ error: 'Notificacao nao encontrada' });
    const row = req.tenantData.notifications[idx];
    if (String(row.user_id || '') !== actorUserId && !isChiefRole(normalizeActorRole(req.actor?.role))) {
        return res.status(403).json({ error: 'Sem permissao para editar notificacao' });
    }
    req.tenantData.notifications[idx] = { ...row, lida: true, read_at: new Date().toISOString() };
    const globalIdx = (multiTenantDB.notifications || []).findIndex((n) => String(n.id) === String(req.params.id));
    if (globalIdx >= 0) multiTenantDB.notifications[globalIdx] = { ...multiTenantDB.notifications[globalIdx], lida: true, read_at: new Date().toISOString() };
    saveDB();
    res.json({ success: true });
});

app.patch('/api/notifications/read-all', validateTenant, (req, res) => {
    ensureTenantNotificationData(req.tenantData);
    const actorUserId = resolveActorUserId(req);
    let changed = 0;
    req.tenantData.notifications = (req.tenantData.notifications || []).map((n) => {
        if (String(n.user_id || '') !== actorUserId) return n;
        if (n.lida === true) return n;
        changed += 1;
        return { ...n, lida: true, read_at: new Date().toISOString() };
    });
    if (changed) {
        const affected = new Set(
            req.tenantData.notifications
                .filter((n) => String(n.user_id || '') === actorUserId && n.lida === true)
                .map((n) => String(n.id))
        );
        multiTenantDB.notifications = (multiTenantDB.notifications || []).map((n) =>
            affected.has(String(n.id)) ? { ...n, lida: true, read_at: new Date().toISOString() } : n
        );
        saveDB();
    }
    res.json({ success: true, updated: changed });
});

app.post('/api/whatsapp/send-message', validateTenant, requireChiefOrSecretary, async (req, res) => {
    const { phone, message } = req.body;
    if (!phone || !message) return res.status(400).json({ error: 'phone e message obrigatorios' });
    if (Array.isArray(phone)) return res.status(400).json({ error: 'Envio em massa bloqueado' });
    const client = whatsappClients[req.tenantId];
    if (!client) return res.status(503).json({ error: 'WhatsApp nao conectado para esta conta' });
    try {
        await enqueueWASend(req.tenantId, client, phone, message, { source: 'human' });
        const humanMsg = appendChatMessage(req.tenantId, phone, message, 'human', new Date().toISOString());
        emitLiveChatMessage(req.tenantId, {
            tenantId: req.tenantId,
            from: humanMsg?.phone || normalizeChatPhone(phone),
            text: message,
            role: 'human',
            timestamp: humanMsg?.timestamp || new Date().toISOString(),
            messageType: 'text'
        });
        saveDB();
        res.json({ success: true });
    } catch(e) { res.status(500).json({ error: 'Falha: ' + e.message }); }
});
app.post('/api/whatsapp/send-audio', validateTenant, requireChiefOrSecretary, upload.single('audio'), async (req, res) => {
    const cleanupUploaded = () => {
        try {
            if (req.file?.path && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
        } catch (_) {}
    };
    try {
        const phone = String(req.body?.phone || '').trim();
        const caption = String(req.body?.caption || '').trim();
        if (!phone || !req.file) {
            cleanupUploaded();
            return res.status(400).json({ error: 'phone e audio obrigatorios' });
        }
        if (Array.isArray(req.body?.phone)) {
            cleanupUploaded();
            return res.status(400).json({ error: 'Envio em massa bloqueado' });
        }
        if (!MessageMedia) {
            cleanupUploaded();
            return res.status(503).json({ error: 'Envio de audio indisponivel no momento' });
        }
        const allowedMime = new Set([
            'audio/ogg',
            'audio/opus',
            'audio/mpeg',
            'audio/mp3',
            'audio/mp4',
            'audio/aac',
            'audio/wav',
            'audio/x-wav',
            'audio/webm'
        ]);
        const mimeType = String(req.file.mimetype || '').toLowerCase();
        if (!allowedMime.has(mimeType)) {
            cleanupUploaded();
            return res.status(400).json({ error: 'Formato de audio nao suportado' });
        }
        const client = whatsappClients[req.tenantId];
        if (!client) {
            cleanupUploaded();
            return res.status(503).json({ error: 'WhatsApp nao conectado para esta conta' });
        }
        const media = MessageMedia.fromFilePath(req.file.path);
        await enqueueWASend(req.tenantId, client, phone, caption, {
            source: 'human',
            media,
            sendOptions: { sendAudioAsVoice: true }
        });
        const fileName = path.basename(req.file.path);
        const mediaUrl = `/uploads/${encodeURIComponent(req.tenantId)}/${encodeURIComponent(fileName)}`;
        const label = caption || 'Áudio enviado';
        const humanMsg = appendChatMessage(req.tenantId, phone, label, 'human', new Date().toISOString(), {
            intencao_detectada: 'audio',
            message_type: 'audio',
            media_url: mediaUrl,
            mime_type: mimeType,
            file_name: req.file.originalname || fileName
        });
        emitLiveChatMessage(req.tenantId, {
            tenantId: req.tenantId,
            from: humanMsg?.phone || normalizeChatPhone(phone),
            text: label,
            role: 'human',
            timestamp: humanMsg?.timestamp || new Date().toISOString(),
            messageType: 'audio',
            mediaUrl,
            mimeType,
            fileName: req.file.originalname || fileName
        });
        saveDB();
        res.json({ success: true, mediaUrl });
    } catch(e) {
        cleanupUploaded();
        res.status(500).json({ error: 'Falha: ' + e.message });
    }
});
app.get('/api/livechat/messages', validateTenant, requireFeature('livechat'), requireChiefOrSecretary, (req, res) => {
    const td = req.tenantData;
    ensureTenantChatData(td);
    pruneTenantChatMessages(req.tenantId);
    saveDB();

    const byPhone = {};
    (td.chatMessages || []).forEach(m => {
        const phone = normalizeChatPhone(m.phone);
        if (!byPhone[phone]) byPhone[phone] = [];
        byPhone[phone].push({
            id: m.id || uuidv4(),
            phone,
            text: m.text || '',
            role: m.role || 'user',
            timestamp: m.timestamp || new Date().toISOString(),
            message_type: m.message_type || 'text',
            media_url: m.media_url || '',
            mime_type: m.mime_type || '',
            file_name: m.file_name || ''
        });
    });

    const conversations = Object.keys(byPhone).map(phone => {
        const messages = byPhone[phone].sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
        return {
            phone,
            messages,
            lastTimestamp: messages.length ? messages[messages.length - 1].timestamp : null
        };
    }).sort((a, b) => new Date(b.lastTimestamp || 0) - new Date(a.lastTimestamp || 0));

    res.json({
        success: true,
        retentionHours: Number(td.chatConfig?.retentionHours || 48),
        conversations,
        handoffs: td.handoffs || {}
    });
});

app.put('/api/livechat/config', validateTenant, requireFeature('livechat'), requireChiefOrSecretary, (req, res) => {
    const td = req.tenantData;
    ensureTenantChatData(td);
    const retentionHours = Math.max(1, Math.min(720, Number(req.body?.retentionHours) || 48));
    td.chatConfig.retentionHours = retentionHours;
    pruneTenantChatMessages(req.tenantId);
    saveDB();
    res.json({ success: true, retentionHours });
});

app.delete('/api/livechat/messages', validateTenant, requireFeature('livechat'), requireChiefOrSecretary, (req, res) => {
    const td = req.tenantData;
    ensureTenantChatData(td);
    const phones = Array.isArray(req.body?.phones)
        ? req.body.phones.map(normalizeChatPhone).filter(Boolean)
        : [];

    if (!phones.length) {
        td.chatMessages = [];
    } else {
        const selected = new Set(phones);
        td.chatMessages = td.chatMessages.filter(m => !selected.has(normalizeChatPhone(m.phone)));
    }

    saveDB();
    res.json({ success: true });
});

app.post('/api/livechat/takeover', validateTenant, requireFeature('livechat'), requireChiefOrSecretary, (req, res) => {
    const td = req.tenantData;
    ensureTenantAutomationData(td);
    const phone = normalizeChatPhone(req.body?.phone);
    const active = req.body?.active !== false;
    if (!phone) return res.status(400).json({ error: 'phone obrigatório' });
    td.handoffs[phone] = {
        active,
        since: new Date().toISOString(),
        by: req.body?.by || td.loginUser || 'atendente'
    };
    saveDB();
    const handoffNotification = {
        tenantId: req.tenantId,
        type: active ? 'handoff_started' : 'handoff_finished',
        title: active ? 'Atendimento humano ativado' : 'Atendimento humano encerrado',
        body: `${phone} ${active ? 'foi transferido para atendente' : 'voltou para automação'}`
    };
    io.to(`${req.tenantId}:role:${ROLE_CHEFE}`).emit('notification', handoffNotification);
    io.to(`${req.tenantId}:role:${ROLE_SECRETARIA}`).emit('notification', handoffNotification);
    res.json({ success: true, phone, active });
});
app.post('/api/bot/toggle', validateTenant, requireChief, (req, res) => {
    const td = req.tenantData;
    // Suporta: { active: bool } ou { mode: 'always'|'hours'|'off' }
    if (req.body.mode !== undefined) {
        td.botMode   = req.body.mode; // 'always' | 'hours' | 'off'
        td.botActive = req.body.mode !== 'off';
    } else {
        td.botActive = req.body.active !== undefined ? !!req.body.active : !td.botActive;
        td.botMode = td.botActive ? (td.botMode === 'off' ? 'hours' : td.botMode) : 'off';
    }
    saveDB();
    logActivity(req.tenantId, `bot_mode_${td.botMode}`, 'system');
    io.to(req.tenantId).emit('bot_status', { tenantId: req.tenantId, active: td.botActive, mode: td.botMode });
    res.json({ success: true, botActive: td.botActive, botMode: td.botMode });
});

// ==============================================================
// ROTAS - FUNCIONÁRIOS
// ==============================================================
function serializeEmployeeForActor(employee, actorRole, tenantData) {
    if (!employee) return null;
    const candidateIds = [
        employee.id,
        employee.userId,
        employee.dentista_id,
        employee.dentist_id
    ].map((value) => String(value || '').trim()).filter(Boolean);
    const candidateSet = new Set(candidateIds);
    const preferredRole = normalizeEmployeeRole(employee.role, employee.specialty) === ROLE_DENTISTA ? 'dentista' : 'funcionario';
    const targetTypes = preferredRole === 'dentista' ? ['dentista', 'funcionario'] : ['funcionario', 'dentista'];
    const reviews = Array.isArray(tenantData?.reviews) ? tenantData.reviews : [];
    const summaries = Array.isArray(tenantData?.ratingSummaries) ? tenantData.ratingSummaries : [];
    let bestSummary = { avg_rating: 0, count: 0 };

    targetTypes.forEach((targetType) => {
        candidateIds.forEach((targetId) => {
            const cached = summaries.find((item) =>
                String(item?.target_type || '') === targetType &&
                String(item?.target_id || '') === targetId
            );
            if (cached && Number(cached.count || 0) >= Number(bestSummary.count || 0)) {
                bestSummary = {
                    avg_rating: Number(cached.avg_rating || 0),
                    count: Number(cached.count || 0)
                };
            }
        });
    });

    if (!bestSummary.count && reviews.length && candidateSet.size) {
        const rows = reviews.filter((review) =>
            !review.deleted_at &&
            review.verified === true &&
            String(review.status || '') === 'published' &&
            candidateSet.has(String(review.target_id || '').trim()) &&
            targetTypes.includes(String(review.target_type || '').trim().toLowerCase())
        );
        if (rows.length) {
            const count = rows.length;
            const avg = rows.reduce((sum, row) => sum + Number(row.rating || 0), 0) / count;
            bestSummary = {
                avg_rating: Number(avg.toFixed(2)),
                count
            };
        }
    }

    const base = {
        id: employee.id,
        name: employee.name || '',
        specialty: employee.specialty || '',
        role: normalizeEmployeeRole(employee.role, employee.specialty),
        status: normalizeEmployeeStatus(employee.status, employee.active !== false),
        active: employee.active !== false,
        cro: employee.cro || '',
        dentista_id: employee.dentista_id || null,
        updatedAt: employee.updatedAt || null,
        createdAt: employee.createdAt || null
    };
    if (actorRole === ROLE_CHEFE) {
        base.email = employee.email || '';
        base.phone = employee.phone || '';
        base.commission_percentage = Number(employee.commission_percentage || 0) || 0;
        base.userId = employee.userId || null;
        base.permissions = buildActorPermissions(
            normalizeEmployeeRole(employee.role, employee.specialty),
            employee.permissions
        );
    }
    base.review_summary = bestSummary;
    return base;
}

app.get('/api/employees', validateTenant, (req, res) => {
    const actor = req.actor || resolveActorContext(req, req.tenantData);
    const rows = (req.tenantData.employees || [])
        .filter((e) => e.active !== false)
        .map((e) => serializeEmployeeForActor(e, actor.role, req.tenantData))
        .filter(Boolean);
    res.json(rows);
});

app.post('/api/employees', validateTenant, requireChief, (req, res) => {
    const name = String(req.body?.name || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const role = normalizeEmployeeRole(req.body?.role, req.body?.specialty);
    const status = normalizeEmployeeStatus(req.body?.status, req.body?.active !== false);
    const active = status === 'ativo';
    const specialty = String(req.body?.specialty || '').trim() || (role === ROLE_DENTISTA ? 'Dentista Clinico Geral' : 'Secretaria');
    const phone = String(req.body?.phone || '').trim();
    const commissionPercentage = Math.max(0, Math.min(100, Number(req.body?.commission_percentage || req.body?.commissionPercentage || 0) || 0));
    const permissions = normalizeActorPermissionOverrides(req.body?.permissions);
    if (!name) return res.status(400).json({ error: 'Nome obrigatorio' });
    if (!EMPLOYEE_ALLOWED_ROLES.has(role)) return res.status(400).json({ error: 'Role invalido. Permitido: dentista ou secretaria' });
    if (!email) return res.status(400).json({ error: 'E-mail obrigatorio para criar usuario interno' });
    if (!req.body?.password && !req.body?.passwordHash) return res.status(400).json({ error: 'Senha obrigatoria para criar usuario interno' });

    const roleLimit = getEmployeeRoleLimit(req.tenantData, role);
    if (roleLimit !== null && countActiveEmployeesByRole(req.tenantData, role) >= roleLimit) {
        return res.status(403).json({ error: 'Limite de contas atingido para este perfil', role, limit: roleLimit, locked: true });
    }

    const emailInUse = Object.values(multiTenantDB.users || {}).some((u) =>
        String(u?.tenantId || '') === String(req.tenantId) &&
        normalizeCredentialValue(u?.email) === normalizeCredentialValue(email) &&
        u.active !== false
    );
    if (emailInUse) return res.status(409).json({ error: 'E-mail ja cadastrado nesta clinica' });

    Promise.resolve((async () => {
        let passwordHash = normalizeStoredPasswordHash(req.body?.passwordHash || '');
        if (!passwordHash && req.body?.password) {
            const policy = securityModule?.service?.validatePasswordPolicy ? securityModule.service.validatePasswordPolicy(req.body.password) : { valid: true, errors: [] };
            if (!policy.valid) return res.status(400).json({ error: policy.errors.join('. '), details: policy.errors });
            passwordHash = securityModule?.service?.hashPassword ? await securityModule.service.hashPassword(String(req.body.password)) : sha256(String(req.body.password));
        }
        const employeeId = uuidv4();
        const emp = {
            id: employeeId,
            name,
            email,
            role,
            status,
            active,
            specialty,
            cro: String(req.body?.cro || '').trim(),
            phone,
            permissions,
            commission_percentage: commissionPercentage,
            dentista_id: role === ROLE_DENTISTA ? employeeId : null,
            passwordHash,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        };
        const user = upsertTenantUserRecord({
            nome: name,
            email,
            username: email,
            passwordHash,
            role,
            clinica_id: req.tenantData.clinicId || null,
            tenantId: req.tenantId,
            dentista_id: emp.dentista_id,
            status,
            active,
            permissions,
            owner: false,
            created_at: emp.createdAt
        });
        emp.userId = user.id;
        req.tenantData.employees.push(emp);
        logSensitiveAction(req, 'employee_created', {
            employeeId: emp.id,
            employeeRole: emp.role,
            employeeStatus: emp.status
        });
        saveDB();
        io.to(req.tenantId).emit('data_updated', { type: 'employees' });
        return res.json({ success: true, employee: serializeEmployeeForActor(emp, ROLE_CHEFE, req.tenantData) });
    })()).catch((error) => {
        console.error('[employee create]', error);
        return res.status(500).json({ error: 'Erro ao criar funcionario' });
    });
});

app.put('/api/employees/:id', validateTenant, requireChief, (req, res) => {
    const idx = req.tenantData.employees.findIndex(e => e.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'Não encontrado' });
    const current = req.tenantData.employees[idx];
    const nextRole = req.body?.role !== undefined
        ? normalizeEmployeeRole(req.body.role, req.body?.specialty ?? current.specialty)
        : normalizeEmployeeRole(current.role, req.body?.specialty ?? current.specialty);
    if (!EMPLOYEE_ALLOWED_ROLES.has(nextRole)) return res.status(400).json({ error: 'Role invalido. Permitido: dentista ou secretaria' });

    const nextName = req.body?.name !== undefined ? String(req.body.name || '').trim() : current.name;
    const nextEmail = req.body?.email !== undefined ? String(req.body.email || '').trim().toLowerCase() : (current.email || '');
    const nextStatus = req.body?.status !== undefined
        ? normalizeEmployeeStatus(req.body.status, req.body?.active !== false)
        : normalizeEmployeeStatus(current.status, current.active !== false);
    const nextActive = req.body?.active !== undefined ? !!req.body.active : nextStatus === 'ativo';
    const nextSpecialty = req.body?.specialty !== undefined
        ? String(req.body.specialty || '').trim()
        : String(current.specialty || '').trim();
    const nextPhone = req.body?.phone !== undefined ? String(req.body.phone || '').trim() : String(current.phone || '').trim();
    const nextCommissionPercentage = req.body?.commission_percentage !== undefined || req.body?.commissionPercentage !== undefined
        ? Math.max(0, Math.min(100, Number(req.body?.commission_percentage ?? req.body?.commissionPercentage ?? 0) || 0))
        : Math.max(0, Math.min(100, Number(current.commission_percentage || 0) || 0));
    const nextPermissions = req.body?.permissions !== undefined
        ? normalizeActorPermissionOverrides(req.body.permissions)
        : normalizeActorPermissionOverrides(current.permissions);

    if (nextActive) {
        const roleLimit = getEmployeeRoleLimit(req.tenantData, nextRole);
        if (roleLimit !== null) {
            const currentRole = normalizeEmployeeRole(current.role, current.specialty);
            const baseCount = countActiveEmployeesByRole(req.tenantData, nextRole);
            const adjustedCount = currentRole === nextRole && current.active !== false ? baseCount - 1 : baseCount;
            if (adjustedCount >= roleLimit) {
                return res.status(403).json({ error: 'Limite de contas atingido para este perfil', role: nextRole, limit: roleLimit, locked: true });
            }
        }
    }

    if (!nextName) return res.status(400).json({ error: 'Nome obrigatorio' });
    if (!nextEmail) return res.status(400).json({ error: 'E-mail obrigatorio' });

    const emailConflict = Object.values(multiTenantDB.users || {}).some((u) =>
        String(u?.tenantId || '') === String(req.tenantId) &&
        normalizeCredentialValue(u?.email) === normalizeCredentialValue(nextEmail) &&
        String(u?.id || '') !== String(current.userId || '')
    );
    if (emailConflict) return res.status(409).json({ error: 'E-mail ja utilizado por outro usuario da clinica' });

    Promise.resolve((async () => {
        let nextPasswordHash = current.passwordHash || '';
        if (req.body?.passwordHash !== undefined) {
            nextPasswordHash = normalizeStoredPasswordHash(req.body.passwordHash || '');
        } else if (req.body?.password !== undefined && String(req.body.password).trim()) {
            const policy = securityModule?.service?.validatePasswordPolicy ? securityModule.service.validatePasswordPolicy(req.body.password) : { valid: true, errors: [] };
            if (!policy.valid) return res.status(400).json({ error: policy.errors.join('. '), details: policy.errors });
            nextPasswordHash = securityModule?.service?.hashPassword ? await securityModule.service.hashPassword(String(req.body.password)) : sha256(String(req.body.password));
        }

        const updated = {
            ...current,
            name: nextName,
            email: nextEmail,
            role: nextRole,
            specialty: nextSpecialty || (nextRole === ROLE_DENTISTA ? 'Dentista Clinico Geral' : 'Secretaria'),
            status: nextStatus,
            active: nextActive,
            cro: req.body?.cro !== undefined ? String(req.body.cro || '').trim() : (current.cro || ''),
            phone: nextPhone,
            permissions: nextPermissions,
            commission_percentage: nextCommissionPercentage,
            dentista_id: nextRole === ROLE_DENTISTA ? (current.dentista_id || current.id) : null,
            updatedAt: new Date().toISOString()
        };
        if (nextPasswordHash) updated.passwordHash = nextPasswordHash;
        req.tenantData.employees[idx] = updated;

        const user = upsertTenantUserRecord({
            id: current.userId || null,
            nome: updated.name,
            email: updated.email,
            username: updated.email,
            passwordHash: updated.passwordHash || '',
            role: updated.role,
            clinica_id: req.tenantData.clinicId || null,
            tenantId: req.tenantId,
            dentista_id: updated.dentista_id,
            status: updated.status,
            active: updated.active,
            permissions: updated.permissions,
            owner: false,
            created_at: current.createdAt || new Date().toISOString()
        });
        updated.userId = user.id;
        req.tenantData.employees[idx] = updated;

        logSensitiveAction(req, 'employee_updated', {
            employeeId: updated.id,
            employeeRole: updated.role,
            employeeStatus: updated.status
        });
        saveDB();
        io.to(req.tenantId).emit('data_updated', { type: 'employees' });
        return res.json({ success: true, employee: serializeEmployeeForActor(updated, ROLE_CHEFE, req.tenantData) });
    })()).catch((error) => {
        console.error('[employee update]', error);
        return res.status(500).json({ error: 'Erro ao atualizar funcionario' });
    });
});

app.delete('/api/employees/:id', validateTenant, requireChief, verifyDelete, (req, res) => {
    const idx = req.tenantData.employees.findIndex(e => e.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'Não encontrado' });
    req.tenantData.employees[idx].active = false;
    req.tenantData.employees[idx].status = 'inativo';
    req.tenantData.employees[idx].updatedAt = new Date().toISOString();
    const userId = req.tenantData.employees[idx].userId;
    if (userId && multiTenantDB.users?.[userId]) {
        multiTenantDB.users[userId].active = false;
        multiTenantDB.users[userId].status = 'inativo';
        multiTenantDB.users[userId].updated_at = new Date().toISOString();
    }
    logSensitiveAction(req, 'employee_deleted', {
        employeeId: req.tenantData.employees[idx].id
    });
    saveDB();
    io.to(req.tenantId).emit('data_updated', { type: 'employees' });
    res.json({ success: true });
});

function findPatientByAnyId(tenantData, idOrPhone) {
    return (tenantData.patients || []).find((p) =>
        String(p.id) === String(idOrPhone) ||
        normalizeChatPhone(p.phone) === normalizeChatPhone(idOrPhone)
    ) || null;
}

function sanitizeTreatmentPayload(payload, fallbackStatus) {
    const data = payload || {};
    const statusRaw = String(data.status || fallbackStatus || 'avaliacao').toLowerCase().trim();
    const status = isTreatmentStatusValid(statusRaw) ? statusRaw : 'avaliacao';
    const tooth = Number(data.dente_numero);
    return {
        paciente_id: data.paciente_id || data.patientId || null,
        orcamento_id: data.orcamento_id || data.orcamentoId || null,
        dentista_id: data.dentista_id || data.doctorId || null,
        status,
        especialidade: String(data.especialidade || '').trim(),
        plano_tratamento: String(data.plano_tratamento || '').trim(),
        retorno_recomendado_em: data.retorno_recomendado_em || null,
        observacoes_clinicas: String(data.observacoes_clinicas || '').trim(),
        dente_numero: DENTAL_TOOTH_NUMBERS.includes(tooth) ? tooth : null,
        dentes_regiao: String(data.dentes_regiao || '').trim(),
        repetir_manutencao: data.repetir_manutencao === true,
        qtd_repeticoes: data.qtd_repeticoes !== undefined ? Number(data.qtd_repeticoes || 0) || 0 : null,
        valor_mensalidade: data.valor_mensalidade !== undefined ? Number(data.valor_mensalidade || 0) || 0 : null,
        data_primeira_mensalidade: data.data_primeira_mensalidade || null,
        valor_total_calculado: data.valor_total_calculado !== undefined ? Number(data.valor_total_calculado || 0) || 0 : null,
        datas_manutencao: Array.isArray(data.datas_manutencao) ? data.datas_manutencao : [],
        evolucoes: Array.isArray(data.evolucoes) ? data.evolucoes : []
    };
}

function parseMaintenanceStartDate(value) {
    if (!value) return null;
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
    const raw = String(value || '').trim();
    if (!raw) return null;
    if (raw.includes('/')) {
        return parseBRDate(raw);
    }
    const parsed = new Date(raw);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function addMonthsSafe(baseDate, months) {
    const date = new Date(baseDate.getTime());
    const currentDay = date.getDate();
    date.setMonth(date.getMonth() + months, 1);
    const lastDay = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
    date.setDate(Math.min(currentDay, lastDay));
    return date;
}

function buildMaintenanceSchedule(startDate, repetitions, mensalidade) {
    const totalReps = Math.max(0, Number(repetitions || 0) || 0);
    const value = Math.max(0, Number(mensalidade || 0) || 0);
    if (!totalReps || !value || !startDate) {
        return { total: 0, datas: [] };
    }
    const datas = [];
    for (let i = 0; i < totalReps; i += 1) {
        const date = addMonthsSafe(startDate, i);
        datas.push({
            data: date.toISOString(),
            status: 'pendente',
            valor: value
        });
    }
    return { total: roundMoney(totalReps * value), datas };
}

function normalizeOdontogramProcedure(value) {
    const normalized = normalizeIntentText(value).replace(/\s+/g, '_');
    const map = {
        carie: 'carie',
        restauracao: 'restauracao',
        canal: 'canal',
        extracao: 'extracao',
        implante: 'implante',
        coroa: 'coroa',
        protese: 'protese',
        limpeza: 'limpeza',
        outro: 'outro'
    };
    return map[normalized] || (normalized ? 'outro' : 'avaliacao');
}

function inferOdontogramStatusByProcedure(procedure) {
    const normalized = normalizeOdontogramProcedure(procedure);
    if (normalized === 'carie') return 'em_tratamento';
    if (normalized === 'avaliacao') return 'saudavel';
    return 'tratado';
}

function serializeOdontogramEntry(item) {
    const tooth = Number(item?.dente_numero ?? item?.tooth_number);
    const procedure = normalizeOdontogramProcedure(item?.procedimento_realizado || item?.procedimento || item?.tipo || item?.procedure);
    const statusRaw = String(item?.status_dente || item?.status || inferOdontogramStatusByProcedure(procedure)).toLowerCase().trim();
    const patientId = item?.paciente_id || item?.patientId || item?.patient_id || null;
    const dentistId = item?.dentista_id || item?.dentist_id || item?.doctorId || null;
    const dentistName = String(item?.dentista_nome || item?.dentist_name || '').trim();
    const notes = String(item?.observacao || item?.notes || '').trim();
    const date = String(item?.data || item?.date || new Date().toLocaleDateString('pt-BR')).trim();
    const normalizedTooth = DENTAL_TOOTH_NUMBERS.includes(tooth) ? tooth : null;
    return {
        ...item,
        paciente_id: patientId,
        patientId,
        patient_id: patientId,
        dente_numero: normalizedTooth,
        tooth_number: normalizedTooth,
        procedimento_realizado: procedure,
        procedure,
        observacao: notes,
        notes,
        data: date,
        date,
        dentista_id: dentistId,
        dentist_id: dentistId,
        dentista_nome: dentistName,
        dentist_name: dentistName,
        status_dente: ['tratado', 'em_tratamento', 'saudavel'].includes(statusRaw) ? statusRaw : 'saudavel'
    };
}

function sanitizeOdontogramEntry(payload, patientId, actor) {
    const tooth = Number(payload?.dente_numero ?? payload?.tooth_number);
    const procedure = normalizeOdontogramProcedure(payload?.procedimento_realizado || payload?.procedimento || payload?.tipo || payload?.procedure);
    const statusRaw = String(payload?.status_dente || payload?.status || inferOdontogramStatusByProcedure(procedure)).toLowerCase().trim();
    const actorName = String(actor?.dentistName || actor?.userName || '').trim();
    return serializeOdontogramEntry({
        id: payload?.id || uuidv4(),
        paciente_id: patientId,
        dente_numero: DENTAL_TOOTH_NUMBERS.includes(tooth) ? tooth : null,
        procedimento_realizado: procedure,
        observacao: String(payload?.observacao || payload?.notes || '').trim(),
        data: String(payload?.data || payload?.date || new Date().toLocaleDateString('pt-BR')).trim(),
        dentista_id: payload?.dentista_id || payload?.dentist_id || actor?.dentistId || null,
        dentista_nome: String(payload?.dentista_nome || payload?.dentist_name || actorName || '').trim(),
        status_dente: ['tratado', 'em_tratamento', 'saudavel'].includes(statusRaw) ? statusRaw : 'saudavel',
        updatedAt: new Date().toISOString()
    });
}

const backendModules = registerBackendRoutes({
    app,
    io,
    storageRoot: path.join(__dirname, 'storage', 'finance'),
    storage,
    saveDB,
    getDatabase: () => multiTenantDB,
    validateTenant,
    validateAdmin,
    requireRoles,
    getTenantData,
    getUsersStore: () => multiTenantDB.users || {},
    getAllTenants: () => multiTenantDB.tenants || {},
    ensureChiefUserForTenant,
    appendSecurityLog,
    uuidv4,
    normalizeChatPhone,
    findPatientByAnyId,
    patientMatchesDentist,
    appointmentMatchesDentist,
    getWhatsAppClient: (tenantId) => whatsappClients[tenantId] || null,
    enqueueWASend,
    whatsappTemplateDefault: process.env.WHATSAPP_TEMPLATE_DEFAULT || '',
    jwtSecret: JWT_SECRET,
    notify: emitRoleScopedNotification
});
const auditModule = backendModules.audit;
securityModule = backendModules.security;
const financeModule = backendModules.finance;
const odontogramaModule = backendModules.odontograma;
const reportsModule = backendModules.reports;
const professionalsModule = backendModules.professionals;
const materialsModule = backendModules.materials;
const stockModule = backendModules.stock;
const patientPhotosModule = backendModules.patientPhotos;
const patientDocumentsModule = backendModules.patientDocuments;
const reviewsModule = backendModules.reviews;
const orcamentosModule = backendModules.orcamentos;
const vendasModule = backendModules.vendas;
const permissionsModule = backendModules.permissions;
const funnelModule = backendModules.funnel;
const runAuditDigestJob = createAuditDigestJob(auditModule?.service);
const runPruneDeletedReviews = createPruneDeletedReviewsJob(reviewsModule);

app.get('/api/procedures', validateTenant, (req, res) => {
    ensureTenantOdontologyData(req.tenantData);
    res.json({ procedures: req.tenantData.procedimentosOdontologicos || [] });
});

app.get('/api/tratamentos/lista', validateTenant, requireFeature('tratamentos'), ensureDentistScopeAccess, (req, res) => {
    ensureTenantOdontologyData(req.tenantData);
    const list = (req.tenantData.procedimentosOdontologicos || []).map((item) => ({
        tratamento_nome: item.nome_procedimento || item.nome || item.procedure || ''
    })).filter((item) => item.tratamento_nome);
    res.json({ tratamentos: list });
});

app.put('/api/procedures', validateTenant, requireRoles(['chefe']), (req, res) => {
    req.tenantData.procedimentosOdontologicos = normalizeProcedureCatalog(req.body?.procedures);
    syncConfigFromOdontologyProcedures(req.tenantData);
    saveDB();
    res.json({ success: true, procedures: req.tenantData.procedimentosOdontologicos });
});

app.patch('/api/procedures/:id', validateTenant, requireRoles(['chefe']), (req, res) => {
    ensureTenantOdontologyData(req.tenantData);
    const idx = req.tenantData.procedimentosOdontologicos.findIndex((p) => String(p.id) === String(req.params.id));
    if (idx === -1) return res.status(404).json({ error: 'Procedimento nao encontrado' });
    const merged = normalizeProcedureDefinition({ ...req.tenantData.procedimentosOdontologicos[idx], ...req.body, id: req.params.id });
    if (!merged) return res.status(400).json({ error: 'Dados de procedimento invalidos' });
    req.tenantData.procedimentosOdontologicos[idx] = merged;
    syncConfigFromOdontologyProcedures(req.tenantData);
    saveDB();
    res.json({ success: true, procedure: merged });
});

app.get('/api/treatments', validateTenant, requireFeature('tratamentos'), ensureDentistScopeAccess, (req, res) => {
    ensureTenantOdontologyData(req.tenantData);
    const actor = req.actor || resolveActorContext(req, req.tenantData);
    const patientMap = new Map((req.tenantData.patients || []).map((p) => [String(p.id), p]));
    const scoped = (req.tenantData.tratamentos || []).filter((t) => {
        if (isChiefRole(actor.role) || actor.role === 'secretaria') return true;
        if (actor.role !== 'dentista') return true;
        return actor.dentistId && String(t.dentista_id) === String(actor.dentistId);
    }).map((t) => ({
        ...t,
        patientName: patientMap.get(String(t.paciente_id))?.name || null
    }));
    res.json({ treatments: scoped });
});

app.get('/api/tratamentos/:pacienteId/lista', validateTenant, requireFeature('tratamentos'), ensureDentistScopeAccess, (req, res) => {
    ensureTenantOdontologyData(req.tenantData);
    const actor = req.actor || resolveActorContext(req, req.tenantData);
    const patient = findPatientByAnyId(req.tenantData, req.params.pacienteId);
    if (!patient) return res.status(404).json({ error: 'Paciente nao encontrado' });
    if (!patientMatchesDentist(patient, req.tenantData.appointments || [], actor)) {
        return res.status(403).json({ error: 'Sem acesso aos tratamentos deste paciente' });
    }
    let rows = (req.tenantData.tratamentos || []).filter((t) => String(t.paciente_id) === String(patient.id));
    if (actor.role === 'dentista' && actor.dentistId) {
        rows = rows.filter((t) => String(t.dentista_id) === String(actor.dentistId));
    }
    rows = rows.sort((a, b) => new Date(b.updatedAt || b.createdAt || 0) - new Date(a.updatedAt || a.createdAt || 0));
    res.json({ treatments: rows });
});

function handleCreateTreatment(req, res) {
    ensureTenantOdontologyData(req.tenantData);
    const actor = req.actor || resolveActorContext(req, req.tenantData);
    const body = sanitizeTreatmentPayload(req.body, 'avaliacao');
    const patient = findPatientByAnyId(req.tenantData, body.paciente_id);
    if (!patient) return res.status(404).json({ error: 'Paciente nao encontrado' });
    body.paciente_id = patient.id;
    if (actor.role === 'dentista') {
        body.dentista_id = actor.dentistId;
    } else if (!body.dentista_id) {
        body.dentista_id = req.body?.dentista_id || null;
    }
    if (actor.role === 'dentista' && !body.dentista_id) {
        return res.status(400).json({ error: 'Dentista sem identificacao para vinculo do tratamento' });
    }
    const treatment = {
        id: uuidv4(),
        ...body,
        createdByRole: actor.role,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
    };
    if (treatment.repetir_manutencao === true) {
        const startDate = parseMaintenanceStartDate(treatment.data_primeira_mensalidade);
        const schedule = buildMaintenanceSchedule(startDate, treatment.qtd_repeticoes, treatment.valor_mensalidade);
        treatment.valor_total_calculado = schedule.total;
        treatment.datas_manutencao = schedule.datas;
        if (schedule.datas.length) {
            if (!Array.isArray(req.tenantData.lancamentosFinanceiros)) req.tenantData.lancamentosFinanceiros = [];
            const dentistName = String(req.body?.dentista_nome || actor?.dentistName || actor?.userName || '').trim();
                schedule.datas.forEach((item) => {
                    req.tenantData.lancamentosFinanceiros.push({
                        id: uuidv4(),
                        paciente_id: treatment.paciente_id,
                        tratamento_id: treatment.id,
                        orcamento_id: treatment.orcamento_id || null,
                        dentista: dentistName,
                        plano: String(treatment.plano_tratamento || '').trim(),
                        tratamento_nome: String(treatment.plano_tratamento || '').trim(),
                        dentes_regiao: treatment.dentes_regiao || (treatment.dente_numero ? `Dente ${treatment.dente_numero}` : ''),
                        tipo: 'receita',
                        valor: Number(item.valor || 0) || 0,
                        vencimento: item.data,
                        data_pagamento: null,
                        status: 'pendente',
                    observacao: 'Mensalidade de manutencao',
                    criado_em: new Date().toISOString()
                });
            });
        }
    }
    req.tenantData.tratamentos.push(treatment);
    patient.status_tratamento = treatment.status;
    patient.retorno_recomendado_em = treatment.retorno_recomendado_em || patient.retorno_recomendado_em || null;
    if (treatment.dentista_id) patient.dentista_id = treatment.dentista_id;
    saveDB();
    res.json({ success: true, treatment });
}

app.post('/api/treatments', validateTenant, requireFeature('tratamentos'), requireRoles(['dentista', 'chefe']), (req, res) => {
    return handleCreateTreatment(req, res);
});

app.post('/api/tratamentos', validateTenant, requireFeature('tratamentos'), requireRoles(['dentista', 'chefe']), (req, res) => {
    return handleCreateTreatment(req, res);
});

app.put('/api/treatments/:id', validateTenant, ensureDentistScopeAccess, (req, res) => {
    ensureTenantOdontologyData(req.tenantData);
    const actor = req.actor || resolveActorContext(req, req.tenantData);
    const idx = req.tenantData.tratamentos.findIndex((t) => String(t.id) === String(req.params.id));
    if (idx === -1) return res.status(404).json({ error: 'Tratamento nao encontrado' });
    const current = req.tenantData.tratamentos[idx];
    if (actor.role === 'dentista' && actor.dentistId && String(current.dentista_id) !== String(actor.dentistId)) {
        return res.status(403).json({ error: 'Dentista sem acesso a este tratamento' });
    }

    const clinicalFields = new Set(['plano_tratamento', 'observacoes_clinicas', 'retorno_recomendado_em', 'dentista_id']);
    const bodyKeys = Object.keys(req.body || {});
    if (actor.role === 'secretaria' && bodyKeys.some((k) => clinicalFields.has(k))) {
        return res.status(403).json({ error: 'Secretaria nao pode editar campos clinicos do tratamento' });
    }

    const next = { ...current };
    if (req.body.status !== undefined) {
        const status = String(req.body.status).toLowerCase().trim();
        if (!isTreatmentStatusValid(status)) return res.status(400).json({ error: 'Status de tratamento invalido' });
        next.status = status;
    }
    if (req.body.plano_tratamento !== undefined && actor.role !== 'secretaria') {
        next.plano_tratamento = String(req.body.plano_tratamento || '').trim();
    }
    if (req.body.retorno_recomendado_em !== undefined && actor.role !== 'secretaria') {
        next.retorno_recomendado_em = req.body.retorno_recomendado_em || null;
    }
    if (req.body.observacoes_clinicas !== undefined && actor.role !== 'secretaria') {
        next.observacoes_clinicas = String(req.body.observacoes_clinicas || '').trim();
    }
    if (req.body.dentista_id !== undefined && isChiefRole(actor.role)) {
        next.dentista_id = req.body.dentista_id || null;
    }
    if (req.body.dente_numero !== undefined && actor.role !== 'secretaria') {
        const tooth = Number(req.body.dente_numero);
        next.dente_numero = DENTAL_TOOTH_NUMBERS.includes(tooth) ? tooth : null;
    }
    if (req.body.dentes_regiao !== undefined && actor.role !== 'secretaria') {
        next.dentes_regiao = String(req.body.dentes_regiao || '').trim();
    }

    next.updatedAt = new Date().toISOString();
    req.tenantData.tratamentos[idx] = next;
    const patient = findPatientByAnyId(req.tenantData, next.paciente_id);
    if (patient) {
        patient.status_tratamento = next.status;
        if (next.retorno_recomendado_em) patient.retorno_recomendado_em = next.retorno_recomendado_em;
    }
    saveDB();
    res.json({ success: true, treatment: next });
});

app.post('/api/tratamentos/:id/evolucao', validateTenant, requireFeature('tratamentos'), requireClinicalEditor, ensureDentistScopeAccess, (req, res) => {
    ensureTenantOdontologyData(req.tenantData);
    const actor = req.actor || resolveActorContext(req, req.tenantData);
    const idx = req.tenantData.tratamentos.findIndex((t) => String(t.id) === String(req.params.id));
    if (idx === -1) return res.status(404).json({ error: 'Tratamento nao encontrado' });
    const current = req.tenantData.tratamentos[idx];
    if (actor.role === 'dentista' && actor.dentistId && String(current.dentista_id) !== String(actor.dentistId)) {
        return res.status(403).json({ error: 'Dentista sem acesso a este tratamento' });
    }
    const texto = String(req.body?.texto || '').trim();
    if (!texto) return res.status(400).json({ error: 'Texto da evolucao obrigatorio' });
    const dentista = String(req.body?.dentista || actor?.dentistName || actor?.userName || '').trim() || 'Dentista';
    const evolucao = {
        texto,
        data: new Date().toISOString(),
        dentista
    };
    if (!Array.isArray(current.evolucoes)) current.evolucoes = [];
    current.evolucoes.push(evolucao);
    current.updatedAt = new Date().toISOString();
    req.tenantData.tratamentos[idx] = current;
    saveDB();
    res.json({ success: true, evolucao, treatment: current });
});

app.get('/api/patients/:patientId/odontogram', validateTenant, requireFeature('odontograma'), ensureDentistScopeAccess, (req, res) => {
    ensureTenantOdontologyData(req.tenantData);
    const actor = req.actor || resolveActorContext(req, req.tenantData);
    const patient = findPatientByAnyId(req.tenantData, req.params.patientId);
    if (!patient) return res.status(404).json({ error: 'Paciente nao encontrado' });
    if (!patientMatchesDentist(patient, req.tenantData.appointments || [], actor)) {
        return res.status(403).json({ error: 'Sem acesso ao odontograma deste paciente' });
    }
    const entries = (req.tenantData.odontograma || [])
        .filter((o) => String(o.paciente_id) === String(patient.id))
        .sort((a, b) => new Date(b.updatedAt || b.data || 0) - new Date(a.updatedAt || a.data || 0));
    res.json({ patientId: patient.id, entries: entries.map((entry) => serializeOdontogramEntry(entry)) });
});

app.post('/api/patients/:patientId/odontogram', validateTenant, requireFeature('odontograma'), requireClinicalEditor, ensureDentistScopeAccess, (req, res) => {
    ensureTenantOdontologyData(req.tenantData);
    const actor = req.actor || resolveActorContext(req, req.tenantData);
    const patient = findPatientByAnyId(req.tenantData, req.params.patientId);
    if (!patient) return res.status(404).json({ error: 'Paciente nao encontrado' });
    if (!patientMatchesDentist(patient, req.tenantData.appointments || [], actor)) {
        return res.status(403).json({ error: 'Sem acesso ao odontograma deste paciente' });
    }
    const entry = sanitizeOdontogramEntry(req.body, patient.id, actor);
    if (!entry.dente_numero) return res.status(400).json({ error: 'Numero do dente invalido' });
    req.tenantData.odontograma.unshift(entry);
    if (req.tenantData.odontograma.length > 10000) {
        req.tenantData.odontograma = req.tenantData.odontograma.slice(0, 10000);
    }
    saveDB();
    res.json({ success: true, entry });
});

app.put('/api/patients/:patientId/clinical', validateTenant, requireClinicalEditor, ensureDentistScopeAccess, (req, res) => {
    ensureTenantOdontologyData(req.tenantData);
    const actor = req.actor || resolveActorContext(req, req.tenantData);
    const patient = findPatientByAnyId(req.tenantData, req.params.patientId);
    if (!patient) return res.status(404).json({ error: 'Paciente nao encontrado' });
    if (!patientMatchesDentist(patient, req.tenantData.appointments || [], actor)) {
        return res.status(403).json({ error: 'Sem acesso ao prontuario deste paciente' });
    }
    ensurePatientClinicalRecord(patient);
    if (req.body.anamnese !== undefined) patient.anamnese = String(req.body.anamnese || '').trim();
    if (req.body.observacoes_clinicas !== undefined) patient.observacoes_clinicas = String(req.body.observacoes_clinicas || '').trim();
    if (req.body.medicacao_pos_consulta !== undefined) patient.medicacao_pos_consulta = String(req.body.medicacao_pos_consulta || '').trim();
    if (req.body.retorno_recomendado_em !== undefined) patient.retorno_recomendado_em = req.body.retorno_recomendado_em || null;
    if (req.body.anamnese_estruturada !== undefined) {
        patient.anamnese_estruturada = normalizeAnamneseStructured(req.body.anamnese_estruturada, patient.anamnese_estruturada);
    }
    const clinicalPatch = { ...(req.body.clinicalRecord || {}) };
    ['historico_medico', 'alergias', 'doencas_preexistentes', 'medicamentos_em_uso', 'cirurgias_anteriores', 'observacoes_medicas', 'anotacoes_dentista'].forEach((field) => {
        if (req.body[field] !== undefined) clinicalPatch[field] = req.body[field];
    });
    if (Object.keys(clinicalPatch).length) {
        patient.clinicalRecord = normalizeClinicalRecordPayload(clinicalPatch, patient.clinicalRecord);
    }
    patient.updatedAt = new Date().toISOString();
    saveDB();
    res.json({ success: true, patient });
});

app.get('/api/patients/:patientId/clinical-history', validateTenant, ensureDentistScopeAccess, (req, res) => {
    ensureTenantOdontologyData(req.tenantData);
    const actor = req.actor || resolveActorContext(req, req.tenantData);
    const patient = findPatientByAnyId(req.tenantData, req.params.patientId);
    if (!patient) return res.status(404).json({ error: 'Paciente nao encontrado' });
    if (!patientMatchesDentist(patient, req.tenantData.appointments || [], actor)) {
        return res.status(403).json({ error: 'Sem acesso ao historico clinico deste paciente' });
    }
    ensurePatientClinicalRecord(patient);

    const appts = (req.tenantData.appointments || [])
        .filter((a) => normalizeChatPhone(a.phone) === normalizeChatPhone(patient.phone))
        .sort((a, b) => (parseBRDateTime(b.date, b.time) || 0) - (parseBRDateTime(a.date, a.time) || 0));
    const proceduresHistory = appts.map((a) => ({
        id: a.id,
        date: a.date,
        time: a.time,
        procedure: a.procedure || 'Avaliacao',
        status: a.status,
        doctor: a.doctor || null,
        requiresReturn: a.requer_retorno === true
    }));
    const files = (req.tenantData.fileDocuments || [])
        .filter((f) => String(f.patientId) === String(patient.id) && f.status !== 'excluido_logico');
    const groupedFiles = files.reduce((acc, file) => {
        const cat = String(file.categoria || 'geral');
        if (!acc[cat]) acc[cat] = [];
        acc[cat].push({
            id: file.id,
            originalName: file.originalName,
            uploadedAt: file.uploadedAt,
            status: file.status
        });
        return acc;
    }, {});
    const treatmentSummary = getPatientActiveTreatmentSummary(req.tenantData, patient.id);
    const odontogram = (req.tenantData.odontograma || [])
        .filter((o) => String(o.paciente_id) === String(patient.id))
        .sort((a, b) => new Date(b.updatedAt || b.data || 0) - new Date(a.updatedAt || a.data || 0))
        .map((entry) => serializeOdontogramEntry(entry));
    const latestAppointment = proceduresHistory[0] || null;
    const safePatient = sanitizePatientForActor(patient, actor);
    const historyTimeline = buildPatientHistoryTimeline(req.tenantData, patient, actor);
    const financeRows = (req.tenantData.lancamentosFinanceiros || [])
        .filter((row) => String(row.paciente_id) === String(patient.id));
    let totalRecebido = 0;
    let totalAberto = 0;
    let ultimoPagamento = null;
    let proximoVencimento = null;
    financeRows.forEach((row) => {
        if (String(row.tipo || 'receita') === 'despesa') return;
        if (String(row.status || '').toLowerCase() === 'cancelado') return;
        const valor = Number(row.valor || 0) || 0;
        const pagoEm = row.data_pagamento || row.dataPagamento || null;
        if (String(row.status || '').toLowerCase() === 'recebido' || pagoEm) {
            totalRecebido += valor;
            if (pagoEm) {
                if (!ultimoPagamento || new Date(pagoEm) > new Date(ultimoPagamento)) ultimoPagamento = pagoEm;
            }
        } else {
            totalAberto += valor;
            const venc = row.vencimento || row.vencimento_em || null;
            if (venc) {
                if (!proximoVencimento || new Date(venc) < new Date(proximoVencimento)) proximoVencimento = venc;
            }
        }
    });
    const totalPrevisto = totalRecebido + totalAberto;

    res.json({
        patient: {
            id: safePatient.id,
            name: safePatient.name,
            phone: safePatient.phone,
            email: safePatient.email || '',
            cpfMasked: safePatient.cpfMasked || '',
            date_of_birth: safePatient.date_of_birth || safePatient.data_nascimento || safePatient.birthDate || '',
            address: safePatient.address || safePatient.endereco || safePatient.endereco_completo || '',
            notes: safePatient.notes || safePatient.observacoes_administrativas || safePatient.observacoes || '',
            anamnese: safePatient.anamnese || '',
            observacoes_clinicas: safePatient.observacoes_clinicas || '',
            medicacao_pos_consulta: safePatient.medicacao_pos_consulta || '',
            anamnese_estruturada: safePatient.anamnese_estruturada || {},
            clinicalRecord: safePatient.clinicalRecord || normalizeClinicalRecordPayload(null, null),
            anamnese_historico: Array.isArray(safePatient.anamnese_historico) ? safePatient.anamnese_historico : [],
            evolucao_clinica: Array.isArray(safePatient.evolucao_clinica) ? safePatient.evolucao_clinica : [],
            status_tratamento: treatmentSummary.activeTreatment?.status || safePatient.status_tratamento || 'avaliacao',
            retorno_recomendado_em: treatmentSummary.activeTreatment?.retorno_recomendado_em || safePatient.retorno_recomendado_em || null
        },
        summary: {
            plano_tratamento: treatmentSummary.activeTreatment?.plano_tratamento || '',
            ultima_consulta: latestAppointment ? `${latestAppointment.date} ${latestAppointment.time}` : null,
            retorno_recomendado: treatmentSummary.activeTreatment?.retorno_recomendado_em || patient.retorno_recomendado_em || null
        },
        treatments: treatmentSummary.allTreatments,
        proceduresHistory,
        odontogram,
        filesByCategory: groupedFiles,
        historyTimeline,
        financialSummary: {
            total_recebido: Math.round(totalRecebido * 100) / 100,
            total_a_receber: Math.round(totalAberto * 100) / 100,
            total_previsto: Math.round(totalPrevisto * 100) / 100,
            ultimo_pagamento: ultimoPagamento,
            proximo_vencimento: proximoVencimento,
            total_lancamentos: financeRows.length
        }
    });
});

app.get('/api/files', validateTenant, ensureDentistScopeAccess, (req, res) => {
    ensureTenantOdontologyData(req.tenantData);
    const actor = req.actor || resolveActorContext(req, req.tenantData);
    const categoryFilter = String(req.query.categoria || '').toLowerCase().trim();
    const statusFilter = String(req.query.status || '').toLowerCase().trim();
    const byPatient = new Map((req.tenantData.patients || []).map((p) => [String(p.id), p]));
    const visiblePatientIds = new Set(
        (req.tenantData.patients || [])
            .filter((p) => patientMatchesDentist(p, req.tenantData.appointments || [], actor))
            .map((p) => String(p.id))
    );
    const rows = (req.tenantData.fileDocuments || [])
        .filter((f) => visiblePatientIds.has(String(f.patientId)))
        .filter((f) => !categoryFilter || String(f.categoria || '').toLowerCase() === categoryFilter)
        .filter((f) => !statusFilter || String(f.status || '').toLowerCase() === statusFilter)
        .filter((f) => String(f.status || '').toLowerCase() !== 'excluido_logico')
        .sort((a, b) => new Date(b.uploadedAt || b.createdAt || 0) - new Date(a.uploadedAt || a.createdAt || 0))
        .map((f) => ({
            id: f.id,
            patientId: f.patientId,
            patientName: byPatient.get(String(f.patientId))?.name || 'Paciente',
            patientPhone: byPatient.get(String(f.patientId))?.phone || '',
            originalName: f.originalName,
            categoria: f.categoria || 'geral',
            uploadedAt: f.uploadedAt || f.createdAt,
            status: f.status,
            mimeType: f.mimeType || f.fileType || '',
            size: Number(f.size || 0),
            permitir_acesso_ia: !!f.permitir_acesso_ia,
            permitir_exibir_para_cliente: !!f.permitir_exibir_para_cliente
        }));
    res.json({ files: rows });
});

app.post('/api/patients/:patientId/documents/link', validateTenant, ensureDentistScopeAccess, (req, res) => {
    const actor = req.actor || resolveActorContext(req, req.tenantData);
    const patient = findPatientByAnyId(req.tenantData, req.params.patientId);
    if (!patient) return res.status(404).json({ error: 'Paciente nao encontrado' });
    if (!patientMatchesDentist(patient, req.tenantData.appointments || [], actor)) {
        return res.status(403).json({ error: 'Sem acesso aos documentos deste paciente' });
    }
    const fileId = String(req.body?.fileId || '').trim();
    if (!fileId) return res.status(400).json({ error: 'fileId obrigatorio' });
    fileRepo.ensureCollections(req.tenantData);
    const source = fileRepo.findFileById(req.tenantData, fileId);
    if (!source || source.status === 'excluido_logico') return res.status(404).json({ error: 'Arquivo nao encontrado' });

    const newId = uuidv4();
    const doc = createFileDocumentModel({
        id: newId,
        patientId: patient.id,
        tenantId: req.tenantId,
        fileType: source.fileType,
        mimeType: source.mimeType,
        originalName: source.originalName,
        hash: source.hash,
        size: source.size,
        secureUrl: `/api/file-manager/download/${newId}`,
        categoria: source.categoria,
        status: 'ativo',
        version: 1,
        versionGroupId: newId,
        storageKey: source.storageKey,
        thumbnailStorageKey: source.thumbnailStorageKey || null,
        permitir_acesso_ia: !!source.permitir_acesso_ia,
        permitir_exibir_para_cliente: !!source.permitir_exibir_para_cliente,
        tipo_detectado_por_ia: source.tipo_detectado_por_ia || null,
        status_processamento: source.status_processamento || 'processado',
        uploadedById: actor?.userId || actor?.dentistId || null,
        uploadedByRole: actor?.role || null,
        uploadedByName: actor?.userName || actor?.dentistName || 'Equipe'
    });
    doc.linkedFromId = source.id;
    fileRepo.insertFileDocument(req.tenantData, doc);
    fileRepo.appendAccessLog(req.tenantData, {
        id: uuidv4(),
        fileId: doc.id,
        patientId: patient.id,
        action: 'link_existing',
        actorRole: actor?.role || 'system',
        actor: actor?.userName || actor?.dentistName || 'system',
        createdAt: new Date().toISOString(),
        details: { sourceId: source.id }
    });
    saveDB();
    res.json({ success: true, file: doc });
});

// ==============================================================
// ROTAS - AGENDAMENTOS
// ==============================================================
app.get('/api/appointments', validateTenant, ensureDentistScopeAccess, (req, res) => {
    const actor = req.actor || resolveActorContext(req, req.tenantData);
    const scoped = (req.tenantData.appointments || []).filter((apt) => appointmentMatchesDentist(apt, actor));
    res.json(scoped);
});

app.post('/api/appointments/export', validateTenant, requireFeature('exportacaoDados'), requireChief, verifyClinicExportPassword, (req, res) => {
    const scopedAppointments = (req.tenantData.appointments || []);
    let csv = 'ID,Paciente,Telefone,CPF,Data,Hora,Dentista,Procedimento,Status,Compareceu,Intencao,CriadoPor\n';
    scopedAppointments.forEach(a => {
        const patient = (req.tenantData.patients || []).find(p => normalizeChatPhone(p.phone) === normalizeChatPhone(a.phone));
        const cpfMasked = a.cpfMasked || patient?.cpfMasked || '';
        csv += `"${a.id}","${a.patientName||''}","${a.phone||''}","${cpfMasked}","${a.date||''}","${a.time||''}","${a.doctor||''}","${a.procedure||''}","${a.status||''}","${a.compareceu===true?'sim':(a.compareceu===false?'nao':'')}","${a.intencao_detectada||''}","${a.createdBy||''}"\n`;
    });
    registerExportLog(req, 'appointments_csv', scopedAppointments.length);
    saveDB();
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="agendamentos-${req.tenantId}.csv"`);
    res.send('\uFEFF' + csv);
});

app.post('/api/appointments', validateTenant, ensureDentistScopeAccess, (req, res) => {
    ensureTenantOdontologyData(req.tenantData);
    const actor = req.actor || resolveActorContext(req, req.tenantData);
    const { date, time, patientName, phone, doctor, procedure, notes, status, cpf } = req.body;
    const procedureName = String(procedure || 'Avaliacao').trim() || 'Avaliacao';
    const procedureDefinition = getProcedureDefinition(req.tenantData, procedureName);
    let dentistId = req.body?.dentista_id || null;
    let dentistName = String(doctor || '').trim();
    if (actor.role === 'dentista') {
        dentistId = actor.dentistId;
        if (actor.dentistName) dentistName = actor.dentistName;
    }
    if (!dentistId && dentistName) {
        const empByName = (req.tenantData.employees || []).find((e) => normalizeProcedureName(e.name) === normalizeProcedureName(dentistName));
        if (empByName) dentistId = empByName.id;
    }
    if (!dentistName && dentistId) {
        const empById = (req.tenantData.employees || []).find((e) => String(e.id) === String(dentistId));
        if (empById) dentistName = empById.name || '';
    }
    if (!dentistName) {
        dentistName = (req.tenantData.employees || []).find(e => e.active !== false)?.name || 'A definir';
    }
    if (actor.role === 'dentista' && !dentistId) {
        return res.status(400).json({ error: 'Dentista sem identificacao para criar consulta' });
    }

    let cpfHash = null;
    let cpfMasked = null;
    if (cpf !== undefined && String(cpf).trim() !== '') {
        const cpfDigits = extractCPF(String(cpf));
        if (!cpfDigits) return res.status(400).json({ error: 'CPF inválido' });
        cpfHash = hashCPF(cpfDigits);
        cpfMasked = maskCPF(cpfDigits);
    }
    const durationMin = getProcedureDurationMinutes(req.tenantData, procedureName);
    if (!isMinNoticeSatisfied(req.tenantData, date, time))
        return res.status(400).json({ error: 'Horário não atende antecedência mínima configurada' });
    if (!isSlotInsideWorkingHours(req.tenantData, date, time, durationMin))
        return res.status(400).json({ error: 'Horário fora da janela de funcionamento' });
    const conflict = checkAppointmentConflict(req.tenantData, date, time, durationMin);
    if (conflict) return res.status(409).json({ error: 'Conflito de horário', conflict });

    const apt = {
        id: uuidv4(), date, time, patientName, phone, doctor: dentistName, procedure: procedureDefinition?.nome_procedimento || procedureName, notes,
        status: normalizeAppointmentStatus(status || 'Agendado'),
        createdBy: 'human',
        createdAt: new Date().toISOString(),
        durationMin,
        cpfMasked: cpfMasked || null,
        dentista_id: dentistId || null,
        requer_retorno: procedureDefinition?.requer_retorno === true,
        dias_retorno_sugerido: Number(procedureDefinition?.dias_retorno_sugerido || 0) || 0,
        ativa_fluxo_pos_consulta: procedureDefinition?.ativa_fluxo_pos_consulta === true,
        retorno_agendado: false,
        compareceu: inferAttendanceByStatus(status || 'Agendado', null),
        intencao_detectada: normalizeDetectedIntent(req.body?.intencao_detectada || 'agendamento')
    };
    req.tenantData.appointments.push(apt);

    // Upsert paciente
    let patient = req.tenantData.patients.find(p => p.phone === phone);
    if (!patient) {
        patient = {
            id: uuidv4(),
            phone,
            name: patientName,
            totalAppointments: 0,
            firstAppointment: date,
            active: true,
            anamnese: '',
            observacoes_clinicas: '',
            medicacao_pos_consulta: '',
            status_tratamento: 'avaliacao',
            retorno_recomendado_em: null
        };
        req.tenantData.patients.push(patient);
    }
    patient.name = patientName;
    if (apt.dentista_id) patient.dentista_id = apt.dentista_id;
    if (cpfHash) {
        patient.cpfHash = cpfHash;
        patient.cpfMasked = cpfMasked;
    }
    if (!apt.cpfMasked && patient.cpfMasked) {
        apt.cpfMasked = patient.cpfMasked;
    }
    patient.totalAppointments = (patient.totalAppointments || 0) + 1;
    patient.lastAppointment   = date;
    if (apt.requer_retorno && apt.dias_retorno_sugerido > 0) {
        const suggested = parseBRDate(date);
        if (suggested) {
            suggested.setDate(suggested.getDate() + apt.dias_retorno_sugerido);
            patient.retorno_recomendado_em = formatBRDateTime(suggested).date;
        }
    }

    saveDB();
    emitScopedAppointmentEvent(req.tenantId, 'appointment_created', apt);
    emitRoleScopedNotification(req.tenantId, {
        tenantId: req.tenantId,
        type: 'appointment_created',
        title: 'Nova consulta criada',
        body: `${apt.patientName || 'Paciente'} - ${apt.date} ${apt.time}`,
        appointment: apt
    }, {
        includeAssignedDentist: true,
        appointment: apt
    });
    res.json({ success: true, appointment: apt });
});

app.put('/api/appointments/:id', validateTenant, ensureDentistScopeAccess, (req, res) => {
    ensureTenantOdontologyData(req.tenantData);
    const actor = req.actor || resolveActorContext(req, req.tenantData);
    const idx = req.tenantData.appointments.findIndex(a => a.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'Não encontrado' });
    const old = req.tenantData.appointments[idx];
    const previousStatusNormalized = normalizeAppointmentStatus(old.status);
    if (!appointmentMatchesDentist(old, actor)) {
        return res.status(403).json({ error: 'Sem permissao para alterar esta consulta' });
    }

    let cpfHashUpdate = null;
    let cpfMaskedUpdate = null;
    if (req.body.cpf !== undefined && String(req.body.cpf).trim() !== '') {
        const cpfDigits = extractCPF(String(req.body.cpf));
        if (!cpfDigits) return res.status(400).json({ error: 'CPF inválido' });
        cpfHashUpdate = hashCPF(cpfDigits);
        cpfMaskedUpdate = maskCPF(cpfDigits);
    }

    const body = { ...req.body };
    delete body.cpf;
    delete body.cpfHash;
    delete body.cpfMasked;
    if (body.status !== undefined) body.status = normalizeAppointmentStatus(body.status);

    const finalProcedure = String(req.body.procedure || old.procedure || 'Avaliacao').trim() || 'Avaliacao';
    const procedureDefinition = getProcedureDefinition(req.tenantData, finalProcedure);
    const durationMin = getProcedureDurationMinutes(req.tenantData, finalProcedure);
    const finalDate = req.body.date || old.date;
    const finalTime = req.body.time || old.time;
    if ((req.body.date && req.body.date !== old.date) || (req.body.time && req.body.time !== old.time)) {
        if (!isMinNoticeSatisfied(req.tenantData, finalDate, finalTime))
            return res.status(400).json({ error: 'Horário não atende antecedência mínima configurada' });
        if (!isSlotInsideWorkingHours(req.tenantData, finalDate, finalTime, durationMin))
            return res.status(400).json({ error: 'Horário fora da janela de funcionamento' });
        const conflict = checkAppointmentConflict(req.tenantData, finalDate, finalTime, durationMin, req.params.id);
        if (conflict) return res.status(409).json({ error: 'Conflito de horário', conflict });
    }

    if (actor.role === 'dentista') {
        body.dentista_id = actor.dentistId;
        if (actor.dentistName) body.doctor = actor.dentistName;
    }

    req.tenantData.appointments[idx] = {
        ...old,
        ...body,
        procedure: procedureDefinition?.nome_procedimento || finalProcedure,
        durationMin,
        requer_retorno: body.requer_retorno !== undefined ? !!body.requer_retorno : (procedureDefinition?.requer_retorno === true),
        dias_retorno_sugerido: body.dias_retorno_sugerido !== undefined ?
            Math.max(0, Number(body.dias_retorno_sugerido) || 0)
            : Math.max(0, Number(procedureDefinition?.dias_retorno_sugerido || old.dias_retorno_sugerido || 0)),
        ativa_fluxo_pos_consulta: body.ativa_fluxo_pos_consulta !== undefined ?
            !!body.ativa_fluxo_pos_consulta
            : (procedureDefinition?.ativa_fluxo_pos_consulta === true),
        compareceu: inferAttendanceByStatus(body.status !== undefined ? body.status : old.status, old.compareceu),
        intencao_detectada: normalizeDetectedIntent(body.intencao_detectada || old.intencao_detectada || 'agendamento'),
        updatedAt: new Date().toISOString()
    };

    if (req.tenantData.appointments[idx].doctor && !req.tenantData.appointments[idx].dentista_id) {
        const byName = (req.tenantData.employees || []).find((e) =>
            normalizeProcedureName(e.name) === normalizeProcedureName(req.tenantData.appointments[idx].doctor)
        );
        if (byName) req.tenantData.appointments[idx].dentista_id = byName.id;
    }

    if (cpfMaskedUpdate) {
        req.tenantData.appointments[idx].cpfMasked = cpfMaskedUpdate;
    }
    const finalPhone = req.tenantData.appointments[idx].phone;
    let patient = req.tenantData.patients.find(p => normalizeChatPhone(p.phone) === normalizeChatPhone(finalPhone));
    if (!patient) {
        patient = {
            id: uuidv4(),
            phone: finalPhone,
            name: req.tenantData.appointments[idx].patientName || '',
            active: true,
            totalAppointments: 0,
            firstAppointment: req.tenantData.appointments[idx].date,
            anamnese: '',
            observacoes_clinicas: '',
            medicacao_pos_consulta: '',
            status_tratamento: 'avaliacao',
            retorno_recomendado_em: null
        };
        req.tenantData.patients.push(patient);
    }
    if (req.tenantData.appointments[idx].patientName) {
        patient.name = req.tenantData.appointments[idx].patientName;
    }
    if (req.tenantData.appointments[idx].dentista_id) {
        patient.dentista_id = req.tenantData.appointments[idx].dentista_id;
    }
    if (cpfHashUpdate) {
        patient.cpfHash = cpfHashUpdate;
        patient.cpfMasked = cpfMaskedUpdate;
    }
    if (!req.tenantData.appointments[idx].cpfMasked && patient.cpfMasked) {
        req.tenantData.appointments[idx].cpfMasked = patient.cpfMasked;
    }

    const updatedAppointment = req.tenantData.appointments[idx];
    const statusNow = normalizeAppointmentStatus(updatedAppointment.status);
    if (statusNow === 'Realizado' && updatedAppointment.requer_retorno && updatedAppointment.dias_retorno_sugerido > 0) {
        const suggested = parseBRDate(req.tenantData.appointments[idx].date);
        if (suggested) {
            suggested.setDate(suggested.getDate() + req.tenantData.appointments[idx].dias_retorno_sugerido);
            patient.retorno_recomendado_em = formatBRDateTime(suggested).date;
        }
    }

    queuePostConsultationFlow(req.tenantId, req.tenantData, req.tenantData.appointments[idx], {
        previousStatus: old.status,
        dentistName: req.tenantData.appointments[idx].doctor
    });

    saveDB();
    emitScopedAppointmentEvent(req.tenantId, 'appointment_updated', updatedAppointment);
    if (previousStatusNormalized !== statusNow) {
        if (statusNow === 'Cancelado') {
            emitRoleScopedNotification(req.tenantId, {
                tenantId: req.tenantId,
                type: 'appointment_canceled',
                title: 'Consulta cancelada',
                body: `${updatedAppointment.patientName || 'Paciente'} - ${updatedAppointment.date} ${updatedAppointment.time}`,
                appointment: updatedAppointment
            }, { includeAssignedDentist: true, appointment: updatedAppointment });
        } else if (statusNow === 'Faltou') {
            emitRoleScopedNotification(req.tenantId, {
                tenantId: req.tenantId,
                type: 'appointment_missed',
                title: 'Paciente faltou',
                body: `${updatedAppointment.patientName || 'Paciente'} nao compareceu em ${updatedAppointment.date} ${updatedAppointment.time}`,
                appointment: updatedAppointment
            }, { includeAssignedDentist: true, appointment: updatedAppointment });
        }
    }

    if (previousStatusNormalized !== statusNow && statusNow === 'Realizado') {
        const npsEnabled = req.tenantData.npsConfig?.enabled !== false;
        const waConnected = whatsappClients[req.tenantId]?.info?.wid;
        if (npsEnabled && waConnected) {
            setImmediate(() => {
                dispatchNPSSurvey(req.tenantId, req.tenantData, updatedAppointment)
                    .catch((e) => logError('[NPS] Erro no disparo', { error: e.message }));
            });
        }
    }
    res.json({ success: true, appointment: updatedAppointment });
});

app.post('/api/appointments/:id/ai-notice/generate', validateTenant, requireChiefOrSecretary, async (req, res) => {
    const apt = (req.tenantData.appointments || []).find(a => String(a.id) === String(req.params.id));
    if (!apt) return res.status(404).json({ error: 'Consulta nao encontrada' });

    const type = normalizeAppointmentNoticeType(req.body?.type);
    const instructions = String(req.body?.instructions || '').trim();
    if (type === 'custom' && !instructions) {
        return res.status(400).json({ error: 'Informe uma orientacao para gerar a mensagem personalizada' });
    }

    try {
        const generated = await generateAppointmentNoticeText(req.tenantData, apt, type, instructions);
        res.json({ success: true, message: generated.text, source: generated.source });
    } catch (e) {
        res.status(500).json({ error: `Falha ao gerar mensagem: ${e.message}` });
    }
});

app.post('/api/appointments/:id/ai-notice/automation', validateTenant, requireChiefOrSecretary, (req, res) => {
    const apt = (req.tenantData.appointments || []).find(a => String(a.id) === String(req.params.id));
    if (!apt) return res.status(404).json({ error: 'Consulta nao encontrada' });

    const type = normalizeAppointmentNoticeType(req.body?.type);
    if (type === 'custom') {
        return res.status(400).json({ error: 'Automacao disponivel apenas para lembrete, consulta amanha ou falta' });
    }

    const enabled = req.body?.enabled !== false;
    const nowIso = new Date().toISOString();
    const triggerAt = enabled ? getAppointmentNoticeTriggerDate(apt, type) : null;

    apt.aiNoticeAutomation = enabled
        ? {
            ...(apt.aiNoticeAutomation || {}),
            enabled: true,
            type,
            source: 'ai',
            enabledAt: nowIso,
            updatedAt: nowIso,
            sentAt: null }
        : {
            ...(apt.aiNoticeAutomation || {}),
            enabled: false,
            type,
            updatedAt: nowIso
        };

    if (enabled && type === 'tomorrow') {
        apt.reminder24hSentAt = null;
    }

    saveDB();
    emitScopedAppointmentEvent(req.tenantId, 'appointment_updated', apt);
    logActivity(req.tenantId, `ai_notice_${enabled ? 'enabled' : 'disabled'}:${type}:${apt.id}`, getActorAuditName(req));

    let message = 'Aviso automatico da IA desativado.';
    if (enabled && triggerAt) {
        const when = formatBRDateTime(triggerAt);
        const isPast = triggerAt.getTime() <= Date.now();
        message = isPast ?
            'Aviso automatico da IA ativado. O envio entrara na proxima verificacao do servidor.'
            : `Aviso automatico da IA ativado para ${when.date} as ${when.time}.`;
    } else if (enabled) {
        message = 'Aviso automatico da IA ativado.';
    }

    res.json({
        success: true,
        appointment: apt,
        nextTriggerAt: triggerAt ? triggerAt.toISOString() : null,
        message
    });
});

app.delete('/api/appointments/:id', validateTenant, ensureDentistScopeAccess, verifyDelete, (req, res) => {
    const actor = req.actor || resolveActorContext(req, req.tenantData);
    const idx = req.tenantData.appointments.findIndex(a => a.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'Não encontrado' });
    if (!appointmentMatchesDentist(req.tenantData.appointments[idx], actor)) {
        return res.status(403).json({ error: 'Sem permissao para excluir esta consulta' });
    }
    req.tenantData.appointments.splice(idx, 1);
    saveDB();
    res.json({ success: true });
});

// ==============================================================
// ROTAS - PACIENTES
// ==============================================================
app.get('/api/patients', validateTenant, ensureDentistScopeAccess, (req, res) => {
    ensureTenantOdontologyData(req.tenantData);
    const actor = req.actor || resolveActorContext(req, req.tenantData);
    const scopedAppointments = (req.tenantData.appointments || []).filter((apt) => appointmentMatchesDentist(apt, actor));
    const patients = req.tenantData.patients
        .filter(p => p.active !== false)
        .filter((p) => patientMatchesDentist(p, scopedAppointments, actor))
        .map(p => {
        const { cpfHash, ...safePatient } = p;
        const apts = scopedAppointments.filter(a => normalizeChatPhone(a.phone) === normalizeChatPhone(p.phone));
        const chatMsgs = (req.tenantData.chatMessages || []).filter(m => normalizeChatPhone(m.phone) === normalizeChatPhone(p.phone));
        const lastContactTs = chatMsgs.length ?
            chatMsgs.sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0))[0].timestamp
            : null;
        const lastDone = [...apts]
            .filter(a => String(a.status || '').toLowerCase() === 'realizado')
            .sort((a, b) => (parseBRDateTime(b.date, b.time) || 0) - (parseBRDateTime(a.date, a.time) || 0))[0];
        const treatmentSummary = getPatientActiveTreatmentSummary(req.tenantData, p.id);
        return {
            ...safePatient,
            totalAppointments: apts.length,
            lastAppointment: apts.length > 0
                ? apts.sort((a,b) => {
                    const [da,ma,ya] = a.date.split('/').map(Number);
                    const [db,mb,yb] = b.date.split('/').map(Number);
                    return new Date(yb,mb-1,db) - new Date(ya,ma-1,da);
                })[0].date
                : p.lastAppointment || null,
            status: derivePatientStatus(apts),
            status_tratamento: treatmentSummary.activeTreatment?.status || p.status_tratamento || 'avaliacao',
            retorno_recomendado_em: treatmentSummary.activeTreatment?.retorno_recomendado_em || p.retorno_recomendado_em || null,
            lastContact: lastContactTs,
            chatHistoryCount: chatMsgs.length,
            lastServiceDate: lastDone?.date || null
        };
    });
    res.json(patients);
});

app.post('/api/patients/export', validateTenant, requireFeature('exportacaoDados'), requireChief, verifyClinicExportPassword, (req, res) => {
    const scopedPatients = req.tenantData.patients
        .filter(p => p.active !== false);
    let csv = 'ID,Nome,Telefone,CPF,Email,Notas,PrimeiraConsulta,UltimaConsulta\n';
    scopedPatients.forEach(p => {
        csv += `"${p.id}","${p.name||''}","${p.phone||''}","${p.cpfMasked||''}","${p.email||''}","${(p.notes||'').replace(/"/g,"'")}","${p.firstAppointment||''}","${p.lastAppointment||''}"\n`;
    });
    registerExportLog(req, 'patients_csv', scopedPatients.length);
    saveDB();
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="pacientes-${req.tenantId}.csv"`);
    res.send('\uFEFF' + csv);
});

app.post('/api/patients/import', validateTenant, requireChiefOrSecretary, upload.single('file'), validateUploadedFile, (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'Arquivo não enviado' });
    const td = req.tenantData;
    let rows = [];
    try {
        rows = parseSpreadsheetRows(req.file.path, req.file.originalname);
    } catch (e) {
        try { fs.unlinkSync(req.file.path); } catch (_) {}
        return res.status(400).json({ error: e.message || 'Falha ao ler planilha' });
    }

    const aliases = {
        name: ['nome', 'name', 'paciente', 'clientename'],
        phone: ['telefone', 'phone', 'celular', 'whatsapp', 'fone'],
        cpf: ['cpf', 'documento'],
        email: ['email', 'e-mail', 'mail'],
        notes: ['notas', 'observacoes', 'observacao', 'notes']
    };
    const pick = (row, keys) => {
        const map = {};
        Object.keys(row || {}).forEach(k => { map[normalizeHeaderName(k)] = row[k]; });
        for (const k of keys) {
            const v = map[normalizeHeaderName(k)];
            if (v !== undefined && String(v).trim() !== '') return String(v).trim();
        }
        return '';
    };

    let created = 0, updated = 0, skipped = 0;
    const errors = [];
    rows.forEach((row, idx) => {
        const name = pick(row, aliases.name);
        const phone = onlyDigits(pick(row, aliases.phone));
        const email = pick(row, aliases.email);
        const notes = pick(row, aliases.notes);
        const rawCpf = pick(row, aliases.cpf);
        const cpfDigits = rawCpf ? extractCPF(rawCpf) : null;
        const cpfHash = cpfDigits ? hashCPF(cpfDigits) : null;
        const cpfMasked = cpfDigits ? maskCPF(cpfDigits) : null;

        if (!name && !phone && !cpfHash) {
            skipped++;
            return;
        }
        if (rawCpf && !cpfHash) {
            errors.push({ row: idx + 2, error: 'CPF inválido' });
            return;
        }

        let patient = null;
        if (phone) patient = (td.patients || []).find(p => normalizeChatPhone(p.phone) === normalizeChatPhone(phone));
        if (!patient && cpfHash) patient = (td.patients || []).find(p => p.cpfHash && p.cpfHash === cpfHash);
        if (!patient && name) {
            const n = normalizeName(name);
            patient = (td.patients || []).find(p => normalizeName(p.name || '') === n);
        }

        if (patient) {
            if (name) patient.name = name;
            if (phone) patient.phone = phone;
            if (email) patient.email = email;
            if (notes) patient.notes = notes;
            if (cpfHash) {
                patient.cpfHash = cpfHash;
                patient.cpfMasked = cpfMasked;
            }
            patient.active = true;
            patient.updatedAt = new Date().toISOString();
            updated++;
            return;
        }

        td.patients.push({
            id: uuidv4(),
            name: name || `Paciente ${phone ? phone.slice(-4) : idx + 1}`,
            phone: phone || `import-${Date.now()}-${idx}`,
            email: email || '',
            notes: notes || '',
            cpfHash: cpfHash || null,
            cpfMasked: cpfMasked || null,
            totalAppointments: 0,
            active: true,
            anamnese: '',
            observacoes_clinicas: '',
            medicacao_pos_consulta: '',
            status_tratamento: 'avaliacao',
            retorno_recomendado_em: null,
            createdAt: new Date().toISOString()
        });
        created++;
    });

    try { fs.unlinkSync(req.file.path); } catch (_) {}
    saveDB();
    io.to(req.tenantId).emit('data_updated', { type: 'patients_import' });
    res.json({ success: true, totalRows: rows.length, created, updated, skipped, errors: errors.slice(0, 20) });
});

app.get('/api/patients/:phone', validateTenant, ensureDentistScopeAccess, (req, res) => {
    const actor = req.actor || resolveActorContext(req, req.tenantData);
    const p = req.tenantData.patients.find(p => p.phone === req.params.phone || p.id === req.params.phone);
    if (!p) return res.status(404).json({ error: 'Não encontrado' });
    const scopedAppointments = (req.tenantData.appointments || []).filter((apt) => appointmentMatchesDentist(apt, actor));
    if (!patientMatchesDentist(p, scopedAppointments, actor)) {
        return res.status(403).json({ error: 'Sem acesso ao paciente solicitado' });
    }
    const { cpfHash, ...safePatient } = p;
    res.json(safePatient);
});

app.put('/api/patients/:phone', validateTenant, ensureDentistScopeAccess, (req, res) => {
    const actor = req.actor || resolveActorContext(req, req.tenantData);
    const idx = req.tenantData.patients.findIndex(p => p.phone === req.params.phone || p.id === req.params.phone);
    if (idx === -1) return res.status(404).json({ error: 'Não encontrado' });
    const scopedAppointments = (req.tenantData.appointments || []).filter((apt) => appointmentMatchesDentist(apt, actor));
    if (!patientMatchesDentist(req.tenantData.patients[idx], scopedAppointments, actor)) {
        return res.status(403).json({ error: 'Sem acesso para atualizar este paciente' });
    }
    const oldName = req.tenantData.patients[idx].name;
    const payload = { ...req.body };
    const clinicalFields = ['anamnese', 'observacoes_clinicas', 'medicacao_pos_consulta', 'retorno_recomendado_em'];
    if (actor.role === 'secretaria' && clinicalFields.some((field) => payload[field] !== undefined)) {
        return res.status(403).json({ error: 'Secretaria nao pode editar campos clinicos do paciente' });
    }
    if (payload.cpf !== undefined) {
        const cpfDigits = extractCPF(payload.cpf);
        if (!cpfDigits) return res.status(400).json({ error: 'CPF inválido' });
        payload.cpfHash = hashCPF(cpfDigits);
        payload.cpfMasked = maskCPF(cpfDigits);
    }
    delete payload.cpf;
    req.tenantData.patients[idx] = { ...req.tenantData.patients[idx], ...payload, updatedAt: new Date().toISOString() };
    if (actor.role === 'dentista' && actor.dentistId) {
        req.tenantData.patients[idx].dentista_id = actor.dentistId;
    }
    // Sincronizar nome nos agendamentos
    if (req.body.name && req.body.name !== oldName) {
        const phone = req.tenantData.patients[idx].phone;
        req.tenantData.appointments = req.tenantData.appointments.map(a =>
            a.phone === phone ? { ...a, patientName: req.body.name } : a
        );
    }
    saveDB();
    res.json({ success: true, patient: req.tenantData.patients[idx] });
});

app.delete('/api/patients/:phone', validateTenant, ensureDentistScopeAccess, verifyDelete, (req, res) => {
    const actor = req.actor || resolveActorContext(req, req.tenantData);
    const idx = req.tenantData.patients.findIndex(p => p.phone === req.params.phone || p.id === req.params.phone);
    if (idx === -1) return res.status(404).json({ error: 'Não encontrado' });
    const scopedAppointments = (req.tenantData.appointments || []).filter((apt) => appointmentMatchesDentist(apt, actor));
    if (!patientMatchesDentist(req.tenantData.patients[idx], scopedAppointments, actor)) {
        return res.status(403).json({ error: 'Sem acesso para remover este paciente' });
    }
    req.tenantData.patients[idx].active    = false;
    req.tenantData.patients[idx].deletedAt = new Date().toISOString();
    saveDB();
    res.json({ success: true });
});

// Upload de arquivos de paciente
app.post('/api/patients/:id/files', validateTenant, upload.single('file'), validateUploadedFile, (req, res) => {
    return res.status(410).json({
        error: 'Endpoint legado desativado. Use /api/patients/:patientId/documents/upload'
    });
});

// ==============================================================
// ROTAS - SESSÕES (igual ao original)
// ==============================================================
app.post('/api/session/ping', (req, res) => {
    const { tenantId, sessionId, loginUser } = req.body;
    if (!tenantId || !sessionId) return res.status(400).json({ error: 'Obrigatório' });
    if (!activeSessions[tenantId]) activeSessions[tenantId] = [];
    activeSessions[tenantId] = activeSessions[tenantId].filter(s => s.sessionId !== sessionId);
    activeSessions[tenantId].push({
        sessionId, loginUser: loginUser || '?',
        connectedAt: new Date().toISOString(),
        ip: req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'N/A'
    });
    const storedSession = securityModule?.service?.getSessionById ? securityModule.service.getSessionById(sessionId) : null;
    if (storedSession && !storedSession.revoked_at) {
        storedSession.last_seen_at = new Date().toISOString();
        storedSession.last_used_at = new Date().toISOString();
        saveDB();
    }
    res.json({ success: true });
});

app.post('/api/session/logout', (req, res) => {
    const { tenantId, sessionId } = req.body;
    if (tenantId && sessionId && activeSessions[tenantId])
        activeSessions[tenantId] = activeSessions[tenantId].filter(s => s.sessionId !== sessionId);
    if (sessionId && securityModule?.service?.revokeSessionById) {
        securityModule.service.revokeSessionById({
            sessionId,
            reason: 'legacy_logout',
            actor: req.actor || null,
            ip: req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'N/A',
            userAgent: String(req.headers['user-agent'] || '')
        }).catch(() => {});
    }
    res.json({ success: true });
});

// Limpar sessões expiradas a cada 30s
setInterval(() => {
    const TTL = 2 * 60 * 1000;
    Object.keys(activeSessions).forEach(tid => {
        activeSessions[tid] = activeSessions[tid].filter(s =>
            Date.now() - new Date(s.connectedAt).getTime() < TTL
        );
    });
}, 30000);

// ==============================================================
// ROTAS - CONVERSA
// ==============================================================
app.get('/api/conversation/summary/:phone', validateTenant, (req, res) => {
    const phone    = req.params.phone;
    const key = `${req.tenantId}:${phone}`;
    const history  = conversationHistory[key] || [];
    const patient  = req.tenantData.patients.find(p => p.phone === phone || p.phone === phone.replace(/@c\.us$/,''));
    const apts     = req.tenantData.appointments.filter(a => a.phone === phone || a.phone === phone.replace(/@c\.us$/,''));
    res.json({ phone, patientName: patient?.name||null, messageCount: history.length, lastMessages: history.slice(-5), patientInfo: patient||null, appointments: apts.slice(-3) });
});

// ==============================================================
// ROTAS - DISPONIBILIDADE
// ==============================================================
app.get('/api/availability/:date', validateTenant, (req, res) => {
    const { date } = req.params;
    const td = req.tenantData;
    const cfg = td.config || DEFAULT_CONFIG;
    const procedure = req.query.procedure || 'Avaliacao';
    const durationMin = getProcedureDurationMinutes(td, procedure);
    const toMin = s => { const [h,m] = s.split(':').map(Number); return h*60+m; };
    const days  = ['dom','seg','ter','qua','qui','sex','sab'];
    const [dd,mm,yy] = date.split('/').map(Number);
    const dayKey = days[new Date(yy,mm-1,dd).getDay()];
    const dayHours = td.hours?.[dayKey];
    if (!dayHours?.active) return res.json({ date, availableSlots: [] });

    const start = toMin(dayHours.start), end = toMin(dayHours.end);
    const slots = [], interval = cfg.appointmentInterval || 60;
    for (let t = start; t + durationMin <= end; t += interval) {
        const h = String(Math.floor(t/60)).padStart(2,'0');
        const m = String(t%60).padStart(2,'0');
        const time = `${h}:${m}`;
        if (!isMinNoticeSatisfied(td, date, time)) continue;
        if (!checkAppointmentConflict(td, date, time, durationMin)) slots.push(time);
    }
    res.json({ date, availableSlots: slots, durationMin });
});


// ==============================================================
// ROTAS - MÓDULOS DA CLÍNICA
// ==============================================================
app.get('/api/modules', validateTenant, (req, res) => {
    const modules = req.tenantData.modules || {};
    const result  = {};
    Object.entries(MODULE_DEFS).forEach(([key, def]) => {
        result[key] = { ...def, active: !!modules[key] };
    });
    res.json({ modules: result });
});

app.post('/api/modules/request-upgrade', validateTenant, (req, res) => {
    const { moduleKey } = req.body;
    if (!MODULE_DEFS[moduleKey]) return res.status(400).json({ error: 'Módulo inválido' });
    logActivity(req.tenantId, `module_upgrade_request:${moduleKey}`, req.tenantData.loginUser);
    io.to('admin').emit('module_upgrade_request', {
        tenantId: req.tenantId, clinicName: req.tenantData.clinicName, moduleKey,
        moduleName: MODULE_DEFS[moduleKey].name, timestamp: new Date().toISOString()
    });
    res.json({ success: true, message: 'Solicitação enviada ao administrador' });
});

// Logs de atividade da conta
app.get('/api/activity-logs', validateTenant, (req, res) => {
    const logs = req.tenantData.activityLogs || [];
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 50;
    const start = (page-1)*limit;
    res.json({ logs: logs.slice(start, start+limit), total: logs.length, page });
});

// ==============================================================
// ROTAS - AUTOMAÇÕES DE MÓDULOS (jobs periódicos)
// ==============================================================

// Módulo Conversão: buscar pacientes abandonados
app.get('/api/modules/conversao/abandonados', validateTenant, requireFeature('campanhas'), (req, res) => {
    if (!hasModule(req.tenantData, 'conversao'))
        return res.status(403).json({ error: 'Módulo Conversão não ativo', locked: true });
    
    const hoursAgo = parseInt(req.query.hours) || 24;
    const cutoff   = new Date(Date.now() - hoursAgo*3600000).toISOString();
    const key = `${req.tenantId}:`;
    
    // Pacientes que iniciaram conversa mas não confirmaram agendamento
    const withConv  = Object.keys(conversationHistory)
        .filter(k => k.startsWith(key))
        .map(k => ({ phone: k.replace(key,''), history: conversationHistory[k] }))
        .filter(c => {
            const last = c.history[c.history.length-1];
            return last && last.timestamp < cutoff;
        });
    
    const confirmed = new Set(req.tenantData.appointments
        .filter(a => a.createdBy === 'ai')
        .map(a => a.phone));
    
    const abandonados = withConv.filter(c => !confirmed.has(c.phone))
        .map(c => {
            const patient = req.tenantData.patients.find(p => p.phone === c.phone);
            return { phone: c.phone, name: patient?.name || c.phone, lastContact: c.history[c.history.length-1]?.timestamp };
        });
    
    res.json({ abandonados, total: abandonados.length });
});

// Módulo Crescimento: pacientes para pós-consulta
app.get('/api/modules/crescimento/pos-consulta', validateTenant, requireFeature('campanhas'), (req, res) => {
    if (!hasModule(req.tenantData, 'crescimento'))
        return res.status(403).json({ error: 'Módulo Crescimento não ativo', locked: true });
    
    const diasAtras = parseInt(req.query.dias) || 3;
    const target    = new Date();
    target.setDate(target.getDate() - diasAtras);
    const targetStr = target.toLocaleDateString('pt-BR');
    
    const pacientes = req.tenantData.appointments
        .filter(a => a.status === 'Confirmado' && a.date === targetStr && !a.avaliacaoEnviada)
        .map(a => ({ id: a.id, phone: a.phone, patientName: a.patientName, date: a.date }));
    
    res.json({ pacientes, total: pacientes.length });
});

// Módulo Inteligência: dashboard avançado
app.get('/api/modules/inteligencia/dashboard', validateTenant, requireFeature('dashboardAvancado'), (req, res) => {
    if (!hasModule(req.tenantData, 'inteligencia'))
        return res.status(403).json({ error: 'Módulo Inteligência não ativo', locked: true });
    
    const td       = req.tenantData;
    const now      = new Date();
    const parseD   = d => { const [dd,mm,yy] = d.split('/').map(Number); return new Date(yy,mm-1,dd); };
    const months = Array.from({length:6},(_,i) => { const d=new Date(now); d.setMonth(d.getMonth()-i); return d; }).reverse();
    
    const plan     = PLANS[td.plan||'basic'];
    const recPerApt = plan?.price ? plan.price / (plan.monthlyAttendances||300) * 0.8 : 50;
    
    const monthlyData = months.map(m => {
        const label = m.toLocaleDateString('pt-BR',{month:'short',year:'2-digit'});
        const apts  = td.appointments.filter(a => {
            try { const d = parseD(a.date); return d.getMonth()===m.getMonth() && d.getFullYear()===m.getFullYear(); }
            catch(e){return false;}
        });
        const confirmados = apts.filter(a=>a.status==='Confirmado').length;
        const cancelados  = apts.filter(a=>a.status==='Cancelado').length;
        const aiApts      = apts.filter(a=>a.createdBy==='ai').length;
        return { label, total: apts.length, confirmados, cancelados, aiApts, receitaEstimada: Math.round(confirmados*recPerApt) };
    });
    
    // Horário de pico
    const hourCounts = Array(24).fill(0);
    td.appointments.filter(a=>a.time).forEach(a => {
        try { hourCounts[parseInt(a.time.split(':')[0])]++; } catch(e){}
    });
    const peakHour = hourCounts.indexOf(Math.max(...hourCounts));
    
    // Taxa de faltas
    const total  = td.appointments.length;
    const faltas = td.appointments.filter(a=>a.status==='Cancelado'||a.status==='Faltou').length;
    const faltaRate = total > 0 ? ((faltas/total)*100).toFixed(1) : 0;
    
    // Conversão IA
    const key = `${req.tenantId}:`;
    const totalConv= Object.keys(conversationHistory).filter(k=>k.startsWith(key)).length;
    const aiTotal  = td.appointments.filter(a=>a.createdBy==='ai').length;
    const convRate = totalConv > 0 ? ((aiTotal/totalConv)*100).toFixed(1) : 0;
    
    res.json({
        monthlyData,
        peakHour: `${peakHour}:00 - ${peakHour+1}:00`,
        faltaRate: `${faltaRate}%`,
        conversionRate: `${convRate}%`,
        totalReceitaEstimada: monthlyData[monthlyData.length-1]?.receitaEstimada || 0,
        receitaTotal: monthlyData.reduce((s,m)=>s+m.receitaEstimada,0)
    });
});

// ==============================================================
// ROTAS - ADMIN
// ==============================================================
app.use('/admin/api', validateAdmin);

operationalCenter = registerOperationalCenter({
    app,
    rootDir: __dirname,
    dbFile: DB_FILE,
    getDatabase: () => multiTenantDB,
    saveDB,
    validateTenant,
    stockService: stockModule?.service,
    getWhatsAppState: getWAState,
    getWhatsAppClients: () => whatsappClients,
    infrastructureHealth,
    routeMetrics: operationalRouteMetrics,
    mongoHealthCheck,
    verifyChecksum: verifyBackupChecksum,
    createCriticalBackupSnapshot,
    hashPassword: (value) => securityModule?.service?.hashPassword
        ? securityModule.service.hashPassword(value)
        : Promise.resolve(hashPasswordForStorageSync(value)),
    validatePasswordPolicy: (value) => securityModule?.service?.validatePasswordPolicy
        ? securityModule.service.validatePasswordPolicy(value)
        : { valid: String(value || '').length >= 8, errors: [] },
    revokeSessionsForUser: (tenantId, userId) => {
        (multiTenantDB.security?.sessions || []).forEach((session) => {
            if (String(session.tenantId || '') !== String(tenantId) || String(session.user_id || '') !== String(userId) || session.revoked_at) return;
            session.revoked_at = new Date().toISOString();
            session.revocation_reason = 'admin_password_reset';
        });
    },
    uuidv4
});

app.get('/admin/api/tenants', validateAdmin, (req, res) => {
    const now  = new Date();
    const list = Object.keys(multiTenantDB.tenants).map(tenantId => {
        const t = multiTenantDB.tenants[tenantId];
        const owner = Object.values(multiTenantDB.users || {}).find((u) =>
            u?.tenantId === tenantId && u?.owner === true
        );
        const monthAgo = new Date(now.getTime() - 30*86400000);
        const monthlyUsed = (t.appointments||[]).filter(a => {
            if (a.createdBy !== 'ai') return false;
            const [d,m,y] = a.date.split('/').map(Number);
            return new Date(y,m-1,d) >= monthAgo;
        }).length;
        const expiresAt = t.expiresAt ? new Date(t.expiresAt) : null;
        const daysLeft = expiresAt ? Math.ceil((expiresAt - now) / 86400000) : null;
        return {
            tenantId,
            clinicName: t.clinicName,
            clinicInfo: t.clinicInfo || {},
            plan: t.plan || 'basic',
            planName: PLANS[t.plan||'basic']?.name || 'Basic',
            planFeatures: PLANS[t.plan||'basic']?.features || {},
            planEmployeeLimits: PLANS[t.plan||'basic']?.employeeLimits || {},
            monthlyLimit: t.monthlyLimit || PLANS[t.plan||'basic']?.monthlyAttendances || 300,
            monthlyUsed: t.monthlyUsed || monthlyUsed,
            loginEmail: t.loginEmail || '',
            loginUser: t.loginUser || '',
            ownerEmail: owner?.email || '',
            hasPassword: !!normalizeStoredPasswordHash(t.loginPasswordHash),
            active: t.active !== false,
            expiresAt: t.expiresAt || null,
            daysLeft,
            isExpired: expiresAt ? expiresAt < now : false,
            whatsappConnected: !!whatsappClients[tenantId],
            lastActivity: t.lastActivity,
            createdAt: t.createdAt,
            totalAppointments: (t.appointments||[]).length,
            totalPatients: (t.patients||[]).filter(p=>p.active!==false).length,
            employees: (t.employees||[]).filter(e=>e.active!==false).length,
            featureOverrides: t.featureOverrides || {},
            employeeLimits: t.employeeLimits || {},
            followPlan: t.followPlan === true,
            activeSessions:(activeSessions[tenantId]||[]).length
        };
    });
    res.json({ tenants: list, plans: PLANS });
});

app.get('/admin/api/contas', validateAdmin, (req, res) => {
    const contas = Object.keys(multiTenantDB.tenants || {}).map((tenantId) => {
        const td = multiTenantDB.tenants[tenantId] || {};
        const owner = Object.values(multiTenantDB.users || {}).find((u) => u?.tenantId === tenantId && u?.owner === true);
        const status = normalizeSubscriptionStatus(td.subscription?.status || 'active');
        let diasAteExclusao = null;
        if (status === 'restricted' && td.subscription?.frozenAt) {
            const frozenAt = new Date(td.subscription.frozenAt).getTime();
            const days = Math.floor((Date.now() - frozenAt) / 86400000);
            const archiveDays = Number((PLANS[td.plan || 'basic'] || DEFAULT_PLANS.basic).archiveDays || DEFAULT_PLAN_ARCHIVE_DAYS);
            diasAteExclusao = Math.max(0, archiveDays - days);
        }
        return {
            tenantId,
            clinicName: td.clinicName,
            email: owner?.email || '',
            plan: td.plan || 'basic',
            planName: PLANS[td.plan]?.name || td.plan || '?',
            status,
            currentPeriodEnd: td.subscription?.currentPeriodEnd || null,
            gracePeriodUntil: td.subscription?.gracePeriodUntil || null,
            frozenAt: td.subscription?.frozenAt || null,
            cancelAtPeriodEnd: td.subscription?.cancelAtPeriodEnd || false,
            isTrial: td.subscription?.status === 'trial',
            trialEndsAt: td.subscription?.trialEndsAt || null,
            createdAt: td.createdAt || null,
            diasAteExclusao
        };
    });
    const weight = (status) => {
        if (status === 'restricted') return 0;
        if (status === 'grace_period' || status === 'past_due') return 1;
        return 2;
    };
    contas.sort((a, b) => {
        const wa = weight(a.status);
        const wb = weight(b.status);
        if (wa !== wb) return wa - wb;
        return String(a.clinicName || '').localeCompare(String(b.clinicName || ''), 'pt-BR');
    });
    const totais = {
        active: contas.filter(c => c.status === 'active').length,
        trial: contas.filter(c => c.status === 'trial').length,
        grace: contas.filter(c => c.status === 'grace_period' || c.status === 'past_due').length,
        suspended: contas.filter(c => c.status === 'restricted').length,
        frozen: contas.filter(c => c.status === 'restricted').length,
        cancelled: contas.filter(c => c.status === 'canceled').length,
        total: contas.length
    };
    res.json({ contas, totais });
});

app.get('/admin/api/backup/status', validateAdmin, (req, res) => {
    const backupDir = process.env.BACKUP_DIR || path.join(__dirname, 'backups');
    if (!fs.existsSync(backupDir)) return res.json({ backups: [], lastBackup: null });

    const files = fs.readdirSync(backupDir)
        .filter((f) => f.startsWith('backup-') && (f.endsWith('.json') || f.endsWith('.enc')))
        .map((f) => {
            const fullPath = path.join(backupDir, f);
            const stats = fs.statSync(fullPath);
            const hasChecksum = fs.existsSync(fullPath + '.sha256');
            return {
                name: f,
                sizeBytes: stats.size,
                createdAt: stats.mtime,
                hasChecksum,
                checksumValid: hasChecksum ? verifyBackupChecksum(fullPath).ok : null
            };
        })
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
        .slice(0, 10);

    res.json({ backups: files, lastBackup: files[0] || null });
});

app.post('/admin/api/contas/:tenantId/reativar', validateAdmin, (req, res) => {
    const td = multiTenantDB.tenants[req.params.tenantId];
    if (!td) return res.status(404).json({ error: 'Não encontrado' });
    if (!td.subscription) td.subscription = {};
    const nextPeriodEnd = new Date(Date.now() + 30 * 86400000).toISOString();
    td.subscription.status = 'active';
    td.subscription.currentPeriodEnd = nextPeriodEnd;
    td.subscription.gracePeriodUntil = null;
    td.subscription.frozenAt = null;
    td.subscription.cancelAtPeriodEnd = false;
    td.subscription.cancelledAt = null;
    td.expiresAt = nextPeriodEnd;
    td.active = true;
    if (!Array.isArray(td.activityLogs)) td.activityLogs = [];
    td.activityLogs.push({ action: 'manual_reactivation', by: 'admin', at: new Date().toISOString() });
    saveDB();
    res.json({ success: true });
});

app.post('/admin/api/tenants/create', validateAdmin, async (req, res) => {
    try {
        const { clinicName, ownerName, ownerEmail, loginUser, loginPassword, plan, months, customLimit, address, phone, email } = req.body;
        if (!clinicName || !loginUser || !loginPassword) return res.status(400).json({ error: 'Nome, usuário e senha obrigatórios' });
        const exists = Object.values(multiTenantDB.tenants).find(t => t.loginUser?.toLowerCase() === loginUser.toLowerCase());
        if (exists) return res.status(400).json({ error: 'Usuário já existe' });
        const ownerEmailNorm = normalizeCredentialValue(ownerEmail || email || '');
        const loginNorm = normalizeCredentialValue(loginUser);
        const userConflict = Object.values(multiTenantDB.users || {}).some((u) =>
            normalizeCredentialValue(u?.username) === loginNorm ||
            (ownerEmailNorm && normalizeCredentialValue(u?.email) === ownerEmailNorm)
        );
        if (userConflict) return res.status(409).json({ error: 'Identificador de login já utilizado' });
        const policy = securityModule?.service?.validatePasswordPolicy
            ? securityModule.service.validatePasswordPolicy(String(loginPassword))
            : { valid: true, errors: [] };
        if (!policy.valid) {
            return res.status(400).json({ error: policy.errors.join('. '), details: policy.errors });
        }
        const loginPasswordHash = securityModule?.service?.hashPassword
            ? await securityModule.service.hashPassword(String(loginPassword))
            : hashPasswordForStorageSync(loginPassword);

        const tenantId     = `clinic-${Date.now()}`;
        const selectedPlan = PLANS[plan] || PLANS.basic;
        const monthlyLimit = customLimit ? parseInt(customLimit) : selectedPlan.monthlyAttendances;
        const expiresAt = months ? (() => { const d=new Date(); d.setMonth(d.getMonth()+parseInt(months)); return d.toISOString(); })() : null;

        multiTenantDB.tenants[tenantId] = {
            ...createDefaultTenantData(tenantId, clinicName),
            plan: plan || 'basic',
            monthlyLimit,
            monthlyUsed: 0,
            ownerName: ownerName || loginUser,
            loginEmail: ownerEmail || email || '',
            loginUser: loginUser.toLowerCase(),
            loginPassword: '',
            loginPasswordHash,
            expiresAt,
            active: true,
            clinicInfo: { name: clinicName, address: address||'', phone: phone||'', email: email||ownerEmail||'' }
        };
        const tenant = multiTenantDB.tenants[tenantId];
        ensureClinicRegistryForTenant(tenantId, tenant);
        const owner = ensureChiefUserForTenant(tenantId, tenant);
        multiTenantDB.metadata.totalTenants = Object.keys(multiTenantDB.tenants).length;
        saveDB();
        res.json({
            success: true,
            tenantId,
            clinicId: tenant.clinicId,
            ownerUserId: owner?.id || null,
            monthlyLimit,
            expiresAt
        });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.put('/admin/api/tenants/:tenantId', validateAdmin, async (req, res) => {
    try {
        const { tenantId } = req.params;
        if (!multiTenantDB.tenants[tenantId]) return res.status(404).json({ error: 'Não encontrado' });
        const t = multiTenantDB.tenants[tenantId];
        const {
            clinicName, plan, months, customLimit, customMonthlyLimit,
            loginUser, loginPassword, loginEmail, active,
            address, phone, email, expiresAt, botActive, systemPrompt,
            employeeLimits, maxDentists, maxSecretaries, followPlan
        } = req.body;

        let nextLoginPasswordHash = null;
        if (loginPassword) {
            const policy = securityModule?.service?.validatePasswordPolicy
                ? securityModule.service.validatePasswordPolicy(String(loginPassword))
                : { valid: true, errors: [] };
            if (!policy.valid) {
                return res.status(400).json({ error: policy.errors.join('. '), details: policy.errors });
            }
            nextLoginPasswordHash = securityModule?.service?.hashPassword
                ? await securityModule.service.hashPassword(String(loginPassword))
                : hashPasswordForStorageSync(loginPassword);
        }

        if (clinicName !== undefined && clinicName !== null && clinicName !== '') {
            t.clinicName = clinicName;
            if (t.clinicInfo) t.clinicInfo.name = clinicName;
        }
        if (address !== undefined && t.clinicInfo) t.clinicInfo.address = address;
        if (phone   !== undefined && t.clinicInfo) t.clinicInfo.phone   = phone;
        if (email   !== undefined && t.clinicInfo) t.clinicInfo.email   = email;
        if (loginUser)  t.loginUser = String(loginUser).toLowerCase();
        if (loginEmail !== undefined) t.loginEmail = loginEmail;
        if (nextLoginPasswordHash) {
            t.loginPassword = '';
            t.loginPasswordHash = nextLoginPasswordHash;
            if (!Array.isArray(multiTenantDB.operationalAudit)) multiTenantDB.operationalAudit = [];
            multiTenantDB.operationalAudit.unshift({
                id: uuidv4(), timestamp: new Date().toISOString(), tenantId,
                clinicId: t.clinicId || null, userId: req.adminActor?.id || 'super-admin',
                role: ROLE_SUPER_ADMIN, action: 'admin_password_reset_via_tenant_edit',
                status: 200, backup: req.criticalBackup?.fileName || null
            });
        }
        if (active !== undefined) t.active = !!active;
        if (botActive !== undefined) t.botActive = !!botActive;
        if (systemPrompt !== undefined) t.systemPrompt = systemPrompt || '';

        if (plan) {
            t.plan = plan;
            if (customLimit === undefined && customMonthlyLimit === undefined) {
                t.monthlyLimit = PLANS[plan]?.monthlyAttendances || 300;
            }
        }
        

        if (customMonthlyLimit !== undefined && customMonthlyLimit !== null && customMonthlyLimit !== '') {
            t.monthlyLimit = parseInt(customMonthlyLimit);
        } else if (customLimit !== undefined && customLimit !== null && customLimit !== '') {
            t.monthlyLimit = parseInt(customLimit);
        }

        if (expiresAt !== undefined) {
            t.expiresAt = expiresAt || null;
        } else if (months) {
            const base = t.expiresAt && new Date(t.expiresAt) > new Date() ? new Date(t.expiresAt) : new Date();
            base.setMonth(base.getMonth() + parseInt(months));
            t.expiresAt = base.toISOString();
        }

        if (followPlan !== undefined) {
            t.followPlan = !!followPlan;
        }

        if (employeeLimits && typeof employeeLimits === 'object' && t.followPlan !== true) {
            if (!t.employeeLimits || typeof t.employeeLimits !== 'object') t.employeeLimits = {};
            if (Object.prototype.hasOwnProperty.call(employeeLimits, 'dentista')) {
                t.employeeLimits.dentista = normalizeEmployeeRoleLimit(employeeLimits.dentista);
            }
            if (Object.prototype.hasOwnProperty.call(employeeLimits, 'secretaria')) {
                t.employeeLimits.secretaria = normalizeEmployeeRoleLimit(employeeLimits.secretaria);
            }
        }
        if (maxDentists !== undefined && t.followPlan !== true) {
            if (!t.employeeLimits || typeof t.employeeLimits !== 'object') t.employeeLimits = {};
            t.employeeLimits.dentista = normalizeEmployeeRoleLimit(maxDentists);
        }
        if (maxSecretaries !== undefined && t.followPlan !== true) {
            if (!t.employeeLimits || typeof t.employeeLimits !== 'object') t.employeeLimits = {};
            t.employeeLimits.secretaria = normalizeEmployeeRoleLimit(maxSecretaries);
        }
        if (t.followPlan === true) {
            t.featureOverrides = {};
            t.employeeLimits = {};
        }

        t.lastActivity = new Date().toISOString();
        ensureClinicRegistryForTenant(tenantId, t);
        const owner = ensureChiefUserForTenant(tenantId, t);
        if (owner) {
            if (loginEmail !== undefined) owner.email = String(loginEmail || '').trim().toLowerCase();
            if (loginUser) owner.username = String(loginUser || '').trim().toLowerCase();
            if (nextLoginPasswordHash) owner.passwordHash = nextLoginPasswordHash;
            owner.active = t.active !== false;
            owner.status = normalizeEmployeeStatus(owner.status, owner.active);
            owner.nome = String(t.ownerName || owner.nome || t.loginUser || t.clinicName || 'Chefe').trim();
            owner.updated_at = new Date().toISOString();
        }
        saveDB();
        res.json({ success: true });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.delete('/admin/api/tenants/:tenantId', validateAdmin, async (req, res) => {
    const { tenantId } = req.params;
    if (!multiTenantDB.tenants[tenantId]) return res.status(404).json({ error: 'Não encontrado' });
    const clinicId = multiTenantDB.tenants[tenantId].clinicId || null;
    await destroyWhatsAppClient(tenantId, { logoutFirst: true });
    delete waClientStates[tenantId];
    Object.keys(multiTenantDB.users || {}).forEach((userId) => {
        if (String(multiTenantDB.users[userId]?.tenantId || '') === String(tenantId)) {
            delete multiTenantDB.users[userId];
        }
    });
    if (clinicId && multiTenantDB.clinicas?.[clinicId]) delete multiTenantDB.clinicas[clinicId];
    if (clinicId && multiTenantDB.whatsappSessions?.[clinicId]) delete multiTenantDB.whatsappSessions[clinicId];

    try {
        if (clinicId) {
            const cleanupScript = path.join(__dirname, 'backend', 'tools', 'backup', 'clinic_delete_handler.js');
            const performedBy = String(req.authPayload?.userId || req.user?.id || 'super_admin');
            const result = spawnSync('node', [cleanupScript, clinicId, performedBy, String(req.ip || '')], {
                encoding: 'utf8',
                env: process.env,
                timeout: 120000
            });
            if (result.status !== 0) {
                console.warn('[backup] clinic_delete_handler falhou:', String(result.stderr || result.stdout || '').trim());
            }
        }
    } catch (backupCleanupError) {
        console.warn('[backup] erro ao executar cleanup de backups da clinica:', backupCleanupError.message);
    }

    delete multiTenantDB.tenants[tenantId];
    multiTenantDB.metadata.totalTenants = Object.keys(multiTenantDB.tenants).length;
    saveDB();
    res.json({ success: true });
});

app.post('/admin/api/tenants/:tenantId/wa/disconnect', validateAdmin, async (req, res) => {
    return res.status(403).json({ error: 'Super Admin nao pode controlar o WhatsApp da clinica' });
});

app.get('/admin/api/wa/status', validateAdmin, (req, res) => {
    const statuses = {};
    Object.keys(multiTenantDB.tenants).forEach(tenantId => {
        const state = getWAState(tenantId);
        statuses[tenantId] = {
            status: state.status,
            phoneNumber: state.phoneNumber,
            connected: state.status === 'ready'
        };
    });
    res.json({ success: true, statuses });
});
app.post('/admin/api/tenants/:tenantId/renew', validateAdmin, (req, res) => {
    const { tenantId } = req.params;
    if (!multiTenantDB.tenants[tenantId]) return res.status(404).json({ error: 'Não encontrado' });
    const t = multiTenantDB.tenants[tenantId];
    const { plan, months, customLimit } = req.body;
    if (plan) t.plan = plan;
    const sel = PLANS[t.plan||'basic'];
    t.monthlyLimit = customLimit ? parseInt(customLimit) : sel?.monthlyAttendances || 300;
    const base = t.expiresAt && new Date(t.expiresAt) > new Date() ? new Date(t.expiresAt) : new Date();
    base.setMonth(base.getMonth() + (parseInt(months)||1));
    t.expiresAt  = base.toISOString();
    t.active     = true;
    t.monthlyUsed = 0;
    if (!t.subscription || typeof t.subscription !== 'object') t.subscription = {};
    t.subscription.status = 'active';
    t.subscription.plan = t.plan || 'basic';
    t.subscription.currentPeriodEnd = t.expiresAt;
    t.subscription.gracePeriodUntil = null;
    t.subscription.frozenAt = null;
    t.subscription.cancelAtPeriodEnd = false;
    t.subscription.cancelledAt = null;
    saveDB();
    res.json({ success: true, expiresAt: t.expiresAt, monthlyLimit: t.monthlyLimit });
});

// Módulos por tenant
app.put('/admin/api/tenants/:tenantId/modules', validateAdmin, (req, res) => {
    const { tenantId } = req.params;
    if (!multiTenantDB.tenants[tenantId]) return res.status(404).json({ error: 'Não encontrado' });
    const td = multiTenantDB.tenants[tenantId];
    if (!td.modules) td.modules = {};
    const { conversao, crescimento, inteligencia } = req.body;
    if (conversao   !== undefined) td.modules.conversao   = !!conversao;
    if (crescimento !== undefined) td.modules.crescimento = !!crescimento;
    if (inteligencia!== undefined) td.modules.inteligencia= !!inteligencia;
    logActivity(tenantId, 'modules_updated_by_admin', 'admin');
    saveDB();
    res.json({ success: true, modules: td.modules });
});

// MRR Admin
app.get('/admin/api/mrr', validateAdmin, (req, res) => {
    let mrr = 0, mrrByPlan = {};
    Object.values(multiTenantDB.tenants).forEach(t => {
        if (!t.active || (t.expiresAt && new Date(t.expiresAt) < new Date())) return;
        const p = PLANS[t.plan||'basic'];
        const planPrice = p?.price || 0;
        // Módulos: cada módulo ativo adiciona 10% do plano
        const modCount = Object.values(t.modules||{}).filter(Boolean).length;
        const modExtra = planPrice * modCount * 0.1;
        const total    = planPrice + modExtra;
        mrr += total;
        const planKey  = t.plan || 'basic';
        mrrByPlan[planKey] = (mrrByPlan[planKey] || 0) + total;
    });

    // Crescimento: comparar com mês anterior (simulado via appointments)
    const now      = new Date();
    const lastMonth= new Date(now); lastMonth.setMonth(lastMonth.getMonth()-1);
    const tenants  = Object.values(multiTenantDB.tenants);
    const newThisMonth = tenants.filter(t => {
        try { return new Date(t.createdAt) >= lastMonth; } catch(e){return false;}
    }).length;

    const moduleStats = { conversao:0, crescimento:0, inteligencia:0 };
    tenants.forEach(t => {
        Object.keys(moduleStats).forEach(k => { if(t.modules?.[k]) moduleStats[k]++; });
    });

    res.json({
        mrr: Math.round(mrr),
        mrrByPlan,
        newTenantsThisMonth: newThisMonth,
        moduleStats,
        totalModulesActive: Object.values(moduleStats).reduce((s,v)=>s+v,0),
        activeTenantsCount: tenants.filter(t=>t.active!==false).length
    });
});

// Logs de atividade por tenant (admin)
app.get('/admin/api/tenants/:tenantId/logs', validateAdmin, (req, res) => {
    const { tenantId } = req.params;
    if (!multiTenantDB.tenants[tenantId]) return res.status(404).json({ error: 'Não encontrado' });
    const logs = multiTenantDB.tenants[tenantId].activityLogs || [];
    const limit = parseInt(req.query.limit) || 100;
    res.json({ logs: logs.slice(0, limit), total: logs.length });
});

// Módulos disponíveis (definição)
app.get('/admin/api/module-defs', validateAdmin, (req, res) => {
    res.json({ modules: MODULE_DEFS });
});

app.get('/admin/api/tenants/:tenantId/sessions', validateAdmin, (req, res) => {
    const tenantId = req.params.tenantId;
    const liveSessions = activeSessions[tenantId] || [];
    const securitySessions = securityModule?.service?.listSessions
        ? securityModule.service.listSessions({ tenantId }).sessions
        : [];
    res.json({
        tenantId,
        sessions: liveSessions.length ? liveSessions : securitySessions,
        total: liveSessions.length || securitySessions.length
    });
});

app.get('/admin/api/stats', validateAdmin, (req, res) => {
    const now = new Date(), monthAgo = new Date(now.getTime()-30*86400000);
    let totalAI=0, totalHuman=0, expiringSoon=0, expired=0;
    Object.values(multiTenantDB.tenants).forEach(t => {
        (t.appointments||[]).forEach(a => {
            const [d,m,y] = a.date.split('/').map(Number);
            if (new Date(y,m-1,d) >= monthAgo) { if(a.createdBy==='ai') totalAI++; else totalHuman++; }
        });
        if (t.expiresAt) {
            const exp = new Date(t.expiresAt);
            const days = Math.ceil((exp-now)/86400000);
            if (days < 0) expired++; else if (days <= 7) expiringSoon++;
        }
    });
    const moduleStats2 = { conversao:0, crescimento:0, inteligencia:0 };
    Object.values(multiTenantDB.tenants).forEach(t => {
        Object.keys(moduleStats2).forEach(k => { if(t.modules?.[k]) moduleStats2[k]++; });
    });
    const mrrTotal = Object.values(multiTenantDB.tenants).reduce((sum,t) => {
        if (!t.active || (t.expiresAt && new Date(t.expiresAt)<now)) return sum;
        const p = PLANS[t.plan||'basic'];
        const modAdd = (p?.price||0) * Object.values(t.modules||{}).filter(Boolean).length * 0.1;
        return sum + (p?.price||0) + modAdd;
    }, 0);
    
    res.json({
        totalTenants: Object.keys(multiTenantDB.tenants).length,
        activeTenants: Object.values(multiTenantDB.tenants).filter(t=>t.active!==false).length,
        waConnected: Object.keys(whatsappClients).length,
        totalAIAppointmentsMonth: totalAI, totalHumanAppointmentsMonth: totalHuman,
        expiringSoon, expired,
        moduleStats: moduleStats2,
        mrr: Math.round(mrrTotal),
        plans: Object.entries(PLANS).map(([k,p]) => ({
            key:k, ...p,
            count: Object.values(multiTenantDB.tenants).filter(t=>(t.plan||'basic')===k).length
        }))
    });
});

// Planos
app.get('/admin/api/plans', validateAdmin, (req, res) => {
    const tenants = Object.values(multiTenantDB.tenants);
    const result  = {};
    Object.entries(PLANS).forEach(([k,p]) => {
        result[k] = { ...serializePlanForClient(p), id:k, count: tenants.filter(t=>(t.plan||'basic')===k).length };
    });
    res.json({ plans: result });
});
app.post('/admin/api/plans', validateAdmin, (req, res) => {
    const { id, name, monthlyAttendances, price, description } = req.body;
    if (!id||!name||!monthlyAttendances||price===undefined) return res.status(400).json({ error: 'Campos obrigatórios' });
    const pid = id.trim().toLowerCase();
    if (PLANS[pid]) return res.status(400).json({ error: 'Plano já existe' });
    if (!multiTenantDB.plans) multiTenantDB.plans = { ...DEFAULT_PLANS };
    PLANS[pid] = multiTenantDB.plans[pid] = buildDefaultPlanDefinition({
        id: pid,
        name: name.trim(),
        legacyName: name.trim(),
        monthlyAttendances: parseInt(monthlyAttendances, 10),
        price: parseFloat(price),
        annualMonthly: Number(req.body?.annualMonthly) || Math.max(1, parseFloat(price) - 20),
        monthlyAiConversations: Number(req.body?.monthlyAiConversations) || Math.max(500, parseInt(monthlyAttendances, 10) * 3),
        estimatedInputTokensPerConversation: Number(req.body?.estimatedInputTokensPerConversation) || 5000,
        estimatedOutputTokensPerConversation: Number(req.body?.estimatedOutputTokensPerConversation) || 900,
        description: description || '',
        summary: req.body?.summary || '',
        targetProfile: req.body?.targetProfile || '',
        supportLevel: req.body?.supportLevel || 'Padrao',
        onboardingMode: req.body?.onboardingMode || 'Guiado',
        recommended: req.body?.recommended === true,
        badge: req.body?.badge || '',
        graceDays: req.body?.graceDays || DEFAULT_PLAN_GRACE_DAYS,
        archiveDays: req.body?.archiveDays || DEFAULT_PLAN_ARCHIVE_DAYS,
        trialDays: req.body?.trialDays || DEFAULT_PLAN_TRIAL_DAYS,
        checkoutMethods: Array.isArray(req.body?.checkoutMethods) && req.body.checkoutMethods.length ? req.body.checkoutMethods : resolveAbacateMethods(),
        employeeLimits: req.body?.employeeLimits || { dentista: null, secretaria: null },
        features: req.body?.features || {},
        abacate: {
            monthlyProductId: String(req.body?.abacate?.monthlyProductId || '').trim() || null,
            annualProductId: String(req.body?.abacate?.annualProductId || '').trim() || null,
            monthlyExternalId: String(req.body?.abacate?.monthlyExternalId || '').trim() || `zendoc-${pid}-monthly`,
            annualExternalId: String(req.body?.abacate?.annualExternalId || '').trim() || `zendoc-${pid}-annual`
        }
    });
    saveDB();
    res.json({ success: true, plan: serializePlanForClient(PLANS[pid]) });
});
// FIX: atualizar plano e overrides de features via admin
app.put('/admin/api/plans/:planId', validateAdmin, (req, res) => {
    if (!PLANS[req.params.planId]) return res.status(404).json({ error: 'Não encontrado' });
    const {
        name, monthlyAttendances, price, description, active, annualMonthly, annualPrice,
        monthlyAiConversations, estimatedInputTokensPerConversation, estimatedOutputTokensPerConversation,
        summary, targetProfile, supportLevel, onboardingMode, recommended, badge,
        graceDays, archiveDays, trialDays, checkoutMethods
    } = req.body;
    const p = PLANS[req.params.planId];
    // FIX: snapshot para auditoria de features
    const prevFeatures = { ...(p.features || {}) };
    if (name !== undefined)               p.name               = name;
    if (monthlyAttendances !== undefined) p.monthlyAttendances = parseInt(monthlyAttendances);
    if (price !== undefined)              p.price              = parseFloat(price);
    if (annualMonthly !== undefined)      p.annualMonthly      = parseFloat(annualMonthly);
    if (annualPrice !== undefined)        p.annualPrice        = parseFloat(annualPrice);
    if (monthlyAiConversations !== undefined) p.monthlyAiConversations = parseInt(monthlyAiConversations);
    if (estimatedInputTokensPerConversation !== undefined) p.estimatedInputTokensPerConversation = parseInt(estimatedInputTokensPerConversation);
    if (estimatedOutputTokensPerConversation !== undefined) p.estimatedOutputTokensPerConversation = parseInt(estimatedOutputTokensPerConversation);
    if (description !== undefined)        p.description        = description;
    if (summary !== undefined)            p.summary            = summary;
    if (targetProfile !== undefined)      p.targetProfile      = targetProfile;
    if (supportLevel !== undefined)       p.supportLevel       = supportLevel;
    if (onboardingMode !== undefined)     p.onboardingMode     = onboardingMode;
    if (recommended !== undefined)        p.recommended        = recommended === true;
    if (badge !== undefined)              p.badge              = badge;
    if (graceDays !== undefined)          p.graceDays          = Math.max(1, Number(graceDays) || DEFAULT_PLAN_GRACE_DAYS);
    if (archiveDays !== undefined)        p.archiveDays        = Math.max(30, Number(archiveDays) || DEFAULT_PLAN_ARCHIVE_DAYS);
    if (trialDays !== undefined)          p.trialDays          = Math.max(1, Number(trialDays) || DEFAULT_PLAN_TRIAL_DAYS);
    if (checkoutMethods !== undefined) {
        p.checkoutMethods = Array.isArray(checkoutMethods) && checkoutMethods.length
            ? checkoutMethods.map((method) => String(method).toUpperCase())
            : resolveAbacateMethods();
    }
    if (active !== undefined)             p.active             = active;
    if (!Number.isFinite(Number(p.annualMonthly))) p.annualMonthly = p.price;
    if (!Number.isFinite(Number(p.annualPrice))) p.annualPrice = Number((Number(p.annualMonthly || p.price || 0) * 12).toFixed(2));
    p.annualDiscountPercent = Number((100 - ((Number(p.annualMonthly || p.price || 0) / Math.max(Number(p.price || 1), 1)) * 100)).toFixed(1));
    p.estimatedAiCostBrl = estimateMonthlyAiCostBrl(
        p.monthlyAiConversations,
        p.estimatedInputTokensPerConversation,
        p.estimatedOutputTokensPerConversation
    );
    p.grossMarginEstimatePercent = Number(p.price) > 0
        ? Number((((Number(p.price) - Number(p.estimatedAiCostBrl || 0)) / Number(p.price)) * 100).toFixed(1))
        : 0;
    // FIX: salvar features do plano (merge só altera as chaves enviadas)
    if (req.body.features !== undefined && typeof req.body.features === 'object') {
        p.features = { ...(p.features || {}), ...req.body.features };
    }
    if (req.body.employeeLimits !== undefined && typeof req.body.employeeLimits === 'object') {
        const nextLimits = { ...(p.employeeLimits || {}) };
        if (Object.prototype.hasOwnProperty.call(req.body.employeeLimits, 'dentista')) {
            nextLimits.dentista = normalizeEmployeeRoleLimit(req.body.employeeLimits.dentista);
        }
        if (Object.prototype.hasOwnProperty.call(req.body.employeeLimits, 'secretaria')) {
            nextLimits.secretaria = normalizeEmployeeRoleLimit(req.body.employeeLimits.secretaria);
        }
        p.employeeLimits = nextLimits;
    }
    if (req.body.abacate !== undefined && typeof req.body.abacate === 'object') {
        p.abacate = {
            ...(p.abacate || {}),
            ...req.body.abacate
        };
    }
    if (!multiTenantDB.plans) multiTenantDB.plans = {};
    multiTenantDB.plans[req.params.planId] = p;
    saveDB();
    // FIX: auditoria de mudanças de features do plano
    if (req.body.features && typeof req.body.features === 'object') {
        const actor = getAdminActorFromRequest(req);
        Object.keys(req.body.features).forEach((featureKey) => {
            const beforeVal = Object.prototype.hasOwnProperty.call(prevFeatures, featureKey) ? prevFeatures[featureKey] : true;
            const afterVal = Object.prototype.hasOwnProperty.call(p.features || {}, featureKey) ? p.features[featureKey] : beforeVal;
            if (beforeVal === afterVal) return;
            appendFeatureAuditLog({
                ts: new Date().toISOString(),
                scope: 'plan',
                action: 'feature_change',
                planId: req.params.planId,
                feature: featureKey,
                from: beforeVal,
                to: afterVal,
                actor
            });
        });
    }
    res.json({ success: true, plan: serializePlanForClient(p) });
});

// ==============================================================
// ROTAS - ASSINATURA
// ==============================================================
app.get('/api/subscription/status', validateTenant, (req, res) => {
    const td = req.tenantData;
    const sub = td.subscription || {};
    const plan = PLANS[td.plan] || DEFAULT_PLANS[td.plan] || DEFAULT_PLANS.basic;
    const statusMeta = getSubscriptionStatusMeta(sub.status || 'active');
    const status = statusMeta.code;
    const frozenAt = sub.frozenAt || null;
    const daysFrozen = frozenAt ? Math.floor((Date.now() - new Date(frozenAt).getTime()) / 86400000) : 0;
    const archiveDays = Number(plan.archiveDays || DEFAULT_PLAN_ARCHIVE_DAYS);
    const daysUntilDelete = Math.max(0, archiveDays - daysFrozen);
    let currentPeriodEnd = sub.currentPeriodEnd || null;
    if (!currentPeriodEnd) {
        const baseDate = sub.currentPeriodStart || td.createdAt || null;
        const baseTs = baseDate ? new Date(baseDate).getTime() : 0;
        if (baseTs) {
            currentPeriodEnd = new Date(baseTs + 30 * 86400000).toISOString();
            if (!td.subscription) td.subscription = {};
            if (!td.subscription.currentPeriodStart) {
                td.subscription.currentPeriodStart = new Date(baseTs).toISOString();
            }
            td.subscription.currentPeriodEnd = currentPeriodEnd;
            saveDB();
        }
    }
    res.json({
        status,
        statusLabel: statusMeta.label,
        plan: td.plan || 'basic',
        planName: plan.name || td.plan || 'Basic',
        planPrice: plan.price || 0,
        annualPrice: plan.annualPrice || 0,
        annualMonthly: plan.annualMonthly || plan.price || 0,
        annualDiscountPercent: plan.annualDiscountPercent || 0,
        monthlyAttendances: plan.monthlyAttendances || td.monthlyLimit || 600,
        monthlyAiConversations: plan.monthlyAiConversations || 0,
        estimatedAiCostBrl: plan.estimatedAiCostBrl || 0,
        supportLevel: plan.supportLevel || 'Padrao',
        targetProfile: plan.targetProfile || '',
        trialDays: plan.trialDays || DEFAULT_PLAN_TRIAL_DAYS,
        graceDays: plan.graceDays || DEFAULT_PLAN_GRACE_DAYS,
        monthlyUsed: td.monthlyUsed || 0,
        monthlyLimit: td.monthlyLimit || plan.monthlyAttendances || 600,
        currentPeriodEnd: currentPeriodEnd || null,
        trialEndsAt: sub.trialEndsAt || null,
        isTrial: status === 'trial',
        cancelAtPeriodEnd: sub.cancelAtPeriodEnd || false,
        frozenAt,
        daysUntilDelete,
        gracePeriodUntil: sub.gracePeriodUntil || null
    });
});

app.get('/api/subscription/plans', validateTenant, requireChief, (req, res) => {
    const plans = DEFAULT_PLAN_ORDER
        .map((key) => PLANS[key] || DEFAULT_PLANS[key])
        .filter(Boolean)
        .map((plan) => serializePlanForClient(plan));
    res.json({ plans });
});

app.post('/api/subscription/cancel', validateTenant, (req, res) => {
    const td = req.tenantData;
    if (!td.subscription || td.subscription.status !== 'active') {
        return res.status(400).json({ error: 'Assinatura não está ativa' });
    }
    if (td.subscription.cancelAtPeriodEnd) {
        return res.status(400).json({ error: 'Cancelamento já agendado' });
    }
    td.subscription.cancelAtPeriodEnd = true;
    saveDB();
    res.json({ success: true, accessUntil: td.subscription.currentPeriodEnd || null });
});

app.post('/api/subscription/reactivate', validateTenant, (req, res) => {
    const td = req.tenantData;
    if (!td.subscription?.cancelAtPeriodEnd) {
        return res.status(400).json({ error: 'Nenhum cancelamento agendado para reverter' });
    }
    td.subscription.cancelAtPeriodEnd = false;
    saveDB();
    res.json({ success: true });
});

app.post('/api/subscription/convert-trial', validateTenant, async (req, res) => {
    try {
        const td = req.tenantData;
        const { plan } = req.body || {};
        const allowedPlans = DEFAULT_PLAN_ORDER;
        if (!plan || !allowedPlans.includes(plan)) {
            return res.status(400).json({ error: 'Plano inválido' });
        }
        const selectedPlan = PLANS[plan] || DEFAULT_PLANS[plan];
        if (!selectedPlan) return res.status(400).json({ error: 'Plano não encontrado' });

        const abacateBody = {
            frequency: 'ONE_TIME',
            methods: selectedPlan.checkoutMethods?.length ? selectedPlan.checkoutMethods : resolveAbacateMethods(),
            products: [{
                externalId: selectedPlan.abacate?.monthlyExternalId || plan,
                name: `Zendoc — Plano ${selectedPlan.name}`,
                description: `Assinatura mensal plano ${selectedPlan.name}`,
                quantity: 1,
                price: Math.round(selectedPlan.price * 100)
            }],
            returnUrl: (process.env.APP_BASE_URL || 'http://localhost:3000') + PUBLIC_ROUTE_ALIASES.plans,
            completionUrl: (process.env.APP_BASE_URL || 'http://localhost:3000') + '/aguardando-pagamento.html',
            customer: {
                name: td.ownerName || td.clinicName,
                cellphone: td.clinicInfo?.phone || '',
                email: td.loginEmail || td.clinicInfo?.email || '',
                taxId: td.clinicInfo?.cnpj || ''
            },
            metadata: {
                tenantId: req.tenantId,
                plan,
                clinicName: td.clinicName,
                conversionFromTrial: true
            }
        };

        const abacateRes = await createAbacateBilling(abacateBody);
        const checkoutUrl = abacateRes.data?.data?.url;
        if (!checkoutUrl) return res.status(500).json({ error: 'URL de checkout não retornada' });
        res.json({ checkoutUrl });
    } catch (e) {
        console.error('[CONVERT_TRIAL]', e?.response?.data || e.message);
        const checkoutError = buildAbacateCheckoutError(e);
        res.status(checkoutError.status).json(checkoutError.body);
    }
});

app.post('/api/subscription/upgrade', validateTenant, async (req, res) => {
  try {
    const td = req.tenantData;
    const { plan } = req.body || {};
    const allowedPlans = DEFAULT_PLAN_ORDER;
    if (!plan || !allowedPlans.includes(plan)) {
      return res.status(400).json({ error: 'Plano inválido' });
    }
    const selectedPlan = PLANS[plan] || DEFAULT_PLANS[plan];
    if (!selectedPlan) return res.status(400).json({ error: 'Plano não encontrado' });

    // Se tenant suspenso (expirado mas ainda nos 90 dias), também permitir upgrade
    const sub = td.subscription || {};

    const abacateBody = {
      frequency: 'ONE_TIME',
      methods: selectedPlan.checkoutMethods?.length ? selectedPlan.checkoutMethods : resolveAbacateMethods(),
      products: [{
        externalId: selectedPlan.abacate?.monthlyExternalId || plan,
        name: `Zendoc — Plano ${selectedPlan.name}`,
        description: `Assinatura mensal plano ${selectedPlan.name}`,
        quantity: 1,
        price: Math.round(selectedPlan.price * 100)
      }],
      returnUrl: (process.env.APP_BASE_URL || 'http://localhost:3000') + PUBLIC_ROUTE_ALIASES.plans,
      completionUrl: (process.env.APP_BASE_URL || 'http://localhost:3000') + '/aguardando-pagamento.html',
      customer: {
        name: td.ownerName || td.clinicName,
        cellphone: td.clinicInfo?.phone || '',
        email: td.loginEmail || td.clinicInfo?.email || '',
        taxId: td.clinicInfo?.cnpj || ''
      },
      metadata: {
        tenantId: req.tenantId,
        plan,
        clinicName: td.clinicName,
        upgradeFromPlan: td.plan || 'basic'
      }
    };

    const abacateRes = await createAbacateBilling(abacateBody);
    const checkoutUrl = abacateRes.data?.data?.url;
    if (!checkoutUrl) return res.status(500).json({ error: 'URL de checkout não retornada' });
    res.json({ checkoutUrl });
  } catch (e) {
    console.error('[UPGRADE]', e?.response?.data || e.message);
    const checkoutError = buildAbacateCheckoutError(e);
    res.status(checkoutError.status).json(checkoutError.body);
  }
});

// FIX: admin ativa/desativa feature específica num tenant sem mudar o plano
app.put('/admin/api/tenants/:tenantId/features', validateAdmin, (req, res) => {
    const td = multiTenantDB.tenants[req.params.tenantId];
    if (!td) return res.status(404).json({ error: 'Tenant não encontrado' });
    const { feature, enabled } = req.body;
    if (typeof feature !== 'string' || typeof enabled !== 'boolean')
        return res.status(400).json({ error: 'Campos obrigatórios: feature (string), enabled (boolean)' });
    if (!td.featureOverrides) td.featureOverrides = {};
    // FIX: auditoria de feature override por tenant
    const prev = Object.prototype.hasOwnProperty.call(td.featureOverrides, feature) ? td.featureOverrides[feature] : null;
    td.featureOverrides[feature] = enabled;
    saveDB();
    appendFeatureAuditLog({
        ts: new Date().toISOString(),
        scope: 'tenant',
        action: 'feature_override_set',
        tenantId: req.params.tenantId,
        feature,
        from: prev,
        to: enabled,
        actor: getAdminActorFromRequest(req)
    });
    res.json({ success: true, featureOverrides: td.featureOverrides, features: getTenantFeatures(td) });
});

// FIX: remove override de feature de um tenant (volta ao padrão do plano)
app.delete('/admin/api/tenants/:tenantId/features/:feature', validateAdmin, (req, res) => {
    const td = multiTenantDB.tenants[req.params.tenantId];
    if (!td) return res.status(404).json({ error: 'Tenant não encontrado' });
    // FIX: auditoria de remoção de override
    const prev = td.featureOverrides ? td.featureOverrides[req.params.feature] : null;
    if (td.featureOverrides) delete td.featureOverrides[req.params.feature];
    saveDB();
    appendFeatureAuditLog({
        ts: new Date().toISOString(),
        scope: 'tenant',
        action: 'feature_override_removed',
        tenantId: req.params.tenantId,
        feature: req.params.feature,
        from: prev,
        to: null,
        actor: getAdminActorFromRequest(req)
    });
    res.json({ success: true, features: getTenantFeatures(td) });
});
app.delete('/admin/api/plans/:planId', validateAdmin, (req, res) => {
    if (!PLANS[req.params.planId]) return res.status(404).json({ error: 'Não encontrado' });
    const inUse = Object.values(multiTenantDB.tenants).filter(t=>(t.plan||'basic')===req.params.planId).length;
    if (inUse > 0) return res.status(400).json({ error: `Plano em uso por ${inUse} conta(s)` });
    delete PLANS[req.params.planId];
    if (multiTenantDB.plans) delete multiTenantDB.plans[req.params.planId];
    saveDB();
    res.json({ success: true });
});

app.post('/admin/api/plans/:planId/sync-abacate', validateAdmin, async (req, res) => {
    try {
        const planId = String(req.params.planId || '').trim().toLowerCase();
        const plan = PLANS[planId];
        if (!plan) return res.status(404).json({ error: 'Plano não encontrado' });
        const monthly = await createAbacateCatalogProduct(plan, 'monthly');
        let annual = null;
        try {
            annual = await createAbacateCatalogProduct(plan, 'annual');
        } catch (annualError) {
            console.warn('[ABACATE][SYNC_ANNUAL]', annualError?.response?.data || annualError?.message || annualError);
        }
        plan.abacate = {
            ...(plan.abacate || {}),
            monthlyProductId: monthly?.data?.data?.id || plan.abacate?.monthlyProductId || null,
            annualProductId: annual?.data?.data?.id || plan.abacate?.annualProductId || null,
            lastSyncAt: new Date().toISOString(),
            lastSyncStatus: 'success',
            lastSyncError: null
        };
        if (!multiTenantDB.plans) multiTenantDB.plans = {};
        multiTenantDB.plans[planId] = plan;
        saveDB();
        res.json({ success: true, plan: serializePlanForClient(plan) });
    } catch (e) {
        const message = normalizeAbacateSyncErrorMessage(e);
        const planId = String(req.params.planId || '').trim().toLowerCase();
        if (PLANS[planId]) {
            PLANS[planId].abacate = {
                ...(PLANS[planId].abacate || {}),
                lastSyncAt: new Date().toISOString(),
                lastSyncStatus: 'error',
                lastSyncError: message
            };
            if (!multiTenantDB.plans) multiTenantDB.plans = {};
            multiTenantDB.plans[planId] = PLANS[planId];
            saveDB();
        }
        res.status(500).json({ error: message });
    }
});

app.post('/admin/api/plans/sync-abacate', validateAdmin, async (req, res) => {
    const requestedPlanIds = Array.isArray(req.body?.planIds) && req.body.planIds.length
        ? req.body.planIds
        : DEFAULT_PLAN_ORDER;
    const results = [];
    for (const rawPlanId of requestedPlanIds) {
        const planId = String(rawPlanId || '').trim().toLowerCase();
        const plan = PLANS[planId];
        if (!plan) {
            results.push({ planId, success: false, error: 'Plano não encontrado' });
            continue;
        }
        try {
            const monthly = await createAbacateCatalogProduct(plan, 'monthly');
            let annual = null;
            try {
                annual = await createAbacateCatalogProduct(plan, 'annual');
            } catch (_) {}
            plan.abacate = {
                ...(plan.abacate || {}),
                monthlyProductId: monthly?.data?.data?.id || plan.abacate?.monthlyProductId || null,
                annualProductId: annual?.data?.data?.id || plan.abacate?.annualProductId || null,
                lastSyncAt: new Date().toISOString(),
                lastSyncStatus: 'success',
                lastSyncError: null
            };
            results.push({ planId, success: true, monthlyProductId: plan.abacate.monthlyProductId, annualProductId: plan.abacate.annualProductId });
        } catch (e) {
            const message = normalizeAbacateSyncErrorMessage(e);
            plan.abacate = {
                ...(plan.abacate || {}),
                lastSyncAt: new Date().toISOString(),
                lastSyncStatus: 'error',
                lastSyncError: message
            };
            results.push({ planId, success: false, error: message });
        }
        if (!multiTenantDB.plans) multiTenantDB.plans = {};
        multiTenantDB.plans[planId] = plan;
    }
    saveDB();
    res.json({ success: true, results });
});

// Prompt Universal
app.get('/admin/api/universal-prompt', validateAdmin, (req, res) => {
    res.json({ prompt: multiTenantDB.metadata?.universalPrompt || '' });
});
app.put('/admin/api/universal-prompt', validateAdmin, (req, res) => {
    if (!multiTenantDB.metadata) multiTenantDB.metadata = {};
    multiTenantDB.metadata.universalPrompt = req.body.prompt || '';
    saveDB();
    res.json({ success: true });
});
app.post('/admin/api/universal-prompt', validateAdmin, (req, res) => {
    if (!multiTenantDB.metadata) multiTenantDB.metadata = {};
    multiTenantDB.metadata.universalPrompt = req.body.prompt || '';
    saveDB();
    res.json({ success: true });
});

app.get('/admin/api/profile', validateAdmin, (req, res) => {
    const profile = getAdminAuthProfile();
    res.json({
        success: true,
        profile: {
            email: profile.email,
            updatedAt: profile.updatedAt || null,
            usingCustomEmail: profile.usingCustomEmail,
            usingCustomPassword: profile.usingCustomPassword,
            passwordConfigured: !!(profile.passwordHash || profile.fallbackPlainPassword)
        }
    });
});

app.put('/admin/api/profile', validateAdmin, async (req, res) => {
    try {
        const currentPassword = String(req.body?.currentPassword || '').trim();
        const currentPasswordHash = normalizeSha256Hash(req.body?.currentPasswordHash || '');
        const nextEmail = normalizeCredentialValue(req.body?.email || '');
        const nextPassword = String(req.body?.newPassword || '').trim();
        const nextPasswordHash = normalizeStoredPasswordHash(req.body?.newPasswordHash || '');

        const validCurrentPassword = await verifyAdminPasswordCandidate({
            password: currentPassword,
            passwordHash: currentPasswordHash
        });
        if (!validCurrentPassword) {
            return res.status(401).json({ success: false, error: 'Senha atual do admin incorreta.' });
        }

        if (nextEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nextEmail)) {
            return res.status(400).json({ success: false, error: 'Informe um e-mail valido.' });
        }

        const profile = getAdminAuthProfile();
        const store = ensureAdminProfileStore();
        const storedPasswordHash = nextPassword || nextPasswordHash
            ? await buildStoredAdminPasswordHash({ password: nextPassword, passwordHash: nextPasswordHash })
            : (store.passwordHash || '');

        if ((nextPassword || nextPasswordHash) && !storedPasswordHash) {
            return res.status(400).json({ success: false, error: 'Nao foi possivel salvar a nova senha.' });
        }

        if (nextEmail) store.email = nextEmail;
        else if (!store.email && profile.email) store.email = profile.email;

        if (storedPasswordHash) store.passwordHash = storedPasswordHash;
        store.updatedAt = new Date().toISOString();
        saveDB();

        const updatedProfile = getAdminAuthProfile();
        return res.json({
            success: true,
            profile: {
                email: updatedProfile.email,
                updatedAt: updatedProfile.updatedAt || store.updatedAt,
                usingCustomEmail: updatedProfile.usingCustomEmail,
                usingCustomPassword: updatedProfile.usingCustomPassword,
                passwordConfigured: !!(updatedProfile.passwordHash || updatedProfile.fallbackPlainPassword)
            }
        });
    } catch (error) {
        console.error('[admin profile]', error);
        return res.status(500).json({ success: false, error: 'Erro interno ao atualizar credenciais do admin.' });
    }
});

// ==============================================================
// ROTAS - HEALTH
// ==============================================================
app.get('/api/health', async (req, res) => {
    const mongo = await mongoHealthCheck();
    res.json({
        ok: true,
        version: '4.0.0',
        mongo,
        uptime: process.uptime(),
        tenants: Object.keys(multiTenantDB.tenants || {}).length
    });
});
app.get('/healthz', (req, res) => res.json({ status: 'ok', timestamp: new Date().toISOString() }));
app.get('/readyz', (req, res) => {
    const ready = !!securityModule && !!multiTenantDB && fs.existsSync(DB_FILE);
    res.status(ready ? 200 : 503).json({
        status: ready ? 'ready' : 'not_ready',
        timestamp: new Date().toISOString(),
        waClients: Object.keys(whatsappClients).length
    });
});
app.get('/metrics', validateAdmin, async (req, res) => {
    if (!metrics) return res.status(503).json({ error: 'Metrics indisponiveis' });
    res.setHeader('Content-Type', metrics.registry.contentType);
    res.end(await metrics.registry.metrics());
});

if (Sentry && String(process.env.SENTRY_DSN || '').trim()) {
    app.use(Sentry.Handlers.errorHandler());
}

// ==============================================================
// STARTUP
// ==============================================================
function bootstrapAfterLoad() {
    bootstrapSaaSIdentityData();
    Object.values(multiTenantDB.tenants || {}).forEach(td => {
        if (!td || typeof td !== 'object') return;
        ensureTenantOdontologyData(td);
        ensureTenantExportData(td);
        if (!td.securityLogs) td.securityLogs = [];
        if (!td.waActivationDate) td.waActivationDate = null;
        if (!td.defaultActorRole) td.defaultActorRole = ROLE_CHEFE;
        ensureWhatsAppConfigFlag(td.tenantId || td.id || td.clinicId || '', td);
        fileManagerModule.bootstrapTenant(td);
        financeModule.bootstrapTenant(td);
        if (odontogramaModule?.bootstrapTenant) odontogramaModule.bootstrapTenant(td);
        if (reportsModule?.bootstrapTenant) reportsModule.bootstrapTenant(td);
        if (professionalsModule?.bootstrapTenant) professionalsModule.bootstrapTenant(td);
        if (materialsModule?.bootstrapTenant) materialsModule.bootstrapTenant(td);
        if (stockModule?.bootstrapTenant) stockModule.bootstrapTenant(td);
        if (patientPhotosModule?.bootstrapTenant) patientPhotosModule.bootstrapTenant(td);
        if (patientDocumentsModule?.bootstrapTenant) patientDocumentsModule.bootstrapTenant(td);
        if (reviewsModule?.bootstrapTenant) reviewsModule.bootstrapTenant(td);
        if (orcamentosModule?.bootstrapTenant) orcamentosModule.bootstrapTenant(td);
        if (vendasModule?.bootstrapTenant) vendasModule.bootstrapTenant(td);
        if (auditModule?.bootstrapTenant) auditModule.bootstrapTenant(td);
        if (funnelModule?.bootstrapTenant) funnelModule.bootstrapTenant(td);
    });
    saveDB();
}

// -- Auto-reconectar WhatsApp para tenants com waAutoConnect=true -----
function logWhatsAppReconnectSkip(tenantId, state, reason, nextAllowedAt) {
    const now = Date.now();
    if (state.lastSkipReason === reason && state.lastSkipLoggedAt && (now - state.lastSkipLoggedAt) < 300000) {
        return;
    }
    state.lastSkipReason = reason;
    state.lastSkipLoggedAt = now;
    const suffix = nextAllowedAt ? ` (next ${new Date(nextAllowedAt).toLocaleTimeString('pt-BR')})` : '';
    logInfo(`[WA][${tenantId}] Auto-reconnect ignorado: ${reason}${suffix}`);
}

function autoReconnectWhatsApp() {
    if (!Client) { console.log('[WA] Auto-reconnect ignorado (whatsapp-web.js indisponivel)'); return; }
    const tenants = Object.keys(multiTenantDB.tenants);
    let count = 0;
    tenants.forEach((tenantId, idx) => {
        const td = multiTenantDB.tenants[tenantId];
        if (!td || td.active === false) return;
        const state = getWAState(tenantId);
        const clinicId = td.clinicId || `clinica-${tenantId}`;
        const sessionEntry = multiTenantDB.whatsappSessions?.[clinicId] || null;
        const skip = shouldSkipReconnect({
            tenantData: td,
            sessionEntry,
            state,
            now: Date.now(),
            config: WA_RECONNECT_CONFIG
        });
        if (skip.skip) {
            logWhatsAppReconnectSkip(tenantId, state, skip.reason, skip.nextAllowedAt);
            return;
        }
        setTimeout(() => {
            console.log(`[WA][${tenantId}] Auto-reconectando...`);
            initializeWhatsAppClient(tenantId).catch(e => {
                const failure = registerReconnectFailure(state, Date.now(), WA_RECONNECT_CONFIG);
                if (failure.circuitOpen) {
                    td.waAutoConnect = false;
                    saveDB();
                }
                console.error(`[${tenantId}] Falha no auto-reconnect:`, e.message);
                logWarn(`[${tenantId}] WA backoff ${Math.round(failure.delayMs / 1000)}s (tentativa ${failure.attempt}/${WA_RECONNECT_CONFIG.maxAttempts})`);
            });
        }, idx * 4000);
        count++;
    });
    if (count > 0) console.log(`[WA] Auto-reconectando ${count} cliente(s)...`);
}

function normalizeName(name) {
    return String(name || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim();
}

function onlyDigits(v) {
    return String(v || '').replace(/\D/g, '');
}

function normalizePhone(value) {
    const d = onlyDigits(value);
    if (!d) return null;
    if (d.length < 10 || d.length > 13) return null;
    return d;
}

function isValidPhone(value) {
    const d = normalizePhone(value);
    if (!d) return false;
    if (/^(\d)\1+$/.test(d)) return false;
    return true;
}

function normalizeCNPJ(value) {
    const d = onlyDigits(value);
    return d.length === 14 ? d : null;
}

function isValidCNPJ(value) {
    const d = normalizeCNPJ(value);
    if (!d) return false;
    if (/^(\d)\1+$/.test(d)) return false;
    const calc = (base, factors) => {
        let total = 0;
        for (let i = 0; i < base.length; i++) {
            total += Number(base[i]) * factors[i];
        }
        const mod = total % 11;
        return mod < 2 ? 0 : 11 - mod;
    };
    const d1 = calc(d.slice(0, 12), [5,4,3,2,9,8,7,6,5,4,3,2]);
    const d2 = calc(d.slice(0, 12) + String(d1), [6,5,4,3,2,9,8,7,6,5,4,3,2]);
    return d1 === Number(d[12]) && d2 === Number(d[13]);
}

function isValidEmail(value) {
    const s = String(value || '').trim().toLowerCase();
    if (!s) return false;
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
}

function normalizeCPF(value) {
    const d = onlyDigits(value);
    return d.length === 11 ? d : null;
}

function maskCPF(cpfDigits) {
    const d = normalizeCPF(cpfDigits);
    if (!d) return null;
    return `${d.slice(0, 3)}.***.***-${d.slice(9)}`;
}

function isValidCPF(cpfDigits) {
    const d = normalizeCPF(cpfDigits);
    if (!d) return false;
    if (/^(\d)\1+$/.test(d)) return false;
    const calc = (base, factor) => {
        let total = 0;
        for (let i = 0; i < base.length; i++) total += Number(base[i]) * (factor - i);
        const mod = (total * 10) % 11;
        return mod === 10 ? 0 : mod;
    };
    const d1 = calc(d.slice(0, 9), 10);
    const d2 = calc(d.slice(0, 10), 11);
    return d1 === Number(d[9]) && d2 === Number(d[10]);
}

function extractCPF(text) {
    const matches = String(text || '').match(/\d/g);
    if (!matches) return null;
    const digits = matches.join('');
    if (digits.length < 11) return null;
    // Busca qualquer sequência de 11 dígitos válidos dentro da mensagem
    for (let i = 0; i <= digits.length - 11; i++) {
        const candidate = digits.slice(i, i + 11);
        if (isValidCPF(candidate)) return candidate;
    }
    return null;
}

function hashCPF(cpfDigits) {
    const d = normalizeCPF(cpfDigits);
    if (!d) return null;
    return sha256(`cpf:${d}`);
}

function redactSensitiveText(text) {
    let s = String(text || '');
    // Mascara padrão CPF formatado ou puro
    s = s.replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, (m) => {
        const d = onlyDigits(m);
        return d.length === 11 ? maskCPF(d) : m;
    });
    return s;
}

function normalizeHeaderName(v) {
    return String(v || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '')
        .trim();
}

function parseDelimitedLine(line, delimiter) {
    const out = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') {
            if (inQuotes && line[i + 1] === '"') {
                cur += '"';
                i++;
            } else {
                inQuotes = !inQuotes;
            }
            continue;
        }
        if (ch === delimiter && !inQuotes) {
            out.push(cur);
            cur = '';
            continue;
        }
        cur += ch;
    }
    out.push(cur);
    return out.map(s => String(s || '').trim());
}

function parseCSVText(content) {
    const text = String(content || '').replace(/^\uFEFF/, '');
    const lines = text.split(/\r?\n/).filter(l => l.trim().length > 0);
    if (!lines.length) return [];
    const candidates = [',', ';', '\t'];
    let delimiter = ',';
    let best = -1;
    candidates.forEach(d => {
        const count = lines[0].split(d).length - 1;
        if (count > best) { best = count; delimiter = d; }
    });
    const headers = parseDelimitedLine(lines[0], delimiter);
    const rows = [];
    for (let i = 1; i < lines.length; i++) {
        const parts = parseDelimitedLine(lines[i], delimiter);
        const row = {};
        headers.forEach((h, idx) => { row[h] = parts[idx] || ''; });
        rows.push(row);
    }
    return rows;
}

function parseSpreadsheetRows(filePath, originalName) {
    const ext = path.extname(String(originalName || filePath)).toLowerCase();
    if (ext === '.csv' || ext === '.txt') {
        return parseCSVText(fs.readFileSync(filePath, 'utf8'));
    }
    if (ext === '.xlsx' || ext === '.xls') {
        let XLSX = null;
        try { XLSX = require('xlsx'); } catch (e) {}
        if (!XLSX) throw new Error('Importação XLSX indisponível neste servidor. Exporte a planilha para CSV.');
        const wb = XLSX.readFile(filePath);
        const sheet = wb.Sheets[wb.SheetNames[0]];
        return XLSX.utils.sheet_to_json(sheet, { defval: '' });
    }
    throw new Error('Formato não suportado. Use CSV ou XLSX.');
}

function isAffirmative(text) {
    const t = String(text || '').trim().toLowerCase();
    return ['1', 'sim', 's', 'yes', 'y', 'sou'].includes(t);
}

function isNegative(text) {
    const t = String(text || '').trim().toLowerCase();
    return ['2', 'nao', 'não', 'n', 'no', 'nao sou'].includes(t);
}

function recordPatientFileConsent(tenantData, patientId, fileId, ip) {
    if (!tenantData.funnelFileConsents) tenantData.funnelFileConsents = [];
    const exists = tenantData.funnelFileConsents.some(c => String(c.patient_id) === String(patientId) && String(c.file_id) === String(fileId));
    if (exists) return;
    tenantData.funnelFileConsents.unshift({
        id: uuidv4(),
        patient_id: patientId,
        clinic_id: tenantData.clinicId || null,
        file_id: fileId,
        consent_type: 'file_send',
        granted_at: new Date().toISOString(),
        granted_by: 'patient',
        ip: ip || null,
        created_at: new Date().toISOString()
    });
}

function extractFirstName(fullName) {
    const parts = String(fullName || '').trim().split(/\s+/).filter(Boolean);
    return parts[0] || '';
}

function getOnboardingState(tenantId, phone) {
    const key = `${tenantId}:${phone}`;
    if (!customerOnboardingState[key]) {
        customerOnboardingState[key] = {
            stage: 'idle',
            contactName: null,
            fullName: null,
            cpfHash: null,
            cpfMasked: null,
            existingClient: null,
            matchedPatientId: null,
            lastUpdatedAt: Date.now()
        };
    }
    return customerOnboardingState[key];
}

async function processOnboardingFlow(tenantId, tenantData, from, text, client) {
    const state = getOnboardingState(tenantId, from);
    const now = Date.now();
    const assistantName = resolveVirtualAttendantName(tenantData);
    const clinicLabel = tenantData?.clinicInfo?.name || tenantData?.clinicName || 'clinica';
    const flowTtlMs = 2 * 60 * 60 * 1000;
    const historyKey = `${tenantId}:${from}`;
    const history = conversationHistory[historyKey] || [];
    const lastMsgTs = history.length ?
        new Date(history[history.length - 1].timestamp || 0).getTime()
        : 0;
    const hasLongInactivity = !lastMsgTs || (now - lastMsgTs) > flowTtlMs;

    const sendTrackedBot = async (msgText) => {
        await sendTrackedBotMessage(tenantId, from, client, msgText);
        saveDB();
    };

    // Reinicia onboarding no começo de cada nova conversa (apos inatividade)
    if ((state.stage === 'completed' || state.stage === 'idle') && hasLongInactivity) {
        state.stage = 'idle';
        state.contactName = null;
        state.fullName = null;
        state.cpfHash = null;
        state.cpfMasked = null;
        state.existingClient = null;
        state.matchedPatientId = null;
    }

    if (state.stage === 'idle') {
        state.stage = 'awaiting_name';
        state.lastUpdatedAt = now;
        await sendTrackedBot(`Ola! Eu sou ${assistantName}, atendente virtual da ${clinicLabel}. Para comecarmos, qual e o seu nome?`);
        return { handled: true };
    }

    if (state.stage === 'awaiting_name') {
        const fullName = String(text || '').trim().replace(/\s+/g, ' ');
        if (fullName.length < 2) {
            await sendTrackedBot('Para seguir com seu atendimento, me diga seu nome, por favor.');
            return { handled: true };
        }
        const firstName = extractFirstName(fullName);
        state.contactName = fullName;
        state.stage = 'awaiting_existing_client';
        state.lastUpdatedAt = now;
        await sendTrackedBot(`${firstName}, voce ja e paciente da unidade?\n\n1) Sim, ja sou paciente\n2) Nao, sou novo paciente`);
        return { handled: true };
    }

    if (state.stage === 'awaiting_existing_client') {
        const firstName = extractFirstName(state.contactName || '') || 'Voce';
        if (isAffirmative(text)) {
            state.existingClient = true;
            state.stage = 'awaiting_cpf';
            state.lastUpdatedAt = now;
            await sendTrackedBot(`Perfeito, ${firstName}! Para sua segurança, me informe seu CPF (apenas números) para localizar seu cadastro.`);
            return { handled: true };
        }
        if (isNegative(text)) {
            state.existingClient = false;
            state.stage = 'completed';
            state.lastUpdatedAt = now;
            await sendTrackedBot(`${firstName}, tudo certo! Me conta o que voce precisa hoje:\n\n1) Agendar consulta\n2) Tirar duvidas\n3) Falar com atendente`);
            return { handled: true };
        }
        await sendTrackedBot('Para continuar, responda com:\n1) Sim, ja sou paciente\n2) Nao, sou novo paciente');
        return { handled: true };
    }

    if (state.stage === 'awaiting_cpf') {
        if (isNegative(text)) {
            const firstName = extractFirstName(state.contactName || '') || 'Voce';
            state.existingClient = false;
            state.stage = 'completed';
            state.lastUpdatedAt = now;
            await sendTrackedBot(`${firstName}, tudo certo! Me conta o que voce precisa hoje:\n\n1) Agendar consulta\n2) Tirar duvidas\n3) Falar com atendente`);
            return { handled: true };
        }
        const cpfDigits = extractCPF(text);
        if (!cpfDigits) {
            await sendTrackedBot('Nao consegui validar o CPF. Envie novamente com 11 digitos (somente numeros).');
            return { handled: true };
        }
        state.cpfHash = hashCPF(cpfDigits);
        state.cpfMasked = maskCPF(cpfDigits);

        const matchedByCPF = (tenantData.patients || []).find(p => p.active !== false && p.cpfHash && p.cpfHash === state.cpfHash);
        if (matchedByCPF) {
            state.matchedPatientId = matchedByCPF.id || null;
            state.stage = 'completed';
            state.lastUpdatedAt = now;
            await sendTrackedBot(`Cadastro localizado, ${matchedByCPF.name || 'paciente'}! Como posso ajudar hoje?\n\n1) Agendar consulta\n2) Tirar duvidas\n3) Falar com atendente`);
            return { handled: true };
        }

        state.stage = 'awaiting_full_name';
        state.lastUpdatedAt = now;
        await sendTrackedBot('Nao encontrei cadastro por CPF. Me informe seu nome completo para tentar localizar.');
        return { handled: true };
    }

    if (state.stage === 'awaiting_full_name') {
        const fullName = String(text || '').trim();
        if (fullName.length < 5) {
            await sendTrackedBot('Por favor, envie seu nome completo para localizar seu cadastro.');
            return { handled: true };
        }

        state.fullName = fullName;
        const nInput = normalizeName(fullName);
        const matched = (tenantData.patients || []).find(p => {
            if (p.active === false) return false;
            const nPatient = normalizeName(p.name || '');
            return nPatient === nInput || nPatient.includes(nInput) || nInput.includes(nPatient);
        });

        if (!matched) {
            state.stage = 'completed';
            state.lastUpdatedAt = now;
            await sendTrackedBot('Não encontrei seu nome no cadastro com segurança. Vamos seguir o atendimento normalmente.\n\n1) Agendar consulta\n2) Falar com atendente');
            return { handled: true };
        }

        if (state.cpfHash && !matched.cpfHash) {
            matched.cpfHash = state.cpfHash;
            matched.cpfMasked = state.cpfMasked || null;
        }

        state.matchedPatientId = matched.id || null;
        const patientPhone = String(matched.phone || '').replace(/@c\.us$/, '');
        const history = (tenantData.appointments || [])
            .filter(a => {
                const aPhone = String(a.phone || '').replace(/@c\.us$/, '');
                return aPhone && aPhone === patientPhone;
            })
            .slice(-3);

        if (!history.length) {
            state.stage = 'completed';
            state.lastUpdatedAt = now;
            await sendTrackedBot(`Encontrei seu cadastro, ${matched.name || fullName}, mas sem consultas anteriores registradas. Como posso ajudar hoje?\n\n1) Agendar consulta\n2) Tirar duvidas\n3) Falar com atendente`);
            return { handled: true };
        }

        const resumo = history
            .map(a => `- ${a.date} ${a.time} (${a.status || 'Agendado'})`)
            .join('\n');

        state.stage = 'awaiting_history_reference';
        state.lastUpdatedAt = now;
        await sendTrackedBot(`Encontrei seu historico recente:\n${resumo}\n\nSeu atendimento de hoje e referente a essas consultas?\n1) Sim\n2) Nao`);
        return { handled: true };
    }

    if (state.stage === 'awaiting_history_reference') {
        state.stage = 'completed';
        state.lastUpdatedAt = now;
        if (isAffirmative(text)) {
            await sendTrackedBot('Perfeito. Vou considerar seu historico nas proximas respostas.');
        } else if (isNegative(text)) {
            await sendTrackedBot('Certo. Vamos tratar como uma nova demanda.');
        } else {
            await sendTrackedBot('Entendido. Vou seguir com seu atendimento agora.');
        }
        return { handled: true };
    }

    return { handled: false };
}

function ensureWhatsAppConnections() {
    if (!Client) return;
    Object.keys(multiTenantDB.tenants).forEach(tenantId => {
        const td = multiTenantDB.tenants[tenantId];
        if (!td || td.active === false) return;

        const state = getWAState(tenantId);
        const clinicId = td.clinicId || `clinica-${tenantId}`;
        const sessionEntry = multiTenantDB.whatsappSessions?.[clinicId] || null;
        const skip = shouldSkipReconnect({
            tenantData: td,
            sessionEntry,
            state,
            now: Date.now(),
            config: WA_RECONNECT_CONFIG
        });
        if (skip.skip) {
            logWhatsAppReconnectSkip(tenantId, state, skip.reason, skip.nextAllowedAt);
            return;
        }
        const nowTs = Date.now();
        const minRetryMs = Number(process.env.WA_RETRY_MIN_INTERVAL_MS || 15000);
        if (state.lastInitAttemptAt && nowTs - state.lastInitAttemptAt < minRetryMs) {
            return;
        }
        if (state.errorStreak >= 5 && state.lastErrorAt) {
            const lastErrTs = new Date(state.lastErrorAt).getTime();
            if (nowTs - lastErrTs < 5 * 60 * 1000) {
                return;
            }
            state.errorStreak = 0;
        }
        const hasClient = !!whatsappClients[tenantId];
        const healthy = hasClient && ['ready', 'authenticated', 'initializing', 'qr'].includes(state.status);
        if (healthy) return;

        initializeWhatsAppClient(tenantId, { forceNew: hasClient }).catch(e => {
            const failure = registerReconnectFailure(state, Date.now(), WA_RECONNECT_CONFIG);
            if (failure.circuitOpen) {
                td.waAutoConnect = false;
                saveDB();
            }
            console.error(`[${tenantId}] ensure reconnect:`, e.message);
            logWarn(`[${tenantId}] WA backoff ${Math.round(failure.delayMs / 1000)}s (tentativa ${failure.attempt}/${WA_RECONNECT_CONFIG.maxAttempts})`);
        });
    });
}

function checkBackupFreshness() {
    const thresholdHours = Number(process.env.BACKUP_ALERT_HOURS || 48);
    const backupDir = path.join(process.cwd(), 'backups', 'full');
    if (!fs.existsSync(backupDir)) return;
    const files = fs.readdirSync(backupDir).filter((f) => f.endsWith('.tar.gz'));
    if (!files.length) return;
    const latest = files
        .map((f) => ({ file: f, time: fs.statSync(path.join(backupDir, f)).mtime.getTime() }))
        .sort((a, b) => b.time - a.time)[0];
    const ageHours = (Date.now() - latest.time) / 3600000;
    if (ageHours > thresholdHours && securityModule?.service?.createAlert) {
        securityModule.service.createAlert({
            tenantId: null,
            clinicId: null,
            type: 'backup_stale',
            severity: 'high',
            message: `Backup completo com atraso: ${Math.round(ageHours)}h`,
            details: { latest: latest.file, ageHours }
        });
    }
}

async function runOperationalJobs() {
    const now = new Date();
    const nowMs = now.getTime();
    checkBackupFreshness();
    if (operationalCenter?.runMaintenance) operationalCenter.runMaintenance();
    let hasChanges = false;

    // BLOCO A — Expiração automática de trial
    for (const tenantId of Object.keys(multiTenantDB.tenants || {})) {
        const td = multiTenantDB.tenants[tenantId];
        if (!td || td.subscription?.status !== 'trial') continue;
        const trialEnd = td.subscription?.trialEndsAt ? new Date(td.subscription.trialEndsAt).getTime() : 0;
        if (trialEnd && Date.now() > trialEnd) {
            td.subscription.status = 'restricted';
            td.subscription.frozenAt = td.subscription.frozenAt || new Date().toISOString();
            td.active = false;
            hasChanges = true;
            console.log('[TRIAL_EXPIRED] Tenant suspenso:', tenantId);
            logInfo('[EMAIL DESATIVADO]', {
                template: 'trial_expired'
            });
        }
    }

    for (const tenantId of Object.keys(multiTenantDB.tenants || {})) {
        const td = multiTenantDB.tenants[tenantId];
        const subStatus = normalizeSubscriptionStatus(td?.subscription?.status);
        if (!td || !['grace_period', 'past_due'].includes(subStatus)) continue;
        const graceEnd = td.subscription?.gracePeriodUntil ? new Date(td.subscription.gracePeriodUntil).getTime() : 0;
        if (graceEnd && Date.now() > graceEnd) {
            td.subscription.status = 'restricted';
            td.subscription.frozenAt = td.subscription.frozenAt || new Date().toISOString();
            td.active = false;
            hasChanges = true;
        }
    }

    // BLOCO B — Reset mensal de conversas (só para tenants ativos)
    for (const tenantId of Object.keys(multiTenantDB.tenants || {})) {
        const td = multiTenantDB.tenants[tenantId];
        if (!td || td.subscription?.status !== 'active') continue;
        const now = new Date();
        const currentMonth = now.getMonth();
        const currentYear  = now.getFullYear();
        if (
            td.subscription.lastResetMonth !== currentMonth ||
            td.subscription.lastResetYear  !== currentYear
        ) {
            td.monthlyUsed = 0;
            td.subscription.lastResetMonth = currentMonth;
            td.subscription.lastResetYear  = currentYear;
            hasChanges = true;
            console.log('[MONTHLY_RESET] Conversas zeradas para:', tenantId);
        }
    }

    // BLOCO C — Exclusão automática após 90 dias frozen
    for (const tenantId of Object.keys(multiTenantDB.tenants || {})) {
        const td = multiTenantDB.tenants[tenantId];
        const status = normalizeSubscriptionStatus(td?.subscription?.status);
        if (!td || !['restricted'].includes(status)) continue;
        if (!td.subscription?.frozenAt) continue;
        const daysFrozen = Math.floor((Date.now() - new Date(td.subscription.frozenAt).getTime()) / 86400000);
        const archiveDays = Number(PLANS[td.plan || 'basic']?.archiveDays || DEFAULT_PLAN_ARCHIVE_DAYS);
        if (daysFrozen >= archiveDays) {
            console.log('[TENANT_DELETED] Excluindo por inatividade 90 dias:', tenantId, td.clinicName);
            if (!multiTenantDB.deletionLog) multiTenantDB.deletionLog = [];
            multiTenantDB.deletionLog.push({
                tenantId, clinicName: td.clinicName,
                email: td.loginEmail, deletedAt: new Date().toISOString(),
                reason: 'expired_90_days', frozenAt: td.subscription.frozenAt
            });
            delete multiTenantDB.tenants[tenantId];
            hasChanges = true;
        }
    }

    if (hasChanges) saveDB();
    for (const tenantId of Object.keys(multiTenantDB.tenants)) {
        const td = multiTenantDB.tenants[tenantId];
        if (!td || td.active === false) continue;
        ensureTenantAutomationData(td);
        const client = whatsappClients[tenantId];
        if (!client) continue;

        if (funnelModule?.scheduler?.processDueSends) {
            try { await funnelModule.scheduler.processDueSends(tenantId, td, now); } catch (_) {}
        }
        if (funnelModule?.resumeJob) {
            try { await funnelModule.resumeJob(tenantId, td, now); } catch (_) {}
        }

        for (const apt of (td.appointments || [])) {
            if (!apt || !apt.date || !apt.time) continue;
            try {
                const sentAINotice = await executeAppointmentAINotice(tenantId, td, client, apt);
                if (sentAINotice) continue;
            } catch (e) {
                console.error(`[${tenantId}] ai notice automation:`, e.message);
            }
            if (['cancelado', 'realizado', 'concluido'].includes(String(apt.status || '').toLowerCase())) continue;
            if (apt.reminder24hSentAt) continue;
            const aptDt = parseBRDateTime(apt.date, apt.time);
            if (!aptDt) continue;
            const diffHours = (aptDt.getTime() - nowMs) / 3600000;
            if (diffHours < 23.5 || diffHours > 24.5) continue;

            const to = normalizeChatPhone(apt.phone) + '@c.us';
            const msg = `Lembrete de consulta: ${apt.date} às ${apt.time}.\nResponda:\n1 para confirmar\n2 para cancelar`;
            try {
                await enqueueWASend(tenantId, client, to, msg, { source: 'automation' });
                apt.reminder24hSentAt = new Date().toISOString();
                td.reminderContexts[normalizeChatPhone(apt.phone)] = {
                    appointmentId: apt.id,
                    createdAt: new Date().toISOString()
                };
                logActivity(tenantId, `reminder_24h_sent:${apt.id}`, 'system');
                emitRoleScopedNotification(tenantId, {
                    tenantId,
                    type: 'reminder_sent',
                    title: 'Lembrete 24h enviado',
                    body: `${apt.patientName || apt.phone} - ${apt.date} ${apt.time}`
                }, {
                    includeAssignedDentist: true,
                    appointment: apt
                });
            } catch (e) {}
        }

        // Limpeza de contextos antigos (evita loop/contexto stale)
        const ttlMs = 48 * 3600000;
        Object.keys(td.reminderContexts).forEach(p => {
            const ts = new Date(td.reminderContexts[p]?.createdAt || 0).getTime();
            if (!ts || (nowMs - ts) > ttlMs) delete td.reminderContexts[p];
        });
        Object.keys(td.rebookingContexts).forEach(p => {
            const ts = new Date(td.rebookingContexts[p]?.createdAt || 0).getTime();
            if (!ts || (nowMs - ts) > ttlMs) delete td.rebookingContexts[p];
        });
        Object.keys(td.scheduleContexts).forEach(p => {
            const ts = new Date(td.scheduleContexts[p]?.createdAt || 0).getTime();
            if (!ts || (nowMs - ts) > (2 * 3600000)) delete td.scheduleContexts[p];
        });
        Object.keys(td.handoffs).forEach(p => {
            const ts = new Date(td.handoffs[p]?.since || 0).getTime();
            if (!ts || (nowMs - ts) > (12 * 3600000)) delete td.handoffs[p];
        });
        Object.keys(td.funnelFileRequestContexts || {}).forEach(p => {
            const ts = new Date(td.funnelFileRequestContexts[p]?.createdAt || 0).getTime();
            if (!ts || (nowMs - ts) > (2 * 3600000)) delete td.funnelFileRequestContexts[p];
        });
    }
    saveDB();
}

function runModuleJobs() {
    const now   = new Date();
    const today = now.toLocaleDateString('pt-BR');

    Object.keys(multiTenantDB.tenants).forEach(tenantId => {
        const td = multiTenantDB.tenants[tenantId];
        if (!td.active || !whatsappClients[tenantId]) return;

        // MÓDULO CRESCIMENTO: Mensagem pós-consulta (3 dias após)
        if (td.modules?.crescimento) {
            const target = new Date(now); target.setDate(target.getDate()-3);
            const targetStr = target.toLocaleDateString('pt-BR');
            (td.appointments||[]).forEach(apt => {
                if (apt.date !== targetStr || apt.status !== 'Confirmado' || apt.avaliacaoEnviada) return;
                const client = whatsappClients[tenantId];
                if (!client) return;
                const phone  = apt.phone.replace(/\D/g,'') + '@c.us';
                const msg    = `Olá, ${apt.patientName}! Esperamos que sua consulta tenha sido ótima! Que tal compartilhar sua experiência? Sua avaliação nos ajuda muito a melhorar.`;
                enqueueWASend(tenantId, client, phone, msg, { source: 'automation' })
                    .then(() => { apt.avaliacaoEnviada = true; saveDB(); })
                    .catch(() => {});
            });
        }

        // MÓDULO CRESCIMENTO: Aniversário
        if (td.modules?.crescimento) {
            (td.patients||[]).filter(p => p.active !== false && p.birthday).forEach(p => {
                const bday = p.birthday.slice(0,5);
                const todayFormatted = today.slice(0,5);
                if (bday !== todayFormatted || p.birthdayMsgSentYear === now.getFullYear()) return;
                const client = whatsappClients[tenantId];
                if (!client) return;
                const phone  = p.phone.replace(/\D/g,'') + '@c.us';
                enqueueWASend(tenantId, client, phone, `Feliz aniversário, ${p.name}! Toda a equipe da ${td.clinicName} deseja a você um dia especial e muita saúde!`, { source: 'automation' })
                    .then(() => { p.birthdayMsgSentYear = now.getFullYear(); saveDB(); })
                    .catch(() => {});
            });
        }

        // MÓDULO CONVERSÃO: Reengajamento após 48h sem resposta
        if (td.modules?.conversao) {
            const cutoff = new Date(now.getTime() - 48*3600000).toISOString();
            const key = tenantId + ':';
            Object.keys(conversationHistory).filter(k => k.startsWith(key)).forEach(k => {
                const hist = conversationHistory[k];
                if (!hist?.length) return;
                const last = hist[hist.length-1];
                if (last.role !== 'user' || last.timestamp > cutoff) return;
                const phone  = k.replace(key,'');
                const fmtPh  = phone.replace(/\D/g,'') + '@c.us';
                const hasApt = (td.appointments||[]).some(a => a.phone === phone && a.createdBy === 'ai');
                if (hasApt || last._reengaged) return;
                const client = whatsappClients[tenantId];
                if (!client) return;
                enqueueWASend(tenantId, client, fmtPh, `Olá! Notei que nossa conversa ficou em aberto. Posso ajudar você a agendar uma consulta na ${td.clinicName}? Estou aqui!`, { source: 'automation' })
                    .then(() => { last._reengaged = true; })
                    .catch(() => {});
            });
        }
    });
}

function assertRequiredEnv() {
    if (process.env.NODE_ENV !== 'production') return;
    const required = [];
    if (!String(process.env.JWT_PRIVATE_KEY || '').trim()) required.push('JWT_PRIVATE_KEY');
    if (!String(process.env.JWT_PUBLIC_KEY || '').trim()) required.push('JWT_PUBLIC_KEY');
    if (!String(process.env.STORAGE_MASTER_KEY || process.env.FILE_ENCRYPTION_KEY || '').trim()) required.push('STORAGE_MASTER_KEY');
    if (String(process.env.FUNNEL_ENABLE_GEMINI || '').toLowerCase() === 'true' && !String(process.env.GEMINI_API_KEY || '').trim()) {
        required.push('GEMINI_API_KEY');
    }
    if (required.length) {
        throw new Error(`Variáveis obrigatórias ausentes: ${required.join(', ')}`);
    }
}

// FIX: graceful shutdown
let shuttingDown = false;
async function gracefulShutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
        console.log(`[shutdown] Recebido ${signal}. Encerrando...`);
        saveDB();
        if (backupSchedulerProcess?.kill) backupSchedulerProcess.kill();
        if (io?.close) io.close();
        await new Promise((resolve) => server.close(resolve));
    } catch (err) {
        console.error('[shutdown] Erro ao finalizar:', err);
    } finally {
        process.exit(0);
    }
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

app.get('/api/public/reviews/token-info', (req, res) => {
    if (!reviewsModule?.controller?.publicTokenInfo) {
        return res.status(503).json({ error: 'Modulo de avaliacoes indisponivel' });
    }
    return reviewsModule.controller.publicTokenInfo(req, res);
});
app.get('/api/public/reviews/:token', (req, res) => {
    if (!reviewsModule?.controller?.publicTokenInfo) {
        return res.status(503).json({ error: 'Modulo de avaliacoes indisponivel' });
    }
    return reviewsModule.controller.publicTokenInfo(req, res);
});

// Preferencias do dashboard por usuario
app.get('/api/user/dashboard-prefs', validateTenant, (req, res) => {
    const td = getTenantData(req.tenantId);
    if (!td) return res.status(404).json({ error: 'not_found' });
    const userId = req.user?.userId || 'default';
    const prefs = (td.userPreferences || {})[userId]?.dashboard || {};
    res.json({ order: prefs.order || [], hidden: prefs.hidden || [], filters: prefs.filters && typeof prefs.filters === 'object' ? prefs.filters : {} });
});

app.post('/api/user/dashboard-prefs', validateTenant, (req, res) => {
    const td = getTenantData(req.tenantId);
    if (!td) return res.status(404).json({ error: 'not_found' });
    const userId = req.user?.userId || 'default';
    if (!td.userPreferences) td.userPreferences = {};
    if (!td.userPreferences[userId]) td.userPreferences[userId] = {};
    td.userPreferences[userId].dashboard = {
        order: Array.isArray(req.body.order) ? req.body.order : [],
        hidden: Array.isArray(req.body.hidden) ? req.body.hidden : [],
        filters: req.body.filters && typeof req.body.filters === 'object' && !Array.isArray(req.body.filters)
            ? JSON.parse(JSON.stringify(req.body.filters))
            : (td.userPreferences[userId].dashboard?.filters || {})
    };
    saveDB();
    res.json({ ok: true });
});

function countActiveConfiguredServices(config) {
    const services = Array.isArray(config?.services) ? config.services : [];
    return services.filter((service) => {
        const name = String(service?.name || '').trim();
        return !!name && service?.active !== false;
    }).length;
}

function hasConfiguredHours(tenantData) {
    if (String(tenantData?.botMode || '').toLowerCase() === 'always') return true;
    const hours = tenantData?.hours || {};
    return Object.values(hours).some((day) =>
        day &&
        day.active === true &&
        String(day.start || '').trim() &&
        String(day.end || '').trim()
    );
}

function buildOnboardingStatusPayload(tenantData) {
    const td = tenantData || {};
    const onboarding = td.onboarding || {};
    const config = { ...DEFAULT_CONFIG, ...(td.config || {}) };
    const features = getTenantFeatures(td);
    const steps = {
        'clinic-info': !!(td.clinicInfo?.name && td.clinicInfo?.phone && td.clinicInfo?.email),
        hours: hasConfiguredHours(td),
        services: countActiveConfiguredServices(config) > 0
    };

    if (features.multiUsuarios !== false) {
        steps.team = (td.employees || []).filter((employee) => employee.active !== false).length > 0;
    }

    if (features.livechat !== false || features.iaWhatsapp !== false) {
        steps['wa-connect'] = !!td.whatsappConfigured || onboarding['wa-connect'] === true;
    }

    const paused = onboarding.paused === true || onboarding.dismissed === true;
    return {
        plan: td.plan || 'basic',
        features,
        paused,
        dismissed: false,
        steps,
        complete: Object.values(steps).every(Boolean)
    };
}

// Onboarding para novas clinicas
app.get('/api/onboarding/status', validateTenant, (req, res) => {
    const td = getTenantData(req.tenantId);
    if (!td) return res.status(404).json({ error: 'not_found' });
    res.json(buildOnboardingStatusPayload(td));
});

app.post('/api/onboarding/complete-step', validateTenant, (req, res) => {
    const td = getTenantData(req.tenantId);
    if (!td) return res.status(404).json({ error: 'not_found' });
    if (!td.onboarding) td.onboarding = {};
    const stepId = req.body?.stepId;
    if (stepId) td.onboarding[stepId] = true;
    td.onboarding.paused = false;
    td.onboarding.dismissed = false;
    saveDB();
    res.json({ ok: true });
});

app.post('/api/onboarding/pause', validateTenant, (req, res) => {
    const td = getTenantData(req.tenantId);
    if (!td) return res.status(404).json({ error: 'not_found' });
    if (!td.onboarding) td.onboarding = {};
    td.onboarding.paused = true;
    td.onboarding.dismissed = false;
    saveDB();
    res.json({ ok: true });
});

app.post('/api/onboarding/resume', validateTenant, (req, res) => {
    const td = getTenantData(req.tenantId);
    if (!td) return res.status(404).json({ error: 'not_found' });
    if (!td.onboarding) td.onboarding = {};
    td.onboarding.paused = false;
    td.onboarding.dismissed = false;
    saveDB();
    res.json({ ok: true });
});

app.post('/api/onboarding/dismiss', validateTenant, (req, res) => {
    const td = getTenantData(req.tenantId);
    if (!td) return res.status(404).json({ error: 'not_found' });
    if (!td.onboarding) td.onboarding = {};
    td.onboarding.paused = true;
    td.onboarding.dismissed = false;
    saveDB();
    res.json({ ok: true });
});

app.post('/api/public/signup', cors(corsOptions), rateLimitWithLog(RL_LOGIN, 'public_signup'), async (req, res) => {
    try {
        const { clinicName, ownerName, email, phone, cnpj, plan, password } = req.body || {};
        const planKey = String(plan || '').toLowerCase().trim();
        const allowedPlans = DEFAULT_PLAN_ORDER;
        if (!allowedPlans.includes(planKey)) return res.status(400).json({ error: 'Plano inválido' });
        const emailNorm = normalizeCredentialValue(email || '');
        if (!emailNorm || !clinicName || !ownerName) return res.status(400).json({ error: 'Dados obrigatórios ausentes' });
        if (!isValidEmail(emailNorm)) return res.status(400).json({ error: 'E-mail invalido' });
        const phoneNorm = phone ? normalizePhone(phone) : null;
        if (phone && !phoneNorm) return res.status(400).json({ error: 'Telefone invalido' });
        const cnpjNorm = cnpj ? normalizeCNPJ(cnpj) : null;
        if (cnpj && !cnpjNorm) return res.status(400).json({ error: 'CNPJ invalido' });
        if (cnpj && !isValidCNPJ(cnpjNorm)) return res.status(400).json({ error: 'CNPJ invalido' });
        const rawPassword = String(password || '').trim();
        if (!rawPassword) return res.status(400).json({ error: 'Senha obrigatória' });
        const policy = securityModule?.service?.validatePasswordPolicy
            ? securityModule.service.validatePasswordPolicy(String(rawPassword))
            : { valid: true, errors: [] };
        if (!policy.valid) {
            return res.status(400).json({ error: policy.errors.join('. '), details: policy.errors });
        }
        const passwordHash = securityModule?.service?.hashPassword
            ? await securityModule.service.hashPassword(String(rawPassword))
            : hashPasswordForStorageSync(rawPassword);
        if (!multiTenantDB.pendingSignups || typeof multiTenantDB.pendingSignups !== 'object' || Array.isArray(multiTenantDB.pendingSignups)) {
            multiTenantDB.pendingSignups = {};
        }
        const emailInUsers = Object.values(multiTenantDB.users || {}).some((u) =>
            normalizeCredentialValue(u?.email) === emailNorm &&
            (multiTenantDB.tenants?.[u?.tenantId]?.active !== false)
        );
        const emailInTenants = Object.values(multiTenantDB.tenants || {}).some((t) =>
            t && t.active !== false && normalizeCredentialValue(t.loginEmail || t.clinicInfo?.email || '') === emailNorm
        );
        const emailInPending = Object.values(multiTenantDB.pendingSignups || {}).some((s) =>
            s && s.status === 'pending_payment' && normalizeCredentialValue(s.email) === emailNorm
        );
        if (emailInUsers || emailInTenants || emailInPending) {
            return res.status(409).json({ error: 'E-mail já utilizado' });
        }
        const signupToken = uuidv4();
        multiTenantDB.pendingSignups[signupToken] = {
            signupToken,
            clinicName,
            ownerName,
            email: emailNorm,
            phone: phoneNorm,
            cnpj: cnpjNorm,
            plan: planKey,
            loginPasswordHash: passwordHash,
            createdAt: new Date().toISOString(),
            status: 'pending_payment',
            tenantId: null
        };
        saveDB();
        console.log('[SIGNUP] Cadastro pendente salvo.');
        console.log('[SIGNUP] Total pendingSignups:', Object.keys(multiTenantDB.pendingSignups).length);
        try {
            const body = { clinicName, ownerName, email: emailNorm, phone: phoneNorm, cnpj: cnpjNorm, plan: planKey };
            const plan = PLANS[body.plan] || DEFAULT_PLANS[body.plan];
            const priceInCents = Math.round((plan?.price || 0) * 100);

            const abacateBody = {
                frequency: 'ONE_TIME',
                methods: resolveAbacateMethods(),
                externalId: signupToken,
                products: [
                    {
                        externalId: signupToken,
                        name: `Zendoc — Plano ${plan?.name || body.plan}`,
                        description: `Assinatura mensal plano ${plan?.name || body.plan}`,
                        quantity: 1,
                        price: Math.round((plan?.price || 0) * 100)
                    }
                ],
                returnUrl: (process.env.APP_BASE_URL || 'http://localhost:3000') + PUBLIC_ROUTE_ALIASES.plans,
                completionUrl: (process.env.APP_BASE_URL || 'http://localhost:3000') + '/aguardando-pagamento.html?token=' + signupToken,
                customer: {
                    name: body.ownerName,
                    cellphone: body.phone,
                    email: body.email,
                    taxId: body.cnpj
                },
                metadata: {
                    signupToken,
                    clinicName,
                    ownerName,
                    email: emailNorm,
                    phone: body.phone,
                    cnpj: body.cnpj,
                    plan: planKey
                }
            };

            console.log('[SIGNUP] Body AbacatePay:', JSON.stringify(abacateBody));

            const abacateRes = await createAbacateBilling(abacateBody);

            console.log('[SIGNUP] Resposta AbacatePay:', JSON.stringify(abacateRes.data));

            const checkoutUrl = abacateRes.data?.data?.url;
            if (!checkoutUrl) throw new Error('URL de checkout não retornada');

            multiTenantDB.pendingSignups[signupToken].abacateSubscriptionId = abacateRes.data?.data?.id || null;
            saveDB();

            // Em devMode ou quando ABACATEPAY_DEV_MODE=true, criar tenant imediatamente sem esperar webhook
            const isDevMode = abacateRes.data?.data?.devMode === true || process.env.ABACATEPAY_DEV_MODE === 'true';
            if (isDevMode) {
                console.log('[SIGNUP] devMode detectado — criando tenant imediatamente');
                const signup = multiTenantDB.pendingSignups[signupToken];
                const storedHash = signup?.loginPasswordHash || signup?.passwordHash || '';
                let passwordHash = storedHash;
                if (!passwordHash) {
                    const senhaProvisoria = Math.random().toString(36).slice(-8);
                    passwordHash = hashPasswordForStorageSync(senhaProvisoria);
                    console.warn('[SIGNUP] devMode sem hash de senha no pendingSignup. Senha provisoria gerada.');
                }
                const tenantId = uuidv4();
                const td = createDefaultTenantData(tenantId, signup.clinicName);
                td.plan = signup.plan;
                td.loginEmail = signup.email;
                td.loginUser = signup.email;
                td.loginPasswordHash = passwordHash;
                const clinicId = ensureClinicRegistryForTenant(tenantId, td);
                td.subscription = {
                    status: 'active',
                    plan: td.plan,
                    trialUsed: false,
                    abacateCustomerId: abacateRes.data?.data?.customer?.id || null,
                    abacateSubscriptionId: abacateRes.data?.data?.id || null,
                    currentPeriodStart: new Date().toISOString(),
                    currentPeriodEnd: new Date(Date.now() + 30 * 86400000).toISOString(),
                    gracePeriodUntil: null,
                    frozenAt: null,
                    cancelledAt: null,
                    cancelAtPeriodEnd: false,
                    lastWebhookEvent: 'dev_mode_auto',
                    lastWebhookAt: new Date().toISOString()
                };
                multiTenantDB.tenants[tenantId] = td;
                const chiefUser = upsertTenantUserRecord({
                    id: uuidv4(),
                    nome: signup.ownerName,
                    email: signup.email.toLowerCase().trim(),
                    username: signup.email.toLowerCase().trim(),
                    passwordHash,
                    role: 'chefe',
                    clinica_id: clinicId,
                    tenantId,
                    owner: true,
                    active: true,
                    status: 'active',
                    created_at: new Date().toISOString()
                });
                td.ownerUserId = chiefUser.id;
                multiTenantDB.pendingSignups[signupToken].status = 'completed';
                multiTenantDB.pendingSignups[signupToken].tenantId = tenantId;
                saveDB();
                console.log('[SIGNUP] Tenant criado em devMode:', tenantId);
                console.log('[SIGNUP] Credenciais iniciais armazenadas com segurança.');
            }

            return res.json({ checkoutUrl, signupToken });
        } catch (e) {
            delete multiTenantDB.pendingSignups[signupToken];
            console.error('[SIGNUP] Erro AbacatePay:', e?.response?.status, JSON.stringify(e?.response?.data || e?.message));
            const checkoutError = buildAbacateCheckoutError(e);
            return res.status(checkoutError.status).json(checkoutError.body);
        }
    } catch (e) {
        return res.status(500).json({ error: 'Erro ao criar assinatura no gateway' });
    }
});

app.post('/api/public/trial', cors(corsOptions), async (req, res) => {
    try {
        ensureSaaSCollections();
        const { clinicName, ownerName, email, phone, cnpj } = req.body || {};
        const emailNorm = normalizeCredentialValue(email || '');
        if (!clinicName || !ownerName || !emailNorm) {
            return res.status(400).json({ error: 'Dados obrigatórios ausentes' });
        }
        if (!isValidEmail(emailNorm)) return res.status(400).json({ error: 'E-mail invalido' });
        const phoneNorm = normalizePhone(phone || '');
        if (!phoneNorm) return res.status(400).json({ error: 'Telefone invalido' });
        const cnpjNorm = cnpj ? normalizeCNPJ(cnpj) : null;
        if (cnpj && !cnpjNorm) return res.status(400).json({ error: 'CNPJ invalido' });
        if (cnpj && !isValidCNPJ(cnpjNorm)) return res.status(400).json({ error: 'CNPJ invalido' });
        const fingerprint = req.body?.fingerprint || `${emailNorm}_${Date.now()}`;
        const fingerprintProvided = !!req.body?.fingerprint;
        const rawPassword = String(req.body?.password || '').trim();
        if (!rawPassword) return res.status(400).json({ error: 'Senha obrigatória' });
        const policy = securityModule?.service?.validatePasswordPolicy
            ? securityModule.service.validatePasswordPolicy(String(rawPassword))
            : { valid: true, errors: [] };
        if (!policy.valid) {
            return res.status(400).json({ error: policy.errors.join('. '), details: policy.errors });
        }
        const passwordHash = securityModule?.service?.hashPassword
            ? await securityModule.service.hashPassword(String(rawPassword))
            : hashPasswordForStorageSync(rawPassword);
        const emailUsed = Object.values(multiTenantDB.tenants || {}).some((t) =>
            normalizeCredentialValue(t?.loginEmail || t?.clinicInfo?.email || '') === emailNorm
        ) || Object.values(multiTenantDB.users || {}).some((u) =>
            normalizeCredentialValue(u?.email) === emailNorm
        ) || Object.values(multiTenantDB.pendingSignups || {}).some((s) =>
            normalizeCredentialValue(s?.email) === emailNorm
        );
        const phoneUsed = Object.values(multiTenantDB.tenants || {}).some((t) =>
            normalizePhone(t?.clinicInfo?.phone || t?.phone || '') === phoneNorm
        ) || Object.values(multiTenantDB.pendingSignups || {}).some((s) =>
            normalizePhone(s?.phone || '') === phoneNorm
        );
        const cnpjUsed = cnpjNorm
            ? Object.values(multiTenantDB.tenants || {}).some((t) =>
                normalizeCNPJ(t?.clinicInfo?.cnpj || t?.cnpj || '') === cnpjNorm
            ) || Object.values(multiTenantDB.pendingSignups || {}).some((s) =>
                normalizeCNPJ(s?.cnpj || '') === cnpjNorm
            )
            : false;
        const fingerprintUsed = fingerprintProvided
            ? Object.values(multiTenantDB.tenants || {}).some((t) =>
                t?.subscription?.trialFingerprint && t.subscription.trialFingerprint === fingerprint
            )
            : false;
        if (emailUsed) {
            return res.status(409).json({ error: 'E-mail já utilizado' });
        }
        if (phoneUsed) {
            return res.status(409).json({ error: 'Telefone já utilizado' });
        }
        if (cnpjUsed) {
            return res.status(409).json({ error: 'CNPJ já utilizado' });
        }
        if (fingerprintUsed) {
            return res.status(409).json({ error: 'Trial já utilizado neste dispositivo' });
        }
        const tenantId = uuidv4();
        const trialPlanKey = 'basic';
        const trialPlan = PLANS[trialPlanKey] || DEFAULT_PLANS.basic;
        const td = createDefaultTenantData(tenantId, clinicName);
        td.plan = trialPlanKey;
        td.subscription.status = 'trial';
        td.subscription.plan = trialPlanKey;
        td.subscription.trialUsed = true;
        td.subscription.trialFingerprint = fingerprint;
        td.subscription.trialEmail = emailNorm;
        td.subscription.trialEndsAt = new Date(Date.now() + parseInt(process.env.TRIAL_DAYS || '7') * 86400000).toISOString();
        td.subscription.currentPeriodEnd = td.subscription.trialEndsAt;
        const trialLimit = 150;
        td.subscription.monthlyAttendances = trialLimit;
        td.monthlyLimit = trialLimit;
        td.loginEmail = emailNorm;
        td.loginUser = emailNorm;
        td.loginPasswordHash = passwordHash;
        td.ownerName = ownerName;
        td.ownerEmail = emailNorm;
        const clinicId = ensureClinicRegistryForTenant(tenantId, td);
        if (td.clinicInfo) {
            td.clinicInfo.email = emailNorm;
            td.clinicInfo.phone = phone || '';
        }
        upsertTenantUserRecord({
            id: uuidv4(),
            nome: ownerName,
            email: emailNorm,
            username: emailNorm,
            passwordHash,
            role: 'chefe',
            clinica_id: clinicId,
            tenantId,
            dentista_id: null,
            status: 'active',
            active: true,
            owner: true,
            created_at: new Date().toISOString()
        });
        multiTenantDB.tenants[tenantId] = td;
        console.log('[TRIAL] Tenant inserido na memória. Total:', Object.keys(multiTenantDB.tenants).length);
        console.log('[TRIAL] Total de tenants:', Object.keys(multiTenantDB.tenants).length);
        saveDB();
        logInfo('[EMAIL DESATIVADO]', {
            template: 'trial_started'
        });
        return res.json({ success: true, tenantId, email: emailNorm, trialEndsAt: td.subscription.trialEndsAt });
    } catch (e) {
        return res.status(500).json({ error: e.message });
    }
});

app.get('/api/public/signup-status/:signupToken', cors(corsOptions), (req, res) => {
    const token = req.params.signupToken;

    if (!multiTenantDB.pendingSignups) {
        multiTenantDB.pendingSignups = {};
    }

    let signup = multiTenantDB.pendingSignups[token];
    if (!signup) {
        refreshDBFromDisk();
        signup = multiTenantDB.pendingSignups?.[token];
    }
    if (!signup) {
        const emailQuery = normalizeCredentialValue(req.query?.email || '');
        if (emailQuery) {
            const existingUser = Object.values(multiTenantDB.users || {}).find((u) =>
                normalizeCredentialValue(u?.email) === emailQuery
            );
            const tenantIdFromUser = existingUser?.tenantId || null;
            const tenantFromUser = tenantIdFromUser ? multiTenantDB.tenants?.[tenantIdFromUser] : null;
            if (tenantIdFromUser) {
                return res.json({
                    status: 'completed',
                    tenantId: tenantIdFromUser,
                    email: emailQuery,
                    clinicName: tenantFromUser?.clinicInfo?.name || tenantFromUser?.name || null
                });
            }
            const existingTenant = Object.values(multiTenantDB.tenants || {}).find((t) =>
                t && (normalizeCredentialValue(t.loginEmail || t.clinicInfo?.email || '') === emailQuery)
            );
            if (existingTenant) {
                const tenantId = existingTenant?.id || Object.keys(multiTenantDB.tenants || {}).find((id) => multiTenantDB.tenants?.[id] === existingTenant) || null;
                return res.json({
                    status: 'completed',
                    tenantId,
                    email: emailQuery,
                    clinicName: existingTenant?.clinicInfo?.name || existingTenant?.name || null
                });
            }
        }
        return res.status(404).json({ error: 'Token não encontrado' });
    }
    return res.json({
        status: signup.status,
        tenantId: signup.tenantId || null,
        email: signup.email || null,
        clinicName: signup.clinicName || null
    });
});

app.post('/api/public/signup-recover', cors(corsOptions), (req, res) => {
    const { signupToken, clinicName, ownerName, email, phone, cnpj, plan } = req.body || {};
    if (!signupToken) return res.status(400).json({ error: 'Token obrigatório' });
    if (!multiTenantDB.pendingSignups) {
        multiTenantDB.pendingSignups = {};
    }

    const existing = multiTenantDB.pendingSignups[signupToken];
    if (existing) {
        return res.json({
            status: existing.status,
            tenantId: existing.tenantId || null,
            email: existing.email || null,
            clinicName: existing.clinicName || null
        });
    }

    const planKey = String(plan || '').toLowerCase().trim();
    const allowedPlans = DEFAULT_PLAN_ORDER;
    const safePlan = allowedPlans.includes(planKey) ? planKey : 'basic';
    const emailNorm = normalizeCredentialValue(email || '');
    let tenantId = null;

    if (emailNorm) {
        const existingUser = Object.values(multiTenantDB.users || {}).find((u) =>
            normalizeCredentialValue(u?.email) === emailNorm
        );
        tenantId = existingUser?.tenantId || null;
        if (!tenantId) {
            const existingTenant = Object.values(multiTenantDB.tenants || {}).find((t) =>
                t && (normalizeCredentialValue(t.loginEmail || t.clinicInfo?.email || '') === emailNorm)
            );
            if (existingTenant?.id) tenantId = existingTenant.id;
            if (!tenantId && existingTenant) {
                tenantId = Object.keys(multiTenantDB.tenants || {}).find((id) => multiTenantDB.tenants?.[id] === existingTenant) || null;
            }
        }
    }

    multiTenantDB.pendingSignups[signupToken] = {
        signupToken,
        clinicName: clinicName || 'Clinica',
        ownerName: ownerName || emailNorm || 'Responsavel',
        email: emailNorm || null,
        phone: phone || '',
        cnpj: cnpj || '',
        plan: safePlan,
        createdAt: new Date().toISOString(),
        status: tenantId ? 'completed' : 'pending_payment',
        tenantId: tenantId || null
    };
    saveDB();
    return res.json({
        status: multiTenantDB.pendingSignups[signupToken].status,
        tenantId: tenantId || null,
        email: emailNorm || null,
        clinicName: multiTenantDB.pendingSignups[signupToken].clinicName || null
    });
});

app.post('/api/public/complete-clinic-setup', cors(corsOptions), (req, res) => {
    const { signupToken, clinicInfo, hours, newPassword } = req.body || {};
    if (!signupToken) return res.status(400).json({ error: 'Token obrigatório' });
    const signup = multiTenantDB.pendingSignups?.[signupToken];
    if (!signup || signup.status !== 'completed' || !signup.tenantId) {
        return res.status(400).json({ error: 'Cadastro não confirmado' });
    }
    const tenant = multiTenantDB.tenants?.[signup.tenantId];
    if (!tenant) return res.status(404).json({ error: 'Clínica não encontrada' });
    if (!newPassword || String(newPassword).length < 8) {
        return res.status(400).json({ error: 'Senha inválida' });
    }
    tenant.clinicInfo = { ...(tenant.clinicInfo || {}), ...(clinicInfo || {}) };
    tenant.hours = hours || tenant.hours;
    const owner = Object.values(multiTenantDB.users || {}).find((u) =>
        u?.tenantId === signup.tenantId && u?.owner === true
    );
    if (owner) {
        owner.passwordHash = hashPasswordForStorageSync(String(newPassword));
        if (owner.password) delete owner.password;
    }
    if (owner?.passwordHash) {
        tenant.loginPasswordHash = owner.passwordHash;
        if (!tenant.loginUser) tenant.loginUser = signup.email || owner.email || '';
        if (!tenant.loginEmail) tenant.loginEmail = signup.email || owner.email || '';
    }
    saveDB();
    return res.json({ success: true, email: signup.email || null });
});

app.post('/api/webhook/abacatepay', async (req, res) => {
    const rawBody = Buffer.isBuffer(req.body) ?
        req.body
        : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body || ''));
    const secret = process.env.ABACATEPAY_WEBHOOK_SECRET || '';
    const signature = String(req.headers['x-abacatepay-signature'] || '');
    const appBaseUrl = String(process.env.APP_BASE_URL || '');
    const allowWebhookRelaxed = /localhost|ngrok/i.test(appBaseUrl);
    if (secret) {
        const expectedHex = crypto.createHmac('sha256', secret).update(rawBody || '').digest('hex');
        const expectedB64 = crypto.createHmac('sha256', secret).update(rawBody || '').digest('base64');
        const expectedB64Url = expectedB64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
        const rawSig = String(signature || '').trim();
        const sigCandidates = [
            rawSig,
            rawSig.replace(/^sha256=/i, ''),
            rawSig.replace(/^v1=/i, '')
        ].filter(Boolean);
        const isMatch = sigCandidates.some((sig) => sig === expectedHex || sig === expectedB64 || sig === expectedB64Url);
        if (!isMatch) {
            console.warn('[ABACATEPAY] Assinatura inválida (relaxed:', allowWebhookRelaxed, ')');
            if (!allowWebhookRelaxed) {
                return res.status(401).json({ error: 'Assinatura inválida' });
            }
        }
    }
    let payload = null;
    try {
        payload = JSON.parse((rawBody || Buffer.from('')).toString());
    } catch (_) {
        return res.json({ received: true });
    }
    const event = payload?.event || '';
    const rawData = payload?.data && typeof payload.data === 'object' ? payload.data : {};
    const eventResource = rawData.billing || rawData.checkout || rawData.subscription || rawData;
    const rawCustomer = rawData.customer || eventResource?.customer || {};
    const data = {
        ...(eventResource || {}),
        ...rawData,
        id: eventResource?.id || rawData.id || null,
        externalId: eventResource?.externalId || rawData.externalId || null,
        metadata: {
            ...(eventResource?.metadata || {}),
            ...(rawData.metadata || {})
        },
        customer: {
            ...(rawCustomer?.metadata || {}),
            ...(rawCustomer || {})
        }
    };
    const subscriptionId = rawData.subscriptionId || eventResource?.id || rawData.id || null;
    if (!multiTenantDB.pendingSignups) {
        multiTenantDB.pendingSignups = {};
    }
    if (['billing.paid', 'checkout.completed', 'subscription.completed', 'subscription.renewed'].includes(event)) {
        const signupToken = data?.metadata?.signupToken || data?.metadata?.signup_token || data?.externalId || null;
        let signup = signupToken ? multiTenantDB.pendingSignups?.[signupToken] : null;
        if (!signup && signupToken) {
            const customer = data?.customer || {};
            const meta = data?.metadata || {};
            const planKey = String(meta.plan || '').toLowerCase().trim();
            const allowedPlans = DEFAULT_PLAN_ORDER;
            multiTenantDB.pendingSignups[signupToken] = {
                signupToken,
                clinicName: meta.clinicName || customer.name || 'Clinica',
                ownerName: meta.ownerName || customer.name || 'Responsavel',
                email: normalizeCredentialValue(meta.email || customer.email || ''),
                phone: meta.phone || customer.cellphone || customer.phone || '',
                cnpj: meta.cnpj || customer.taxId || '',
                plan: allowedPlans.includes(planKey) ? planKey : 'basic',
                createdAt: new Date().toISOString(),
                status: 'pending_payment',
                tenantId: null,
                abacateSubscriptionId: subscriptionId || null
            };
            saveDB();
            signup = multiTenantDB.pendingSignups[signupToken];
        }
        if (signup && signup.status === 'pending_payment') {
            const tenantId = uuidv4();
            const storedHash = signup?.loginPasswordHash || signup?.passwordHash || '';
            let passwordHash = storedHash;
            if (!passwordHash) {
                const senhaProvisoria = Math.random().toString(36).slice(-8);
                passwordHash = hashPasswordForStorageSync(senhaProvisoria);
                console.warn('[WEBHOOK] pendingSignup sem hash de senha. Senha provisoria gerada.');
            }
            const td = createDefaultTenantData(tenantId, signup.clinicName);
            td.plan = signup.plan;
            td.loginEmail = signup.email;
            td.loginUser = signup.email;
            td.loginPasswordHash = passwordHash;
            const clinicId = ensureClinicRegistryForTenant(tenantId, td);
            td.subscription = {
                status: 'active',
                plan: signup.plan,
                trialUsed: false,
                trialEndsAt: null,
                trialFingerprint: null,
                trialEmail: null,
                abacateCustomerId: data?.customer?.id || null,
                abacateSubscriptionId: subscriptionId,
                currentPeriodStart: new Date().toISOString(),
                currentPeriodEnd: new Date(Date.now() + 30 * 86400000).toISOString(),
                gracePeriodUntil: null,
                frozenAt: null,
                cancelledAt: null,
                cancelAtPeriodEnd: false,
                lastWebhookEvent: event,
                lastWebhookAt: new Date().toISOString()
            };
            upsertTenantUserRecord({
                id: uuidv4(),
                nome: signup.ownerName,
                email: normalizeCredentialValue(signup.email || ''),
                username: normalizeCredentialValue(signup.email || ''),
                passwordHash,
                role: 'chefe',
                clinica_id: clinicId,
                tenantId,
                owner: true,
                active: true,
                status: 'active',
                created_at: new Date().toISOString()
            });
            multiTenantDB.tenants[tenantId] = td;
            if (multiTenantDB.pendingSignups?.[signupToken]) {
                multiTenantDB.pendingSignups[signupToken].status = 'completed';
                multiTenantDB.pendingSignups[signupToken].tenantId = tenantId;
            }
            saveDB();
            logInfo('[EMAIL DESATIVADO]', {
                template: 'subscription_confirmed'
            });
        } else if (subscriptionId) {
            const tenant = Object.values(multiTenantDB.tenants || {}).find((t) =>
                t?.subscription?.abacateSubscriptionId === subscriptionId
            );
            if (tenant?.subscription) {
                tenant.subscription.status = 'active';
                tenant.subscription.currentPeriodStart = new Date().toISOString();
                tenant.subscription.currentPeriodEnd = new Date(Date.now() + 30 * 86400000).toISOString();
                tenant.subscription.gracePeriodUntil = null;
                tenant.subscription.lastWebhookEvent = event;
                tenant.subscription.lastWebhookAt = new Date().toISOString();
                saveDB();
            }
        }

        // Reativar tenant suspenso/trial que pagou via upgrade/convert-trial
        if (data?.metadata?.tenantId && multiTenantDB.tenants[data.metadata.tenantId]) {
            const reactiveTenant = multiTenantDB.tenants[data.metadata.tenantId];
            const newPlan = String(data.metadata?.plan || reactiveTenant.plan || 'basic').toLowerCase();
            const planData = PLANS[newPlan] || DEFAULT_PLANS[newPlan] || DEFAULT_PLANS.basic;
            reactiveTenant.plan = newPlan;
            reactiveTenant.active = true;
            reactiveTenant.monthlyUsed = 0;
            reactiveTenant.monthlyLimit = planData.monthlyAttendances || 600;
            const nowTs = Date.now();
            const existingEndTs = reactiveTenant.subscription?.currentPeriodEnd
                ? new Date(reactiveTenant.subscription.currentPeriodEnd).getTime()
                : 0;
            const baseTs = existingEndTs && existingEndTs > nowTs ? existingEndTs : nowTs;
            const nextEnd = new Date(baseTs + 30 * 86400000).toISOString();
            reactiveTenant.subscription = {
                ...(reactiveTenant.subscription || {}),
                status: 'active',
                plan: newPlan,
                frozenAt: null,
                gracePeriodUntil: null,
                cancelAtPeriodEnd: false,
                currentPeriodStart: new Date().toISOString(),
                currentPeriodEnd: nextEnd,
                abacateCustomerId: data?.customer?.id || reactiveTenant.subscription?.abacateCustomerId || null,
                abacateSubscriptionId: subscriptionId || reactiveTenant.subscription?.abacateSubscriptionId || null,
                lastWebhookEvent: event,
                lastWebhookAt: new Date().toISOString(),
                lastResetMonth: new Date().getMonth(),
                lastResetYear: new Date().getFullYear()
            };
            saveDB();
            console.log('[WEBHOOK_REACTIVATED] Tenant reativado:', data.metadata.tenantId, 'plano:', newPlan);

            // Email de confirmacao de reativacao
            logInfo('[EMAIL DESATIVADO]', {
                template: 'subscription_reactivated',
                plan: planData.name
            });
        }
    } else if (event === 'billing.overdue') {
        if (subscriptionId) {
            const tenant = Object.values(multiTenantDB.tenants || {}).find((t) =>
                t?.subscription?.abacateSubscriptionId === subscriptionId
            );
            if (tenant?.subscription) {
                const graceDays = Number((PLANS[tenant.plan || 'basic'] || DEFAULT_PLANS.basic).graceDays || DEFAULT_PLAN_GRACE_DAYS);
                tenant.subscription.status = 'grace_period';
                tenant.subscription.gracePeriodUntil = new Date(Date.now() + graceDays * 86400000).toISOString();
                tenant.subscription.lastWebhookEvent = event;
                tenant.subscription.lastWebhookAt = new Date().toISOString();
                saveDB();
                logInfo('[EMAIL DESATIVADO]', {
                    template: 'payment_overdue'
                });
            }
        }
    } else if (event === 'billing.cancelled') {
        if (subscriptionId) {
            const tenant = Object.values(multiTenantDB.tenants || {}).find((t) =>
                t?.subscription?.abacateSubscriptionId === subscriptionId
            );
            if (tenant?.subscription) {
                if (tenant.subscription.cancelAtPeriodEnd === true && tenant.subscription.currentPeriodEnd && new Date(tenant.subscription.currentPeriodEnd).getTime() > Date.now()) {
                    tenant.subscription.lastWebhookEvent = event;
                    tenant.subscription.lastWebhookAt = new Date().toISOString();
                } else if (tenant.subscription.cancelAtPeriodEnd === false) {
                    tenant.subscription.status = 'canceled';
                    tenant.subscription.cancelledAt = new Date().toISOString();
                    tenant.subscription.frozenAt = tenant.subscription.frozenAt || new Date().toISOString();
                    tenant.active = false;
                }
                saveDB();
            }
        }
    }
    return res.json({ received: true });
});

// Catch-all SPA: deve permanecer depois de todas as rotas GET reais.
app.get('*', (req, res) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/admin')) {
        return res.status(404).json({ error: 'Rota não encontrada' });
    }
    if (req.path === '/' || req.path === '') {
        return res.redirect(302, PUBLIC_ROUTE_ALIASES.plans);
    }
    // Nunca transforme caminhos internos, arquivos ocultos ou arquivos ausentes
    // em uma resposta da SPA. Isso evita confusão e reduz a superfície exposta.
    const internalPath = /^\/(?:backend|scripts|docs|src|node_modules|uploads|storage|backups|wa-sessions)(?:\/|$)/i.test(req.path);
    const hiddenPath = /(?:^|\/)\.[^/]+/.test(req.path);
    const fileLikePath = path.basename(req.path).includes('.');
    if (internalPath || hiddenPath || fileLikePath) {
        return res.status(404).type('text/plain; charset=utf-8').send('Arquivo não encontrado');
    }
    return sendHtmlWithNonce(CLINIC_APP_PAGE, res);
});

// Rate limit error handler
app.use((err, req, res, next) => {
    if (err && err.status === 429) {
        return res.status(429).json({
            error: 'too_many_requests',
            retryAfter: Math.ceil((err.resetTime - Date.now()) / 1000) || 60
        });
    }
    return next(err);
});

// assertRequiredEnv();
function startServer(port) {
    server.listen(port, () => {
    console.log('');
    console.log('========================================');
    console.log(' ZENDOC v4.0 - MULTI-TENANT');
    console.log('========================================');
    console.log(` Porta: ${port}`);
    logInfo(`Servidor na porta ${port}`);
    logInfo(`MongoDB: ${require('./mongodb-migration/services/mongoConnection').isConnected() ? 'conectado' : 'fallback JSON'}`);
    console.log(` Database: ${DB_FILE} (${fs.existsSync(DB_FILE) ? 'carregado' : 'novo'})`);
    console.log(` WhatsApp: ${Client ? 'disponível' : 'indisponível'}`);
    console.log(' Admin: configurado via ambiente');
    console.log(` Tenants: ${Object.keys(multiTenantDB.tenants).length}`);
    console.log('========================================');
    console.log('');
    if (typeof process.send === 'function') {
        process.send('ready');
    }
    Object.keys(multiTenantDB.tenants).forEach(id => {
        const t = multiTenantDB.tenants[id];
        const wa = t.waAutoConnect ? '[auto]' : '[manual]';
        console.log(` ? ${wa} ${id}: ${t.clinicName} (auto-connect: ${t.waAutoConnect ? 'SIM' : 'NÃO'})`);
    });
    console.log('');

    // Iniciar jobs periódicos (a cada hora)
    setInterval(runModuleJobs, 60 * 60 * 1000);
    setInterval(() => { financeModule.runScheduledJobs().catch(() => {}); }, 60 * 60 * 1000);
    setInterval(() => { runOperationalJobs().catch(() => {}); }, 60 * 1000);
    runOperationalJobs().catch(() => {});
    financeModule.runScheduledJobs().catch(() => {});
    setInterval(() => {
        Object.keys(multiTenantDB.tenants).forEach(tenantId => pruneTenantChatMessages(tenantId));
        saveDB();
    }, 10 * 60 * 1000);
    setInterval(() => {
        try { runPruneDeletedReviews(); } catch (_) {}
    }, 6 * 60 * 60 * 1000);
    setInterval(() => {
        try {
            const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
            runAuditDigestJob(yesterday, null);
        } catch (_) {}
    }, 24 * 60 * 60 * 1000);
    try {
        const today = new Date().toISOString().slice(0, 10);
        runAuditDigestJob(today, null);
    } catch (_) {}

    // Auto-reconectar WhatsApp após 5s (dar tempo para o server inicializar)
    setTimeout(autoReconnectWhatsApp, 5000);
    // Monitor contínuo para manter a conexão WA viva sem depender do painel
    setInterval(ensureWhatsAppConnections, 45 * 1000);
    if (String(process.env.BACKUP_INTERNAL_SCHEDULER || '').toLowerCase() === 'true') {
        try {
            backupSchedulerProcess = startBackupScheduler();
            if (backupSchedulerProcess && typeof backupSchedulerProcess.on === 'function') {
                backupSchedulerProcess.on('exit', (code) => {
                    if (code && code !== 0) {
                        io.emit('admin_alert', {
                            type: 'backup_failed',
                            message: `Backup scheduler finalizou com code ${code}`,
                            ts: new Date().toISOString()
                        });
                    }
                });
            }
            console.log('[backup] scheduler interno iniciado');
        } catch (backupSchedulerError) {
            console.warn('[backup] falha ao iniciar scheduler interno:', backupSchedulerError.message);
        }
    }
    });
}

server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') {
        const nextPort = currentPort + 1;
        console.log(`[startup] Porta ${currentPort} em uso. Tentando ${nextPort}...`);
        currentPort = nextPort;
        setTimeout(() => startServer(currentPort), 300);
        return;
    }
    console.error('[startup] Erro ao iniciar servidor:', err);
    process.exit(1);
});

loadDB().then(async () => {
    try {
        const seedResult = await seedEtapasFunil({ connectIfNeeded: false });
        if (seedResult?.skipped) {
            logInfo(`[seed] etapas_funil ignorado: ${seedResult.reason || 'mongodb_indisponivel'}`);
        }
    } catch (error) {
        logWarn('[seed] falha ao garantir etapas do funil', { error: error?.message || String(error) });
    }
    await cache.initCache(process.env.REDIS_URL);
    storage.initStorage();
    await initSocketIORedis();
    bootstrapAfterLoad();
    startServer(currentPort);
}).catch((e) => {
    logError('Falha critica na inicializacao', { error: e.message });
    process.exit(1);
});
