function createMaterialsController(options) {
    const service = options.service;

    return {
        list(req, res) {
            try {
                const rows = service.list(req, req.query || {});
                return res.json({ materials: rows });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao listar materiais' });
            }
        },

        create(req, res) {
            try {
                const row = service.create(req, req.body || {});
                return res.json({ success: true, material: row });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao criar material' });
            }
        },

        adjust(req, res) {
            try {
                const result = service.adjust(req, req.params.id, req.body || {});
                return res.json({ success: true, ...result });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao ajustar material' });
            }
        },

        movement(req, res) {
            try {
                const result = service.createMovement(req, req.params.id, req.body || {});
                return res.json({ success: true, ...result });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao registrar movimentacao' });
            }
        },

        report(req, res) {
            try {
                const data = service.report(req, req.query || {});
                return res.json(data);
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao gerar relatorio de materiais' });
            }
        }
    };
}

module.exports = {
    createMaterialsController
};

