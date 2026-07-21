#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const DB_FILE = process.env.DB_FILE || path.join(process.cwd(), 'database-multi.json');

function randomId(prefix) {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

function seed() {
  const db = fs.existsSync(DB_FILE) ? JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) : { tenants: {} };
  if (!db.tenants) db.tenants = {};

  const tenantId = 'seed-clinic-lgpd';
  if (!db.tenants[tenantId]) {
    db.tenants[tenantId] = {
      tenantId,
      clinicId: 'clinic-seed-lgpd',
      clinicName: 'Clinic Seed LGPD',
      employees: [{ id: 'dent-seed-1', name: 'Dra Seed', role: 'dentista', active: true }],
      reviews: [],
      ratingSummaries: [],
      reviewTokens: [],
      reviewAuditLogs: [],
      reviewSettings: { qrcode_default_ttl_days: 30, show_stars_on_profiles: true, notify_employee_on_review: false, show_logo_on_review_page: false, review_page_logo_url: '' },
      patients: [{ id: 'pat-seed-1', name: 'Paciente Seed', phone: '11999999999', active: true }],
      appointments: []
    };
  }

  const tenant = db.tenants[tenantId];
  tenant.reviews.push({
    id: randomId('review'),
    clinica_id: tenant.clinicId,
    target_type: 'dentista',
    target_id: 'dent-seed-1',
    rating: 5,
    comment: 'Excelente atendimento',
    author_name: 'Paciente Seed',
    anonymous: false,
    consent: true,
    consent_at: new Date().toISOString(),
    consent_ip: '127.0.0.1',
    consent_user_agent: 'seed-script',
    verified: true,
    status: 'published',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  });

  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
  console.log('Seed LGPD/reviews aplicada em', DB_FILE);
}

seed();
