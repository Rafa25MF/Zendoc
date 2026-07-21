const fs = require('fs');

const DB_FILE = process.env.DB_FILE || 'database-multi.json';
const dryRun = process.argv.includes('--dry-run');

function loadDB() {
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    return JSON.parse(raw);
}

function saveDB(db) {
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), 'utf8');
}

function run() {
    const db = loadDB();
    let touched = 0;
    Object.values(db.tenants || {}).forEach((tenant) => {
        if (!tenant || typeof tenant !== 'object') return;
        if (!Array.isArray(tenant.reviews)) return;
        tenant.reviews.forEach((review) => {
            let changed = false;
            if (!Array.isArray(review.moderation_logs)) { review.moderation_logs = []; changed = true; }
            if (review.response_note === undefined) { review.response_note = ''; changed = true; }
            if (review.response_public === undefined) { review.response_public = true; changed = true; }
            if (review.reviewed_at === undefined) { review.reviewed_at = null; changed = true; }
            if (changed) touched += 1;
        });
        if (!Array.isArray(tenant.reviewModerationLogs)) tenant.reviewModerationLogs = [];
    });
    if (!dryRun) saveDB(db);
    return { touched, dryRun };
}

const result = run();
console.log(`[migration:addReviewModerationFields] touched=${result.touched} dryRun=${result.dryRun}`);
