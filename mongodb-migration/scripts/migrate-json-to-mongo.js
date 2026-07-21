'use strict';
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

const DB_FILE = process.env.DB_FILE || 'database-multi.json';
const MONGODB_URI = process.env.MONGODB_URI;
const dryRun = process.argv.includes('--dry-run');

async function main() {
    if (!MONGODB_URI) {
        console.error('[migrate] MONGODB_URI nao definido');
        process.exit(1);
    }
    const filePath = path.isAbsolute(DB_FILE) ? DB_FILE : path.join(process.cwd(), DB_FILE);
    if (!fs.existsSync(filePath)) {
        console.error('[migrate] DB file nao encontrado:', filePath);
        process.exit(1);
    }
    const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const tenants = Object.keys(data?.tenants || {}).length;
    console.log(`[migrate] JSON carregado: ${tenants} tenants`);
    if (dryRun) {
        console.log('[migrate] Dry-run: nenhuma escrita no Mongo');
        process.exit(0);
    }

    await mongoose.connect(MONGODB_URI);
    const col = mongoose.connection.db.collection('multi_tenant_db');
    await col.updateOne(
        { _id: 'primary' },
        { $set: { data, migratedAt: new Date().toISOString(), source: filePath } },
        { upsert: true }
    );
    console.log('[migrate] Snapshot gravado no Mongo');
    await mongoose.disconnect();
}

main().catch((e) => {
    console.error('[migrate] Falha:', e.message);
    process.exit(1);
});
