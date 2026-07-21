const path = require('path');
const { LocalEncryptedStorage } = require('./storage/localEncryptedStorage');
const fileSecurityMiddleware = require('./middleware/fileSecurityMiddleware');
const { createFileDocumentsController } = require('./controllers/fileDocumentsController');
const { createFileAiProcessingQueueService } = require('./services/fileAiProcessingQueueService');
const repo = require('./repositories/fileMetadataRepository');

function initFileManagerModule(options) {
    const storageRoot = path.join(options.uploadsDir, 'file-manager');
    const storage = new LocalEncryptedStorage(storageRoot);
    const aiQueue = createFileAiProcessingQueueService({
        getTenantData: options.getTenantData,
        storage,
        saveDB: options.saveDB
    });

    createFileDocumentsController({
        app: options.app,
        storage,
        saveDB: options.saveDB,
        validateTenant: options.validateTenant,
        middleware: fileSecurityMiddleware,
        aiQueue
    });

    function bootstrapTenant(tenantData) {
        repo.ensureCollections(tenantData);
        repo.rebuildIndexes(tenantData);
    }

    return {
        bootstrapTenant
    };
}

module.exports = {
    initFileManagerModule
};
