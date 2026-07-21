'use strict';

// Backfill whatsappConfigured in JSON DB (database-multi.json)
const fs = require('fs');
const path = require('path');

const rawDbFile = process.env.DB_FILE || 'database-multi.json';
const dbFile = path.isAbsolute(rawDbFile) ? rawDbFile : path.join(__dirname, '..', rawDbFile);

if (!fs.existsSync(dbFile)) {
    console.error('[whatsappConfigured] DB file not found:', dbFile);
    process.exit(1);
}

const data = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
const tenants = data.tenants || {};
const sessions = data.whatsappSessions || {};

let updated = 0;
Object.keys(tenants).forEach((tenantId) => {
    const td = tenants[tenantId];
    if (!td || typeof td !== 'object') return;
    if (td.whatsappConfigured === false) return;
    const clinicId = td.clinicId || `clinica-${tenantId}`;
    const session = sessions[clinicId] || {};
    const configured = !!(td.waActivationDate || session.numero);
    if (td.whatsappConfigured !== configured) {
        td.whatsappConfigured = configured;
        updated += 1;
    }
});

fs.writeFileSync(dbFile, JSON.stringify(data, null, 2));
console.log(`[whatsappConfigured] Updated ${updated} tenant(s) in ${dbFile}`);
