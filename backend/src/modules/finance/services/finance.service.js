const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ContaReceber = require('../models/ContaReceber.model');
const Parcela = require('../models/Parcela.model');
const Pagamento = require('../models/Pagamento.model');
const Despesa = require('../models/Despesa.model');
const FinanceLog = require('../models/FinanceLog.model');
const {
    FinanceValidationError,
    parsePeriod,
    roundCurrency,
    validateCreateTratamentoPayload,
    validatePaymentPayload,
    validatePartialPaymentPayload,
    validateRefundPayload,
    validateDespesaPayload,
    validateNotifyPayload,
    validateConciliationPayload
} = require('../validators/finance.validators');

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
const STORAGE_PROTOCOL = 'storage://finance/';

function createFinanceService(options) {
    const storageRoot = path.resolve(options.storageRoot || path.join(process.cwd(), 'storage', 'finance'));
    const fileSecret = String(options.fileSecret || options.jwtSecret || 'zendoc-finance-storage-secret');
    fs.mkdirSync(storageRoot, { recursive: true });

    function nowDate() {
        return new Date();
    }

    function toIsoDate(value) {
        const parsed = value instanceof Date ? value : new Date(value);
        return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString();
    }

    function toBrDate(value) {
        const parsed = value instanceof Date ? value : new Date(value);
        if (Number.isNaN(parsed.getTime())) return '-';
        return parsed.toLocaleDateString('pt-BR');
    }

    function toBrDateTime(value) {
        const parsed = value instanceof Date ? value : new Date(value);
        if (Number.isNaN(parsed.getTime())) return '-';
        return parsed.toLocaleString('pt-BR');
    }

    function escapePdfText(text) {
        return String(text || '')
            .replace(/\\/g, '\\\\')
            .replace(/\(/g, '\\(')
            .replace(/\)/g, '\\)');
    }

    function buildSimplePdfBuffer(lines) {
        const safeLines = Array.isArray(lines) ? lines : [];
        const body = [
            'BT',
            '/F1 18 Tf',
            '50 790 Td',
            `(${escapePdfText(safeLines[0] || 'Recibo')}) Tj`,
            '/F1 11 Tf'
        ];

        safeLines.slice(1).forEach((line) => {
            body.push(`0 -18 Td (${escapePdfText(line)}) Tj`);
        });
        body.push('ET');

        const content = body.join('\n');
        const objects = [
            '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
            '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
            '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj',
            `4 0 obj << /Length ${Buffer.byteLength(content, 'utf8')} >> stream\n${content}\nendstream endobj`,
            '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj'
        ];

        let pdf = '%PDF-1.4\n';
        const offsets = [0];
        objects.forEach((obj) => {
            offsets.push(Buffer.byteLength(pdf, 'utf8'));
            pdf += `${obj}\n`;
        });
        const xrefStart = Buffer.byteLength(pdf, 'utf8');
        pdf += `xref\n0 ${objects.length + 1}\n`;
        pdf += '0000000000 65535 f \n';
        offsets.slice(1).forEach((offset) => {
            pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
        });
        pdf += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`;
        return Buffer.from(pdf, 'utf8');
    }

    function stableStringify(value) {
        if (value === null || value === undefined) return '';
        if (typeof value !== 'object') return String(value);
        try {
            return JSON.stringify(value, Object.keys(value).sort());
        } catch (error) {
            return JSON.stringify(value);
        }
    }

    function hmac(value) {
        return crypto.createHmac('sha256', fileSecret).update(String(value || '')).digest('hex');
    }

    function startOfDay(value) {
        const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
        date.setHours(0, 0, 0, 0);
        return date;
    }

    function endOfDay(value) {
        const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
        date.setHours(23, 59, 59, 999);
        return date;
    }

    function addMonths(baseDate, months) {
        const date = new Date(baseDate.getTime());
        const currentDay = date.getDate();
        date.setMonth(date.getMonth() + months, 1);
        const lastDay = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
        date.setDate(Math.min(currentDay, lastDay));
        return date;
    }

    function isDateWithin(dateValue, range) {
        const date = dateValue instanceof Date ? dateValue : new Date(dateValue);
        if (Number.isNaN(date.getTime())) return false;
        return date >= range.start && date <= range.end;
    }

    function inferExtensionFromMime(mimeType, fallback = '.bin') {
        const mime = String(mimeType || '').toLowerCase();
        if (mime.includes('pdf')) return '.pdf';
        if (mime.includes('png')) return '.png';
        if (mime.includes('jpeg') || mime.includes('jpg')) return '.jpg';
        if (mime.includes('gif')) return '.gif';
        if (mime.includes('csv')) return '.csv';
        if (mime.includes('plain')) return '.txt';
        return fallback;
    }

    function parseDataUrl(dataUrl) {
        const raw = String(dataUrl || '').trim();
        if (!raw) return null;
        const match = raw.match(/^data:([^;]+);base64,(.+)$/);
        if (match) {
            return {
                mimeType: match[1],
                buffer: Buffer.from(match[2], 'base64')
            };
        }
        return {
            mimeType: 'application/octet-stream',
            buffer: Buffer.from(raw, 'base64')
        };
    }

    function buildStorageKey(tenantId, kind, extension) {
        const datePart = new Date().toISOString().slice(0, 10);
        const fileName = `${Date.now()}-${options.uuidv4()}${extension}`;
        return `${tenantId}/${kind}/${datePart}/${fileName}`;
    }

    function getAbsoluteFilePath(storageKey) {
        return path.join(storageRoot, storageKey.split('/').join(path.sep));
    }

    function ensureDirForFile(filePath) {
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
    }

    function toStorageUrl(storageKey) {
        return `${STORAGE_PROTOCOL}${storageKey}`;
    }

    function fromStorageUrl(storageUrl) {
        const raw = String(storageUrl || '').trim();
        if (!raw.startsWith(STORAGE_PROTOCOL)) return null;
        return raw.slice(STORAGE_PROTOCOL.length);
    }

    function buildSignedFileUrl(tenantId, storageUrl, ttlMinutes = 60) {
        if (!storageUrl) return '';
        const storageKey = fromStorageUrl(storageUrl);
        if (!storageKey) return storageUrl;
        const expires = Date.now() + (Math.max(1, Number(ttlMinutes) || 60) * 60 * 1000);
        const signature = hmac(`${tenantId}:${storageKey}:${expires}`);
        return `/api/finance/files/downloadtenantId=${encodeURIComponent(tenantId)}&file=${encodeURIComponent(storageKey)}&expires=${expires}&signature=${signature}`;
    }

    function resolveSignedFileRequest(query) {
        const tenantId = String(query.tenantId || '').trim();
        const file = String(query.file || '').trim();
        const expires = Number(query.expires || 0);
        const signature = String(query.signature || '').trim();

        if (!tenantId || !file || !expires || !signature) {
            throw new FinanceValidationError('Link assinado incompleto', 400);
        }
        if (Date.now() > expires) {
            throw new FinanceValidationError('Link assinado expirado', 410);
        }
        const expected = hmac(`${tenantId}:${file}:${expires}`);
        if (expected !== signature) {
            throw new FinanceValidationError('Assinatura invalida', 403);
        }

        const absolutePath = getAbsoluteFilePath(file);
        if (!absolutePath.startsWith(storageRoot)) {
            throw new FinanceValidationError('Arquivo fora do escopo permitido', 403);
        }
        if (!fs.existsSync(absolutePath)) {
            throw new FinanceValidationError('Arquivo nao encontrado', 404);
        }

        return {
            tenantId,
            file,
            absolutePath
        };
    }

    function saveBinaryFile(tenantId, kind, buffer, extension) {
        const storageKey = buildStorageKey(tenantId, kind, extension);
        const absolutePath = getAbsoluteFilePath(storageKey);
        ensureDirForFile(absolutePath);
        fs.writeFileSync(absolutePath, buffer);
        return {
            storageKey,
            storageUrl: toStorageUrl(storageKey)
        };
    }

    function saveBase64Proof(tenantId, comprovanteBase64) {
        if (!comprovanteBase64) return null;
        const parsed = parseDataUrl(comprovanteBase64);
        if (!parsed || !parsed.buffer || !parsed.buffer.length) {
            throw new FinanceValidationError('comprovante_base64 invalido');
        }
        const extension = inferExtensionFromMime(parsed.mimeType, '.bin');
        return saveBinaryFile(tenantId, 'comprovantes', parsed.buffer, extension);
    }

    function validateWithModel(Model, payload, label) {
        const doc = new Model(payload);
        const error = doc.validateSync();
        if (error) {
            const detail = Object.values(error.errors || {})
                .map((item) => item.message)
                .filter(Boolean)
                .join('; ');
            throw new FinanceValidationError(`${label} invalido${detail ? `: ${detail}` : ''}`);
        }
        return doc.toObject({ depopulate: true, versionKey: false });
    }

    function getUsersStore() {
        return typeof options.getUsersStore === 'function'
            ? options.getUsersStore() || {}
            : {};
    }

    function getAllTenants() {
        return typeof options.getAllTenants === 'function'
            ? options.getAllTenants() || {}
            : {};
    }

    function ensureFinanceCollections(tenantData) {
        if (!tenantData || typeof tenantData !== 'object') {
            throw new FinanceValidationError('Tenant invalido', 500);
        }
        if (!tenantData.finance || typeof tenantData.finance !== 'object' || Array.isArray(tenantData.finance)) {
            tenantData.finance = {};
        }
        const finance = tenantData.finance;
        if (!Array.isArray(finance.contasReceber)) finance.contasReceber = [];
        if (!Array.isArray(finance.parcelas)) finance.parcelas = [];
        if (!Array.isArray(finance.pagamentos)) finance.pagamentos = [];
        if (!Array.isArray(finance.despesas)) finance.despesas = [];
        if (!Array.isArray(finance.financeLogs)) finance.financeLogs = [];
        if (!Array.isArray(finance.exportLogs)) finance.exportLogs = [];
        if (!finance.jobs || typeof finance.jobs !== 'object') {
            finance.jobs = {
                overdueDailyKey: '',
                reminderDailyKey: '',
                weeklySummaryKey: ''
            };
        }
        if (!finance.settings || typeof finance.settings !== 'object') {
            finance.settings = {};
        }
        if (!finance.settings.whatsappTemplateDefault) {
            finance.settings.whatsappTemplateDefault = String(options.whatsappTemplateDefault || process.env.WHATSAPP_TEMPLATE_DEFAULT || 'Ola, {paciente}. Sua parcela {parcela} no valor de {valor} vence em {vencimento}. Se precisar, responda esta mensagem.');
        }
        if (!finance.settings.reminderTemplates) {
            finance.settings.reminderTemplates = {
                before2d: 'Ola, {paciente}. Lembrete: sua parcela {parcela} de {valor} vence em {vencimento}.',
                dueToday: 'Ola, {paciente}. Sua parcela {parcela} vence hoje ({vencimento}) no valor de {valor}.',
                overdue3d: 'Ola, {paciente}. Sua parcela {parcela} esta em atraso desde {vencimento}, no valor de {valor}.'
            };
        }
        if (!finance.settings.weeklySummaryEmail) {
            finance.settings.weeklySummaryEmail = tenantData.loginEmail || tenantData.clinicInfo.email || '';
        }
        return finance;
    }

    function createActorSnapshot(actor, tenantData) {
        const role = String(actor.role || '').trim() || 'desconhecido';
        return {
            tenantId: actor.tenantId || tenantData.tenantId || null,
            clinicId: actor.clinicId || tenantData.clinicId || null,
            userId: actor.userId || null,
            userName: actor.userName || actor.userEmail || 'system',
            userRole: role,
            dentistId: actor.dentistId || null,
            dentistName: actor.dentistName || null
        };
    }

    function assertClinicAccess(actor, tenantData) {
        if (!actor) {
            throw new FinanceValidationError('Sessao financeira invalida', 401);
        }
        const clinicId = String(tenantData.clinicId || '').trim();
        const actorClinicId = String(actor.clinicId || '').trim();
        if (!clinicId) {
            throw new FinanceValidationError('Clinica sem identificacao financeira', 403);
        }
        if (actorClinicId && actorClinicId !== clinicId) {
            throw new FinanceValidationError('clinica_id invalido para este tenant', 403);
        }
        return true;
    }

    function assertRoleAllowed(actor, allowedRoles) {
        const role = String(actor.userRole || actor.role || '').trim();
        if (!allowedRoles.includes(role)) {
            throw new FinanceValidationError('Perfil sem permissao para este recurso financeiro', 403);
        }
    }

    function assertPatientFinanceAccess(tenantData, patient, actorInput) {
        if (!patient) throw new FinanceValidationError('Paciente nao encontrado', 404);
        if (String(actorInput.role || '') !== 'dentista') return true;
        if (typeof options.patientMatchesDentist === 'function' && typeof options.appointmentMatchesDentist === 'function') {
            const scopedAppointments = (tenantData.appointments || []).filter((appointment) => options.appointmentMatchesDentist(appointment, actorInput));
            const canAccess = options.patientMatchesDentist(patient, scopedAppointments, actorInput);
            if (!canAccess) {
                throw new FinanceValidationError('Dentista sem acesso ao financeiro deste paciente', 403);
            }
        }
        return true;
    }

    function getFinanceContext(inputTenantId, tenantDataArg) {
        const tenantId = String(inputTenantId || tenantDataArg.tenantId || '').trim();
        const tenantData = tenantDataArg || (tenantId ? options.getTenantData(tenantId) : null);
        if (!tenantData) throw new FinanceValidationError('Tenant nao encontrado', 404);
        tenantData.tenantId = tenantData.tenantId || tenantId;
        const finance = ensureFinanceCollections(tenantData);
        return { tenantId: tenantData.tenantId || tenantId, tenantData, finance };
    }

    function buildParcelaNumberLabel(parcela) {
        const numero = Number(parcela.numero || 0);
        return numero === 0 ? 'Entrada' : `Parcela ${numero}`;
    }

    function getPatientById(tenantData, patientId) {
        if (typeof options.findPatientByAnyId === 'function') {
            return options.findPatientByAnyId(tenantData, patientId);
        }
        return (tenantData.patients || []).find((patient) => String(patient.id || patient.phone) === String(patientId)) || null;
    }

    function getTreatmentById(tenantData, treatmentId) {
        if (!treatmentId) return null;
        return (tenantData.tratamentos || []).find((item) => String(item.id) === String(treatmentId)) || null;
    }

    function getParcelaPayments(finance, parcelaId) {
        return (finance.pagamentos || [])
            .filter((payment) => String(payment.parcela_id) === String(parcelaId))
            .sort((a, b) => new Date(a.criado_em || 0) - new Date(b.criado_em || 0));
    }

    function computeParcelaMetrics(finance, parcela) {
        const validPayments = getParcelaPayments(finance, parcela.id || parcela._id)
            .filter((payment) => payment.estornado !== true && payment.tipo !== 'estorno');
        const valorPago = roundCurrency(validPayments.reduce((sum, payment) => sum + Number(payment.valor || 0), 0));
        const valor = roundCurrency(parcela.valor || 0);
        const valorRestante = roundCurrency(Math.max(0, valor - valorPago));
        return {
            payments: validPayments,
            valorPago,
            valorRestante
        };
    }

    function refreshParcelaState(finance, parcela, referenceDate = nowDate()) {
        const metrics = computeParcelaMetrics(finance, parcela);
        parcela.valor_pago = metrics.valorPago;
        parcela.valor_restante = metrics.valorRestante;
        if (metrics.valorRestante <= 0) {
            parcela.status = 'pago';
            if (!parcela.data_pagamento && metrics.payments.length) {
                parcela.data_pagamento = metrics.payments[metrics.payments.length - 1].criado_em;
            }
        } else if (metrics.valorPago > 0) {
            parcela.status = 'parcial';
        } else {
            const dueDate = new Date(parcela.vencimento);
            parcela.status = dueDate < startOfDay(referenceDate) ? 'atrasado' : 'pendente';
        }
        return parcela;
    }

    function refreshContaReceberState(tenantData, contaReceberId, referenceDate = nowDate()) {
        const finance = ensureFinanceCollections(tenantData);
        const conta = (finance.contasReceber || []).find((item) => String(item.id) === String(contaReceberId));
        if (!conta) throw new FinanceValidationError('Conta a receber nao encontrada', 404);

        const parcelas = (finance.parcelas || [])
            .filter((item) => String(item.conta_receber_id) === String(contaReceberId))
            .sort((a, b) => Number(a.numero || 0) - Number(b.numero || 0));

        parcelas.forEach((parcela) => refreshParcelaState(finance, parcela, referenceDate));
        const valorPago = roundCurrency(parcelas.reduce((sum, parcela) => sum + Number(parcela.valor_pago || 0), 0));
        conta.valor_pago = valorPago;
        conta.valor_restante = roundCurrency(Math.max(0, Number(conta.valor_total || 0) - valorPago));
        if (conta.status !== 'cancelado') {
            if (conta.valor_restante <= 0) conta.status = 'pago';
            else if (valorPago > 0) conta.status = 'parcial';
            else conta.status = 'pendente';
        }
        conta.ultima_atualizacao = nowDate();
        return conta;
    }

    function serializePayment(tenantId, payment) {
        if (!payment) return null;
        return {
            ...payment,
            comprovante_download_url: payment.comprovante_url ? buildSignedFileUrl(tenantId, payment.comprovante_url) : '',
            recibo_download_url: payment.recibo_url ? buildSignedFileUrl(tenantId, payment.recibo_url) : ''
        };
    }

    function serializeParcela(tenantId, parcela, finance) {
        const payments = getParcelaPayments(finance, parcela.id)
            .map((payment) => serializePayment(tenantId, payment));
        return {
            ...parcela,
            comprovante_download_url: parcela.comprovante_url ? buildSignedFileUrl(tenantId, parcela.comprovante_url) : '',
            pagamentos: payments
        };
    }

    function serializeConta(tenantId, conta, finance, tenantData) {
        const parcelas = (finance.parcelas || [])
            .filter((item) => String(item.conta_receber_id) === String(conta.id))
            .sort((a, b) => Number(a.numero || 0) - Number(b.numero || 0))
            .map((item) => serializeParcela(tenantId, item, finance));
        const patient = getPatientById(tenantData, conta.paciente_id);
        const treatment = getTreatmentById(tenantData, conta.tratamento_id);
        return {
            ...conta,
            parcelas,
            patientName: patient.name || null,
            treatmentStatus: treatment.status || null,
            dentista_id: treatment.dentista_id || patient.dentista_id || null
        };
    }

    function appendFinanceLog(tenantData, entry) {
        const finance = ensureFinanceCollections(tenantData);
        finance.financeLogs.push(entry);
        if (finance.financeLogs.length > 5000) {
            finance.financeLogs = finance.financeLogs.slice(-5000);
        }
    }

    function registerFinanceLog(context) {
        const log = validateWithModel(FinanceLog, {
            clinica_id: context.actor.clinicId || context.tenantData.clinicId,
            tenant_id: context.tenantId,
            user_id: context.actor.userId || null,
            user_role: context.actor.userRole || '',
            user_name: context.actor.userName || '',
            action: context.action,
            entity: context.entity,
            entity_id: context.entityId || null,
            before: context.before || null,
            after: context.after || null,
            ip: context.ip || '',
            timestamp: nowDate(),
            meta: context.meta || {}
        }, 'FinanceLog');
        log.id = options.uuidv4();
        appendFinanceLog(context.tenantData, log);
        if (typeof options.appendSecurityLog === 'function') {
            options.appendSecurityLog(context.tenantId, `finance:${context.action}`, {
                entity: context.entity,
                entityId: context.entityId || null,
                actorUserId: context.actor.userId || null,
                actorRole: context.actor.userRole || '',
                meta: context.meta || {}
            });
        }
    }

    function persistChanges() {
        if (typeof options.saveDB === 'function') {
            options.saveDB();
        }
    }

    function generateReceipt(receiptContext) {
        const payment = receiptContext.payment || {};
        const conta = receiptContext.conta || {};
        const parcela = receiptContext.parcela || {};
        const patient = receiptContext.patient || {};
        const tenantData = receiptContext.tenantData || {};
        const tenantId = receiptContext.tenantId || tenantData.tenantId;

        const lines = [
            'Recibo financeiro',
            `Clinica: ${tenantData.clinicName || tenantData.clinicInfo.name || 'Clinica'}`,
            `Paciente: ${patient.name || '-'}`,
            `Conta: ${conta.id || '-'}`,
            `Parcela: ${buildParcelaNumberLabel(parcela)} (${parcela.id || '-'})`,
            `Valor pago: R$ ${Number(payment.valor || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`,
            `Forma: ${payment.forma_pagamento || '-'}`,
            `Data: ${toBrDateTime(payment.criado_em || nowDate())}`,
            `Recebido por: ${receiptContext.actor.userName || 'Equipe'}`,
            `Descricao: ${conta.descricao || '-'}`,
            `Transacao: ${payment.transacao_gateway || '-'}`,
            `Gerado em: ${toBrDateTime(nowDate())}`
        ];

        const pdfBuffer = buildSimplePdfBuffer(lines);
        const stored = saveBinaryFile(tenantId, 'recibos', pdfBuffer, '.pdf');
        return {
            storageUrl: stored.storageUrl,
            downloadUrl: buildSignedFileUrl(tenantId, stored.storageUrl)
        };
    }

    function normalizeParcelaPayload(raw) {
        const validated = validateWithModel(Parcela, raw, 'Parcela');
        return {
            ...validated,
            id: raw.id || validated.id || options.uuidv4()
        };
    }

    function normalizeContaReceberPayload(raw) {
        const validated = validateWithModel(ContaReceber, raw, 'ContaReceber');
        return {
            ...validated,
            id: raw.id || validated.id || options.uuidv4()
        };
    }

    function normalizePagamentoPayload(raw) {
        const validated = validateWithModel(Pagamento, raw, 'Pagamento');
        return {
            ...validated,
            id: raw.id || validated.id || options.uuidv4()
        };
    }

    function normalizeDespesaRecord(raw) {
        const validated = validateWithModel(Despesa, raw, 'Despesa');
        return {
            ...validated,
            id: raw.id || validated.id || options.uuidv4()
        };
    }

    function buildInstallmentValue(total, number, totalInstallments) {
        const base = roundCurrency(total / totalInstallments);
        if (number < totalInstallments) return base;
        const previous = roundCurrency(base * (totalInstallments - 1));
        return roundCurrency(total - previous);
    }

    function createContaReceberFromTratamento(payload, actorInput, context = {}) {
        const { tenantId, tenantData, finance } = getFinanceContext(actorInput.tenantId || context.tenantId, context.tenantData);
        const actor = createActorSnapshot(actorInput, tenantData);
        assertClinicAccess(actor, tenantData);
        assertRoleAllowed(actor, ['chefe', 'secretaria']);

        const input = validateCreateTratamentoPayload(payload);
        const patient = getPatientById(tenantData, input.paciente_id);
        if (!patient) throw new FinanceValidationError('Paciente nao encontrado', 404);

        const treatment = input.tratamento_id ? getTreatmentById(tenantData, input.tratamento_id) : null;
        if (input.tratamento_id && !treatment) {
            throw new FinanceValidationError('Tratamento nao encontrado', 404);
        }
        if (treatment && String(treatment.paciente_id) !== String(patient.id)) {
            throw new FinanceValidationError('Tratamento nao pertence ao paciente informado', 409);
        }

        const financedAmount = roundCurrency(input.valor_total - input.entrada);
        const createdAt = nowDate();
        const contaReceber = normalizeContaReceberPayload({
            id: options.uuidv4(),
            clinica_id: tenantData.clinicId,
            paciente_id: patient.id,
            tratamento_id: treatment.id || null,
            descricao: input.descricao,
            valor_total: input.valor_total,
            valor_pago: input.entrada > 0 ? input.entrada : 0,
            valor_restante: financedAmount,
            status: input.entrada > 0 ?
                 (financedAmount <= 0 ? 'pago' : 'parcial')
                : 'pendente',
            criado_por: actor.userId || tenantData.ownerUserId || 'system',
            criado_em: createdAt,
            entrada: input.entrada,
            num_parcelas: financedAmount > 0 ? input.num_parcelas : 0,
            forma_pagamento: input.forma_pagamento,
            ultima_atualizacao: createdAt
        });

        const stagedParcelas = [];
        const stagedPagamentos = [];

        if (input.entrada > 0) {
            const entryParcela = normalizeParcelaPayload({
                id: options.uuidv4(),
                conta_receber_id: contaReceber.id,
                numero: 0,
                valor: input.entrada,
                vencimento: input.data_primeira_parcela,
                status: 'pago',
                data_pagamento: createdAt,
                forma_pagamento: input.forma_pagamento,
                comprovante_url: '',
                reconciliado: false,
                valor_pago: input.entrada,
                valor_restante: 0
            });
            stagedParcelas.push(entryParcela);

            stagedPagamentos.push(normalizePagamentoPayload({
                id: options.uuidv4(),
                parcela_id: entryParcela.id,
                user_id: actor.userId || tenantData.ownerUserId || 'system',
                valor: input.entrada,
                forma_pagamento: input.forma_pagamento,
                transacao_gateway: '',
                criado_em: createdAt,
                comprovante_url: '',
                recibo_url: '',
                tipo: 'entrada',
                estornado: false
            }));
        }

        if (financedAmount > 0) {
            for (let index = 1; index <= input.num_parcelas; index += 1) {
                const dueDate = addMonths(input.data_primeira_parcela, index - 1);
                const parcelaValue = buildInstallmentValue(financedAmount, index, input.num_parcelas);
                const parcela = normalizeParcelaPayload({
                    id: options.uuidv4(),
                    conta_receber_id: contaReceber.id,
                    numero: index,
                    valor: parcelaValue,
                    vencimento: dueDate,
                    status: dueDate < startOfDay(createdAt) ? 'atrasado' : 'pendente',
                    data_pagamento: null,
                    forma_pagamento: input.forma_pagamento,
                    comprovante_url: '',
                    reconciliado: false,
                    valor_pago: 0,
                    valor_restante: parcelaValue
                });
                stagedParcelas.push(parcela);
            }
        }

        finance.contasReceber.push(contaReceber);
        finance.parcelas.push(...stagedParcelas);
        finance.pagamentos.push(...stagedPagamentos);

        refreshContaReceberState(tenantData, contaReceber.id, createdAt);

        stagedPagamentos.forEach((payment) => {
            const relatedParcela = stagedParcelas.find((parcela) => String(parcela.id) === String(payment.parcela_id));
            const receipt = generateReceipt({
                tenantId,
                tenantData,
                conta: contaReceber,
                parcela: relatedParcela,
                payment,
                patient,
                actor
            });
            payment.recibo_url = receipt.storageUrl;
        });

        registerFinanceLog({
            tenantId,
            tenantData,
            actor,
            action: 'conta_receber_criada',
            entity: 'conta_receber',
            entityId: contaReceber.id,
            before: null,
            after: {
                contaReceberId: contaReceber.id,
                parcelasGeradas: stagedParcelas.length,
                valorTotal: contaReceber.valor_total,
                entrada: contaReceber.entrada
            },
            ip: context.ip || '',
            meta: {
                paciente_id: patient.id,
                tratamento_id: treatment.id || null
            }
        });

        persistChanges();

        const serialized = serializeConta(tenantId, contaReceber, finance, tenantData);
        return {
            success: true,
            contaReceber: serialized,
            parcelas: serialized.parcelas,
            pagamentos: stagedPagamentos.map((payment) => serializePayment(tenantId, payment))
        };
    }

    function registerPayment(parcelaId, payload, actorInput, context = {}) {
        const { tenantId, tenantData, finance } = getFinanceContext(actorInput.tenantId || context.tenantId, context.tenantData);
        const actor = createActorSnapshot(actorInput, tenantData);
        assertClinicAccess(actor, tenantData);
        assertRoleAllowed(actor, ['chefe', 'secretaria']);

        const parcela = (finance.parcelas || []).find((item) => String(item.id) === String(parcelaId));
        if (!parcela) throw new FinanceValidationError('Parcela nao encontrada', 404);
        const conta = (finance.contasReceber || []).find((item) => String(item.id) === String(parcela.conta_receber_id));
        if (!conta) throw new FinanceValidationError('Conta a receber nao encontrada', 404);
        const patient = getPatientById(tenantData, conta.paciente_id);
        if (!patient) throw new FinanceValidationError('Paciente vinculado nao encontrado', 404);

        const parsed = context.partialOnly ?
             validatePartialPaymentPayload(payload)
            : validatePaymentPayload(payload);
        const metricsBefore = computeParcelaMetrics(finance, parcela);
        if (metricsBefore.valorRestante <= 0) {
            throw new FinanceValidationError('Parcela ja quitada', 409);
        }
        if (parsed.valor > metricsBefore.valorRestante) {
            throw new FinanceValidationError('Valor informado excede o saldo restante da parcela', 409, {
                saldo_restante: metricsBefore.valorRestante
            });
        }
        if (context.partialOnly && parsed.valor >= metricsBefore.valorRestante) {
            throw new FinanceValidationError('Use o endpoint de pagamento integral para quitar a parcela', 409);
        }

        const storedProof = saveBase64Proof(tenantId, parsed.comprovante_base64) || { storageUrl: '' };
        const beforeParcela = { ...parcela };
        const beforeConta = { ...conta };

        const payment = normalizePagamentoPayload({
            id: options.uuidv4(),
            parcela_id: parcela.id,
            user_id: actor.userId || tenantData.ownerUserId || 'system',
            valor: parsed.valor,
            forma_pagamento: parsed.forma_pagamento,
            transacao_gateway: parsed.transacao_gateway || '',
            criado_em: nowDate(),
            comprovante_url: storedProof.storageUrl || '',
            recibo_url: '',
            tipo: parsed.valor < metricsBefore.valorRestante ? 'parcial' : 'integral',
            estornado: false,
            observacoes: parsed.observacoes || ''
        });
        finance.pagamentos.push(payment);

        if (storedProof.storageUrl) {
            parcela.comprovante_url = storedProof.storageUrl;
        }
        parcela.forma_pagamento = parsed.forma_pagamento;
        refreshParcelaState(finance, parcela, nowDate());
        refreshContaReceberState(tenantData, conta.id, nowDate());

        const receipt = generateReceipt({
            tenantId,
            tenantData,
            conta,
            parcela,
            payment,
            patient,
            actor
        });
        payment.recibo_url = receipt.storageUrl;

        registerFinanceLog({
            tenantId,
            tenantData,
            actor,
            action: context.partialOnly ? 'pagamento_parcial_registrado' : 'pagamento_registrado',
            entity: 'parcela',
            entityId: parcela.id,
            before: {
                parcela: beforeParcela,
                conta: beforeConta
            },
            after: {
                parcela: { ...parcela },
                conta: { ...conta },
                pagamentoId: payment.id
            },
            ip: context.ip || '',
            meta: {
                conta_receber_id: conta.id,
                valor: payment.valor
            }
        });

        persistChanges();

        return {
            success: true,
            payment: serializePayment(tenantId, payment),
            parcela: serializeParcela(tenantId, parcela, finance),
            contaReceber: serializeConta(tenantId, conta, finance, tenantData),
            receiptUrl: buildSignedFileUrl(tenantId, payment.recibo_url)
        };
    }

    function refundPayment(paymentId, payload, actorInput, context = {}) {
        const { tenantId, tenantData, finance } = getFinanceContext(actorInput.tenantId || context.tenantId, context.tenantData);
        const actor = createActorSnapshot(actorInput, tenantData);
        assertClinicAccess(actor, tenantData);
        assertRoleAllowed(actor, ['chefe']);

        const parsed = validateRefundPayload(payload);
        const users = getUsersStore();
        let expectedHash = '';
        if (actor.userId && users[actor.userId]) {
            expectedHash = String(users[actor.userId].passwordHash || '').trim().toLowerCase();
        }
        if (!expectedHash && tenantData.ownerUserId && users[tenantData.ownerUserId]) {
            expectedHash = String(users[tenantData.ownerUserId].passwordHash || '').trim().toLowerCase();
        }
        if (!expectedHash || expectedHash !== String(parsed.passwordHash || '').trim().toLowerCase()) {
            throw new FinanceValidationError('Reautenticacao invalida para estorno', 403);
        }

        const payment = (finance.pagamentos || []).find((item) => String(item.id) === String(paymentId));
        if (!payment) throw new FinanceValidationError('Pagamento nao encontrado', 404);
        if (payment.estornado === true) {
            throw new FinanceValidationError('Pagamento ja estornado', 409);
        }
        const parcela = (finance.parcelas || []).find((item) => String(item.id) === String(payment.parcela_id));
        if (!parcela) throw new FinanceValidationError('Parcela vinculada nao encontrada', 404);
        const conta = (finance.contasReceber || []).find((item) => String(item.id) === String(parcela.conta_receber_id));
        if (!conta) throw new FinanceValidationError('Conta vinculada nao encontrada', 404);

        const beforeSnapshot = {
            payment: { ...payment },
            parcela: { ...parcela },
            conta: { ...conta }
        };

        payment.estornado = true;
        payment.estornado_em = nowDate();
        payment.estornado_por = actor.userId || tenantData.ownerUserId || 'system';
        payment.estorno_motivo = parsed.motivo;

        refreshParcelaState(finance, parcela, nowDate());
        refreshContaReceberState(tenantData, conta.id, nowDate());

        registerFinanceLog({
            tenantId,
            tenantData,
            actor,
            action: 'pagamento_estornado',
            entity: 'pagamento',
            entityId: payment.id,
            before: beforeSnapshot,
            after: {
                payment: { ...payment },
                parcela: { ...parcela },
                conta: { ...conta }
            },
            ip: context.ip || '',
            meta: {
                motivo: parsed.motivo
            }
        });

        persistChanges();

        return {
            success: true,
            payment: serializePayment(tenantId, payment),
            parcela: serializeParcela(tenantId, parcela, finance),
            contaReceber: serializeConta(tenantId, conta, finance, tenantData)
        };
    }

    function getPatientFinanceSummary(patientId, actorInput, context = {}) {
        const { tenantId, tenantData, finance } = getFinanceContext(actorInput.tenantId || context.tenantId, context.tenantData);
        const actor = createActorSnapshot(actorInput, tenantData);
        assertClinicAccess(actor, tenantData);
        assertRoleAllowed(actor, ['chefe', 'secretaria', 'dentista']);

        const patient = getPatientById(tenantData, patientId);
        assertPatientFinanceAccess(tenantData, patient, actorInput);

        const contas = (finance.contasReceber || [])
            .filter((item) => String(item.paciente_id) === String(patient.id))
            .sort((a, b) => new Date(b.criado_em || 0) - new Date(a.criado_em || 0));

        const serializedContas = contas.map((conta) => serializeConta(tenantId, conta, finance, tenantData));
        const allParcelas = serializedContas.flatMap((conta) => conta.parcelas || []);
        const latestPayment = (finance.pagamentos || [])
            .filter((payment) => serializedContas.some((conta) => (conta.parcelas || []).some((parcela) => String(parcela.id) === String(payment.parcela_id))))
            .filter((payment) => payment.estornado !== true)
            .sort((a, b) => new Date(b.criado_em || 0) - new Date(a.criado_em || 0))[0] || null;

        return {
            success: true,
            patient: {
                id: patient.id,
                name: patient.name,
                phone: patient.phone || ''
            },
            summary: {
                total_contas: serializedContas.length,
                valor_total: roundCurrency(serializedContas.reduce((sum, conta) => sum + Number(conta.valor_total || 0), 0)),
                valor_pago: roundCurrency(serializedContas.reduce((sum, conta) => sum + Number(conta.valor_pago || 0), 0)),
                valor_em_aberto: roundCurrency(serializedContas.reduce((sum, conta) => sum + Number(conta.valor_restante || 0), 0)),
                parcelas_pendentes: allParcelas.filter((parcela) => ['pendente', 'parcial'].includes(String(parcela.status))).length,
                parcelas_atrasadas: allParcelas.filter((parcela) => String(parcela.status) === 'atrasado').length,
                ultimo_pagamento: latestPayment ? serializePayment(tenantId, latestPayment) : null
            },
            tratamentosFinanceiros: serializedContas
        };
    }

    function getDentistNameFromConta(tenantData, conta) {
        const treatment = getTreatmentById(tenantData, conta.tratamento_id);
        if (!treatment) return 'Sem dentista';
        const employee = (tenantData.employees || []).find((item) => String(item.id) === String(treatment.dentista_id));
        return employee.name || treatment.doctor || 'Sem dentista';
    }

    function getDashboard(period, actorInput, context = {}) {
        const { tenantId, tenantData, finance } = getFinanceContext(actorInput.tenantId || context.tenantId, context.tenantData);
        const actor = createActorSnapshot(actorInput, tenantData);
        assertClinicAccess(actor, tenantData);
        assertRoleAllowed(actor, ['chefe', 'secretaria']);
        const range = parsePeriod(period);
        const todayStart = startOfDay(nowDate());
        const todayEnd = endOfDay(nowDate());

        const payments = (finance.pagamentos || []).filter((payment) => payment.estornado !== true);
        const despesas = finance.despesas || [];
        const contas = finance.contasReceber || [];
        const parcelas = finance.parcelas || [];

        const receitaPeriodo = roundCurrency(payments
            .filter((payment) => isDateWithin(payment.criado_em, range))
            .reduce((sum, payment) => sum + Number(payment.valor || 0), 0));

        const despesaPeriodo = roundCurrency(despesas
            .filter((expense) => isDateWithin(expense.data_pagamento || expense.data_vencimento, range))
            .reduce((sum, expense) => sum + Number(expense.valor || 0), 0));

        const caixaDoDia = roundCurrency(payments
            .filter((payment) => isDateWithin(payment.criado_em, { start: todayStart, end: todayEnd }))
            .reduce((sum, payment) => sum + Number(payment.valor || 0), 0)
            - despesas
                .filter((expense) => isDateWithin(expense.data_pagamento || expense.data_vencimento, { start: todayStart, end: todayEnd }))
                .reduce((sum, expense) => sum + Number(expense.valor || 0), 0));

        const totalAReceber = roundCurrency(contas
            .filter((conta) => conta.status !== 'cancelado')
            .reduce((sum, conta) => sum + Number(conta.valor_restante || 0), 0));

        const overdueParcelas = parcelas
            .filter((parcela) => String(parcela.status) === 'atrasado')
            .sort((a, b) => new Date(a.vencimento || 0) - new Date(b.vencimento || 0));
        const totalEmAtraso = roundCurrency(overdueParcelas.reduce((sum, parcela) => sum + Number(parcela.valor_restante || parcela.valor || 0), 0));

        const dueSoonLimit = new Date(todayStart.getTime() + (7 * DAY_MS));
        const vencimentosProximos = parcelas
            .filter((parcela) => {
                const due = new Date(parcela.vencimento);
                return due >= todayStart && due <= dueSoonLimit && String(parcela.status) !== 'pago';
            })
            .sort((a, b) => new Date(a.vencimento || 0) - new Date(b.vencimento || 0))
            .slice(0, 10)
            .map((parcela) => {
                const conta = contas.find((item) => String(item.id) === String(parcela.conta_receber_id));
                const patient = conta ? getPatientById(tenantData, conta.paciente_id) : null;
                return {
                    ...serializeParcela(tenantId, parcela, finance),
                    patientName: patient.name || '-',
                    conta_receber_id: conta.id || null
                };
            });

        const ultimasTransacoes = [
            ...payments.map((payment) => {
                const parcela = parcelas.find((item) => String(item.id) === String(payment.parcela_id));
                const conta = parcela ? contas.find((item) => String(item.id) === String(parcela.conta_receber_id)) : null;
                const patient = conta ? getPatientById(tenantData, conta.paciente_id) : null;
                return {
                    id: payment.id,
                    tipo: 'pagamento',
                    valor: payment.valor,
                    data: payment.criado_em,
                    descricao: `${patient.name || 'Paciente'} - ${buildParcelaNumberLabel(parcela)}`,
                    status: payment.estornado ? 'estornado' : 'confirmado'
                };
            }),
            ...despesas.map((expense) => ({
                id: expense.id,
                tipo: 'despesa',
                valor: expense.valor,
                data: expense.data_pagamento || expense.data_vencimento,
                descricao: expense.descricao,
                status: expense.status
            }))
        ]
            .sort((a, b) => new Date(b.data || 0) - new Date(a.data || 0))
            .slice(0, 12);

        const receitaPorDentistaMap = {};
        contas.forEach((conta) => {
            const dentistName = getDentistNameFromConta(tenantData, conta);
            receitaPorDentistaMap[dentistName] = receitaPorDentistaMap[dentistName] || { dentista: dentistName, recebido: 0, aberto: 0 };
            receitaPorDentistaMap[dentistName].recebido = roundCurrency(receitaPorDentistaMap[dentistName].recebido + Number(conta.valor_pago || 0));
            receitaPorDentistaMap[dentistName].aberto = roundCurrency(receitaPorDentistaMap[dentistName].aberto + Number(conta.valor_restante || 0));
        });

        return {
            success: true,
            period: range.key,
            cards: {
                receitaPeriodo,
                despesaPeriodo,
                lucroPeriodo: roundCurrency(receitaPeriodo - despesaPeriodo),
                totalAReceber,
                totalEmAtraso,
                caixaDoDia
            },
            parcelasHoje: parcelas
                .filter((parcela) => isDateWithin(parcela.vencimento, { start: todayStart, end: todayEnd }))
                .filter((parcela) => String(parcela.status) !== 'pago')
                .map((parcela) => {
                    const conta = contas.find((item) => String(item.id) === String(parcela.conta_receber_id));
                    const patient = conta ? getPatientById(tenantData, conta.paciente_id) : null;
                    return {
                        ...serializeParcela(tenantId, parcela, finance),
                        patientName: patient.name || '-'
                    };
                }),
            vencimentosProximos,
            parcelasAtrasadas: overdueParcelas.slice(0, 12).map((parcela) => {
                const conta = contas.find((item) => String(item.id) === String(parcela.conta_receber_id));
                const patient = conta ? getPatientById(tenantData, conta.paciente_id) : null;
                return {
                    ...serializeParcela(tenantId, parcela, finance),
                    patientName: patient.name || '-'
                };
            }),
            ultimasTransacoes,
            receitaPorDentista: Object.values(receitaPorDentistaMap)
                .sort((a, b) => b.recebido - a.recebido),
            totalPagamentosPeriodo: payments.filter((payment) => isDateWithin(payment.criado_em, range)).length,
            totalDespesasPeriodo: despesas.filter((expense) => isDateWithin(expense.data_pagamento || expense.data_vencimento, range)).length
        };
    }

    function createDespesa(payload, actorInput, context = {}) {
        const { tenantId, tenantData, finance } = getFinanceContext(actorInput.tenantId || context.tenantId, context.tenantData);
        const actor = createActorSnapshot(actorInput, tenantData);
        assertClinicAccess(actor, tenantData);
        assertRoleAllowed(actor, ['chefe', 'secretaria']);

        const input = validateDespesaPayload(payload);
        const despesa = normalizeDespesaRecord({
            id: options.uuidv4(),
            clinica_id: tenantData.clinicId,
            descricao: input.descricao,
            categoria: input.categoria,
            valor: input.valor,
            data_vencimento: input.data_vencimento,
            status: input.status,
            recorrente: input.recorrente,
            observacoes: input.observacoes,
            criado_por: actor.userId || tenantData.ownerUserId || 'system',
            criado_em: nowDate(),
            data_pagamento: input.data_pagamento
        });

        finance.despesas.push(despesa);
        registerFinanceLog({
            tenantId,
            tenantData,
            actor,
            action: 'despesa_criada',
            entity: 'despesa',
            entityId: despesa.id,
            before: null,
            after: despesa,
            ip: context.ip || '',
            meta: {
                categoria: despesa.categoria || ''
            }
        });
        persistChanges();

        return {
            success: true,
            despesa
        };
    }

    function listDespesas(period, actorInput, context = {}) {
        const { tenantData, finance } = getFinanceContext(actorInput.tenantId || context.tenantId, context.tenantData);
        const actor = createActorSnapshot(actorInput, tenantData);
        assertClinicAccess(actor, tenantData);
        assertRoleAllowed(actor, ['chefe', 'secretaria']);

        const range = parsePeriod(period);
        const despesas = (finance.despesas || [])
            .filter((expense) => isDateWithin(expense.data_pagamento || expense.data_vencimento, range))
            .sort((a, b) => new Date(b.data_vencimento || 0) - new Date(a.data_vencimento || 0));

        return {
            success: true,
            period: range.key,
            despesas,
            total: despesas.length,
            valor_total: roundCurrency(despesas.reduce((sum, expense) => sum + Number(expense.valor || 0), 0))
        };
    }

    function applyFinanceTemplate(template, variables) {
        return Object.keys(variables).reduce((output, key) => {
            return output.replace(new RegExp(`\\{${key}\\}`, 'g'), String(variables[key] ?? ''));
        }, String(template || ''));
    }

    async function sendWhatsAppCharge(parcelaId, payload, actorInput, context = {}) {
        const { tenantId, tenantData, finance } = getFinanceContext(actorInput.tenantId || context.tenantId, context.tenantData);
        const actor = createActorSnapshot(actorInput, tenantData);
        assertClinicAccess(actor, tenantData);
        assertRoleAllowed(actor, ['chefe', 'secretaria']);

        const parcela = (finance.parcelas || []).find((item) => String(item.id) === String(parcelaId));
        if (!parcela) throw new FinanceValidationError('Parcela nao encontrada', 404);
        const conta = (finance.contasReceber || []).find((item) => String(item.id) === String(parcela.conta_receber_id));
        if (!conta) throw new FinanceValidationError('Conta nao encontrada', 404);
        const patient = getPatientById(tenantData, conta.paciente_id);
        if (!patient || !patient.phone) throw new FinanceValidationError('Paciente sem telefone para cobranca', 409);

        const notify = validateNotifyPayload(payload);
        const client = typeof options.getWhatsAppClient === 'function' ?
             options.getWhatsAppClient(tenantId)
            : null;
        if (!client || typeof options.enqueueWASend !== 'function') {
            throw new FinanceValidationError('Servico de WhatsApp indisponivel para esta clinica', 409);
        }

        const template = notify.template || finance.settings.whatsappTemplateDefault;
        const message = applyFinanceTemplate(template, {
            paciente: patient.name || 'Paciente',
            parcela: buildParcelaNumberLabel(parcela),
            valor: `R$ ${Number(parcela.valor_restante || parcela.valor || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`,
            vencimento: toBrDate(parcela.vencimento),
            pix_link: notify.pix_link || '',
            qr_code: notify.qr_code || ''
        });

        const normalizedPhone = typeof options.normalizeChatPhone === 'function' ?
             options.normalizeChatPhone(patient.phone)
            : String(patient.phone || '').replace(/\D/g, '');
        await options.enqueueWASend(tenantId, client, `${normalizedPhone}@c.us`, message, { source: 'finance' });

        parcela.last_notification_at = nowDate();
        parcela.last_notification_message = message;
        registerFinanceLog({
            tenantId,
            tenantData,
            actor,
            action: 'cobranca_whatsapp_enviada',
            entity: 'parcela',
            entityId: parcela.id,
            before: null,
            after: {
                phone: normalizedPhone,
                message
            },
            ip: context.ip || '',
            meta: {
                conta_receber_id: conta.id
            }
        });
        persistChanges();

        return {
            success: true,
            parcelaId: parcela.id,
            phone: normalizedPhone,
            message
        };
    }

    function parseCsvRows(text) {
        const raw = String(text || '').replace(/^\uFEFF/, '');
        const lines = raw.split(/\r\n/).filter((line) => line.trim());
        if (!lines.length) return [];
        const candidates = [',', ';', '\t'];
        let delimiter = ',';
        let bestCount = -1;
        candidates.forEach((candidate) => {
            const count = lines[0].split(candidate).length;
            if (count > bestCount) {
                bestCount = count;
                delimiter = candidate;
            }
        });
        const headers = lines[0].split(delimiter).map((header) => String(header || '').trim().toLowerCase());
        return lines.slice(1).map((line) => {
            const cols = line.split(delimiter);
            const row = {};
            headers.forEach((header, index) => {
                row[header] = String(cols[index] || '').trim();
            });
            return row;
        });
    }

    function parseOfxRows(text) {
        const content = String(text || '');
        const rows = [];
        const blocks = content.split(/<STMTTRN>/i).slice(1);
        blocks.forEach((block) => {
            const amount = block.match(/<TRNAMT>([^\r\n<]+)/i);
            const date = block.match(/<DTPOSTED>(\d{8})/i);
            const memo = block.match(/<MEMO>([^\r\n<]+)/i);
            rows.push({
                valor: amount ? amount[1] : '',
                data: date ? `${date[1].slice(0, 4)}-${date[1].slice(4, 6)}-${date[1].slice(6, 8)}` : '',
                descricao: memo ? memo[1] : ''
            });
        });
        return rows;
    }

    function reconcileTransactions(payload, actorInput, context = {}) {
        const { tenantId, tenantData, finance } = getFinanceContext(actorInput.tenantId || context.tenantId, context.tenantData);
        const actor = createActorSnapshot(actorInput, tenantData);
        assertClinicAccess(actor, tenantData);
        assertRoleAllowed(actor, ['chefe', 'secretaria']);

        const input = validateConciliationPayload(payload);
        let fileContent = input.file_content || '';
        if (!fileContent && input.file_content_base64) {
            fileContent = Buffer.from(String(input.file_content_base64 || ''), 'base64').toString('utf8');
        }

        const ext = path.extname(input.file_name || '').toLowerCase();
        const rows = ext === '.ofx' ? parseOfxRows(fileContent) : parseCsvRows(fileContent);
        const parcelas = (finance.parcelas || []).filter((parcela) => String(parcela.status) !== 'pago');
        const contas = finance.contasReceber || [];

        const matches = rows.map((row, index) => {
            const valor = roundCurrency(row.valor);
            const data = row.data ? new Date(row.data) : null;
            const possibleMatches = parcelas
                .map((parcela) => {
                    const conta = contas.find((item) => String(item.id) === String(parcela.conta_receber_id));
                    if (!conta) return null;
                    const patient = getPatientById(tenantData, conta.paciente_id);
                    const dueDate = new Date(parcela.vencimento);
                    const dayDistance = data && !Number.isNaN(data.getTime()) ?
                         Math.round(Math.abs(startOfDay(dueDate).getTime() - startOfDay(data).getTime()) / DAY_MS)
                        : 999;
                    const amountDistance = Math.abs(Number(parcela.valor_restante || parcela.valor || 0) - valor);
                    const score = (amountDistance * 100) + dayDistance;
                    return {
                        parcela_id: parcela.id,
                        conta_receber_id: conta.id,
                        paciente: patient.name || '-',
                        vencimento: toBrDate(parcela.vencimento),
                        valor_parcela: roundCurrency(parcela.valor_restante || parcela.valor || 0),
                        amountDistance: roundCurrency(amountDistance),
                        dayDistance,
                        score
                    };
                })
                .filter(Boolean)
                .sort((a, b) => a.score - b.score)
                .slice(0, 3);

            return {
                linha: index + 1,
                transacao: row,
                matches: possibleMatches
            };
        });

        registerFinanceLog({
            tenantId,
            tenantData,
            actor,
            action: 'conciliacao_processada',
            entity: 'conciliacao',
            entityId: null,
            before: null,
            after: {
                arquivo: input.file_name,
                linhas: rows.length
            },
            ip: context.ip || '',
            meta: {
                formato: ext || '.csv'
            }
        });
        persistChanges();

        return {
            success: true,
            arquivo: input.file_name,
            linhas: rows.length,
            sugestoes: matches
        };
    }

    function exportFinanceCsv(period, actorInput, context = {}) {
        const { tenantId, tenantData, finance } = getFinanceContext(actorInput.tenantId || context.tenantId, context.tenantData);
        const actor = createActorSnapshot(actorInput, tenantData);
        assertClinicAccess(actor, tenantData);
        assertRoleAllowed(actor, ['chefe']);
        const range = parsePeriod(period);

        let csv = 'tipo,id,descricao,paciente,valor,status,data\n';
        (finance.contasReceber || []).forEach((conta) => {
            if (!isDateWithin(conta.criado_em, range)) return;
            const patient = getPatientById(tenantData, conta.paciente_id);
            csv += `"conta","${conta.id}","${String(conta.descricao || '').replace(/"/g, "'")}","${String(patient.name || '').replace(/"/g, "'")}","${Number(conta.valor_total || 0).toFixed(2)}","${conta.status}","${toIsoDate(conta.criado_em)}"\n`;
        });
        (finance.despesas || []).forEach((expense) => {
            if (!isDateWithin(expense.data_vencimento, range)) return;
            csv += `"despesa","${expense.id}","${String(expense.descricao || '').replace(/"/g, "'")}","","${Number(expense.valor || 0).toFixed(2)}","${expense.status}","${toIsoDate(expense.data_vencimento)}"\n`;
        });

        const stored = saveBinaryFile(tenantId, 'exports', Buffer.from(csv, 'utf8'), '.csv');
        const entry = {
            id: options.uuidv4(),
            export_type: 'finance_csv',
            period: range.key,
            created_at: nowDate(),
            user_id: actor.userId || null,
            clinica_id: tenantData.clinicId,
            file_url: stored.storageUrl
        };
        finance.exportLogs.push(entry);
        if (finance.exportLogs.length > 500) finance.exportLogs = finance.exportLogs.slice(-500);
        registerFinanceLog({
            tenantId,
            tenantData,
            actor,
            action: 'financeiro_exportado',
            entity: 'export',
            entityId: entry.id,
            before: null,
            after: entry,
            ip: context.ip || '',
            meta: {
                period: range.key
            }
        });
        persistChanges();

        return {
            success: true,
            downloadUrl: buildSignedFileUrl(tenantId, stored.storageUrl),
            exportLog: entry
        };
    }

    function actorFromTenant(tenantData) {
        return {
            tenantId: tenantData.tenantId,
            clinicId: tenantData.clinicId,
            userId: tenantData.ownerUserId || null,
            userName: tenantData.ownerName || tenantData.loginUser || 'Chefe',
            role: 'chefe'
        };
    }

    async function runScheduledJobs(now = nowDate()) {
        const tenants = getAllTenants();
        const tenantIds = Object.keys(tenants || {});
        const summaries = [];

        for (const tenantId of tenantIds) {
            const tenantData = tenants[tenantId];
            if (!tenantData || tenantData.active === false) continue;
            const finance = ensureFinanceCollections(tenantData);
            const dayKey = startOfDay(now).toISOString().slice(0, 10);
            let updatedOverdue = 0;
            let remindersSent = 0;
            let weeklyGenerated = false;

            if (finance.jobs.overdueDailyKey !== dayKey) {
                (finance.parcelas || []).forEach((parcela) => {
                    const beforeStatus = parcela.status;
                    refreshParcelaState(finance, parcela, now);
                    if (beforeStatus !== parcela.status && parcela.status === 'atrasado') {
                        updatedOverdue += 1;
                    }
                });
                (finance.contasReceber || []).forEach((conta) => refreshContaReceberState(tenantData, conta.id, now));
                finance.jobs.overdueDailyKey = dayKey;
            }

            if (finance.jobs.reminderDailyKey !== dayKey && typeof options.enqueueWASend === 'function' && typeof options.getWhatsAppClient === 'function') {
                const client = options.getWhatsAppClient(tenantId);
                if (client) {
                    for (const parcela of finance.parcelas || []) {
                        if (String(parcela.status) === 'pago') continue;
                        const conta = (finance.contasReceber || []).find((item) => String(item.id) === String(parcela.conta_receber_id));
                        const patient = conta ? getPatientById(tenantData, conta.paciente_id) : null;
                        if (!conta || !patient.phone) continue;
                        if (!parcela.reminder_flags || typeof parcela.reminder_flags !== 'object') parcela.reminder_flags = {};

                        const dueDate = startOfDay(parcela.vencimento);
                        const diffDays = Math.round((dueDate.getTime() - startOfDay(now).getTime()) / DAY_MS);
                        let reminderKey = '';
                        let template = '';
                        if (diffDays === 2 && !parcela.reminder_flags.before2d) {
                            reminderKey = 'before2d';
                            template = finance.settings.reminderTemplates.before2d;
                        } else if (diffDays === 0 && !parcela.reminder_flags.dueToday) {
                            reminderKey = 'dueToday';
                            template = finance.settings.reminderTemplates.dueToday;
                        } else if (diffDays === -3 && !parcela.reminder_flags.overdue3d) {
                            reminderKey = 'overdue3d';
                            template = finance.settings.reminderTemplates.overdue3d;
                        }
                        if (!template) continue;
                        const normalizedPhone = typeof options.normalizeChatPhone === 'function' ?
                             options.normalizeChatPhone(patient.phone)
                            : String(patient.phone || '').replace(/\D/g, '');
                        const message = applyFinanceTemplate(template, {
                            paciente: patient.name || 'Paciente',
                            parcela: buildParcelaNumberLabel(parcela),
                            valor: `R$ ${Number(parcela.valor_restante || parcela.valor || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`,
                            vencimento: toBrDate(parcela.vencimento)
                        });
                        try {
                            await options.enqueueWASend(tenantId, client, `${normalizedPhone}@c.us`, message, { source: 'finance-reminder' });
                            parcela.reminder_flags[reminderKey] = toIsoDate(now);
                            remindersSent += 1;
                        } catch (error) {
                            parcela.reminder_flags[`${reminderKey}_error`] = error.message;
                        }
                    }
                }
                finance.jobs.reminderDailyKey = dayKey;
            }

            const weekKey = `${now.getFullYear()}-${Math.ceil((startOfDay(now).getTime() - startOfDay(new Date(now.getFullYear(), 0, 1)).getTime() + DAY_MS) / WEEK_MS)}`;
            if (finance.jobs.weeklySummaryKey !== weekKey && now.getDay() === 1) {
                const dashboard = getDashboard('7d', actorFromTenant(tenantData), { tenantData, tenantId });
                const summaryText = stableStringify({
                    clinic: tenantData.clinicName || tenantData.clinicInfo.name || 'Clinica',
                    weekKey,
                    cards: dashboard.cards,
                    totalPagamentosPeriodo: dashboard.totalPagamentosPeriodo,
                    totalDespesasPeriodo: dashboard.totalDespesasPeriodo
                });
                saveBinaryFile(tenantId, 'weekly-summary', Buffer.from(summaryText, 'utf8'), '.json');
                finance.jobs.weeklySummaryKey = weekKey;
                weeklyGenerated = true;
            }

            if (updatedOverdue || remindersSent || weeklyGenerated) {
                persistChanges();
            }
            summaries.push({
                tenantId,
                updatedOverdue,
                remindersSent,
                weeklyGenerated
            });
        }

        return summaries;
    }

    function ensureLancamentos(tenantData) {
        if (!Array.isArray(tenantData.lancamentosFinanceiros)) tenantData.lancamentosFinanceiros = [];
        return tenantData.lancamentosFinanceiros;
    }

    function parseDateInput(value) {
        const parsed = value instanceof Date ? value : new Date(value || 0);
        return Number.isNaN(parsed.getTime()) ? null : parsed;
    }

    function buildFluxoRange(query) {
        const periodo = String(query.periodo || '').trim().toLowerCase();
        const now = nowDate();
        if (periodo === 'hoje') {
            return { start: startOfDay(now), end: endOfDay(now) };
        }
        if (periodo === 'semana') {
            const start = startOfDay(new Date(now.getTime() - 6 * DAY_MS));
            return { start, end: endOfDay(now) };
        }
        if (periodo === 'mes') {
            const start = new Date(now.getFullYear(), now.getMonth(), 1);
            return { start: startOfDay(start), end: endOfDay(new Date(now.getFullYear(), now.getMonth() + 1, 0)) };
        }
        const customStart = parseDateInput(query.dataInicio || query.data_inicio || '');
        const customEnd = parseDateInput(query.dataFim || query.data_fim || '');
        if (periodo === 'personalizado' && (customStart || customEnd)) {
            return {
                start: customStart ? startOfDay(customStart) : new Date(0),
                end: customEnd ? endOfDay(customEnd) : new Date(8640000000000000)
            };
        }
        return { start: startOfDay(new Date(now.getTime() - 30 * DAY_MS)), end: endOfDay(now) };
    }

    function listFluxoCaixa(query, actorInput, context = {}) {
        const { tenantData } = getFinanceContext(actorInput.tenantId || context.tenantId, context.tenantData);
        const actor = createActorSnapshot(actorInput, tenantData);
        assertClinicAccess(actor, tenantData);
        assertRoleAllowed(actor, ['chefe', 'secretaria', 'dentista']);

        const range = buildFluxoRange(query || {});
        const statusFilter = String(query.status || '').trim().toLowerCase();
        const dentistaFilter = String(query.dentista || '').trim().toLowerCase();
        const lancamentos = ensureLancamentos(tenantData);

        const rows = lancamentos.filter((item) => {
            const venc = parseDateInput(item.vencimento || item.data || item.data_pagamento);
            if (!venc || venc < range.start || venc > range.end) return false;
            if (statusFilter && String(item.status || '').toLowerCase() !== statusFilter) return false;
            if (dentistaFilter) {
                const dentista = String(item.dentista || '').toLowerCase();
                if (!dentista.includes(dentistaFilter)) return false;
            }
            return true;
        });

        let receitasRecebidas = 0;
        let receitasPendentes = 0;
        let despesasPagas = 0;
        let despesasPendentes = 0;

        rows.forEach((row) => {
            const valor = Number(row.valor || 0) || 0;
            const tipo = String(row.tipo || 'receita');
            const status = String(row.status || '').toLowerCase();
            if (tipo === 'despesa') {
                if (status === 'pago') despesasPagas += valor;
                else despesasPendentes += valor;
            } else {
                if (status === 'recebido') receitasRecebidas += valor;
                else receitasPendentes += valor;
            }
        });

        const receitasPrevistas = receitasRecebidas + receitasPendentes;
        const despesasPrevistas = despesasPagas + despesasPendentes;
        const saldo = receitasPrevistas - despesasPrevistas;
        const total_previsto = receitasPrevistas + despesasPrevistas;

        return {
            lancamentos: rows,
            totalizadores: {
                receitas: {
                    recebido: roundCurrency(receitasRecebidas),
                    a_receber: roundCurrency(receitasPendentes),
                    previsto: roundCurrency(receitasPrevistas)
                },
                despesas: {
                    pago: roundCurrency(despesasPagas),
                    a_pagar: roundCurrency(despesasPendentes),
                    previsto: roundCurrency(despesasPrevistas)
                },
                saldo: roundCurrency(saldo),
                total_previsto: roundCurrency(total_previsto)
            }
        };
    }

    function createLancamento(payload, actorInput, context = {}) {
        const { tenantData } = getFinanceContext(actorInput.tenantId || context.tenantId, context.tenantData);
        const actor = createActorSnapshot(actorInput, tenantData);
        assertClinicAccess(actor, tenantData);
        assertRoleAllowed(actor, ['chefe', 'secretaria']);

        const pacienteId = payload.paciente_id || payload.pacienteId || null;
        const valor = Number(payload.valor || 0) || 0;
        const vencimento = parseDateInput(payload.vencimento || payload.data_vencimento || payload.data);
        if (!pacienteId || !valor || !vencimento) {
            throw new FinanceValidationError('Campos obrigatorios: paciente_id, valor, vencimento', 400);
        }

        const lancamento = {
            id: options.uuidv4(),
            paciente_id: pacienteId,
            tratamento_id: payload.tratamento_id || null,
            orcamento_id: payload.orcamento_id || null,
            dentista: String(payload.dentista || '').trim(),
            plano: String(payload.plano || '').trim(),
            tratamento_nome: String(payload.tratamento_nome || '').trim(),
            dentes_regiao: String(payload.dentes_regiao || '').trim(),
            tipo: ['receita', 'despesa'].includes(String(payload.tipo || 'receita')) ? String(payload.tipo || 'receita') : 'receita',
            valor,
            vencimento: vencimento.toISOString(),
            data_pagamento: null,
            status: String(payload.status || 'pendente').toLowerCase() === 'cancelado' ? 'cancelado' : 'pendente',
            observacao: String(payload.observacao || '').trim(),
            criado_em: nowDate().toISOString()
        };

        ensureLancamentos(tenantData).push(lancamento);
        if (typeof options.saveDB === 'function') options.saveDB();
        return { success: true, lancamento };
    }

    function receberLancamento(lancamentoId, actorInput, context = {}) {
        const { tenantData } = getFinanceContext(actorInput.tenantId || context.tenantId, context.tenantData);
        const actor = createActorSnapshot(actorInput, tenantData);
        assertClinicAccess(actor, tenantData);
        assertRoleAllowed(actor, ['chefe', 'secretaria']);
        const lancamentos = ensureLancamentos(tenantData);
        const idx = lancamentos.findIndex((row) => String(row.id) === String(lancamentoId));
        if (idx === -1) throw new FinanceValidationError('Lancamento nao encontrado', 404);
        const current = lancamentos[idx];
        current.status = 'recebido';
        current.data_pagamento = nowDate().toISOString();
        lancamentos[idx] = current;
        if (typeof options.saveDB === 'function') options.saveDB();
        return { success: true, lancamento: current };
    }

    function calcularComissoes(query, actorInput, context = {}) {
        const { tenantData } = getFinanceContext(actorInput.tenantId || context.tenantId, context.tenantData);
        const actor = createActorSnapshot(actorInput, tenantData);
        assertClinicAccess(actor, tenantData);
        assertRoleAllowed(actor, ['chefe', 'secretaria']);

        const month = Math.max(1, Math.min(12, Number(query.mes || nowDate().getMonth() + 1) || (nowDate().getMonth() + 1)));
        const year = Number(query.ano || nowDate().getFullYear()) || nowDate().getFullYear();
        const start = new Date(year, month - 1, 1);
        const end = new Date(year, month, 0, 23, 59, 59, 999);
        const dentistaFilter = String(query.dentista || '').trim().toLowerCase();

        const lancamentos = ensureLancamentos(tenantData);
        const employees = Array.isArray(tenantData.employees) ? tenantData.employees : [];
        const rows = {};

        lancamentos.forEach((item) => {
            if (String(item.tipo || 'receita') !== 'receita') return;
            if (String(item.status || '') !== 'recebido') return;
            const pago = parseDateInput(item.data_pagamento || item.vencimento);
            if (!pago || pago < start || pago > end) return;
            const dentista = String(item.dentista || '').trim();
            if (dentistaFilter && !dentista.toLowerCase().includes(dentistaFilter)) return;
            if (!rows[dentista]) rows[dentista] = { dentista, total_recebido: 0 };
            rows[dentista].total_recebido += Number(item.valor || 0) || 0;
        });

        return Object.values(rows).map((row) => {
            const employee = employees.find((e) => String(e.name || '').trim().toLowerCase() === String(row.dentista || '').toLowerCase());
            const percentual = Math.max(0, Math.min(100, Number(employee.commission_percentage || 0) || 0));
            return {
                dentista: row.dentista,
                total_recebido: roundCurrency(row.total_recebido),
                percentual_comissao: percentual,
                valor_comissao: roundCurrency((row.total_recebido * percentual) / 100)
            };
        });
    }

    function exportLancamentos(query, actorInput, context = {}) {
        const { tenantId, tenantData } = getFinanceContext(actorInput.tenantId || context.tenantId, context.tenantData);
        const actor = createActorSnapshot(actorInput, tenantData);
        assertClinicAccess(actor, tenantData);
        assertRoleAllowed(actor, ['chefe']);

        const range = buildFluxoRange({
            periodo: 'personalizado',
            dataInicio: query.dataInicio || query.data_inicio || '',
            dataFim: query.dataFim || query.data_fim || ''
        });
        const lancamentos = ensureLancamentos(tenantData);

        let csv = 'id,tipo,valor,vencimento,status,paciente_id,dentista,plano,tratamento\n';
        lancamentos.forEach((row) => {
            const venc = parseDateInput(row.vencimento || row.data);
            if (!venc || venc < range.start || venc > range.end) return;
            csv += `"${row.id}","${row.tipo}","${Number(row.valor || 0).toFixed(2)}","${toIsoDate(row.vencimento || row.data)}","${row.status}","${row.paciente_id || ''}","${String(row.dentista || '').replace(/\"/g, "'")}","${String(row.plano || '').replace(/\"/g, "'")}","${String(row.tratamento_nome || '').replace(/\"/g, "'")}"\n`;
        });

        const stored = saveBinaryFile(tenantId, 'exports', Buffer.from(csv, 'utf8'), '.csv');
        return {
            success: true,
            downloadUrl: buildSignedFileUrl(tenantId, stored.storageUrl)
        };
    }

    return {
        STORAGE_PROTOCOL,
        ensureFinanceCollections,
        assertClinicAccess,
        assertRoleAllowed,
        resolveSignedFileRequest,
        buildSignedFileUrl,
        createContaReceberFromTratamento,
        registerPayment,
        refundPayment,
        generateReceipt,
        getPatientFinanceSummary,
        getDashboard,
        createDespesa,
        listDespesas,
        sendWhatsAppCharge,
        reconcileTransactions,
        exportFinanceCsv,
        listFluxoCaixa,
        createLancamento,
        receberLancamento,
        calcularComissoes,
        exportLancamentos,
        runScheduledJobs
    };
}

module.exports = {
    createFinanceService
};
