const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const QRCode = require('qrcode');
const { ensureClinicFilter } = require('../../../utils/tenantQuery');
const { createReviewModel } = require('../models/Review.model');
const { createRatingSummaryModel } = require('../models/RatingSummary.model');
const { createReviewTokenModel } = require('../models/ReviewToken.model');

function createReviewsService(options) {
    const uuidv4 = options.uuidv4;
    const io = options.io || null;
    const auditService = options.auditService || null;
    const storage = options.storage || null;
    const tokenPepper = String(process.env.REVIEW_TOKEN_SECRET || options.jwtSecret || 'zendoc_reviews_secret');
    const limiter = new Map();
    const cache = new Map();
    const cacheTtlMs = Math.max(10 * 1000, Number(process.env.REVIEWS_CACHE_TTL_MS || 60 * 1000) || 60 * 1000);
    const cacheEnabled = String(process.env.REVIEWS_CACHE_ENABLED || 'true').toLowerCase() === 'true';

    function ensureCollections(tenantData) {
        if (!Array.isArray(tenantData.reviews)) tenantData.reviews = [];
        if (!Array.isArray(tenantData.ratingSummaries)) tenantData.ratingSummaries = [];
        if (!Array.isArray(tenantData.reviewTokens)) tenantData.reviewTokens = [];
        if (!Array.isArray(tenantData.reviewAuditLogs)) tenantData.reviewAuditLogs = [];
        if (!Array.isArray(tenantData.reviewModerationLogs)) tenantData.reviewModerationLogs = [];
        if (!tenantData.reviewSettings || typeof tenantData.reviewSettings !== 'object') {
            tenantData.reviewSettings = {
                show_stars_on_profiles: false,
                notify_employee_on_review: true,
                show_logo_on_review_page: false,
                review_page_logo_url: '',
                review_page_logo_key: '',
                qrcode_default_ttl_days: 30
            };
        }
    }

    function hashToken(token) {
        return crypto.createHash('sha256').update(`${tokenPepper}:${String(token || '')}`).digest('hex');
    }

    function signToken(token) {
        return crypto.createHmac('sha256', tokenPepper).update(String(token || '')).digest('base64url');
    }

    function verifySignature(token, sig) {
        if (!sig) return true;
        const expected = signToken(token);
        const left = Buffer.from(expected);
        const right = Buffer.from(String(sig || ''));
        if (left.length !== right.length) return false;
        return crypto.timingSafeEqual(left, right);
    }

    function nowISO() { return new Date().toISOString(); }

    function logAudit(tenantData, action, meta) {
        ensureCollections(tenantData);
        tenantData.reviewAuditLogs.unshift({
            id: uuidv4(),
            action,
            created_at: nowISO(),
            ...meta
        });
        if (tenantData.reviewAuditLogs.length > 20000) tenantData.reviewAuditLogs = tenantData.reviewAuditLogs.slice(0, 20000);
    }

    function writeAudit(req, tenantData, action, payload) {
        logAudit(tenantData, action, payload);
        if (auditService?.create) {
            auditService.create(action, {
                tenantData,
                req,
                user: req.actor || null,
                clinic_id: req.clinic_id || tenantData.clinicId || null,
                ...payload
            });
        }
    }

    function assertTenantClinic(req, tenantData) {
        if (!tenantData) {
            const err = new Error('Clinica nao encontrada');
            err.status = 404;
            throw err;
        }
        const scoped = ensureClinicFilter({}, { clinic_id: req.clinic_id || tenantData.clinicId });
        const scopedClinic = String(scoped.clinic_id || scoped.clinica_id || '').trim();
        if (String(tenantData.clinicId || '') !== scopedClinic) {
            const err = new Error('Acesso a dados de outra clinica bloqueado');
            err.status = 403;
            throw err;
        }
    }

    function cacheKey(tenantId, key, payload) {
        const base = JSON.stringify(payload || {});
        return `${tenantId || 'tenant'}:${key}:${base}`;
    }

    function cacheGet(key) {
        if (!cacheEnabled) return null;
        const row = cache.get(key);
        if (!row) return null;
        if (Date.now() > row.expiresAt) {
            cache.delete(key);
            return null;
        }
        return row.value;
    }

    function cacheSet(key, value) {
        if (!cacheEnabled) return;
        cache.set(key, { value, expiresAt: Date.now() + cacheTtlMs });
    }

    function cacheInvalidate(tenantId) {
        if (!cacheEnabled) return;
        const prefix = `${tenantId || ''}:`;
        for (const key of cache.keys()) {
            if (key.startsWith(prefix)) cache.delete(key);
        }
    }

    function normalizeStatus(value) {
        const v = String(value || '').trim().toLowerCase();
        if (!v) return '';
        if (v === 'pending') return 'pending';
        if (['published', 'hidden', 'flagged', 'deleted'].includes(v)) return v;
        return '';
    }

    function parseCsvArray(value) {
        if (!value) return [];
        return String(value)
            .split(',')
            .map((item) => String(item || '').trim())
            .filter(Boolean);
    }

    function parseDate(value, fallback) {
        if (!value) return fallback;
        const dt = new Date(value);
        return Number.isNaN(dt.getTime()) ? fallback : dt;
    }

    function parseCursor(value) {
        if (!value) return null;
        try {
            const raw = Buffer.from(String(value), 'base64url').toString('utf8');
            const parsed = JSON.parse(raw);
            if (!parsed.created_at || !parsed.id) return null;
            return parsed;
        } catch (_) {
            return null;
        }
    }

    function buildCursor(review) {
        return Buffer.from(JSON.stringify({ created_at: review.created_at, id: review.id })).toString('base64url');
    }

    function normalizeSort(value) {
        const v = String(value || '').trim().toLowerCase();
        if (!v) return 'recent';
        if (['recent', 'best', 'worst', 'helpful'].includes(v)) return v;
        return 'recent';
    }

    function getActorRole(req) {
        return String(req.actor.role || '').trim().toLowerCase();
    }

    function canViewSensitive(req) {
        return getActorRole(req) === 'super_admin';
    }

    function appendModerationLog(tenantData, review, payload) {
        const entry = {
            id: uuidv4(),
            review_id: review.id,
            action: payload.action,
            reason: payload.reason || '',
            actor_user_id: payload.actor_user_id || null,
            actor_role: payload.actor_role || null,
            created_at: nowISO()
        };
        review.moderation_logs = Array.isArray(review.moderation_logs) ? review.moderation_logs : [];
        review.moderation_logs.unshift(entry);
        tenantData.reviewModerationLogs.unshift(entry);
        if (tenantData.reviewModerationLogs.length > 20000) tenantData.reviewModerationLogs = tenantData.reviewModerationLogs.slice(0, 20000);
        return entry;
    }

    function notifyTenant(tenantId, payload) {
        if (!io || !tenantId) return;
        io.to(`${tenantId}:role:chefe`).emit('notification', payload);
        io.to(`${tenantId}:role:dentista`).emit('notification', payload);
        io.to(tenantId).emit('reviews:updated', payload);
    }

    function getRateKey(type, key) {
        return `${type}:${String(key || 'unknown')}`;
    }

    function rateLimitCheck(type, key, limit = 5, windowMs = 60 * 1000) {
        const mapKey = getRateKey(type, key);
        const now = Date.now();
        const arr = limiter.get(mapKey) || [];
        const filtered = arr.filter((t) => (now - t) <= windowMs);
        if (filtered.length >= limit) return false;
        filtered.push(now);
        limiter.set(mapKey, filtered);
        return true;
    }

    function getTenantByClinicId(clinicId) {
        const all = options.getAllTenants ? options.getAllTenants() : {};
        return Object.values(all || {}).find((td) => String(td.clinicId || '') === String(clinicId || '')) || null;
    }

    function parseTargetType(value) {
        const v = String(value || '').trim().toLowerCase();
        if (v === 'dentista' || v === 'funcionario') return v;
        return '';
    }

    function getPublicName(review) {
        if (review.anonymous) return 'Anônimo';
        return review.author_name || 'Paciente';
    }

    function findTokenRecord(tokenPlain) {
        const tokenHash = hashToken(tokenPlain);
        const all = options.getAllTenants ? options.getAllTenants() : {};
        for (const tenant of Object.values(all || {})) {
            if (!tenant || typeof tenant !== 'object') continue;
            ensureCollections(tenant);
            const rec = tenant.reviewTokens.find((item) => String(item.token_hash) === String(tokenHash));
            if (rec) return { tenant, record: rec, token_hash: tokenHash };
        }
        return { tenant: null, record: null, token_hash: tokenHash };
    }

    function tokenIsValid(record) {
        if (!record) return false;
        if (record.invalidated_at) return false;
        if (new Date(record.expires_at).getTime() <= Date.now()) return false;
        return Number(record.usage_count || 0) < Number(record.max_usage || 0);
    }

    function recalcSummaryForTarget(tenantData, targetType, targetId) {
        ensureCollections(tenantData);
        const rows = tenantData.reviews.filter((item) =>
            !item.deleted_at &&
            String(item.target_type) === String(targetType) &&
            String(item.target_id) === String(targetId) &&
            item.status === 'published' &&
            item.verified === true
        );
        const count = rows.length;
        const avg = count ? rows.reduce((s, r) => s + Number(r.rating || 0), 0) / count : 0;
        let summary = tenantData.ratingSummaries.find((s) => String(s.target_type) === String(targetType) && String(s.target_id) === String(targetId));
        if (!summary) {
            summary = createRatingSummaryModel({ id: uuidv4(), target_type: targetType, target_id: targetId, avg_rating: 0, count: 0, updated_at: nowISO() });
            tenantData.ratingSummaries.push(summary);
        }
        summary.avg_rating = Number(avg.toFixed(2));
        summary.count = count;
        summary.updated_at = nowISO();
        return summary;
    }

    function bumpSummaryIncremental(tenantData, review) {
        ensureCollections(tenantData);
        let summary = tenantData.ratingSummaries.find((s) => String(s.target_type) === String(review.target_type) && String(s.target_id) === String(review.target_id));
        if (!summary) {
            summary = createRatingSummaryModel({ id: uuidv4(), target_type: review.target_type, target_id: review.target_id, avg_rating: 0, count: 0, updated_at: nowISO() });
            tenantData.ratingSummaries.push(summary);
        }
        const oldCount = Number(summary.count || 0);
        const oldAvg = Number(summary.avg_rating || 0);
        const rating = Number(review.rating || 0);
        const nextCount = oldCount + 1;
        const nextAvg = ((oldAvg * oldCount) + rating) / nextCount;
        summary.count = nextCount;
        summary.avg_rating = Number(nextAvg.toFixed(2));
        summary.updated_at = nowISO();
        return summary;
    }

    function getReviewSettings(tenantData) {
        ensureCollections(tenantData);
        if (!('review_page_logo_key' in tenantData.reviewSettings)) {
            tenantData.reviewSettings.review_page_logo_key = '';
        }
        return tenantData.reviewSettings;
    }

    async function createToken(req, payload, isRegenerate) {
        ensureCollections(req.tenantData);
        const ttl = Math.max(1, Math.min(365, Number(payload.ttl_days || getReviewSettings(req.tenantData).qrcode_default_ttl_days || 30) || 30));
        const singleUse = payload.single_use === true;
        const maxUsage = singleUse ? 1 : Math.max(1, Number(payload.max_usage || 10000) || 10000);

        if (isRegenerate && payload.invalidate_immediately !== false) {
            req.tenantData.reviewTokens.forEach((t) => {
                if (!t.invalidated_at && !t.appointment_id) t.invalidated_at = nowISO();
            });
        }

        const tokenPlain = crypto.randomBytes(32).toString('base64url');
        const tokenHash = hashToken(tokenPlain);
        const baseUrl = payload.base_url || process.env.APP_BASE_URL || `http://localhost:${process.env.PORT || 3000}`;
        const sig = signToken(tokenPlain);
        const clinicId = String(req.tenantData?.clinicId || '').trim();
        const baseClean = baseUrl.replace(/\/$/, '');
        const reviewUrl = clinicId
            ? `${baseClean}/reviews/submit?clinic_id=${encodeURIComponent(clinicId)}`
            : `${baseClean}/r/${encodeURIComponent(tokenPlain)}?sig=${encodeURIComponent(sig)}`;
        const rec = createReviewTokenModel({
            id: uuidv4(),
            token_hash: tokenHash,
            clinic_id: req.tenantData.clinicId || null,
            appointment_id: payload.appointment_id || null,
            generated_by_user_id: req.actor.userId || null,
            created_at: nowISO(),
            expires_at: new Date(Date.now() + ttl * 86400000).toISOString(),
            single_use: singleUse,
            usage_count: 0,
            max_usage: maxUsage,
            description: payload.description || (payload.appointment_id ? 'QR por atendimento' : 'QR clinica'),
            review_url: reviewUrl
        });
        req.tenantData.reviewTokens.unshift(rec);
        const qrDataUrl = await QRCode.toDataURL(reviewUrl, { margin: 1, width: 340 });

        writeAudit(req, req.tenantData, isRegenerate ? 'qrcode_regenerated' : 'qrcode_generated', {
            actor_user_id: req.actor.userId || null,
            clinic_id: req.tenantData.clinicId || null,
            token_hash: tokenHash,
            single_use: singleUse,
            max_usage: maxUsage,
            expires_at: rec.expires_at,
            target_type: 'review_token',
            target_id: rec.id
        });
        options.saveDB();

        return {
            token: tokenPlain,
            sig,
            token_hash: tokenHash,
            review_url: reviewUrl,
            qr_data_url: qrDataUrl,
            expires_at: rec.expires_at,
            usage_count: rec.usage_count,
            max_usage: rec.max_usage,
            single_use: rec.single_use
        };
    }

    async function generateToken(req, payload) {
        return createToken(req, payload || {}, false);
    }

    async function regenerateToken(req, payload) {
        return createToken(req, payload || {}, true);
    }

    function getPanelData(req) {
        ensureCollections(req.tenantData);
        const role = String(req.actor.role || '').toLowerCase();
        const settings = getReviewSettings(req.tenantData);

        const activeClinicToken = req.tenantData.reviewTokens
            .filter((t) => !t.invalidated_at && !t.appointment_id && tokenIsValid(t))
            .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))[0] || null;

        return {
            role,
            settings,
            active_token: activeClinicToken ? {
                expires_at: activeClinicToken.expires_at,
                usage_count: activeClinicToken.usage_count,
                max_usage: activeClinicToken.max_usage,
                single_use: activeClinicToken.single_use,
                review_url: activeClinicToken.review_url || null
            } : null
        };
    }

    function saveSettings(req, payload) {
        const settings = getReviewSettings(req.tenantData);
        if (payload.show_stars_on_profiles !== undefined) settings.show_stars_on_profiles = payload.show_stars_on_profiles === true;
        if (payload.notify_employee_on_review !== undefined) settings.notify_employee_on_review = payload.notify_employee_on_review === true;
        if (payload.show_logo_on_review_page !== undefined) settings.show_logo_on_review_page = payload.show_logo_on_review_page === true;
        if (payload.review_page_logo_url !== undefined) settings.review_page_logo_url = String(payload.review_page_logo_url || '').trim();
        if (payload.qrcode_default_ttl_days !== undefined) settings.qrcode_default_ttl_days = Math.max(1, Math.min(365, Number(payload.qrcode_default_ttl_days || 30) || 30));

        writeAudit(req, req.tenantData, 'stars_display_toggled', {
            actor_user_id: req.actor.userId || null,
            clinic_id: req.tenantData.clinicId || null,
            show_stars_on_profiles: settings.show_stars_on_profiles,
            target_type: 'review_settings',
            target_id: req.tenantData.clinicId || null
        });
        options.saveDB();
        return settings;
    }

    async function saveLogo(req, file) {
        if (!file) {
            const err = new Error('Arquivo de logo obrigatorio');
            err.status = 400;
            throw err;
        }
        const ext = path.extname(file.originalname || '').toLowerCase() || '.png';
        if (!['.png', '.jpg', '.jpeg', '.webp', '.svg'].includes(ext)) {
            const err = new Error('Formato de logo invalido');
            err.status = 400;
            throw err;
        }
        let url = '';
        let storageKey = '';
        if (storage?.USE_S3) {
            const prefix = `tenants/${String(req.tenantId)}/reviews/logos/`;
            const uploaded = await storage.uploadFile(req.tenantId, 'clinic-logo', file.buffer, file.mimetype, file.originalname, { prefix });
            storageKey = uploaded.key || '';
        } else {
            const dir = path.join(process.cwd(), 'storage', 'reviews', 'logos', String(req.tenantId));
            fs.mkdirSync(dir, { recursive: true });
            const fileName = `clinic-logo${ext}`;
            const full = path.join(dir, fileName);
            fs.writeFileSync(full, file.buffer);
            url = `/storage/reviews/logos/${req.tenantId}/${fileName}`;
        }

        const settings = getReviewSettings(req.tenantData);
        settings.review_page_logo_url = url;
        settings.review_page_logo_key = storageKey;
        settings.show_logo_on_review_page = true;

        writeAudit(req, req.tenantData, 'review_logo_uploaded', {
            actor_user_id: req.actor.userId || null,
            clinic_id: req.tenantData.clinicId || null,
            logo_url: url,
            target_type: 'clinic_settings',
            target_id: req.tenantData.clinicId || null
        });
        options.saveDB();
        return settings;
    }

    async function publicTokenInfo(token, sig, clinicId) {
        const plain = String(token || '').trim();
        const clinicKey = String(clinicId || '').trim();
        let tenant = null;
        let record = null;

        if (plain) {
            if (!verifySignature(plain, sig)) {
                const err = new Error('Assinatura invalida');
                err.status = 400;
                throw err;
            }
            const found = findTokenRecord(plain);
            tenant = found.tenant;
            record = found.record;
            if (!tenant || !record || !tokenIsValid(record)) {
                const err = new Error('Token invalido ou expirado');
                err.status = 404;
                throw err;
            }
        } else {
            if (!clinicKey) {
                const err = new Error('Clinica nao informada');
                err.status = 400;
                throw err;
            }
            tenant = getTenantByClinicId(clinicKey);
            if (!tenant) {
                const err = new Error('Clinica nao encontrada');
                err.status = 404;
                throw err;
            }
        }
        const settings = getReviewSettings(tenant);
        const employees = (tenant.employees || [])
            .filter((emp) => emp.active !== false)
            .map((emp) => ({
                id: emp.id,
                name: emp.name || 'Profissional',
                role: String(emp.role || '').toLowerCase() === 'dentista' ? 'dentista' : 'funcionario'
            }));
        let preferredTarget = null;
        if (record && record.appointment_id) {
            const appointment = (tenant.appointments || []).find((apt) => String(apt.id) === String(record.appointment_id));
            if (appointment) {
                preferredTarget = {
                    target_type: 'dentista',
                    target_id: appointment.dentista_id || '',
                    target_name: appointment.doctor || ''
                };
            }
        }
        const logoUrl = (settings.review_page_logo_key && storage?.USE_S3)
            ? await storage.getSignedUrl(settings.review_page_logo_key, 3600)
            : settings.review_page_logo_url || '';
        return {
            clinic_id: tenant.clinicId || null,
            clinic_name: tenant.clinicName || 'Clinica',
            show_logo_on_review_page: settings.show_logo_on_review_page === true,
            review_page_logo_url: logoUrl || '',
            qrcode_default_ttl_days: settings.qrcode_default_ttl_days || 30,
            expires_at: record ? record.expires_at : null,
            appointment_id: record ? record.appointment_id || null : null,
            preferred_target: preferredTarget,
            employees,
            public_mode: !plain
        };
    }

    function submitReview(req, payload, meta) {
        const ip = String(meta.ip || '').trim() || '0.0.0.0';
        const tokenPlain = String(payload.token || '').trim();
        // Evite registrar IP, token ou identificadores informados pelo paciente.
        console.info('[reviews] Submissao recebida para validacao');

        if (!rateLimitCheck('ip', ip, 5, 60 * 1000)) {
            const err = new Error('Muitas avaliacoes deste IP. Tente novamente em instantes.');
            err.status = 429;
            throw err;
        }
        if (tokenPlain && !rateLimitCheck('token', tokenPlain, 5, 60 * 1000)) {
            const err = new Error('Token excedeu limite temporario de envio.');
            err.status = 429;
            throw err;
        }

        const honeypot = String(payload.website || payload.hp || '').trim();
        if (honeypot) {
            return { ok: true, review_id: null, verified: false, ignored_as_bot: true };
        }

        const targetType = parseTargetType(payload.target_type);
        const targetId = String(payload.target_id || '').trim();
        const rating = Number(payload.rating || 0);
        if (!targetType || !targetId) {
            const err = new Error('Destino da avaliacao invalido');
            err.status = 400;
            throw err;
        }
        if (rating < 1 || rating > 5) {
            const err = new Error('Avaliacao deve ser entre 1 e 5 estrelas');
            err.status = 400;
            throw err;
        }

        const authorName = String(payload.author_name || '').trim();
        const patientName = String(payload.patient_name || payload.paciente_nome || payload.patient_nome || '').trim();
        const anonymous = payload.anonymous === true;
        const consent = payload.consent === true;
        if (authorName && !consent) {
            const err = new Error('Consentimento LGPD obrigatorio para enviar nome do autor');
            err.status = 400;
            err.code = 'CONSENT_REQUIRED_FOR_PII';
            throw err;
        }

        const providedClinicId = String(payload.clinic_id || '').trim();
        let tenant = req.tenantData || null;
        let tokenRecord = null;
        let tokenHash = null;
        let verified = false;
        if (tokenPlain) {
            const found = findTokenRecord(tokenPlain);
            tokenRecord = found.record;
            tenant = tenant || found.tenant;
            tokenHash = found.token_hash;
            verified = !!(tokenRecord && tokenIsValid(tokenRecord));
        }

        if (!tenant) {
            tenant = getTenantByClinicId(providedClinicId);
        }
        if (!tenant) {
            const err = new Error('Clinica nao encontrada para avaliacao');
            err.status = 404;
            throw err;
        }

        ensureCollections(tenant);
        const clinicId = tenant.clinicId || null;
        req.clinic_id = clinicId;
        assertTenantClinic(req, tenant);
        if (providedClinicId && String(providedClinicId) !== String(clinicId || '')) {
            const err = new Error('Clinica informada nao confere com esta avaliacao');
            err.status = 403;
            throw err;
        }
        const publicClinicMode = !tokenPlain && !!providedClinicId;
        if (tokenRecord && String(tokenRecord.clinic_id || '') !== String(clinicId || '')) verified = false;

        let appointmentId = payload.appointment_id || null;
        if (tokenRecord?.appointment_id) {
            appointmentId = tokenRecord.appointment_id;
            verified = verified === true;
        }

        if (verified && tokenRecord) {
            tokenRecord.usage_count = Number(tokenRecord.usage_count || 0) + 1;
            writeAudit(req, tenant, 'qrcode_used', {
                token_hash: tokenHash,
                clinic_id: clinicId,
                appointment_id: appointmentId,
                ip,
                target_type: 'review_token',
                target_id: tokenRecord.id
            });
        }
        if (publicClinicMode) {
            verified = true;
        }

        const now = nowISO();
        const review = createReviewModel({
            id: uuidv4(),
            clinica_id: clinicId,
            appointment_id: appointmentId,
            target_type: targetType,
            target_id: targetId,
            rating,
            comment: payload.comment || '',
            author_name: authorName && !anonymous ? authorName : '',
            patient_name: patientName,
            anonymous,
            consent,
            consent_at: consent ? now : null,
            consent_ip: consent ? ip : null,
            consent_user_agent: consent ? String(meta.userAgent || '').slice(0, 400) : '',
            verified,
            token_hash: tokenHash,
            ip: anonymous ? null : ip,
            device_info: String(meta.userAgent || '').slice(0, 400),
            status: 'published',
            created_at: now,
            updated_at: now
        });

        const suspiciousRecent = tenant.reviews.filter((r) =>
            r.ip && r.ip === ip && (Date.now() - new Date(r.created_at || 0).getTime()) < (8 * 60 * 1000) && String(r.target_id) !== String(targetId)
        );
        if (suspiciousRecent.length >= 3) {
            review.status = 'flagged';
            review.flagged_reason = 'Padrao suspeito de multiplas avaliacoes por IP em curto periodo';
        }

        tenant.reviews.unshift(review);
        if (tenant.reviews.length > 50000) tenant.reviews = tenant.reviews.slice(0, 50000);

        if (review.verified === true && review.status === 'published') {
            bumpSummaryIncremental(tenant, review);
        }

        writeAudit(req, tenant, 'review_submitted', {
            clinic_id: clinicId,
            review_id: review.id,
            target_type: review.target_type,
            target_id: review.target_id,
            verified: review.verified,
            status: review.status,
            token_hash: tokenHash,
            consent: review.consent === true,
            ip
        });

        options.saveDB();
        cacheInvalidate(tenant.tenantId);
        console.info('[reviews] Avaliacao salva', {
            review_id: review.id,
            clinic_id: clinicId,
            verified: review.verified,
            status: review.status
        });

        const notifyEnabled = getReviewSettings(tenant).notify_employee_on_review !== false;
        if (notifyEnabled) {
            notifyTenant(tenant.tenantId, {
                type: 'review',
                title: 'Nova avaliacao recebida',
                body: `${review.rating} estrelas para ${review.target_type}`,
                tenantId: tenant.tenantId,
                timestamp: now
            });
        }

        return { ok: true, review_id: review.id, verified: review.verified, status: review.status };
    }

    function getTargetReviews(req, targetType, targetId, query) {
        ensureCollections(req.tenantData);
        assertTenantClinic(req, req.tenantData);
        const role = String(req.actor.role || '').toLowerCase();
        const limit = Math.max(1, Math.min(100, Number(query.limit || 20) || 20));
        const page = Math.max(1, Number(query.page || 1) || 1);

        let rows = req.tenantData.reviews.filter((r) =>
            !r.deleted_at &&
            String(r.target_type) === String(targetType) &&
            String(r.target_id) === String(targetId)
        );
        if (role !== 'chefe') {
            rows = rows.filter((r) => r.status === 'published');
        }

        rows.sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
        const start = (page - 1) * limit;
        const pageRows = rows.slice(start, start + limit).map((r) => ({
            id: r.id,
            target_type: r.target_type,
            target_id: r.target_id,
            rating: r.rating,
            comment: r.comment,
            author_name: getPublicName(r),
            anonymous: r.anonymous,
            verified: r.verified,
            status: r.status,
            flagged_reason: r.flagged_reason,
            response_note: r.response_note || '',
            created_at: r.created_at
        }));

        const summary = recalcSummaryForTarget(req.tenantData, targetType, targetId);
        options.saveDB();
        return { page, limit, total: rows.length, summary, reviews: pageRows };
    }

    function buildListItem(review) {
        const targetMeta = resolveReviewTargetMeta(review);
        const computedStatus = computeStatus(review);
        return {
            id: review.id,
            clinic_id: review.clinic_id || review.clinica_id || null,
            appointment_id: review.appointment_id || null,
            target_type: review.target_type,
            target_id: review.target_id,
            target_name: targetMeta.name,
            target_label: targetMeta.label,
            target_type_label: targetMeta.typeLabel,
            rating: review.rating,
            comment_preview: String(review.comment || '').slice(0, 180),
            author_name: getPublicName(review),
            anonymous: review.anonymous === true,
            verified: review.verified === true,
            status: computedStatus,
            status_label: getReviewStatusLabel(computedStatus),
            response_note: review.response_note || '',
            response_public: review.response_public !== false,
            created_at: review.created_at,
            updated_at: review.updated_at || review.created_at
        };
    }

    function matchesText(row, needle) {
        const text = String(needle || '').trim().toLowerCase();
        if (!text) return true;
        const hay = `${row.comment || ''} ${row.author_name || ''}`.toLowerCase();
        return hay.includes(text);
    }

    function computeStatus(row) {
        if (row.status === 'deleted') return 'deleted';
        if (row.status === 'flagged') return 'flagged';
        if (row.status === 'hidden') return 'hidden';
        if (row.verified !== true) return 'pending';
        return 'published';
    }

    function getReviewTargetTypeLabel(targetType) {
        const normalized = String(targetType || '').trim().toLowerCase();
        if (normalized === 'dentista') return 'Dentista';
        if (normalized === 'funcionario') return 'Equipe';
        if (normalized === 'clinica') return 'Clínica';
        return 'Destino';
    }

    function resolveReviewTargetMeta(review) {
        const targetType = String(review?.target_type || '').trim().toLowerCase();
        const targetId = String(review?.target_id || '').trim();
        const tenantData = review?._tenantData || null;
        const tenantEmployees = Array.isArray(review?._tenantEmployees)
            ? review._tenantEmployees
            : Array.isArray(tenantData?.employees)
                ? tenantData.employees
                : [];
        const employee = tenantEmployees.find((emp) => {
            const candidateId = String(emp?.id || emp?.dentista_id || emp?.dentist_id || '').trim();
            return candidateId && candidateId === targetId;
        });
        const targetName = employee
            ? String(employee.name || employee.nome || '').trim()
            : targetType === 'clinica'
                ? String(tenantData?.clinicName || '').trim()
                : '';
        const typeLabel = getReviewTargetTypeLabel(targetType);
        return {
            name: targetName,
            typeLabel,
            label: `${typeLabel}: ${targetName || targetId || 'Não informado'}`
        };
    }

    function getReviewStatusLabel(status) {
        const normalized = String(status || '').trim().toLowerCase();
        if (normalized === 'published') return 'Publicado';
        if (normalized === 'hidden') return 'Oculto';
        if (normalized === 'flagged') return 'Sinalizado';
        if (normalized === 'pending') return 'Pendente';
        if (normalized === 'deleted') return 'Excluído';
        return 'Em análise';
    }

    function applyFilters(rows, filters) {
        const ratings = filters.ratings;
        const status = filters.status;
        const verified = filters.verified;
        const targetType = filters.targetType;
        const targetId = filters.targetId;
        const from = filters.from;
        const to = filters.to;
        const text = filters.text;

        return rows.filter((row) => {
            if (row.deleted_at && status !== 'deleted') return false;
            if (ratings.length && !ratings.includes(Number(row.rating))) return false;
            if (status && computeStatus(row) !== status) return false;
            if (verified !== null && Boolean(row.verified) !== verified) return false;
            if (targetType && String(row.target_type) !== targetType) return false;
            if (targetId && String(row.target_id) !== targetId) return false;
            if (from && new Date(row.created_at || 0) < from) return false;
            if (to && new Date(row.created_at || 0) > to) return false;
            if (!matchesText(row, text)) return false;
            return true;
        });
    }

    function parseListFilters(query = {}) {
        const ratings = parseCsvArray(query.ratings).map((r) => Number(r)).filter((n) => n >= 1 && n <= 5);
        const status = normalizeStatus(query.status);
        const verifiedRaw = String(query.verified || '').trim().toLowerCase();
        const verified = verifiedRaw === '' ? null : verifiedRaw === 'true';
        const targetType = parseTargetType(query.target_type);
        const targetId = String(query.target_id || '').trim();
        const from = parseDate(query.from, null);
        const to = parseDate(query.to, null);
        const text = String(query.q || query.text || '').trim();
        const sort = normalizeSort(query.sort);
        const limit = Math.max(1, Math.min(200, Number(query.limit || 30) || 30));
        return { ratings, status, verified, targetType, targetId, from, to, text, sort, limit };
    }

    function sortRows(rows, sort) {
        if (sort === 'best') {
            return rows.sort((a, b) => Number(b.rating || 0) - Number(a.rating || 0) || new Date(b.created_at || 0) - new Date(a.created_at || 0));
        }
        if (sort === 'worst') {
            return rows.sort((a, b) => Number(a.rating || 0) - Number(b.rating || 0) || new Date(b.created_at || 0) - new Date(a.created_at || 0));
        }
        return rows.sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
    }

    function listReviews(req, query) {
        ensureCollections(req.tenantData);
        assertTenantClinic(req, req.tenantData);

        const filters = parseListFilters(query);
        const cacheKeyValue = cacheKey(req.tenantId, 'list', { filters, cursor: query.cursor || null });
        const cached = cacheGet(cacheKeyValue);
        if (cached) return cached;

        let rows = applyFilters(req.tenantData.reviews || [], filters);
        rows = sortRows(rows, filters.sort);

        const cursor = parseCursor(query.cursor);
        if (cursor) {
            rows = rows.filter((row) => {
                const created = new Date(row.created_at || 0).toISOString();
                if (created < cursor.created_at) return true;
                if (created === cursor.created_at && String(row.id) < String(cursor.id)) return true;
                return false;
            });
        }

        const pageRows = rows.slice(0, filters.limit).map((row) => ({
            ...row,
            _tenantData: req.tenantData,
            _tenantEmployees: Array.isArray(req.tenantData?.employees) ? req.tenantData.employees : []
        }));
        const nextCursor = pageRows.length === filters.limit ? buildCursor(pageRows[pageRows.length - 1]) : null;
        const payload = {
            ok: true,
            items: pageRows.map(buildListItem),
            next_cursor: nextCursor,
            total: rows.length
        };
        cacheSet(cacheKeyValue, payload);
        return payload;
    }

    function getReviewDetails(req, reviewId, query = {}) {
        ensureCollections(req.tenantData);
        assertTenantClinic(req, req.tenantData);
        const row = req.tenantData.reviews.find((r) => String(r.id) === String(reviewId));
        if (!row) {
            const err = new Error('Avaliacao nao encontrada');
            err.status = 404;
            throw err;
        }

        const includeSensitive = canViewSensitive(req);
        if (includeSensitive && query.reason) {
            writeAudit(req, req.tenantData, 'review_sensitive_access', {
                review_id: row.id,
                reason: String(query.reason || '').trim(),
                actor_user_id: req.actor.userId || null,
                target_type: 'review',
                target_id: row.id
            });
        }

        const enriched = {
            ...row,
            _tenantData: req.tenantData,
            _tenantEmployees: Array.isArray(req.tenantData?.employees) ? req.tenantData.employees : [],
            ip: includeSensitive ? row.ip : null,
            device_info: includeSensitive ? row.device_info : null,
            moderation_logs: Array.isArray(row.moderation_logs) ? row.moderation_logs : []
        };
        const targetMeta = resolveReviewTargetMeta(enriched);
        const computedStatus = computeStatus(row);
        return {
            ...enriched,
            author_name: getPublicName(row),
            target_name: targetMeta.name,
            target_label: targetMeta.label,
            target_type_label: targetMeta.typeLabel,
            status: computedStatus,
            status_label: getReviewStatusLabel(computedStatus),
            response_note: row.response_note || '',
            response_public: row.response_public !== false
        };
    }

    function getReviewsSummary(req, query) {
        ensureCollections(req.tenantData);
        assertTenantClinic(req, req.tenantData);
        const filters = parseListFilters(query);
        const cacheKeyValue = cacheKey(req.tenantId, 'summary', { filters });
        const cached = cacheGet(cacheKeyValue);
        if (cached) return cached;

        const rows = applyFilters(req.tenantData.reviews || [], filters);
        const total = rows.length;
        const avg = total ? rows.reduce((s, r) => s + Number(r.rating || 0), 0) / total : 0;
        const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
        const byStatus = { published: 0, hidden: 0, flagged: 0, pending: 0, deleted: 0 };
        rows.forEach((row) => {
            distribution[Number(row.rating || 0)] = (distribution[Number(row.rating || 0)] || 0) + 1;
            const status = computeStatus(row);
            byStatus[status] = (byStatus[status] || 0) + 1;
        });

        const payload = {
            ok: true,
            summary: {
                total,
                avg_rating: Number(avg.toFixed(2)),
                distribution,
                by_status: byStatus
            }
        };
        cacheSet(cacheKeyValue, payload);
        return payload;
    }

    function exportReviewsCsv(req, query) {
        ensureCollections(req.tenantData);
        assertTenantClinic(req, req.tenantData);
        const filters = parseListFilters(query);
        const rows = sortRows(applyFilters(req.tenantData.reviews || [], filters), filters.sort);
        const maskNames = String(query.mask_names || '').toLowerCase() === 'true';
        const onlyVerified = String(query.only_verified || '').toLowerCase() === 'true';

        const output = [];
        output.push([
            'id',
            'clinic_id',
            'target_type',
            'target_id',
            'rating',
            'author_name',
            'anonymous',
            'verified',
            'status',
            'created_at',
            'comment'
        ].join(','));

        rows.forEach((row) => {
            if (onlyVerified && row.verified !== true) return;
            const author = maskNames ? (row.anonymous ? 'Anonimo' : '***') : getPublicName(row);
            const comment = String(row.comment || '').replace(/"/g, '""');
            output.push([
                row.id,
                row.clinic_id || row.clinica_id || '',
                row.target_type,
                row.target_id,
                row.rating,
                `"${author.replace(/"/g, '""')}"`,
                row.anonymous ? 'true' : 'false',
                row.verified ? 'true' : 'false',
                row.status,
                row.created_at,
                `"${comment}"`
            ].join(','));
        });
        return output.join('\n');
    }

    function bulkModerate(req, payload) {
        ensureCollections(req.tenantData);
        assertTenantClinic(req, req.tenantData);
        const ids = Array.isArray(payload.ids) ? payload.ids.map((id) => String(id)) : [];
        if (!ids.length) {
            const err = new Error('IDs obrigatorios');
            err.status = 400;
            throw err;
        }
        const action = String(payload.action || '').toLowerCase();
        const note = String(payload.reason || payload.note || '').trim();
        let updated = 0;
        ids.forEach((id) => {
            const row = req.tenantData.reviews.find((r) => String(r.id) === id && !r.deleted_at);
            if (!row) return;
            const prevStatus = row.status;
            if (action === 'hide') row.status = 'hidden';
            else if (action === 'publish') { row.status = 'published'; row.verified = true; }
            else if (action === 'flag') { row.status = 'flagged'; row.flagged_reason = note || 'Sinalizada pela moderacao'; }
            else if (action === 'delete') { row.status = 'deleted'; row.deleted_at = nowISO(); }
            else if (action === 'reviewed') { row.reviewed_at = nowISO(); }
            else return;

            row.updated_at = nowISO();
            appendModerationLog(req.tenantData, row, {
                action,
                reason: note,
                actor_user_id: req.actor.userId || null,
                actor_role: req.actor.role || null
            });
            if (prevStatus !== row.status) recalcSummaryForTarget(req.tenantData, row.target_type, row.target_id);
            updated += 1;
        });

        writeAudit(req, req.tenantData, 'review_bulk_moderated', {
            action,
            reason: note,
            updated_count: updated,
            target_type: 'review'
        });
        options.saveDB();
        cacheInvalidate(req.tenantId);
        return { ok: true, updated };
    }

    function deleteReviewPermanent(req, reviewId) {
        ensureCollections(req.tenantData);
        assertTenantClinic(req, req.tenantData);
        const idx = req.tenantData.reviews.findIndex((r) => String(r.id) === String(reviewId));
        if (idx === -1) {
            const err = new Error('Avaliacao nao encontrada');
            err.status = 404;
            throw err;
        }
        const removed = req.tenantData.reviews.splice(idx, 1)[0];
        writeAudit(req, req.tenantData, 'review_deleted_permanently', {
            review_id: removed.id || null,
            actor_user_id: req.actor.userId || null,
            target_type: 'review'
        });
        options.saveDB();
        cacheInvalidate(req.tenantId);
        return { ok: true };
    }

    function moderate(req, reviewId, payload) {
        ensureCollections(req.tenantData);
        assertTenantClinic(req, req.tenantData);
        const action = String(payload.action || '').toLowerCase();
        const note = String(payload.note || '').trim();
        const responsePublic = payload.response_public !== false;

        const row = req.tenantData.reviews.find((r) => String(r.id) === String(reviewId) && !r.deleted_at);
        if (!row) {
            const err = new Error('Avaliacao nao encontrada');
            err.status = 404;
            throw err;
        }

        const prevStatus = row.status;
        if (action === 'hide') row.status = 'hidden';
        else if (action === 'unhide') row.status = 'published';
        else if (action === 'flag') { row.status = 'flagged'; row.flagged_reason = note || 'Sinalizada pela moderacao'; }
        else if (action === 'delete') { row.status = 'deleted'; row.deleted_at = nowISO(); }
        else if (action === 'respond') { row.response_note = note; row.response_public = responsePublic; }
        else if (action === 'publish') { row.status = 'published'; row.verified = true; }
        else if (action === 'reviewed') { row.reviewed_at = nowISO(); }
        else {
            const err = new Error('Acao de moderacao invalida');
            err.status = 400;
            throw err;
        }

        row.updated_at = nowISO();
        appendModerationLog(req.tenantData, row, {
            action,
            reason: note,
            actor_user_id: req.actor.userId || null,
            actor_role: req.actor.role || null
        });

        if (['hide', 'unhide', 'delete', 'publish'].includes(action) || prevStatus !== row.status) {
            recalcSummaryForTarget(req.tenantData, row.target_type, row.target_id);
        }

        writeAudit(req, req.tenantData, 'review_moderated', {
            clinic_id: req.tenantData.clinicId || null,
            actor_user_id: req.actor.userId || null,
            review_id: row.id,
            action,
            note,
            prev_status: prevStatus,
            next_status: row.status,
            target_type: 'review',
            target_id: row.id
        });

        options.saveDB();
        cacheInvalidate(req.tenantId);
        return row;
    }

    function pending(req, clinicId) {
        ensureCollections(req.tenantData);
        assertTenantClinic(req, req.tenantData);
        if (String(req.tenantData.clinicId || '') !== String(clinicId || '')) {
            const err = new Error('Clinica divergente');
            err.status = 403;
            throw err;
        }
        const rows = req.tenantData.reviews.filter((r) => !r.deleted_at && (r.status === 'flagged' || r.verified === false));
        return rows.sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
    }

    function summary(req, targetType, targetId) {
        ensureCollections(req.tenantData);
        assertTenantClinic(req, req.tenantData);
        const row = recalcSummaryForTarget(req.tenantData, targetType, targetId);
        options.saveDB();
        return row;
    }

    function requestRemoval(req, reviewId, payload) {
        let tenant = req.tenantData;
        if (tenant) assertTenantClinic(req, tenant);
        if (!tenant && payload.clinic_id) tenant = getTenantByClinicId(payload.clinic_id);
        if (!tenant) {
            const err = new Error('Clinica nao encontrada');
            err.status = 404;
            throw err;
        }
        ensureCollections(tenant);
        const row = tenant.reviews.find((r) => String(r.id) === String(reviewId));
        if (!row) {
            const err = new Error('Avaliacao nao encontrada');
            err.status = 404;
            throw err;
        }
        const actorUserId = req.actor?.userId || null;
        const hasActor = !!actorUserId;
        const tokenPlain = String(payload.token || '').trim();
        if (!hasActor && !tokenPlain) {
            const err = new Error('Comprovacao obrigatoria para solicitar remocao (token ou autenticacao)');
            err.status = 400;
            err.code = 'REMOVAL_PROOF_REQUIRED';
            throw err;
        }
        if (tokenPlain) {
            const found = findTokenRecord(tokenPlain);
            if (!found.record || !tokenIsValid(found.record) || String(found.tenant.clinicId || '') !== String(tenant.clinicId || '')) {
                const err = new Error('Token invalido para solicitacao de remocao');
                err.status = 403;
                err.code = 'REMOVAL_TOKEN_INVALID';
                throw err;
            }
        }
        if (!Array.isArray(tenant.reviewRemovalRequests)) tenant.reviewRemovalRequests = [];
        const ticket = {
            id: uuidv4(),
            review_id: row.id,
            clinic_id: tenant.clinicId || null,
            requested_at: nowISO(),
            requested_by: actorUserId,
            proof_type: hasActor ? 'auth' : 'token',
            reason: String(payload.reason || 'Solicitacao de remocao pelo autor').trim(),
            status: 'open'
        };
        tenant.reviewRemovalRequests.unshift(ticket);

        row.flagged_reason = String(payload.reason || 'Solicitacao de remocao pelo autor').trim();
        row.status = 'flagged';
        row.updated_at = nowISO();
        writeAudit(req, tenant, 'review_removal_requested', {
            review_id: row.id,
            clinic_id: tenant.clinicId || null,
            reason: row.flagged_reason,
            actor_user_id: actorUserId,
            target_type: 'review',
            target_id: row.id
        });
        options.saveDB();
        cacheInvalidate(tenant.tenantId);
        return { success: true, review_id: row.id, ticket_id: ticket.id };
    }

    function deleteReview(req, reviewId, payload) {
        ensureCollections(req.tenantData);
        assertTenantClinic(req, req.tenantData);
        if (!String(payload.reauth_password || '').trim()) {
            const err = new Error('Reautenticacao obrigatoria para excluir avaliacao');
            err.status = 400;
            err.code = 'REAUTH_REQUIRED';
            throw err;
        }
        const row = req.tenantData.reviews.find((r) => String(r.id) === String(reviewId) && !r.deleted_at);
        if (!row) {
            const err = new Error('Avaliacao nao encontrada');
            err.status = 404;
            throw err;
        }
        const before = {
            status: row.status,
            deleted_at: row.deleted_at,
            target_type: row.target_type,
            target_id: row.target_id
        };
        row.status = 'deleted';
        row.deleted_at = nowISO();
        row.deleted_by = req.actor.userId || null;
        row.updated_at = nowISO();
        appendModerationLog(req.tenantData, row, {
            action: 'delete',
            reason: String(payload.reason || '').trim(),
            actor_user_id: req.actor.userId || null,
            actor_role: req.actor.role || null
        });
        recalcSummaryForTarget(req.tenantData, row.target_type, row.target_id);
        writeAudit(req, req.tenantData, 'review_deleted', {
            review_id: row.id,
            reason: String(payload.reason || '').trim(),
            before,
            after: { status: row.status, deleted_at: row.deleted_at },
            target_type: 'review',
            target_id: row.id
        });
        options.saveDB();
        cacheInvalidate(req.tenantId);
        return row;
    }

    function anonymizeReview(req, reviewId, payload, auto) {
        ensureCollections(req.tenantData);
        assertTenantClinic(req, req.tenantData);
        if (!auto && !String(payload.reauth_password || '').trim()) {
            const err = new Error('Reautenticacao obrigatoria para anonimizar avaliacao');
            err.status = 400;
            err.code = 'REAUTH_REQUIRED';
            throw err;
        }
        const row = req.tenantData.reviews.find((r) => String(r.id) === String(reviewId) && !r.deleted_at);
        if (!row) {
            const err = new Error('Avaliacao nao encontrada');
            err.status = 404;
            throw err;
        }
        const before = {
            author_name: row.author_name,
            anonymous: row.anonymous,
            anonymized_at: row.anonymized_at
        };
        row.author_name = '';
        row.anonymous = true;
        row.anonymized_at = nowISO();
        row.anonymized_by = req.actor.userId || (auto ? 'auto-flow' : null);
        row.updated_at = nowISO();
        appendModerationLog(req.tenantData, row, {
            action: auto ? 'auto_anonymize' : 'anonymize',
            reason: String(payload.note || '').trim(),
            actor_user_id: req.actor.userId || null,
            actor_role: req.actor.role || null
        });
        writeAudit(req, req.tenantData, auto ? 'review_auto_anonymized' : 'review_anonymized', {
            review_id: row.id,
            note: String(payload.note || '').trim(),
            before,
            after: { author_name: row.author_name, anonymous: row.anonymous, anonymized_at: row.anonymized_at },
            target_type: 'review',
            target_id: row.id
        });
        options.saveDB();
        cacheInvalidate(req.tenantId);
        return row;
    }

    function pruneDeletedReviews(retentionDays) {
        const days = Math.max(1, Number(retentionDays || process.env.REVIEW_SOFT_DELETE_RETENTION_DAYS || 30) || 30);
        const cutoff = Date.now() - (days * 86400000);
        let removed = 0;
        const all = options.getAllTenants ? options.getAllTenants() : {};
        Object.values(all || {}).forEach((tenant) => {
            ensureCollections(tenant);
            const beforeCount = tenant.reviews.length;
            tenant.reviews = tenant.reviews.filter((review) => {
                if (String(review.status) !== 'deleted' || !review.deleted_at) return true;
                return new Date(review.deleted_at).getTime() >= cutoff;
            });
            removed += Math.max(0, beforeCount - tenant.reviews.length);
        });
        if (removed > 0) options.saveDB();
        return { removed, retention_days: days };
    }

    function getAuditLogs(req, query) {
        ensureCollections(req.tenantData);
        assertTenantClinic(req, req.tenantData);
        const limit = Math.max(1, Math.min(500, Number(query.limit || 100) || 100));
        return req.tenantData.reviewAuditLogs.slice(0, limit);
    }

    return {
        ensureCollections,
        generateToken,
        regenerateToken,
        getPanelData,
        saveSettings,
        saveLogo,
        publicTokenInfo,
        submitReview,
        getTargetReviews,
        listReviews,
        getReviewDetails,
        getReviewsSummary,
        exportReviewsCsv,
        bulkModerate,
        moderate,
        pending,
        summary,
        requestRemoval,
        deleteReview,
        deleteReviewPermanent,
        anonymizeReview,
        autoAnonymizeReview: (req, reviewId, payload) => anonymizeReview(req, reviewId, payload, true),
        pruneDeletedReviews,
        getAuditLogs
    };
}

module.exports = { createReviewsService };


