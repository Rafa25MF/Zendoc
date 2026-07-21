require('dotenv').config();

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const uuidv4 = () => crypto.randomUUID();

const { initFinanceModule } = require('./index');

const PORT = Number(process.env.FINANCE_PORT || 3090);
const DB_FILE = path.resolve(process.cwd(), process.env.DB_FILE || 'database-multi.json');
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
    throw new Error('JWT_SECRET deve ser configurado para iniciar o servidor financeiro');
}

function jwtVerify(token) {
    try {
        const parts = String(token || '').split('.');
        if (parts.length !== 3) return null;
        const [header, body, sig] = parts;
        const expected = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
        if (sig !== expected) return null;
        const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
        if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) return null;
        return payload;
    } catch (_) {
        return null;
    }
}

function loadDB() {
    if (!fs.existsSync(DB_FILE)) {
        return { tenants: {}, users: {} };
    }
    return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
}

let db = loadDB();

function saveDB() {
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

function normalizeChatPhone(raw) {
    return String(raw || '').replace(/@c\.us$/, '').replace(/\D/g, '');
}

function findPatientByAnyId(tenantData, idOrPhone) {
    return (tenantData.patients || []).find((patient) =>
        String(patient.id || '') === String(idOrPhone)
        || normalizeChatPhone(patient.phone) === normalizeChatPhone(idOrPhone)
    ) || null;
}

function validateTenant(req, res, next) {
    const auth = String(req.headers.authorization || '');
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    const payload = token ? jwtVerify(token) : null;
    const tenantId = String(payload.tenantId || req.headers['x-tenant-id'] || req.query.tenantId || '').trim();
    const role = String(payload.role || req.headers['x-user-role'] || 'chefe').trim().toLowerCase();
    const clinicId = String(payload.clinicId || req.headers['x-clinica-id'] || '').trim();
    const tenantData = db.tenants?.[tenantId];

    if (!tenantId || !tenantData) {
        return res.status(404).json({ error: 'Tenant nao encontrado no dev:finance' });
    }

    req.tenantId = tenantId;
    req.tenantData = tenantData;
    req.actor = {
        tenantId,
        clinicId: clinicId || tenantData.clinicId || '',
        role,
        userId: String(payload.userId || req.headers['x-user-id'] || tenantData.ownerUserId || ''),
        userName: String(payload.userName || req.headers['x-user-name'] || tenantData.loginUser || 'Dev Finance'),
        dentistId: String(payload.dentistId || req.headers['x-dentist-id'] || ''),
        dentistName: String(payload.dentistName || req.headers['x-dentist-name'] || '')
    };
    next();
}

function requireRoles(allowedRoles) {
    const allowed = new Set((allowedRoles || []).map((role) => String(role || '').trim().toLowerCase()));
    return (req, res, next) => {
        if (!allowed.has(String(req.actor.role || '').trim().toLowerCase())) {
            return res.status(403).json({ error: 'Perfil sem permissao para este recurso financeiro' });
        }
        next();
    };
}

const app = express();
app.use(cors());
app.use(express.json({ limit: '10mb' }));

const financeModule = initFinanceModule({
    app,
    storageRoot: path.join(process.cwd(), 'storage', 'finance'),
    saveDB,
    validateTenant,
    requireRoles,
    getTenantData: (tenantId) => db.tenants?.[tenantId] || null,
    getUsersStore: () => db.users || {},
    getAllTenants: () => db.tenants || {},
    appendSecurityLog: () => {},
    uuidv4,
    normalizeChatPhone,
    findPatientByAnyId,
    patientMatchesDentist: () => true,
    appointmentMatchesDentist: () => true,
    getWhatsAppClient: () => null,
    enqueueWASend: async () => {},
    whatsappTemplateDefault: process.env.WHATSAPP_TEMPLATE_DEFAULT || '',
    jwtSecret: JWT_SECRET
});

Object.values(db.tenants || {}).forEach((tenantData) => financeModule.bootstrapTenant(tenantData));
saveDB();

app.get('/api/health', (req, res) => {
    res.json({
        status: 'ok',
        mode: 'finance-dev',
        port: PORT,
        dbFile: DB_FILE
    });
});

app.listen(PORT, () => {
    console.log(`[finance-dev] rodando em http://localhost:${PORT}`);
});
