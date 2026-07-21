function createVendasController(options) {
    const service = options.service;
    const getPatientByAnyId = options.findPatientByAnyId;

    return {
        listEtapas(req, res) {
            try {
                const rows = service.listEtapas(req);
                return res.json({ etapas: rows });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao listar etapas' });
            }
        },

        createEtapa(req, res) {
            try {
                const row = service.createEtapa(req, req.body || {});
                return res.json({ success: true, etapa: row });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao criar etapa' });
            }
        },

        updateEtapa(req, res) {
            try {
                const row = service.updateEtapa(req, req.params.id, req.body || {});
                return res.json({ success: true, etapa: row });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao atualizar etapa' });
            }
        },

        removeEtapa(req, res) {
            try {
                const row = service.removeEtapa(req, req.params.id);
                return res.json({ success: true, etapa: row });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao excluir etapa' });
            }
        },

        listOportunidades(req, res) {
            try {
                const rows = service.listOportunidades(req);
                const patientMap = new Map((req.tenantData.patients || []).map((p) => [String(p.id), p]));
                const etapaMap = new Map((req.tenantData.etapas_funil || []).map((e) => [String(e.id), e]));
                const orcamentoMap = new Map((req.tenantData.orcamentos || []).map((o) => [String(o.id), o]));
                const enriched = rows.map((row) => ({
                    ...row,
                    paciente: patientMap.get(String(row.paciente_id)) || null,
                    etapa: etapaMap.get(String(row.etapa_id)) || null,
                    orcamento: orcamentoMap.get(String(row.orcamento_id)) || null,
                    dentista: row.dentista || orcamentoMap.get(String(row.orcamento_id)).responsavel || ''
                }));
                return res.json({ oportunidades: enriched });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao listar oportunidades' });
            }
        },

        createOportunidade(req, res) {
            try {
                if (!getPatientByAnyId(req.tenantData, req.body.paciente_id)) {
                    return res.status(404).json({ error: 'Paciente nao encontrado' });
                }
                const row = service.createOportunidade(req, req.body || {});
                return res.json({ success: true, oportunidade: row });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao criar oportunidade' });
            }
        },

        moveOportunidade(req, res) {
            try {
                const row = service.moveOportunidade(req, req.params.id, req.body || {});
                return res.json({ success: true, oportunidade: row });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao mover oportunidade' });
            }
        }
    };
}

module.exports = {
    createVendasController
};
