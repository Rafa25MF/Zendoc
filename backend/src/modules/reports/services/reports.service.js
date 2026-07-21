function createReportsService() {
    function parseDate(value) {
        const raw = String(value || '').trim();
        if (!raw) return null;
        if (/^\d{2}\/\d{2}\/\d{4}$/.test(raw)) {
            const [d, m, y] = raw.split('/').map(Number);
            return new Date(y, m - 1, d);
        }
        const dt = new Date(raw);
        return Number.isNaN(dt.getTime()) ? null : dt;
    }

    function buildDateRange(query) {
        const start = parseDate(query.dataInicio || query.data_inicio || '');
        const end = parseDate(query.dataFim || query.data_fim || '');
        if (!start && !end) return null;
        const rangeStart = start || new Date(0);
        const rangeEnd = end || new Date(8640000000000000);
        rangeEnd.setHours(23, 59, 59, 999);
        return { start: rangeStart, end: rangeEnd };
    }

    function withinRange(dateValue, range) {
        if (!range) return true;
        const dt = dateValue instanceof Date ? dateValue : parseDate(dateValue);
        if (!dt) return false;
        return dt >= range.start && dt <= range.end;
    }

    function getTreatmentDate(item) {
        return parseDate(item.data_pagamento || item.vencimento || item.updatedAt || item.createdAt || item.data_inicio || item.data || '');
    }

    function normalizeText(value) {
        return String(value || '').trim();
    }

    function matchDentist(item, filter, employeeMap) {
        const raw = String(filter || '').trim().toLowerCase();
        if (!raw) return true;
        if (String(item.dentista_id || '') === raw) return true;
        const nameFromItem = String(item.dentista_nome || item.dentista || item.dentistName || item.doctor || '').trim().toLowerCase();
        if (nameFromItem && nameFromItem.includes(raw)) return true;
        const emp = employeeMap.get(String(item.dentista_id || ''));
        const empName = String(emp.name || '').trim().toLowerCase();
        if (empName && empName.includes(raw)) return true;
        return false;
    }

    function getTreatmentName(item) {
        return normalizeText(item.tratamento_nome || item.plano_tratamento || item.procedimento || item.procedure_code || 'Tratamento');
    }

    function getTreatmentPlan(item) {
        return normalizeText(item.plano || item.plano_tratamento || '');
    }

    function getTreatmentValue(item) {
        const raw = Number(item.valor || item.valor_total || item.valor_total_calculado || 0) || 0;
        return raw;
    }

    function isReceitasQuery(query) {
        const raw = String(query.tipo || '').trim().toLowerCase();
        return raw === 'receitas' || raw === 'receita';
    }

    function getReceitasRows(req) {
        const rows = Array.isArray(req.tenantData.lancamentosFinanceiros) ?
             req.tenantData.lancamentosFinanceiros
            : [];
        return rows.filter((item) => {
            const tipo = String(item.tipo || 'receita').toLowerCase();
            if (tipo && tipo !== 'receita') return false;
            const status = String(item.status || '').toLowerCase();
            if (!status) return false;
            return ['recebido', 'pago'].includes(status);
        });
    }

    function parsePeriodStart(period) {
        const raw = String(period || '30d').trim().toLowerCase();
        const m = raw.match(/^(\d+)(d|m|y)$/);
        const now = Date.now();
        if (!m) return new Date(now - 30 * 86400000);
        const value = Number(m[1]) || 30;
        const unit = m[2];
        if (unit === 'd') return new Date(now - value * 86400000);
        if (unit === 'm') return new Date(now - value * 30 * 86400000);
        return new Date(now - value * 365 * 86400000);
    }

    function scopedAppointments(req, start) {
        const role = String(req.actor.role || '').trim().toLowerCase();
        const dentistId = String(req.actor.dentistId || '').trim();
        const rows = (req.tenantData.appointments || []).filter((apt) => {
            const dt = parseDate(apt.date);
            if (!dt || dt < start) return false;
            if (role !== 'dentista') return true;
            return !dentistId || String(apt.dentista_id || '') === dentistId;
        });
        return rows;
    }

    function summary(req, query) {
        const start = parsePeriodStart(query.period || '30d');
        const rows = scopedAppointments(req, start);
        const comparecimentos = rows.filter((apt) => ['compareceu', 'concluido', 'finalizado'].includes(String(apt.status || '').toLowerCase())).length;
        const cancelamentos = rows.filter((apt) => String(apt.status || '').toLowerCase().includes('cancel')).length;
        const pacientesAtivos = new Set(rows.map((apt) => String(apt.phone || '').replace(/\D/g, '')).filter(Boolean)).size;
        return {
            period: String(query.period || '30d'),
            total_consultas: rows.length,
            comparecimentos,
            cancelamentos,
            pacientes_ativos: pacientesAtivos
        };
    }

    function procedures(req, query) {
        const start = parsePeriodStart(query.period || '30d');
        const top = Math.max(1, Math.min(50, Number(query.top || 10) || 10));
        const counts = {};
        (req.tenantData.tratamentos || []).forEach((item) => {
            const dt = parseDate(item.updatedAt || item.createdAt || item.data_inicio);
            if (dt && dt < start) return;
            const key = String(item.procedure_code || item.procedimento || item.status || item.plano_tratamento || 'nao_informado').trim().toLowerCase();
            counts[key] = (counts[key] || 0) + 1;
        });
        return {
            period: String(query.period || '30d'),
            items: Object.keys(counts)
                .map((k) => ({ procedure_code: k, total: counts[k] }))
                .sort((a, b) => b.total - a.total)
                .slice(0, top)
        };
    }

    function dentists(req, query) {
        const start = parsePeriodStart(query.period || '30d');
        const counts = {};
        scopedAppointments(req, start).forEach((apt) => {
            const key = String(apt.dentista_id || apt.doctor || 'sem_dentista');
            counts[key] = (counts[key] || 0) + 1;
        });
        return {
            period: String(query.period || '30d'),
            items: Object.keys(counts)
                .map((k) => ({ dentist_id: k, total_consultas: counts[k] }))
                .sort((a, b) => b.total_consultas - a.total_consultas)
        };
    }

    function topPatients(req, query) {
        const start = parsePeriodStart(query.period || '365d');
        const limit = Math.max(1, Math.min(100, Number(query.limit || 10) || 10));
        const byPatient = {};

        (req.tenantData.finance.pagamentos || []).forEach((pg) => {
            const dt = parseDate(pg.data_pagamento || pg.data || pg.created_at);
            if (dt && dt < start) return;
            const patientId = String(pg.paciente_id || pg.patient_id || 'desconhecido');
            if (!byPatient[patientId]) byPatient[patientId] = 0;
            byPatient[patientId] += Number(pg.valor || pg.amount || 0) || 0;
        });

        const patients = req.tenantData.patients || [];
        return {
            period: String(query.period || '365d'),
            items: Object.keys(byPatient)
                .map((id) => {
                    const patient = patients.find((p) => String(p.id) === id);
                    return {
                        patient_id: id,
                        nome: patient.name || patient.nome || 'Paciente',
                        total_gasto: Number(byPatient[id] || 0)
                    };
                })
                .sort((a, b) => b.total_gasto - a.total_gasto)
                .slice(0, limit)
        };
    }

    function vendasPorProfissional(req, query) {
        const range = buildDateRange(query || {});
        const dentistFilter = query.dentista || '';
        const employeeMap = new Map((req.tenantData.employees || []).map((e) => [String(e.id), e]));
        const useReceitas = isReceitasQuery(query || {});
        const baseRows = useReceitas ? getReceitasRows(req) : (req.tenantData.tratamentos || []);
        const groups = {};

        baseRows.forEach((item) => {
            const date = getTreatmentDate(item);
            if (range && (!date || !withinRange(date, range))) return;
            if (!matchDentist(item, dentistFilter, employeeMap)) return;
            const emp = employeeMap.get(String(item.dentista_id || ''));
            const name = String(emp.name || item.dentista || item.dentista_nome || item.dentistName || item.doctor || 'Sem dentista').trim();
            if (!groups[name]) groups[name] = { dentista: name, qtd_tratamentos: 0, valor_total: 0 };
            groups[name].qtd_tratamentos += 1;
            groups[name].valor_total += getTreatmentValue(item);
        });

        return Object.values(groups).sort((a, b) => b.valor_total - a.valor_total);
    }

    function vendasPorPlanos(req, query) {
        const range = buildDateRange(query || {});
        const dentistFilter = query.dentista || '';
        const employeeMap = new Map((req.tenantData.employees || []).map((e) => [String(e.id), e]));
        const useReceitas = isReceitasQuery(query || {});
        const baseRows = useReceitas ? getReceitasRows(req) : (req.tenantData.tratamentos || []);
        const groups = {};

        baseRows.forEach((item) => {
            const date = getTreatmentDate(item);
            if (range && (!date || !withinRange(date, range))) return;
            if (!matchDentist(item, dentistFilter, employeeMap)) return;
            const plan = getTreatmentPlan(item) || 'Sem plano';
            if (!groups[plan]) groups[plan] = { plano: plan, qtd: 0, valor_total: 0 };
            groups[plan].qtd += 1;
            groups[plan].valor_total += getTreatmentValue(item);
        });

        return Object.values(groups).sort((a, b) => b.valor_total - a.valor_total);
    }

    function vendasPorTratamentos(req, query) {
        const range = buildDateRange(query || {});
        const dentistFilter = query.dentista || '';
        const employeeMap = new Map((req.tenantData.employees || []).map((e) => [String(e.id), e]));
        const useReceitas = isReceitasQuery(query || {});
        const baseRows = useReceitas ? getReceitasRows(req) : (req.tenantData.tratamentos || []);
        const groups = {};

        baseRows.forEach((item) => {
            const date = getTreatmentDate(item);
            if (range && (!date || !withinRange(date, range))) return;
            if (!matchDentist(item, dentistFilter, employeeMap)) return;
            const name = getTreatmentName(item);
            if (!groups[name]) groups[name] = { tratamento_nome: name, qtd: 0, valor_total: 0 };
            groups[name].qtd += 1;
            groups[name].valor_total += getTreatmentValue(item);
        });

        const page = Math.max(1, Number(query.page || 1) || 1);
        const limit = Math.max(1, Math.min(100, Number(query.limit || 10) || 10));
        const items = Object.values(groups).sort((a, b) => b.valor_total - a.valor_total);
        const start = (page - 1) * limit;
        return {
            page,
            limit,
            total: items.length,
            items: items.slice(start, start + limit)
        };
    }

    function vendasTratamentoDetalhe(req, query, nomeTratamento) {
        const range = buildDateRange(query || {});
        const dentistFilter = query.dentista || '';
        const employeeMap = new Map((req.tenantData.employees || []).map((e) => [String(e.id), e]));
        const useReceitas = isReceitasQuery(query || {});
        const baseRows = useReceitas ? getReceitasRows(req) : (req.tenantData.tratamentos || []);
        const nome = String(nomeTratamento || '').trim().toLowerCase();
        const patientMap = new Map((req.tenantData.patients || []).map((p) => [String(p.id), p]));

        const rows = baseRows.filter((item) => {
            const date = getTreatmentDate(item);
            if (range && (!date || !withinRange(date, range))) return false;
            if (!matchDentist(item, dentistFilter, employeeMap)) return false;
            const itemName = getTreatmentName(item).toLowerCase();
            return itemName === nome;
        }).map((item) => {
            const date = getTreatmentDate(item);
            const patientId = item.paciente_id || item.pacienteId || item.patientId || '';
            const patient = patientMap.get(String(patientId || ''));
            return {
                data: date ? date.toISOString().slice(0, 10) : '',
                paciente_nome: String(patient.name || patient.nome || 'Paciente').trim(),
                plano: getTreatmentPlan(item),
                valor: getTreatmentValue(item)
            };
        });

        const page = Math.max(1, Number(query.page || 1) || 1);
        const limit = Math.max(1, Math.min(100, Number(query.limit || 10) || 10));
        const start = (page - 1) * limit;
        return {
            page,
            limit,
            total: rows.length,
            items: rows.slice(start, start + limit)
        };
    }

    function vendasPorEspecialidades(req, query) {
        const range = buildDateRange(query || {});
        const dentistFilter = query.dentista || '';
        const employeeMap = new Map((req.tenantData.employees || []).map((e) => [String(e.id), e]));
        const useReceitas = isReceitasQuery(query || {});
        const baseRows = useReceitas ? getReceitasRows(req) : (req.tenantData.tratamentos || []);
        const groups = {};

        baseRows.forEach((item) => {
            const date = getTreatmentDate(item);
            if (range && (!date || !withinRange(date, range))) return;
            if (!matchDentist(item, dentistFilter, employeeMap)) return;
            const esp = normalizeText(item.especialidade || item.especialidade_nome || 'Sem especialidade');
            if (!groups[esp]) groups[esp] = { especialidade: esp, qtd: 0, valor_total: 0 };
            groups[esp].qtd += 1;
            groups[esp].valor_total += getTreatmentValue(item);
        });

        return Object.values(groups).sort((a, b) => b.valor_total - a.valor_total);
    }

    function financeSummary(req, query) {
        const today = new Date();
        const month = Math.max(1, Math.min(12, Number(query.mes || today.getMonth() + 1) || (today.getMonth() + 1)));
        const year = Number(query.ano || today.getFullYear()) || today.getFullYear();
        const start = new Date(year, month - 1, 1);
        const end = new Date(year, month, 0, 23, 59, 59, 999);

        let receitas_recebidas = 0;
        let receitas_a_receber = 0;
        let despesas_pagas = 0;
        let despesas_a_pagar = 0;

        const lancamentos = Array.isArray(req.tenantData.lancamentosFinanceiros) ?
             req.tenantData.lancamentosFinanceiros
            : [];

        if (lancamentos.length) {
            lancamentos.forEach((item) => {
                const venc = parseDate(item.vencimento || item.data || item.data_pagamento);
                const pago = parseDate(item.data_pagamento || item.vencimento || item.data);
                const valor = Number(item.valor || 0) || 0;
                if (String(item.tipo || 'receita') === 'despesa') {
                    if (String(item.status || '').toLowerCase() === 'pago' && pago && pago >= start && pago <= end) {
                        despesas_pagas += valor;
                    } else if (String(item.status || '').toLowerCase() === 'pendente' && venc && venc >= start && venc <= end) {
                        despesas_a_pagar += valor;
                    }
                } else {
                    if (String(item.status || '').toLowerCase() === 'recebido' && pago && pago >= start && pago <= end) {
                        receitas_recebidas += valor;
                    } else if (String(item.status || '').toLowerCase() === 'pendente' && venc && venc >= start && venc <= end) {
                        receitas_a_receber += valor;
                    }
                }
            });
        } else {
            const finance = req.tenantData.finance || {};
            const parcelas = Array.isArray(finance.parcelas) ? finance.parcelas : [];
            const despesas = Array.isArray(finance.despesas) ? finance.despesas : [];

            parcelas.forEach((parcela) => {
                const venc = parseDate(parcela.vencimento);
                const pago = parseDate(parcela.data_pagamento);
                const status = String(parcela.status || '').toLowerCase();
                const valorPago = Number(parcela.valor_pago || 0) || 0;
                const valorRestante = Number(parcela.valor_restante || parcela.valor || 0) || 0;
                if (status === 'pago' || status === 'parcial') {
                    if (pago && pago >= start && pago <= end) receitas_recebidas += valorPago || Number(parcela.valor || 0) || 0;
                } else if ((status === 'pendente' || status === 'atrasado') && venc && venc >= start && venc <= end) {
                    receitas_a_receber += valorRestante || Number(parcela.valor || 0) || 0;
                }
            });

            despesas.forEach((despesa) => {
                const venc = parseDate(despesa.data_vencimento);
                const pago = parseDate(despesa.data_pagamento);
                const status = String(despesa.status || '').toLowerCase();
                const valor = Number(despesa.valor || 0) || 0;
                if (status === 'pago' && pago && pago >= start && pago <= end) {
                    despesas_pagas += valor;
                } else if (status !== 'pago' && venc && venc >= start && venc <= end) {
                    despesas_a_pagar += valor;
                }
            });
        }

        const receitas_previstas = receitas_recebidas + receitas_a_receber;
        const despesas_previstas = despesas_pagas + despesas_a_pagar;
        const saldo = receitas_previstas - despesas_previstas;

        return {
            receitas_recebidas,
            receitas_a_receber,
            receitas_previstas,
            despesas_pagas,
            despesas_a_pagar,
            despesas_previstas,
            saldo
        };
    }

    function patientsSummary(req) {
        const patients = Array.isArray(req.tenantData.patients) ? req.tenantData.patients : [];
        const appointments = Array.isArray(req.tenantData.appointments) ? req.tenantData.appointments : [];
        const treatments = Array.isArray(req.tenantData.tratamentos) ? req.tenantData.tratamentos : [];
        const today = new Date();
        const month = today.getMonth();
        const year = today.getFullYear();

        const birthdayCount = patients.filter((p) => {
            const birthday = String(p.birthday || p.date_of_birth || p.data_nascimento || p.birthDate || '').trim();
            if (!birthday) return false;
            if (/^\d{2}\/\d{2}/.test(birthday)) {
                const [, mm] = birthday.split('/').map(Number);
                return (mm - 1) === month;
            }
            const parsed = parseDate(birthday);
            return parsed ? parsed.getMonth() === month : false;
        }).length;

        const sixMonthsAgo = new Date();
        sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 6);
        const attendedSet = new Set();
        appointments.forEach((apt) => {
            const dt = parseDate(apt.date);
            if (!dt || dt < sixMonthsAgo) return;
            if (apt.phone) attendedSet.add(String(apt.phone));
        });

        const lancamentos = Array.isArray(req.tenantData.lancamentosFinanceiros) ?
             req.tenantData.lancamentosFinanceiros
            : [];
        const overduePatients = new Set();
        if (lancamentos.length) {
            lancamentos.forEach((item) => {
                const venc = parseDate(item.vencimento || item.data);
                const status = String(item.status || '').toLowerCase();
                if (String(item.tipo || 'receita') === 'receita' && status === 'pendente' && venc && venc < today) {
                    overduePatients.add(String(item.paciente_id || ''));
                }
            });
        } else {
            const parcelas = Array.isArray(req.tenantData.finance.parcelas) ? req.tenantData.finance.parcelas : [];
            parcelas.forEach((parcela) => {
                const venc = parseDate(parcela.vencimento);
                const status = String(parcela.status || '').toLowerCase();
                if ((status === 'atrasado' || status === 'pendente') && venc && venc < today) {
                    overduePatients.add(String(parcela.paciente_id || parcela.patient_id || ''));
                }
            });
        }

        const newThisMonth = patients.filter((p) => {
            const created = parseDate(p.createdAt || p.created_at || p.firstAppointment || '');
            if (!created) return false;
            return created.getMonth() === month && created.getFullYear() === year;
        }).length;

        const openTreatmentPatients = new Set();
        treatments.forEach((t) => {
            const status = String(t.status || '').toLowerCase();
            if (['pendente', 'em_andamento', 'avaliacao'].includes(status)) {
                openTreatmentPatients.add(String(t.paciente_id || ''));
            }
        });

        const upcomingAppointmentsByPatient = new Set();
        appointments.forEach((apt) => {
            const dt = parseDate(apt.date);
            if (!dt || dt < today) return;
            if (apt.phone) upcomingAppointmentsByPatient.add(String(apt.phone));
        });

        let tratamentoSemConsulta = 0;
        openTreatmentPatients.forEach((patientId) => {
            const patient = patients.find((p) => String(p.id) === String(patientId));
            if (!patient) return;
            if (!patient.phone || !upcomingAppointmentsByPatient.has(String(patient.phone))) {
                tratamentoSemConsulta += 1;
            }
        });

        return {
            total: patients.length,
            aniversariantes_mes: birthdayCount,
            atendidos_6_meses: attendedSet.size,
            com_debito_atraso: overduePatients.size,
            novos_no_mes: newThisMonth,
            tratamento_aberto_sem_consulta: tratamentoSemConsulta
        };
    }

    return {
        summary,
        procedures,
        dentists,
        topPatients,
        vendasPorProfissional,
        vendasPorPlanos,
        vendasPorTratamentos,
        vendasTratamentoDetalhe,
        vendasPorEspecialidades,
        financeSummary,
        patientsSummary
    };
}

module.exports = {
    createReportsService
};

