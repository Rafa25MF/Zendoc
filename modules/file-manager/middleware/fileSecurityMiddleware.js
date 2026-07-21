const crypto = require('crypto');

const DOWNLOAD_TOKEN_SECRET = process.env.FILE_DOWNLOAD_TOKEN_SECRET || process.env.JWT_SECRET;
if (!DOWNLOAD_TOKEN_SECRET) {
    throw new Error('FILE_DOWNLOAD_TOKEN_SECRET ou JWT_SECRET deve ser configurado');
}
const ROLE_SUPER_ADMIN = 'super_admin';
const ROLE_CHEFE = 'chefe';
const ROLE_DENTISTA = 'dentista';
const ROLE_SECRETARIA = 'secretaria';

function requireHttpsForFileRoutes(req, res, next) {
    const forwarded = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
    const isLocal = ['localhost', '127.0.0.1', '::1'].includes(String(req.hostname || '').toLowerCase());
    const secure = req.secure || forwarded === 'https' || isLocal;
    if (!secure) return res.status(426).json({ error: 'HTTPS obrigatorio para acessar arquivos' });
    next();
}

function requireAuthenticatedActor(req, res, next) {
    if (!req.authPayload) return res.status(401).json({ error: 'Usuario nao autenticado' });
    next();
}

function normalizeActorRole(rawRole) {
    const role = String(rawRole || '').toLowerCase().trim();
    if (!role) return '';
    if (role === 'admin') return ROLE_SUPER_ADMIN;
    if (role === 'clinic') return ROLE_CHEFE;
    if (role === 'atendente') return ROLE_SECRETARIA;
    if (role === ROLE_SUPER_ADMIN || role === ROLE_CHEFE || role === ROLE_DENTISTA || role === ROLE_SECRETARIA || role === 'ia') {
        return role;
    }
    return '';
}

function resolveActorRole(req) {
    const contextRole = normalizeActorRole(req.actor?.role || req.authPayload?.role);
    if (contextRole) return contextRole;
    const headerRole = normalizeActorRole(req.headers['x-user-role']);
    if (headerRole) return headerRole;
    return ROLE_SECRETARIA;
}

function hasPermission(role, action) {
    const normalized = normalizeActorRole(role);
    if (!normalized || normalized === ROLE_SUPER_ADMIN) return false;

    const matrix = {
        [ROLE_CHEFE]: new Set(['upload', 'list', 'download', 'archive', 'unarchive', 'delete', 'edit', 'toggle', 'summary', 'ai_query', 'semantic_search']),
        [ROLE_DENTISTA]: new Set(['upload', 'list', 'download', 'delete', 'edit', 'summary', 'ai_query', 'semantic_search']),
        [ROLE_SECRETARIA]: new Set(['upload', 'list', 'download', 'delete', 'edit']),
        ia: new Set(['summary', 'ai_query', 'semantic_search'])
    };
    return !!matrix[normalized].has(action);
}

function requirePermission(action) {
    return (req, res, next) => {
        const role = resolveActorRole(req);
        req.actorRole = role;
        if (!hasPermission(role, action)) {
            return res.status(403).json({ error: `Permissao insuficiente para acao: ${action}` });
        }
        next();
    };
}

function signDownloadToken(payload) {
    const exp = Date.now() + (Number(payload.ttlMs || 5 * 60 * 1000));
    const body = {
        tenantId: payload.tenantId,
        patientId: payload.patientId,
        fileId: payload.fileId,
        exp
    };
    const base = Buffer.from(JSON.stringify(body)).toString('base64url');
    const sig = crypto.createHmac('sha256', DOWNLOAD_TOKEN_SECRET).update(base).digest('base64url');
    return `${base}.${sig}`;
}

function verifyDownloadToken(token) {
    if (!token || !token.includes('.')) return null;
    const [base, sig] = token.split('.');
    const expected = crypto.createHmac('sha256', DOWNLOAD_TOKEN_SECRET).update(base).digest('base64url');
    if (sig !== expected) return null;
    const payload = JSON.parse(Buffer.from(base, 'base64url').toString());
    if (!payload.exp || Date.now() > Number(payload.exp)) return null;
    return payload;
}

module.exports = {
    requireHttpsForFileRoutes,
    requireAuthenticatedActor,
    requirePermission,
    resolveActorRole,
    signDownloadToken,
    verifyDownloadToken
};
