#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const DB_FILE = process.env.DB_FILE || path.join(process.cwd(), 'database-multi.json');

function runMigration() {
    if (!fs.existsSync(DB_FILE)) {
        console.error('DB nao encontrada:', DB_FILE);
        process.exit(1);
    }
    const db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    const tenants = db.tenants || {};

    Object.values(tenants).forEach((tenant) => {
        if (!tenant || typeof tenant !== 'object') return;
        if (!Array.isArray(tenant.reviews)) tenant.reviews = [];
        tenant.reviews = tenant.reviews.map((review) => ({
            consent: false,
            consent_at: null,
            consent_ip: null,
            consent_user_agent: '',
            anonymized_at: null,
            anonymized_by: null,
            deleted_by: null,
            ...review
        }));

        if (!Array.isArray(tenant.reviewsIndexes)) tenant.reviewsIndexes = [];
        const requiredIndexes = [
            { name: 'reviews_clinica_target_created', fields: { clinica_id: 1, target_id: 1, created_at: -1 } },
            { name: 'reviewtokens_hash_expires', fields: { token_hash: 1, expires_at: 1 }, ttl: true },
            { name: 'auditlogs_clinic_created', fields: { clinic_id: 1, created_at: -1 } }
        ];
        requiredIndexes.forEach((idx) => {
            if (!tenant.reviewsIndexes.find((row) => row.name === idx.name)) {
                tenant.reviewsIndexes.push(idx);
            }
        });
    });

    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
    console.log('Migration concluida: consent fields + review indexes metadata');
}

runMigration();
