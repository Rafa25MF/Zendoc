#!/usr/bin/env bash
set -euo pipefail

DB_FILE="${DB_FILE:-database-multi.json}"

node -e "
const fs = require('fs');
const dbFile = process.env.DB_FILE || '${DB_FILE}';
if (!fs.existsSync(dbFile)) {
  console.error('DB nao encontrado:', dbFile);
  process.exit(1);
}
const db = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
db.tenants = db.tenants || {};
Object.values(db.tenants).forEach(td => {
  if (!td) return;
  if (!td.funnelSettings) {
    td.funnelSettings = { allowAiFileRead: false, allowEmojis: true, resumeHours: 24, maxResumeAttempts: 3, dedupeHours: 24 };
  }
  if (!td.funnelPrompt) td.funnelPrompt = { clinicPrompt: '', useUniversal: true };
  if (!Array.isArray(td.funnelTemplates)) td.funnelTemplates = [];
  if (!Array.isArray(td.funnelScheduledSends)) td.funnelScheduledSends = [];
  if (!Array.isArray(td.funnelConversations)) td.funnelConversations = [];
  if (!Array.isArray(td.funnelFileConsents)) td.funnelFileConsents = [];
});
fs.writeFileSync(dbFile, JSON.stringify(db, null, 2));
console.log('Migracao concluida:', dbFile);
"
