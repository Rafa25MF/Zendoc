const path = require('path');
const fileRepo = require(path.join(process.cwd(), 'modules', 'file-manager', 'repositories', 'fileMetadataRepository'));

function createPermissionsService(options) {
    const saveDB = options.saveDB || (() => {});
    const auditService = options.auditService;

    function bulkUpdateFileAiAccess(tenantData, allow) {
        fileRepo.ensureCollections(tenantData);
        let count = 0;
        (tenantData.fileDocuments || []).forEach((doc) => {
            if (!doc || doc.status === 'excluido_logico') return;
            doc.permitir_acesso_ia = allow === true;
            doc.updatedAt = new Date().toISOString();
            count += 1;
        });
        saveDB();
        auditService.create?.('permissions_bulk_ai_access', {
            tenantData,
            target: { type: 'clinic', id: tenantData.clinicId || null },
            after: { allowAiFileRead: allow === true, total: count }
        });
        return count;
    }

    return {
        bulkUpdateFileAiAccess
    };
}

module.exports = {
    createPermissionsService
};

