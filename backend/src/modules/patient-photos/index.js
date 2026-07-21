const path = require('path');
const { createPatientPhotosService } = require('./services/patient-photos.service');
const { createPatientPhotosController } = require('./controllers/patient-photos.controller');
const { createPatientPhotosRouter } = require('./routes/patient-photos.routes');

function initPatientPhotosModule(options) {
    const storageRoot = path.join(process.cwd(), 'storage', 'patient_photos');
    const service = createPatientPhotosService({ ...options, storageRoot });
    const controller = createPatientPhotosController({ service });
    const router = createPatientPhotosRouter({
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
    initPatientPhotosModule
};

