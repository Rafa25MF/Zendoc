const fs = require('fs');
const path = require('path');

function readJson(filePath, fallback) {
    try {
        if (!fs.existsSync(filePath)) return fallback;
        return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (_) {
        return fallback;
    }
}

function writeJson(filePath, value) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(value, null, 2));
}

function updateHistory(historyPath, record) {
    const rows = readJson(historyPath, []);
    rows.unshift(record);
    writeJson(historyPath, rows.slice(0, 5000));
}

function loadRegistry(registryPath) {
    return readJson(registryPath, []);
}

function saveRegistry(registryPath, rows) {
    writeJson(registryPath, rows);
}

function appendRegistry(registryPath, row) {
    const rows = loadRegistry(registryPath);
    rows.unshift(row);
    saveRegistry(registryPath, rows.slice(0, 200000));
}

function appendAudit(auditPath, row) {
    const rows = readJson(auditPath, []);
    rows.unshift(row);
    writeJson(auditPath, rows.slice(0, 300000));
    try {
        const dbFile = process.env.DB_FILE || path.join(process.cwd(), 'database-multi.json');
        if (fs.existsSync(dbFile)) {
            const db = readJson(dbFile, {});
            if (!Array.isArray(db.audit_logs)) db.audit_logs = [];
            db.audit_logs.unshift(row);
            if (db.audit_logs.length > 500000) db.audit_logs = db.audit_logs.slice(0, 500000);
            writeJson(dbFile, db);
        }
    } catch (_) {}
}

module.exports = {
    readJson,
    writeJson,
    updateHistory,
    loadRegistry,
    saveRegistry,
    appendRegistry,
    appendAudit
};


