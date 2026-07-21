function createProfessionalsController(options) {
    const service = options.service;

    return {
        list(req, res) {
            try {
                const rows = service.list(req);
                return res.json({ professionals: rows });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao listar profissionais' });
            }
        },

        getById(req, res) {
            try {
                const row = service.getById(req, req.params.id);
                if (!row) return res.status(404).json({ error: 'Profissional nao encontrado' });
                return res.json({ professional: row });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao carregar profissional' });
            }
        },

        create(req, res) {
            try {
                const row = service.create(req, req.body || {});
                return res.json({ success: true, professional: row });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao criar profissional' });
            }
        },

        update(req, res) {
            try {
                const row = service.update(req, req.params.id, req.body || {});
                return res.json({ success: true, professional: row });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao atualizar profissional' });
            }
        },

        remove(req, res) {
            try {
                service.softDelete(req, req.params.id);
                return res.json({ success: true });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao desativar profissional' });
            }
        }
    };
}

module.exports = {
    createProfessionalsController
};

