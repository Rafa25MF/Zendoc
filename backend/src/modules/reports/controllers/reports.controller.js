function createReportsController(options) {
    const service = options.service;

    return {
        summary(req, res) {
            try {
                return res.json(service.summary(req, req.query || {}));
            } catch (error) {
                return res.status(500).json({ error: error.message || 'Erro no resumo' });
            }
        },

        procedures(req, res) {
            try {
                return res.json(service.procedures(req, req.query || {}));
            } catch (error) {
                return res.status(500).json({ error: error.message || 'Erro no ranking de procedimentos' });
            }
        },

        dentists(req, res) {
            try {
                return res.json(service.dentists(req, req.query || {}));
            } catch (error) {
                return res.status(500).json({ error: error.message || 'Erro no relatorio por dentista' });
            }
        },

        topPatients(req, res) {
            try {
                return res.json(service.topPatients(req, req.query || {}));
            } catch (error) {
                return res.status(500).json({ error: error.message || 'Erro no ranking de pacientes' });
            }
        },

        vendasProfissionais(req, res) {
            try {
                return res.json(service.vendasPorProfissional(req, req.query || {}));
            } catch (error) {
                return res.status(500).json({ error: error.message || 'Erro no relatorio por profissional' });
            }
        },

        vendasPlanos(req, res) {
            try {
                return res.json(service.vendasPorPlanos(req, req.query || {}));
            } catch (error) {
                return res.status(500).json({ error: error.message || 'Erro no relatorio por plano' });
            }
        },

        vendasTratamentos(req, res) {
            try {
                return res.json(service.vendasPorTratamentos(req, req.query || {}));
            } catch (error) {
                return res.status(500).json({ error: error.message || 'Erro no relatorio por tratamento' });
            }
        },

        vendasTratamentosDetalhe(req, res) {
            try {
                return res.json(service.vendasTratamentoDetalhe(req, req.query || {}, req.params.nome));
            } catch (error) {
                return res.status(500).json({ error: error.message || 'Erro no detalhe de tratamento' });
            }
        },

        vendasEspecialidades(req, res) {
            try {
                return res.json(service.vendasPorEspecialidades(req, req.query || {}));
            } catch (error) {
                return res.status(500).json({ error: error.message || 'Erro no relatorio por especialidade' });
            }
        },

        financeiroResumo(req, res) {
            try {
                return res.json(service.financeSummary(req, req.query || {}));
            } catch (error) {
                return res.status(500).json({ error: error.message || 'Erro no resumo financeiro' });
            }
        },

        pacientesResumo(req, res) {
            try {
                return res.json(service.patientsSummary(req));
            } catch (error) {
                return res.status(500).json({ error: error.message || 'Erro no resumo de pacientes' });
            }
        }
    };
}

module.exports = {
    createReportsController
};

