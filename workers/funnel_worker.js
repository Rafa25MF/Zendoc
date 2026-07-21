require('dotenv').config();

const fs = require('fs');
const path = require('path');

const { createFunnelSchedulerService } = require('../backend/src/modules/funnel/services/funnelScheduler.service');
const { WhatsAppProvider } = require('../backend/src/modules/funnel/services/whatsappProvider');

function createFunnelWorker(options) {
    const scheduler = createFunnelSchedulerService({
        uuidv4: options.uuidv4,
        saveDB: options.saveDB,
        aiService: options.aiService,
        conversationService: options.conversationService,
        auditService: options.auditService,
        whatsappProvider: options.whatsappProvider,
        storageRoot: options.storageRoot
    });

    async function processTick() {
        const db = options.getDatabase();
        for (const tenantId of Object.keys(db.tenants || {})) {
            const tenantData = db.tenants[tenantId];
            if (!tenantData || tenantData.active === false) continue;
            if (options.getWhatsAppClient && !options.getWhatsAppClient(tenantId)) continue;
            await scheduler.processDueSends(tenantId, tenantData, new Date());
        }
    }

    return {
        processTick
    };
}

async function runStandalone() {
    const dbFile = process.env.DB_FILE || 'database-multi.json';
    if (!fs.existsSync(dbFile)) {
        console.error('[funnel_worker] DB nao encontrado:', dbFile);
        process.exit(1);
    }
    const db = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
    const whatsappProvider = new WhatsAppProvider({
        getClient: () => null,
        enqueueText: null
    });
    const worker = createFunnelWorker({
        getDatabase: () => db,
        saveDB: () => fs.writeFileSync(dbFile, JSON.stringify(db, null, 2)),
        whatsappProvider,
        storageRoot: path.join(process.cwd(), 'uploads', 'file-manager')
    });
    await worker.processTick();
    console.log('[funnel_worker] tick concluido');
}

if (require.main === module) {
    runStandalone().catch((err) => {
        console.error('[funnel_worker] erro:', err.message);
        process.exit(1);
    });
}

module.exports = {
    createFunnelWorker
};
