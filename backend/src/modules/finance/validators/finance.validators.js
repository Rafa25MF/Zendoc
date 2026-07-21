class FinanceValidationError extends Error {
    constructor(message, status = 400, details = null) {
        super(message);
        this.name = 'FinanceValidationError';
        this.status = status;
        this.details = details;
    }
}

const PERIOD_MAP = {
    today: 0,
    '7d': 7,
    '30d': 30,
    '3m': 90,
    '6m': 180
};

function roundCurrency(value) {
    return Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;
}

function ensureString(value, fieldName, options = {}) {
    const normalized = String(value || '').trim();
    if (!normalized && options.required !== false) {
        throw new FinanceValidationError(`${fieldName} obrigatorio`);
    }
    if (options.maxLength && normalized.length > options.maxLength) {
        throw new FinanceValidationError(`${fieldName} excede o limite permitido`);
    }
    return normalized;
}

function ensureNumber(value, fieldName, options = {}) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) {
        throw new FinanceValidationError(`${fieldName} invalido`);
    }
    if (options.min !== undefined && numeric < options.min) {
        throw new FinanceValidationError(`${fieldName} deve ser maior ou igual a ${options.min}`);
    }
    if (options.max !== undefined && numeric > options.max) {
        throw new FinanceValidationError(`${fieldName} deve ser menor ou igual a ${options.max}`);
    }
    return roundCurrency(numeric);
}

function ensureInteger(value, fieldName, options = {}) {
    const numeric = Number(value);
    if (!Number.isInteger(numeric)) {
        throw new FinanceValidationError(`${fieldName} deve ser inteiro`);
    }
    if (options.min !== undefined && numeric < options.min) {
        throw new FinanceValidationError(`${fieldName} deve ser maior ou igual a ${options.min}`);
    }
    if (options.max !== undefined && numeric > options.max) {
        throw new FinanceValidationError(`${fieldName} deve ser menor ou igual a ${options.max}`);
    }
    return numeric;
}

function ensureDate(value, fieldName) {
    if (!value) {
        throw new FinanceValidationError(`${fieldName} obrigatoria`);
    }
    const parsed = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(parsed.getTime())) {
        throw new FinanceValidationError(`${fieldName} invalida`);
    }
    return parsed;
}

function normalizeFormaPagamento(value, required = true) {
    const normalized = String(value || '').trim().toLowerCase();
    if (!normalized && required) {
        throw new FinanceValidationError('forma_pagamento obrigatoria');
    }
    return normalized;
}

function normalizeStatus(value, allowed, fieldName) {
    const normalized = String(value || '').trim().toLowerCase();
    if (!allowed.includes(normalized)) {
        throw new FinanceValidationError(`${fieldName} invalido`);
    }
    return normalized;
}

function parsePeriod(rawPeriod) {
    const key = String(rawPeriod || '30d').trim().toLowerCase();
    if (!(key in PERIOD_MAP)) {
        throw new FinanceValidationError('period invalido');
    }
    const now = new Date();
    const end = new Date(now);
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    if (PERIOD_MAP[key] > 0) start.setDate(start.getDate() - PERIOD_MAP[key]);
    return {
        key,
        days: PERIOD_MAP[key],
        start,
        end
    };
}

function validateCreateTratamentoPayload(payload) {
    const data = payload || {};
    const pacienteId = ensureString(data.paciente_id || data.pacienteId, 'paciente_id');
    const tratamentoId = ensureString(data.tratamento_id || data.tratamentoId || '', 'tratamento_id', { required: false });
    const descricao = ensureString(data.descricao || data.description, 'descricao');
    const valorTotal = ensureNumber(data.valor_total, 'valor_total', { min: 0.01 });
    const entrada = data.entrada === undefined || data.entrada === null || data.entrada === '' ?
         0
        : ensureNumber(data.entrada, 'entrada', { min: 0 });
    const numParcelas = ensureInteger(data.num_parcelas, 'num_parcelas', { min: 1, max: 120 });
    const dataPrimeiraParcela = ensureDate(data.data_primeira_parcela, 'data_primeira_parcela');
    const formaPagamento = normalizeFormaPagamento(data.forma_pagamento || data.formaPagamento, true);

    if (entrada > valorTotal) {
        throw new FinanceValidationError('entrada nao pode ser maior que valor_total');
    }

    return {
        paciente_id: pacienteId,
        tratamento_id: tratamentoId || null,
        descricao,
        valor_total: valorTotal,
        entrada,
        num_parcelas: numParcelas,
        data_primeira_parcela: dataPrimeiraParcela,
        forma_pagamento: formaPagamento
    };
}

function validatePaymentPayload(payload) {
    const data = payload || {};
    const valor = ensureNumber(data.valor, 'valor', { min: 0.01 });
    const formaPagamento = normalizeFormaPagamento(data.forma_pagamento || data.formaPagamento, true);
    const comprovanteBase64 = String(data.comprovante_base64 || '').trim();
    return {
        valor,
        forma_pagamento: formaPagamento,
        comprovante_base64: comprovanteBase64 || null,
        transacao_gateway: ensureString(data.transacao_gateway || '', 'transacao_gateway', { required: false }),
        observacoes: ensureString(data.observacoes || '', 'observacoes', { required: false })
    };
}

function validatePartialPaymentPayload(payload) {
    const normalized = validatePaymentPayload(payload);
    return normalized;
}

function validateRefundPayload(payload) {
    const data = payload || {};
    return {
        passwordHash: ensureString(data.passwordHash || data.password_hash, 'passwordHash'),
        motivo: ensureString(data.motivo || 'Estorno manual', 'motivo')
    };
}

function validateDespesaPayload(payload) {
    const data = payload || {};
    return {
        descricao: ensureString(data.descricao, 'descricao'),
        categoria: ensureString(data.categoria || '', 'categoria', { required: false }),
        valor: ensureNumber(data.valor, 'valor', { min: 0.01 }),
        data_vencimento: ensureDate(data.data_vencimento, 'data_vencimento'),
        status: normalizeStatus(data.status || 'pendente', ['pendente', 'pago'], 'status'),
        recorrente: data.recorrente === true || String(data.recorrente || '').toLowerCase() === 'true',
        observacoes: ensureString(data.observacoes || '', 'observacoes', { required: false }),
        data_pagamento: data.data_pagamento ? ensureDate(data.data_pagamento, 'data_pagamento') : null
    };
}

function validateNotifyPayload(payload) {
    const data = payload || {};
    return {
        template: ensureString(data.template || '', 'template', { required: false }),
        pix_link: ensureString(data.pix_link || data.pixLink || '', 'pix_link', { required: false }),
        qr_code: ensureString(data.qr_code || data.qrCode || '', 'qr_code', { required: false })
    };
}

function validateConciliationPayload(payload) {
    const data = payload || {};
    const fileName = ensureString(data.file_name || data.fileName || '', 'file_name', { required: false });
    const fileContentBase64 = ensureString(data.file_content_base64 || data.fileContentBase64 || '', 'file_content_base64', { required: false });
    const rawContent = ensureString(data.file_content || data.content || '', 'file_content', { required: false });
    if (!fileName && !fileContentBase64 && !rawContent) {
        throw new FinanceValidationError('Arquivo de conciliacao obrigatorio');
    }
    return {
        file_name: fileName || 'conciliation.csv',
        file_content_base64: fileContentBase64 || null,
        file_content: rawContent || null
    };
}

module.exports = {
    FinanceValidationError,
    PERIOD_MAP,
    ensureString,
    ensureNumber,
    ensureInteger,
    ensureDate,
    normalizeFormaPagamento,
    parsePeriod,
    roundCurrency,
    validateCreateTratamentoPayload,
    validatePaymentPayload,
    validatePartialPaymentPayload,
    validateRefundPayload,
    validateDespesaPayload,
    validateNotifyPayload,
    validateConciliationPayload
};
