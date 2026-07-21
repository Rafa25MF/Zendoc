const { DEFAULT_ETAPAS } = require('../../../seeds/seed-etapas-funil');

function createVendasService(options) {
    const uuidv4 = options.uuidv4;
    const saveDB = options.saveDB;

    function ensureCollections(tenantData) {
        if (!tenantData) return;
        if (!Array.isArray(tenantData.etapas_funil)) tenantData.etapas_funil = [];
        if (!Array.isArray(tenantData.oportunidades)) tenantData.oportunidades = [];
    }

    function ensureDefaultStages(tenantData) {
        ensureCollections(tenantData);
        if (!tenantData.etapas_funil.length) {
            tenantData.etapas_funil = DEFAULT_ETAPAS.map((stage) => ({
                id: uuidv4(),
                ...stage,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString()
            }));
            saveDB();
        }
        return tenantData.etapas_funil;
    }

    function listEtapas(req) {
        ensureCollections(req.tenantData);
        const etapas = req.tenantData.etapas_funil || [];
        return etapas.slice().sort((a, b) => Number(a.ordem || 0) - Number(b.ordem || 0));
    }

    function createEtapa(req, payload) {
        ensureCollections(req.tenantData);
        const nome = String(payload.nome || '').trim();
        if (!nome) {
            const err = new Error('Nome da etapa obrigatorio');
            err.status = 400;
            throw err;
        }
        const etapa = {
            id: uuidv4(),
            nome,
            ordem: Number(payload.ordem || req.tenantData.etapas_funil.length + 1) || 1,
            cor: String(payload.cor || '#3B82F6').trim(),
            tipo: ['normal', 'ganho', 'perdido'].includes(String(payload.tipo || 'normal')) ? String(payload.tipo || 'normal') : 'normal',
            descricao: String(payload.descricao || '').trim(),
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        };
        req.tenantData.etapas_funil.push(etapa);
        saveDB();
        return etapa;
    }

    function updateEtapa(req, id, payload) {
        ensureCollections(req.tenantData);
        const idx = req.tenantData.etapas_funil.findIndex((row) => String(row.id) === String(id));
        if (idx === -1) {
            const err = new Error('Etapa nao encontrada');
            err.status = 404;
            throw err;
        }
        const current = req.tenantData.etapas_funil[idx];
        if (payload.nome !== undefined) current.nome = String(payload.nome || '').trim();
        if (payload.ordem !== undefined) current.ordem = Number(payload.ordem || 0) || 0;
        if (payload.cor !== undefined) current.cor = String(payload.cor || '').trim();
        if (payload.tipo !== undefined && ['normal', 'ganho', 'perdido'].includes(String(payload.tipo))) current.tipo = String(payload.tipo);
        if (payload.descricao !== undefined) current.descricao = String(payload.descricao || '').trim();
        current.updatedAt = new Date().toISOString();
        req.tenantData.etapas_funil[idx] = current;
        saveDB();
        return current;
    }

    function removeEtapa(req, id) {
        ensureCollections(req.tenantData);
        const hasOpp = (req.tenantData.oportunidades || []).some((o) => String(o.etapa_id) === String(id));
        if (hasOpp) {
            const err = new Error('Etapa possui oportunidades vinculadas');
            err.status = 400;
            throw err;
        }
        const idx = req.tenantData.etapas_funil.findIndex((row) => String(row.id) === String(id));
        if (idx === -1) {
            const err = new Error('Etapa nao encontrada');
            err.status = 404;
            throw err;
        }
        const removed = req.tenantData.etapas_funil.splice(idx, 1)[0];
        saveDB();
        return removed;
    }

    function listOportunidades(req) {
        ensureCollections(req.tenantData);
        return req.tenantData.oportunidades || [];
    }

    function createOportunidade(req, payload) {
        ensureCollections(req.tenantData);
        const paciente_id = payload.paciente_id || null;
        const etapa_id = payload.etapa_id || null;
        if (!paciente_id) {
            const err = new Error('Paciente obrigatorio');
            err.status = 400;
            throw err;
        }
        if (!etapa_id) {
            const err = new Error('Etapa obrigatoria');
            err.status = 400;
            throw err;
        }
        const oportunidade = {
            id: uuidv4(),
            paciente_id,
            orcamento_id: payload.orcamento_id || null,
            etapa_id,
            valor: Number(payload.valor || 0) || 0,
            data_criacao: new Date().toISOString(),
            data_atualizacao: new Date().toISOString(),
            observacao: String(payload.observacao || '').trim(),
            origem: ['orcamento', 'manual', 'novo_paciente'].includes(String(payload.origem || 'manual')) ? String(payload.origem || 'manual') : 'manual'
        };
        req.tenantData.oportunidades.push(oportunidade);
        saveDB();
        return oportunidade;
    }

    function moveOportunidade(req, id, payload) {
        ensureCollections(req.tenantData);
        const idx = req.tenantData.oportunidades.findIndex((row) => String(row.id) === String(id));
        if (idx === -1) {
            const err = new Error('Oportunidade nao encontrada');
            err.status = 404;
            throw err;
        }
        const etapa_id = payload.etapa_id || payload;
        const etapa = (req.tenantData.etapas_funil || []).find((row) => String(row.id) === String(etapa_id));
        if (!etapa) {
            const err = new Error('Etapa nao encontrada');
            err.status = 404;
            throw err;
        }
        const current = req.tenantData.oportunidades[idx];
        current.etapa_id = etapa_id;
        if (payload.observacao !== undefined) {
            current.observacao = String(payload.observacao || '').trim();
        }
        current.data_atualizacao = new Date().toISOString();
        req.tenantData.oportunidades[idx] = current;
        saveDB();
        return current;
    }

    function createOportunidadeFromOrcamento(req, orcamento) {
        ensureCollections(req.tenantData);
        const etapaEmAberto = (req.tenantData.etapas_funil || []).find((e) => String(e.nome || '').toLowerCase() === 'em aberto')
            || (req.tenantData.etapas_funil || []).find((e) => String(e.tipo || '').toLowerCase() === 'normal');
        if (!etapaEmAberto) return null;
        const exists = (req.tenantData.oportunidades || []).some((o) => String(o.orcamento_id) === String(orcamento.id));
        if (exists) return null;
        const oportunidade = {
            id: uuidv4(),
            paciente_id: orcamento.paciente_id,
            orcamento_id: orcamento.id,
            etapa_id: etapaEmAberto.id,
            valor: Number(orcamento.valor_total || 0) || 0,
            data_criacao: new Date().toISOString(),
            data_atualizacao: new Date().toISOString(),
            observacao: '',
            origem: 'orcamento'
        };
        req.tenantData.oportunidades.push(oportunidade);
        saveDB();
        return oportunidade;
    }

    return {
        ensureCollections,
        ensureDefaultStages,
        listEtapas,
        createEtapa,
        updateEtapa,
        removeEtapa,
        listOportunidades,
        createOportunidade,
        moveOportunidade,
        createOportunidadeFromOrcamento
    };
}

module.exports = {
    createVendasService
};
