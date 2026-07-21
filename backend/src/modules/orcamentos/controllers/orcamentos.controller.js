function createOrcamentosController(options) {
    const service = options.service;

    return {
        list(req, res) {
            try {
                const rows = service.listByPaciente(req, req.params.pacienteId);
                return res.json({ orcamentos: rows });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao listar orcamentos' });
            }
        },

        create(req, res) {
            try {
                const row = service.create(req, req.body || {});
                return res.json({ success: true, orcamento: row });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao criar orcamento' });
            }
        },

        update(req, res) {
            try {
                const row = service.update(req, req.params.id, req.body || {});
                return res.json({ success: true, orcamento: row });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao atualizar orcamento' });
            }
        },

        remove(req, res) {
            try {
                const row = service.remove(req, req.params.id);
                return res.json({ success: true, orcamento: row });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao excluir orcamento' });
            }
        },

        aprovar(req, res) {
            try {
                const result = service.approve(req, req.params.id);
                return res.json({ success: true, ...result });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao aprovar orcamento' });
            }
        },

        reprovar(req, res) {
            try {
                const row = service.reprovar(req, req.params.id, req.body.motivo);
                return res.json({ success: true, orcamento: row });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao reprovar orcamento' });
            }
        }
    };
}

module.exports = {
    createOrcamentosController
};
