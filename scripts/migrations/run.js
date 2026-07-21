/* eslint-disable no-console */
const fs = require('fs');
const path = require('path');

const ROOT = process.cwd();
const MIGRATIONS_DIR = path.join(ROOT, 'scripts', 'migrations');
const STATE_FILE = path.join(ROOT, 'storage', 'migrations.json');

function loadDb() {
    const dbFile = process.env.DB_FILE || 'database-multi.json';
    if (!fs.existsSync(dbFile)) return { dbFile, db: { tenants: {} } };
    return { dbFile, db: JSON.parse(fs.readFileSync(dbFile, 'utf8')) };
}

function saveDb(dbFile, db) {
    fs.writeFileSync(dbFile, JSON.stringify(db, null, 2));
}

function loadState() {
    if (!fs.existsSync(STATE_FILE)) return { applied: [] };
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
}

function saveState(state) {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

function listMigrations() {
    if (!fs.existsSync(MIGRATIONS_DIR)) return [];
    return fs.readdirSync(MIGRATIONS_DIR)
        .filter((f) => f.endsWith('.js'))
        .sort()
        .map((f) => require(path.join(MIGRATIONS_DIR, f)));
}

async function run(direction = 'up', count = 1) {
    const state = loadState();
    const migrations = listMigrations();
    const pending = migrations.filter((m) => !state.applied.includes(m.id));
    if (direction === 'up') {
        const toRun = pending.slice(0, count);
        for (const mig of toRun) {
            const { dbFile, db } = loadDb();
            if (typeof mig.up === 'function') await mig.up({ db, saveDb: () => saveDb(dbFile, db) });
            state.applied.push(mig.id);
            saveState(state);
            console.log('Aplicada:', mig.id);
        }
    } else {
        const toRun = state.applied.slice(-count).reverse();
        for (const id of toRun) {
            const mig = migrations.find((m) => m.id === id);
            if (!mig || typeof mig.down !== 'function') continue;
            const { dbFile, db } = loadDb();
            await mig.down({ db, saveDb: () => saveDb(dbFile, db) });
            state.applied = state.applied.filter((item) => item !== id);
            saveState(state);
            console.log('Rollback:', id);
        }
    }
}

const direction = process.argv[2] || 'up';
const count = Number(process.argv[3] || 1);
run(direction, count).catch((err) => {
    console.error('Erro em migrations:', err.message);
    process.exit(1);
});
