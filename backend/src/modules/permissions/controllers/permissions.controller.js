function createPermissionsController(options) {
    const service = options.service;

    function bulkAllowAiFiles(req, res) {
        try {
            const allow = req.body.allow === true;
            const count = service.bulkUpdateFileAiAccess(req.tenantData, allow);
            res.json({ success: true, updated: count, allow });
        } catch (error) {
            res.status(400).json({ error: error.message || 'Falha ao atualizar permissoes' });
        }
    }

    return {
        bulkAllowAiFiles
    };
}

module.exports = {
    createPermissionsController
};
