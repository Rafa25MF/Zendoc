const { createOrcamentoModel } = require('../models/Orcamento.model');

const STATUS_VALUES = ['rascunho', 'em_aberto', 'aprovado', 'reprovado'];

function createOrcamentosService(options) {
    const uuidv4 = options.uuidv4;
    const saveDB = options.saveDB;
    const findPatientByAnyId = options.findPatientByAnyId;
    const createOportunidadeFromOrcamento = options.createOportunidadeFromOrcamento;

    function ensureCollections(tenantData) {
        if (!tenantData) return;
        if (!Array.isArray(tenantData.orcamentos)) tenantData.orcamentos = [];
        if (!Array.isArray(tenantData.tratamentos)) tenantData.tratamentos = [];
        if (!Array.isArray(tenantData.lancamentosFinanceiros)) tenantData.lancamentosFinanceiros = [];
        if (!Array.isArray(tenantData.oportunidades)) tenantData.oportunidades = [];
        if (!Array.isArray(tenantData.etapas_funil)) tenantData.etapas_funil = [];
    }

    function normalizeItem(item) {
        const raw = item || {};
        return {
            tratamento_nome: String(raw.tratamento_nome || '').trim(),
            plano: String(raw.plano || '').trim(),
            dentes_regiao: String(raw.dentes_regiao || '').trim(),
            dentista: String(raw.dentista || '').trim(),
            valor: Number(raw.valor || 0) || 0
        };
    }

    function computeTotal(itens, desconto) {
        const sum = (Array.isArray(itens) ? itens : []).reduce((acc, item) => acc + (Number(item.valor || 0) || 0), 0);
        const discount = Number(desconto || 0) || 0;
        return Math.max(0, sum - discount);
    }

    function normalizeStatus(value, fallback) {
        const status = String(value || fallback || 'em_aberto').trim().toLowerCase();
        return STATUS_VALUES.includes(status) ? status : 'em_aberto';
    }

    function listByPaciente(req, pacienteId) {
        ensureCollections(req.tenantData);
        return (req.tenantData.orcamentos || [])
            .filter((row) => String(row.paciente_id) === String(pacienteId))
            .sort((a, b) => new Date(b.data || b.createdAt || 0) - new Date(a.data || a.createdAt || 0));
    }

    function create(req, payload) {
        ensureCollections(req.tenantData);
        const patient = findPatientByAnyId(req.tenantData, payload.paciente_id);
        if (!patient) {
            const err = new Error('Paciente nao encontrado');
            err.status = 404;
            throw err;
        }

        const descricao = String(payload.descricao || '').trim();
        if (!descricao) {
            const err = new Error('Descricao obrigatoria');
            err.status = 400;
            throw err;
        }

        const itens = Array.isArray(payload.itens) ? payload.itens.map(normalizeItem) : [];
        const desconto = Number(payload.desconto || 0) || 0;
        const parcelas = Math.max(1, Number(payload.parcelas || 1) || 1);
        const status = normalizeStatus(payload.status, 'em_aberto');
        const data = payload.data ? new Date(payload.data) : new Date();
        const orcamento = {
            id: uuidv4(),
            ...createOrcamentoModel({
                paciente_id: patient.id,
                descricao,
                responsavel: payload.responsavel || '',
                data,
                status,
                itens,
                desconto,
                parcelas
            }),
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        };
        orcamento.valor_total = computeTotal(itens, desconto);
        req.tenantData.orcamentos.unshift(orcamento);
        if (status === 'em_aberto' && typeof createOportunidadeFromOrcamento === 'function') {
            createOportunidadeFromOrcamento(req, orcamento);
        }
        saveDB();
        return orcamento;
    }

    function update(req, id, payload) {
        ensureCollections(req.tenantData);
        const idx = req.tenantData.orcamentos.findIndex((row) => String(row.id) === String(id));
        if (idx === -1) {
            const err = new Error('Orcamento nao encontrado');
            err.status = 404;
            throw err;
        }
        const current = req.tenantData.orcamentos[idx];
        const next = { ...current };

        if (payload.descricao !== undefined) next.descricao = String(payload.descricao || '').trim();
        if (payload.responsavel !== undefined) next.responsavel = String(payload.responsavel || '').trim();
        if (payload.data !== undefined) next.data = payload.data ? new Date(payload.data) : null;
        if (payload.status !== undefined) next.status = normalizeStatus(payload.status, next.status);
        if (payload.parcelas !== undefined) next.parcelas = Math.max(1, Number(payload.parcelas || 1) || 1);
        if (payload.desconto !== undefined) next.desconto = Number(payload.desconto || 0) || 0;
        if (payload.itens !== undefined) next.itens = Array.isArray(payload.itens) ? payload.itens.map(normalizeItem) : [];

        next.valor_total = computeTotal(next.itens, next.desconto);
        next.updatedAt = new Date().toISOString();
        req.tenantData.orcamentos[idx] = next;
        saveDB();
        return next;
    }

    function remove(req, id) {
        ensureCollections(req.tenantData);
        const idx = req.tenantData.orcamentos.findIndex((row) => String(row.id) === String(id));
        if (idx === -1) {
            const err = new Error('Orcamento nao encontrado');
            err.status = 404;
            throw err;
        }
        const removed = req.tenantData.orcamentos.splice(idx, 1)[0];
        saveDB();
        return removed;
    }

    function addMonths(baseDate, months) {
        const date = new Date(baseDate.getTime());
        const currentDay = date.getDate();
        date.setMonth(date.getMonth() + months, 1);
        const lastDay = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
        date.setDate(Math.min(currentDay, lastDay));
        return date;
    }

    function buildTreatmentFromItem(item, pacienteId, orcamentoId) {
        const plano = String(item.plano || '').trim();
        const nome = String(item.tratamento_nome || '').trim();
        const regiao = String(item.dentes_regiao || '').trim();
        const planText = [nome, plano].filter(Boolean).join(' - ');
        const toothNumber = Number(regiao);
        return {
            id: uuidv4(),
            paciente_id: pacienteId,
            orcamento_id: orcamentoId,
            dentista_id: null,
            status: 'pendente',
            especialidade: '',
            plano_tratamento: planText || 'Tratamento do orcamento',
            retorno_recomendado_em: null,
            observacoes_clinicas: regiao ? `Regiao: ${regiao}` : '',
            dente_numero: Number.isFinite(toothNumber) ? toothNumber : null,
            repetir_manutencao: false,
            qtd_repeticoes: null,
            valor_mensalidade: null,
            data_primeira_mensalidade: null,
            valor_total_calculado: null,
            datas_manutencao: [],
            evolucoes: [],
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        };
    }

    function createFinanceEntries(req, orcamento, parcelas) {
        const total = Number(orcamento.valor_total || 0) || 0;
        const count = Math.max(1, Number(parcelas || 1) || 1);
        const per = count > 1 ? Math.round((total / count) * 100) / 100 : total;
        let remaining = total;
        const created = [];
        for (let i = 0; i < count; i += 1) {
            const valor = (i === count - 1) ? remaining : per;
            remaining = Math.max(0, remaining - valor);
            const lancamento = {
                id: uuidv4(),
                paciente_id: orcamento.paciente_id,
                tratamento_id: null,
                orcamento_id: orcamento.id,
                dentista: '',
                plano: '',
                tratamento_nome: orcamento.descricao || 'Orcamento',
                dentes_regiao: '',
                tipo: 'receita',
                valor,
                vencimento: addMonths(new Date(), i),
                data_pagamento: null,
                status: 'pendente',
                observacao: 'Lancamento gerado pelo orcamento aprovado',
                criado_em: new Date().toISOString()
            };
            req.tenantData.lancamentosFinanceiros.push(lancamento);
            created.push(lancamento);
        }
        return created;
    }

    function moveOpportunityToGanho(req, orcamentoId) {
        const etapaGanho = (req.tenantData.etapas_funil || []).find((e) => String(e.tipo || '').toLowerCase() === 'ganho')
            || (req.tenantData.etapas_funil || []).find((e) => String(e.nome || '').toLowerCase() === 'ganho');
        if (!etapaGanho) return null;
        const oportunidade = (req.tenantData.oportunidades || []).find((o) => String(o.orcamento_id) === String(orcamentoId));
        if (!oportunidade) return null;
        oportunidade.etapa_id = etapaGanho.id;
        oportunidade.updatedAt = new Date().toISOString();
        return oportunidade;
    }

    function approve(req, id) {
        ensureCollections(req.tenantData);
        const idx = req.tenantData.orcamentos.findIndex((row) => String(row.id) === String(id));
        if (idx === -1) {
            const err = new Error('Orcamento nao encontrado');
            err.status = 404;
            throw err;
        }
        const current = req.tenantData.orcamentos[idx];
        current.status = 'aprovado';
        current.data_aprovacao = new Date();
        current.updatedAt = new Date().toISOString();

        const treatments = (current.itens || []).map((item) => buildTreatmentFromItem(item, current.paciente_id, current.id));
        req.tenantData.tratamentos.push(...treatments);

        createFinanceEntries(req, current, current.parcelas);
        moveOpportunityToGanho(req, current.id);

        req.tenantData.orcamentos[idx] = current;
        saveDB();
        return { orcamento: current, treatments };
    }

    function reprovar(req, id, motivo) {
        ensureCollections(req.tenantData);
        const idx = req.tenantData.orcamentos.findIndex((row) => String(row.id) === String(id));
        if (idx === -1) {
            const err = new Error('Orcamento nao encontrado');
            err.status = 404;
            throw err;
        }
        const current = req.tenantData.orcamentos[idx];
        current.status = 'reprovado';
        current.motivo_reprovacao = String(motivo || '').trim();
        current.updatedAt = new Date().toISOString();
        req.tenantData.orcamentos[idx] = current;
        saveDB();
        return current;
    }

    return {
        ensureCollections,
        listByPaciente,
        create,
        update,
        remove,
        approve,
        reprovar
    };
}

module.exports = {
    createOrcamentosService
};
