'use strict';
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

const DB_FILE = process.env.DB_FILE || 'database-multi.json';
const MONGODB_URI = process.env.MONGODB_URI;

async function main() {
    if (!MONGODB_URI) {
        console.error('[validate] MONGODB_URI nao definido');
        process.exit(1);
    }
    const filePath = path.isAbsolute(DB_FILE) ? DB_FILE : path.join(process.cwd(), DB_FILE);
    if (!fs.existsSync(filePath)) {
        console.error('[validate] DB file nao encontrado:', filePath);
        process.exit(1);
    }
    const json = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const jsonTenants = Object.keys(json?.tenants || {}).length;

    await mongoose.connect(MONGODB_URI);
    const col = mongoose.connection.db.collection('multi_tenant_db');
    const doc = await col.findOne({ _id: 'primary' });
    await mongoose.disconnect();

    if (!doc?.data) {
        console.error('[validate] Snapshot nao encontrado no Mongo');
        process.exit(1);
    }
    const mongoTenants = Object.keys(doc.data?.tenants || {}).length;
    const ok = jsonTenants === mongoTenants;

    console.log(`[validate] JSON tenants: ${jsonTenants} | Mongo tenants: ${mongoTenants}`);
    if (!ok) {
        console.error('[validate] Divergencia encontrada');
        process.exit(1);
    }
    console.log('[validate] OK');
}

main().catch((e) => {
    console.error('[validate] Falha:', e.message);
    process.exit(1);
});
