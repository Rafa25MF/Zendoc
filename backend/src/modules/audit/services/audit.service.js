const crypto = require('crypto');
const { createAuditLogModel } = require('../models/AuditLog.model');
const { createAuditDigestModel } = require('../models/AuditDigest.model');

function createAuditService(options) {
    const uuidv4 = options.uuidv4;

    function getDb() {
        return options.getDatabase ? options.getDatabase() : {};
    }

    function ensureCollections(tenantData) {
        const db = getDb();
        if (!Array.isArray(db.auditLogs)) db.auditLogs = [];
        if (!Array.isArray(db.auditDigests)) db.auditDigests = [];
        if (tenantData) {
            if (!Array.isArray(tenantData.auditLogs)) tenantData.auditLogs = [];
        }
    }

    function sanitizeSnapshot(value) {
        if (!value || typeof value !== 'object') return value || null;
        const clone = JSON.parse(JSON.stringify(value));
        ['author_name', 'email', 'phone', 'consent_ip', 'ip', 'token', 'password', 'passwordHash'].forEach((key) => {
            if (clone[key] !== undefined) clone[key] = '[redacted]';
        });
        return clone;
    }

    function create(action, payload) {
        const safePayload = payload || {};
        const tenantData = safePayload.tenantData || null;
        ensureCollections(tenantData);
        const actor = safePayload.user || {};
        const target = safePayload.target || {};

        const row = createAuditLogModel({
            id: uuidv4(),
            action,
            user_id: actor.userId || safePayload.user_id || null,
            clinic_id: safePayload.clinic_id || safePayload.req?.clinic_id || safePayload.req?.tenantData?.clinicId || null,
            target_type: target.type || safePayload.target_type || null,
            target_id: target.id || safePayload.target_id || null,
            before: sanitizeSnapshot(safePayload.before),
            after: sanitizeSnapshot(safePayload.after),
            ip: safePayload.req?.ip || safePayload.req?.headers?.['x-forwarded-for'] || safePayload.ip || null,
            user_agent: String(safePayload.req?.headers?.['user-agent'] || safePayload.user_agent || '').slice(0, 400),
            created_at: new Date().toISOString()
        });

        const db = getDb();
        db.auditLogs.unshift(row);
        if (db.auditLogs.length > 100000) db.auditLogs = db.auditLogs.slice(0, 100000);

        if (tenantData) {
            tenantData.auditLogs.unshift(row);
            if (tenantData.auditLogs.length > 20000) tenantData.auditLogs = tenantData.auditLogs.slice(0, 20000);
        }

        if (typeof options.saveDB === 'function') options.saveDB();
        return row;
    }

    function digestForDay(day, clinicId) {
        const db = getDb();
        ensureCollections();
        const targetDay = String(day || '').trim() || new Date().toISOString().slice(0, 10);
        const rows = (db.auditLogs || []).filter((row) => {
            const rowDay = String(row.created_at || '').slice(0, 10);
            if (rowDay !== targetDay) return false;
            if (clinicId && String(row.clinic_id || '') !== String(clinicId || '')) return false;
            return true;
        });
        const serialized = JSON.stringify(rows.map((r) => ({
            action: r.action,
            clinic_id: r.clinic_id,
            target_type: r.target_type,
            target_id: r.target_id,
            created_at: r.created_at
        })));
        const key = String(process.env.AUDIT_HMAC_KEY || 'audit-local-key');
        const digest = crypto.createHmac('sha256', key).update(serialized).digest('hex');

        const row = createAuditDigestModel({
            id: uuidv4(),
            clinic_id: clinicId || null,
            day: targetDay,
            digest,
            logs_count: rows.length,
            created_at: new Date().toISOString()
        });
        db.auditDigests.unshift(row);
        if (db.auditDigests.length > 50000) db.auditDigests = db.auditDigests.slice(0, 50000);
        if (typeof options.saveDB === 'function') options.saveDB();
        return row;
    }

    function list(req, query) {
        ensureCollections(req.tenantData);
        const limit = Math.max(1, Math.min(1000, Number(query.limit || 100) || 100));
        const rows = (req.tenantData.auditLogs || []).slice(0, limit);
        return rows;
    }

    function listDigests(query) {
        const db = getDb();
        ensureCollections();
        const limit = Math.max(1, Math.min(1000, Number(query.limit || 100) || 100));
        return (db.auditDigests || []).slice(0, limit);
    }

    return {
        ensureCollections,
        create,
        digestForDay,
        list,
        listDigests
    };
}

module.exports = { createAuditService };
