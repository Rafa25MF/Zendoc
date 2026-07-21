'use strict';

require('dotenv').config();

const fs = require('fs');
const path = require('path');
const { randomUUID: uuidv4 } = require('crypto');
const { createStockService } = require('../backend/src/modules/stock/services/stock.service');
const { createStockAlertsJob } = require('../backend/src/modules/stock/jobs/alerts.job');

async function run() {
    const dbPath = process.env.MULTI_TENANT_DB_PATH || path.join(process.cwd(), 'database-multi.json');
    if (!fs.existsSync(dbPath)) {
        console.error('Banco multi-tenant não encontrado:', dbPath);
        process.exit(1);
    }
    const raw = fs.readFileSync(dbPath, 'utf8');
    const database = JSON.parse(raw);
    const saveDB = () => fs.writeFileSync(dbPath, JSON.stringify(database, null, 2));
    const stockService = createStockService({ uuidv4, saveDB });
    const runAlerts = createStockAlertsJob(stockService);
    const results = [];

    for (const tenant of Object.values(database.tenants || {})) {
        stockService.ensureCollections(tenant);
        results.push(await runAlerts(tenant));
    }

    console.log(JSON.stringify({ ok: true, results }, null, 2));
}

if (require.main === module) {
    run().catch((error) => {
        console.error('Erro no stock_worker:', error.message);
        process.exit(1);
    });
}

module.exports = { run };

