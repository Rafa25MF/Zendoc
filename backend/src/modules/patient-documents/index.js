const path = require('path');
const { createPatientDocumentsService } = require('./services/patient-documents.service');
const { createPatientDocumentsController } = require('./controllers/patient-documents.controller');
const { createPatientDocumentsRouter } = require('./routes/patient-documents.routes');

function initPatientDocumentsModule(options) {
    const storageRoot = path.join(process.cwd(), 'storage', 'patient_documents');
    const service = createPatientDocumentsService({ ...options, storageRoot });
    const controller = createPatientDocumentsController({ service });
    const router = createPatientDocumentsRouter({
        controller,
        validateTenant: options.validateTenant,
        requireRoles: options.requireRoles
    });

    if (options.app) options.app.use('/api', router);

    return {
        service,
        controller,
        router,
        bootstrapTenant(tenantData) {
            service.ensureCollections(tenantData);
        }
    };
}

module.exports = {
    initPatientDocumentsModule
};

