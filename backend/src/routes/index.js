const { initFinanceModule } = require('../modules/finance');
const { initSecurityModule } = require('../modules/security');
const { initOdontogramaModule } = require('../modules/odontograma');
const { initReportsModule } = require('../modules/reports');
const { initProfessionalsModule } = require('../modules/professionals');
const { initMaterialsModule } = require('../modules/materials');
const { initStockModule } = require('../modules/stock');
const { initPatientPhotosModule } = require('../modules/patient-photos');
const { initPatientDocumentsModule } = require('../modules/patient-documents');
const { initReviewsModule } = require('../modules/reviews');
const { initAuditModule } = require('../modules/audit');
const { initFunnelModule } = require('../modules/funnel');
const { initVendasModule } = require('../modules/vendas');
const { initOrcamentosModule } = require('../modules/orcamentos');
const { initPermissionsModule } = require('../modules/permissions');
const { createValidateClinicAccess, createValidateClinicAndRole } = require('../middlewares/validateClinicAccess');

function registerBackendRoutes(options) {
    const validateClinicAccess = createValidateClinicAccess();
    const validateClinicAndRole = createValidateClinicAndRole(validateClinicAccess);
    const moduleOptions = {
        ...options,
        validateClinicAccess,
        validateClinicAndRole
    };

    const audit = initAuditModule(moduleOptions);
    const optionsWithAudit = {
        ...moduleOptions,
        auditService: audit.service
    };
    const security = initSecurityModule(optionsWithAudit);
    const finance = initFinanceModule(optionsWithAudit);
    const odontograma = initOdontogramaModule(optionsWithAudit);
    const reports = initReportsModule(optionsWithAudit);
    const professionals = initProfessionalsModule(optionsWithAudit);
    const materials = initMaterialsModule(optionsWithAudit);
    const stock = initStockModule(optionsWithAudit);
    const patientPhotos = initPatientPhotosModule(optionsWithAudit);
    const patientDocuments = initPatientDocumentsModule(optionsWithAudit);
    const reviews = initReviewsModule(optionsWithAudit);
    const permissions = initPermissionsModule(optionsWithAudit);
    const funnel = initFunnelModule({
        ...optionsWithAudit,
        notify: options.notify
    });
    const vendas = initVendasModule(optionsWithAudit);
    const orcamentos = initOrcamentosModule({
        ...optionsWithAudit,
        createOportunidadeFromOrcamento: vendas.service.createOportunidadeFromOrcamento ?
            (req, orcamento) => vendas.service.createOportunidadeFromOrcamento(req, orcamento)
            : null
    });
    return {
        audit,
        security,
        finance,
        odontograma,
        reports,
        professionals,
        materials,
        stock,
        patientPhotos,
        patientDocuments,
        reviews,
        vendas,
        orcamentos,
        permissions,
        funnel
    };
}

module.exports = {
    registerBackendRoutes
};
