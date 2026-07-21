(function () {
    'use strict';

    const TAB_KEYS = ['profile', 'record', 'odontogram', 'procedures', 'finance', 'media', 'documents', 'history'];
    const ODONTO_UPPER = [18, 17, 16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26, 27, 28];
    const ODONTO_LOWER = [48, 47, 46, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35, 36, 37, 38];
    const ODONTO_ALL = [...ODONTO_UPPER, ...ODONTO_LOWER];
    const PATIENT_PROFILE_CACHE_TTL_MS = 30000;
    const ODONTO_TOOLTIP_DELAY_MS = 300;
    const ODONTO_PROCEDURES = ['avaliacao', 'carie', 'restauracao', 'canal', 'extracao', 'implante', 'coroa', 'protese', 'limpeza', 'outro'];
    const TOOTH_META = {
        avaliacao: { label: 'Avaliacao', color: '#94a3b8', soft: '#f8fafc', stroke: '#cbd5e1' },
        carie: { label: 'Carie', color: '#ef4444', soft: '#fee2e2', stroke: '#dc2626' },
        restauracao: { label: 'Restauracao', color: '#2563eb', soft: '#dbeafe', stroke: '#1d4ed8' },
        canal: { label: 'Canal', color: '#8b5cf6', soft: '#ede9fe', stroke: '#7c3aed' },
        extracao: { label: 'Extracao', color: '#64748b', soft: '#e2e8f0', stroke: '#475569' },
        implante: { label: 'Implante', color: '#16a34a', soft: '#dcfce7', stroke: '#15803d' },
        coroa: { label: 'Coroa', color: '#f97316', soft: '#ffedd5', stroke: '#ea580c' },
        protese: { label: 'Protese', color: '#d97706', soft: '#fef3c7', stroke: '#b45309' },
        limpeza: { label: 'Limpeza', color: '#38bdf8', soft: '#e0f2fe', stroke: '#0ea5e9' },
        outro: { label: 'Outro', color: '#475569', soft: '#f1f5f9', stroke: '#334155' }
    };
    const TOOTH_SHAPES = {
        upper: {
            molar: 'M9 21C9 11 15 7 24 7C33 7 39 11 39 21C39 27 36.6 33.4 33.4 38.5L31 61.2C30.6 64.9 28.8 67 26.8 67C24.9 67 24.4 63.8 24 60.7C23.6 63.8 23.1 67 21.2 67C19.2 67 17.4 64.9 17 61.2L14.6 38.5C11.4 33.4 9 27 9 21Z',
            premolar: 'M11 20C11 11.5 16 7 24 7C32 7 37 11.5 37 20C37 26.3 34.9 32 31.6 37.4L29.5 60.8C29.1 64.8 27.4 67 25.5 67C24.6 67 24.1 64.9 24 61.9C23.9 64.9 23.4 67 22.5 67C20.6 67 18.9 64.8 18.5 60.8L16.4 37.4C13.1 32 11 26.3 11 20Z',
            canine: 'M15 18C15 10.5 18.8 7 24 7C29.2 7 33 10.5 33 18C33 23.1 31.4 27.8 28.7 32.7L26.8 59.8C26.5 64.8 25.5 67 24 67C22.5 67 21.5 64.8 21.2 59.8L19.3 32.7C16.6 27.8 15 23.1 15 18Z',
            incisor: 'M16.5 16.5C16.5 10 19.6 7 24 7C28.4 7 31.5 10 31.5 16.5C31.5 21.3 30.2 26 28.2 30.7L26.4 59.7C26.1 64.8 25.2 67 24 67C22.8 67 21.9 64.8 21.6 59.7L19.8 30.7C17.8 26 16.5 21.3 16.5 16.5Z'
        },
        lower: {
            molar: 'M10 13C10 7.6 15.4 5 24 5C32.6 5 38 7.6 38 13C38 17.4 36.3 22.1 33.6 27L31.1 52.5C30.6 57.9 28.3 61 26 61C24.8 61 24.2 57.8 24 54.4C23.8 57.8 23.2 61 22 61C19.7 61 17.4 57.9 16.9 52.5L14.4 27C11.7 22.1 10 17.4 10 13Z',
            premolar: 'M12 12.5C12 7.7 16.5 5 24 5C31.5 5 36 7.7 36 12.5C36 17.1 34.4 21.4 31.8 26L29.8 50.8C29.4 56.6 27.3 60 25.2 60C24.5 60 24.1 57.3 24 54.2C23.9 57.3 23.5 60 22.8 60C20.7 60 18.6 56.6 18.2 50.8L16.2 26C13.6 21.4 12 17.1 12 12.5Z',
            canine: 'M16 11.2C16 7.1 19.1 5 24 5C28.9 5 32 7.1 32 11.2C32 15.3 30.8 19.2 28.8 23.8L26.9 49.8C26.5 56.6 25.5 60 24 60C22.5 60 21.5 56.6 21.1 49.8L19.2 23.8C17.2 19.2 16 15.3 16 11.2Z',
            incisor: 'M17 10.8C17 6.8 19.7 5 24 5C28.3 5 31 6.8 31 10.8C31 14.5 29.9 18.2 28.2 22.8L26.5 49.4C26.1 56.6 25.1 60 24 60C22.9 60 21.9 56.6 21.5 49.4L19.8 22.8C18.1 18.2 17 14.5 17 10.8Z'
        }
    };
    let odontogramTooltipTimer = null;

    function escapeHtmlSafe(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function getState() {
        if (!window.patientProfileState || typeof window.patientProfileState !== 'object') {
            window.patientProfileState = typeof createEmptyPatientProfileState === 'function'
                ? createEmptyPatientProfileState()
                : {};
        }
        return window.patientProfileState;
    }

    function resetStateForPatient(patient) {
        const empty = typeof createEmptyPatientProfileState === 'function'
            ? createEmptyPatientProfileState()
            : { activeTab: 'profile', loadedTabs: {} };
        const state = getState();
        Object.keys(state).forEach((key) => delete state[key]);
        Object.assign(state, empty, {
            patientId: patient?.id || patient?.phone || null,
            patientPhone: patient?.phone || null,
            patient: patient ? { ...patient } : null,
            activeTab: 'profile'
        });
        return state;
    }

    function normalizePhone(value) {
        if (typeof normalizeChatPhone === 'function') return normalizeChatPhone(value || '');
        return String(value || '').replace(/\D+/g, '');
    }

    function normalizeTab(value) {
        const raw = String(value || '').trim().toLowerCase();
        if (raw === 'overview') return 'profile';
        if (raw === 'anamnese' || raw === 'prontuario') return 'record';
        if (raw === 'budgets' || raw === 'orcamentos') return 'finance';
        if (raw === 'tratamentos' || raw === 'treatments') return 'procedures';
        return TAB_KEYS.includes(raw) ? raw : 'profile';
    }

    function getButtonTabId(tab) {
        return tab === 'finance' ? 'budgets' : tab;
    }

    function parseDateTime(dateValue, timeValue) {
        if (!dateValue) return null;
        if (dateValue instanceof Date && !Number.isNaN(dateValue.getTime())) return dateValue;
        const raw = String(dateValue).trim();
        const br = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
        if (br) {
            const parts = String(timeValue || '00:00').split(':').map((item) => Number(item || 0));
            return new Date(Number(br[3]), Number(br[2]) - 1, Number(br[1]), parts[0] || 0, parts[1] || 0, 0, 0);
        }
        const parsed = new Date(raw);
        return Number.isNaN(parsed.getTime()) ? null : parsed;
    }

    function formatDate(value, withTime) {
        const parsed = parseDateTime(value);
        if (!parsed) return value ? String(value) : '-';
        return parsed.toLocaleString('pt-BR', withTime
            ? { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }
            : { day: '2-digit', month: '2-digit', year: 'numeric' });
    }

    function formatMoney(value) {
        const amount = Number(value || 0) || 0;
        return amount.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    }

    function resolvePatientId(patient) {
        const state = getState();
        return String(patient?.id || patient?.phone || state.patientId || window.currentViewingPatientId || '').trim();
    }

    function firstFilled() {
        for (let idx = 0; idx < arguments.length; idx += 1) {
            const value = arguments[idx];
            if (value !== undefined && value !== null && String(value).trim()) return String(value).trim();
        }
        return '';
    }

    function getRole() {
        return typeof getCurrentActorRole === 'function' ? getCurrentActorRole() : 'chefe';
    }

    function canEditClinicalData() {
        return getRole() !== 'secretaria';
    }

    function featureEnabled(featureKey) {
        return !(window.currentFeatures && window.currentFeatures[featureKey] === false);
    }

    function listToTextarea(value) {
        if (Array.isArray(value)) return value.join('\n');
        return String(value || '').trim();
    }

    function hasMeaningfulValue(value) {
        if (Array.isArray(value)) return value.length > 0;
        return value !== undefined && value !== null && String(value).trim() !== '';
    }

    function renderDisplayValue(value, placeholder) {
        if (hasMeaningfulValue(value)) return escapeHtmlSafe(value);
        return `<span class="pp-empty">${escapeHtmlSafe(placeholder || 'Nao informado')}</span>`;
    }

    function renderFieldBlock(label, value, helper) {
        return `
            <div class="pp-field">
                <span class="pp-label">${escapeHtmlSafe(label)}</span>
                <div class="pp-value">${renderDisplayValue(value, 'Nao informado')}</div>
                ${helper ? `<div class="pp-helper">${escapeHtmlSafe(helper)}</div>` : ''}
            </div>
        `;
    }

    function renderMetricStat(icon, label, value, helper) {
        return `
            <div class="pp-metric">
                <div class="pp-metric-icon"><i class="${escapeHtmlSafe(icon)}"></i></div>
                <div class="pp-metric-body">
                    <div class="pp-metric-value">${renderDisplayValue(value, '0')}</div>
                    <div class="pp-metric-label">${escapeHtmlSafe(label)}</div>
                    ${helper ? `<div class="pp-metric-helper">${escapeHtmlSafe(helper)}</div>` : ''}
                </div>
            </div>
        `;
    }

    function renderReadArea(label, value, placeholder) {
        return `
            <div class="pp-stack">
                <span class="pp-label">${escapeHtmlSafe(label)}</span>
                <div class="pp-readarea">${renderDisplayValue(value, placeholder || 'Nenhum registro ainda')}</div>
            </div>
        `;
    }

    function renderSectionIntro(eyebrow, title, description, extra) {
        let safeDescription = description;
        let safeExtra = extra;
        if (!safeExtra && typeof safeDescription === 'string' && /<[^>]+>/.test(safeDescription)) {
            safeExtra = safeDescription;
            safeDescription = '';
        }
        return `
            <div class="pp-section-intro">
                <div>
                    <div class="pp-section-eyebrow">${escapeHtmlSafe(eyebrow)}</div>
                    <h3 class="pp-card-title">${escapeHtmlSafe(title)}</h3>
                    ${safeDescription ? `<p class="pp-section-copy">${escapeHtmlSafe(safeDescription)}</p>` : ''}
                </div>
                ${safeExtra || ''}
            </div>
        `;
    }

    function renderStatusChip(label, tone, outline) {
        const safeTone = String(tone || 'slate');
        const modifier = outline ? ` pp-chip--${safeTone}-outline` : ` pp-chip--${safeTone}`;
        return `<span class="pp-chip${modifier}">${escapeHtmlSafe(label)}</span>`;
    }

    function getPreferredContact(patient) {
        const preferred = firstFilled(patient.contato_preferido, patient.preferred_contact, patient.phone ? 'WhatsApp' : '', '');
        const phone = firstFilled(patient.phone, patient.telefone, '');
        if (!preferred && !phone) return '';
        return [preferred || 'Contato', phone].filter(Boolean).join(' • ');
    }

    function getPatientAttentionText(summary, futureRows, medicalAttention) {
        if (Array.isArray(medicalAttention) && medicalAttention.length) return medicalAttention[0];
        if (summary?.retorno_recomendado) return `Retorno recomendado para ${formatDate(summary.retorno_recomendado)}.`;
        if (futureRows?.length) {
            const next = futureRows[0];
            return `Proximo atendimento em ${escapeHtmlSafe(`${next.date || '-'} ${next.time || ''}`.trim())}.`;
        }
        return '';
    }

    function getToothFamily(tooth) {
        const number = Number(String(tooth).slice(-1));
        if ([1, 2].includes(number)) return 'incisor';
        if (number === 3) return 'canine';
        if ([4, 5].includes(number)) return 'premolar';
        return 'molar';
    }

    function getToothShapePath(tooth) {
        const arch = ODONTO_UPPER.includes(Number(tooth)) ? 'upper' : 'lower';
        const family = getToothFamily(tooth);
        return TOOTH_SHAPES[arch][family];
    }

    function getOdontogramVisualState(info) {
        if (!info?.latest) return { key: 'empty', label: 'Sem historico', fill: '#FFFFFF', border: '#E2E8F0', chip: 'slate' };
        const status = String(info.latest.status_dente || '').toLowerCase();
        if (status === 'tratado') return { key: 'done', label: 'Finalizado', fill: '#D1FAE5', border: '#10B981', chip: 'emerald' };
        if (status === 'em_tratamento') return { key: 'progress', label: 'Em tratamento', fill: '#FEF3C7', border: '#F59E0B', chip: 'amber' };
        return { key: 'history', label: 'Com historico', fill: '#EDE9FE', border: '#7C3AED', chip: 'violet' };
    }

    function metricCard(label, value, helper) {
        return `
            <article class="patient-profile-kpi">
                <p class="patient-profile-kpi-label">${escapeHtmlSafe(label)}</p>
                <div class="patient-profile-kpi-value">${escapeHtmlSafe(value)}</div>
                ${helper ? `<p class="patient-profile-kpi-helper">${escapeHtmlSafe(helper)}</p>` : ''}
            </article>
        `;
    }

    function calculateAge(value) {
        const parsed = parseDateTime(value);
        if (!parsed) return '';
        const today = new Date();
        let age = today.getFullYear() - parsed.getFullYear();
        const monthDiff = today.getMonth() - parsed.getMonth();
        if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < parsed.getDate())) age -= 1;
        return age > 0 ? `${age} anos` : '';
    }

    function profileInfoBlock(label, value, helper, tone) {
        return `
            <div class="patient-profile-info-card${tone ? ` is-${escapeHtmlSafe(tone)}` : ''}">
                <p class="patient-profile-info-label">${escapeHtmlSafe(label)}</p>
                <p class="patient-profile-info-value">${escapeHtmlSafe(value || '-')}</p>
                ${helper ? `<p class="patient-profile-info-helper">${escapeHtmlSafe(helper)}</p>` : ''}
            </div>
        `;
    }

    function statusBadge(label, tone) {
        return `<span class="patient-profile-pill${tone ? ` is-${escapeHtmlSafe(tone)}` : ''}">${escapeHtmlSafe(label)}</span>`;
    }

    function getOdontogramStatusMeta(statusValue) {
        const status = String(statusValue || 'saudavel').trim().toLowerCase();
        if (status === 'em_tratamento') {
            return { label: 'Em tratamento', color: '#d97706', soft: '#fff7ed', stroke: '#f59e0b' };
        }
        if (status === 'tratado') {
            return { label: 'Tratado', color: '#15803d', soft: '#ecfdf5', stroke: '#22c55e' };
        }
        return { label: 'Saudavel', color: '#0369a1', soft: '#f0f9ff', stroke: '#38bdf8' };
    }

    function buildOdontogramOverlay(latest) {
        const procedure = normalizeProcedureKey(latest?.procedimento_realizado || latest?.procedure);
        if (procedure === 'carie') return '<circle cx="26.5" cy="28" r="4.4" fill="rgba(239,68,68,0.88)"></circle>';
        if (procedure === 'restauracao') return '<rect x="16" y="23.5" width="16" height="9" rx="4.5" fill="rgba(37,99,235,0.78)"></rect>';
        if (procedure === 'canal') return '<path d="M24 20L24 48" stroke="rgba(139,92,246,0.88)" stroke-width="3.4" stroke-linecap="round"></path>';
        if (procedure === 'extracao') return '<path d="M15 22L33 44M33 22L15 44" stroke="rgba(71,85,105,0.85)" stroke-width="3" stroke-linecap="round"></path>';
        if (procedure === 'implante') return '<path d="M24 22V46" stroke="rgba(21,128,61,0.9)" stroke-width="3" stroke-linecap="round"></path><path d="M19 29H29M19 35H29M20 41H28" stroke="rgba(21,128,61,0.8)" stroke-width="2.1" stroke-linecap="round"></path>';
        if (procedure === 'coroa') return '<path d="M15 18H33L30 26H18Z" fill="rgba(249,115,22,0.78)"></path>';
        if (procedure === 'protese') return '<path d="M17 23C19.6 20.4 28.4 20.4 31 23V33C28.6 35.6 19.4 35.6 17 33Z" fill="rgba(217,119,6,0.72)"></path>';
        if (procedure === 'limpeza') return '<path d="M24 19L25.8 24.2L31 26L25.8 27.8L24 33L22.2 27.8L17 26L22.2 24.2Z" fill="rgba(14,165,233,0.78)"></path>';
        return '<circle cx="24" cy="27" r="3.3" fill="rgba(148,163,184,0.55)"></circle>';
    }

    function renderPanelMessage(title, description, tone) {
        return `
            <div class="pp-panel-message${tone === 'error' ? ' is-error' : ''}">
                <h4 class="pp-panel-message-title">${escapeHtmlSafe(title)}</h4>
                <p class="pp-panel-message-copy">${escapeHtmlSafe(description)}</p>
            </div>
        `;
    }

    function getPayload() {
        return getState().clinicalData || {};
    }

    function findPatient() {
        const state = getState();
        const patientId = String(state.patientId || window.currentViewingPatientId || '').trim();
        const phone = normalizePhone(state.patientPhone || window.currentViewingPatientPhone || '');
        const rows = typeof patients !== 'undefined' && Array.isArray(patients) ? patients : [];
        const match = rows.find((item) => String(item.id || item.phone || '').trim() === patientId)
            || rows.find((item) => normalizePhone(item.phone) === phone);
        if (match) {
            state.patient = { ...(state.patient || {}), ...match };
            state.patientId = match.id || match.phone;
            state.patientPhone = match.phone || state.patientPhone || '';
            return state.patient;
        }
        return state.patient || null;
    }

    function getMergedPatient() {
        return {
            ...(findPatient() || {}),
            ...((getPayload().patient) || {})
        };
    }

    function findAppointments(patient) {
        const rows = typeof appointments !== 'undefined' && Array.isArray(appointments) ? appointments : [];
        const patientId = String(patient?.id || getState().patientId || '').trim();
        const phone = normalizePhone(patient?.phone || getState().patientPhone || '');
        return rows
            .filter((item) => {
                const itemId = String(item.patientId || item.paciente_id || item.patient_id || '').trim();
                const itemPhone = normalizePhone(item.phone || item.telefone || '');
                return (patientId && itemId === patientId) || (phone && itemPhone === phone);
            })
            .sort((a, b) => (parseDateTime(a.date, a.time)?.getTime() || 0) - (parseDateTime(b.date, b.time)?.getTime() || 0));
    }

    function setLoading(loading) {
        const skeleton = document.getElementById('patient-profile-loading');
        const content = document.getElementById('patient-profile-tab-content');
        if (skeleton) skeleton.classList.toggle('hidden', !loading);
        if (content) content.classList.toggle('hidden', loading);
    }

    function activateTab(tab) {
        TAB_KEYS.forEach((item) => {
            const button = document.getElementById(`patient-profile-tab-${getButtonTabId(item)}`);
            if (button) button.classList.toggle('is-active', item === tab);
        });
    }

    function getTimelineIcon(type) {
        if (type === 'documento') return 'fa-regular fa-file-lines';
        if (type === 'odontograma') return 'fa-solid fa-tooth';
        if (type === 'evolucao') return 'fa-solid fa-stethoscope';
        if (type === 'prontuario') return 'fa-solid fa-notes-medical';
        return 'fa-regular fa-calendar-check';
    }

    function normalizeProcedureKey(value) {
        const normalized = String(value || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .trim()
            .replace(/\s+/g, '_');
        return TOOTH_META[normalized] ? normalized : (normalized ? 'outro' : 'avaliacao');
    }

    function getProcedureMeta(value) {
        return TOOTH_META[normalizeProcedureKey(value)] || TOOTH_META.outro;
    }

    function normalizeName(value) {
        return String(value || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .trim();
    }

    function getOdontogramRows() {
        const rows = Array.isArray(getPayload().odontogram) ? getPayload().odontogram : [];
        return [...rows].sort((a, b) => (parseDateTime(b.updatedAt || b.data || b.date)?.getTime() || 0) - (parseDateTime(a.updatedAt || a.data || a.date)?.getTime() || 0));
    }

    function buildOdontogramSnapshot(entries) {
        const rows = Array.isArray(entries) ? [...entries] : getOdontogramRows();
        const grouped = new Map();
        rows.forEach((item) => {
            const tooth = Number(item.dente_numero || item.tooth_number);
            if (!ODONTO_ALL.includes(tooth)) return;
            const bucket = grouped.get(tooth) || { tooth, entries: [], latest: null };
            bucket.entries.push(item);
            if (!bucket.latest) bucket.latest = item;
            grouped.set(tooth, bucket);
        });
        const selected = ODONTO_ALL.includes(Number(window.currentSelectedTooth || 0)) ? Number(window.currentSelectedTooth) : null;
        const inTreatment = ODONTO_ALL.reduce((count, tooth) => {
            const latest = grouped.get(tooth)?.latest;
            if (!latest) return count;
            const status = String(latest.status_dente || '').toLowerCase();
            const procedure = normalizeProcedureKey(latest.procedimento_realizado || latest.procedure);
            return count + (status === 'em_tratamento' || procedure === 'carie' ? 1 : 0);
        }, 0);
        return {
            rows,
            grouped,
            selected,
            summary: {
                total: ODONTO_ALL.length,
                withHistory: grouped.size,
                withoutHistory: Math.max(0, ODONTO_ALL.length - grouped.size),
                inTreatment,
                completed: Math.max(0, grouped.size - inTreatment)
            }
        };
    }

    function getOdontogramDentists() {
        const rows = Array.isArray(employees) ? employees : [];
        const options = [];
        rows
            .filter((employee) => employee.active !== false)
            .filter((employee) => String(employee.role || '').toLowerCase() === 'dentista' || String(employee.specialty || '').toLowerCase().includes('dent'))
            .forEach((employee) => {
                const id = String(employee.id || employee.dentista_id || '').trim();
                const name = String(employee.name || employee.nome || '').trim();
                if (!name) return;
                if (options.some((item) => String(item.id) === id || normalizeName(item.name) === normalizeName(name))) return;
                options.push({ id: id || `dentist-${options.length + 1}`, name });
            });
        const actorId = String(currentActor?.dentistId || window._session?.actorDentistId || '').trim();
        const actorName = String(currentActor?.dentistName || window._session?.actorDentistName || currentActor?.userName || '').trim();
        if (actorName && !options.some((item) => String(item.id) === actorId || normalizeName(item.name) === normalizeName(actorName))) {
            options.unshift({ id: actorId || 'session-dentist', name: actorName });
        }
        if (!options.length) options.push({ id: actorId || 'clinical-team', name: actorName || 'Equipe clinica' });
        return options;
    }

    function updateHeader(patient, appointmentRows) {
        const merged = getMergedPatient();
        const summary = getPayload().summary || {};
        const badge = document.getElementById('patient-profile-status-badge');
        if (badge) {
            const active = merged.active !== false;
            badge.textContent = active ? 'Ativo' : 'Inativo';
            badge.className = `inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold ${active ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-200 text-slate-700'}`;
        }
        const initials = document.getElementById('patient-profile-avatar-initials');
        if (initials) {
            initials.textContent = String(merged.name || patient?.name || '--')
                .split(/\s+/)
                .filter(Boolean)
                .slice(0, 2)
                .map((part) => part[0] || '')
                .join('')
                .toUpperCase() || '--';
            initials.classList.remove('hidden');
        }
        const image = document.getElementById('patient-profile-avatar-image');
        if (image && !String(image.src || '').trim()) image.classList.add('hidden');
        const next = appointmentRows.find((item) => (parseDateTime(item.date, item.time)?.getTime() || 0) >= (Date.now() - 60000));
        const last = appointmentRows.slice().reverse().find(Boolean);
        const setText = (id, value) => {
            const el = document.getElementById(id);
            if (el) el.textContent = value;
        };
        setText('view-patient-name', merged.name || patient?.name || 'Paciente');
        setText('view-patient-phone', merged.phone || patient?.phone || 'Nao informado');
        setText('view-patient-email', merged.email || patient?.email || 'Nao informado');
        setText('view-patient-cpf', merged.cpfMasked || patient?.cpfMasked || 'CPF nao informado');
        setText('view-patient-total-appointments', String(Number(merged.totalAppointments || appointmentRows.length || 0)));
        setText('view-patient-first-appointment', merged.firstAppointment || appointmentRows[0]?.date || '-');
        setText('view-patient-last-appointment', merged.lastAppointment || last?.date || '-');
        setText('patient-profile-next-appointment', next ? `${next.date || '-'} ${next.time || ''}`.trim() : '-');
        setText('view-patient-last-consultation', summary.ultima_consulta || (last ? `${last.date || '-'} ${last.time || ''}`.trim() : '-'));
        setText('view-patient-plan-summary', summary.plano_tratamento || 'Sem plano registrado');
        const treatmentStatus = document.getElementById('view-patient-treatment-status');
        if (treatmentStatus && typeof formatTreatmentStatus === 'function') {
            const meta = formatTreatmentStatus(merged.status_tratamento || 'avaliacao');
            treatmentStatus.className = `inline-flex items-center px-2 py-1 text-xs font-semibold rounded-full ${meta.cls}`;
            treatmentStatus.textContent = meta.label;
        }
    }

    function renderProfileTab(patient, appointmentRows) {
        const payload = getPayload();
        const merged = getMergedPatient();
        const finance = payload.financialSummary || {};
        const summary = payload.summary || {};
        const clinicalRecord = payload.patient?.clinicalRecord || {};
        const filesByCategory = payload.filesByCategory || {};
        const fileCount = Object.values(filesByCategory).reduce((sum, rows) => sum + rows.length, 0);
        const future = appointmentRows
            .filter((item) => (parseDateTime(item.date, item.time)?.getTime() || 0) >= (Date.now() - 60000))
            .slice(0, 4);
        const birthLabel = firstFilled(merged.date_of_birth, merged.data_nascimento, merged.birthDate, '');
        const ageLabel = calculateAge(birthLabel);
        const treatmentMeta = typeof formatTreatmentStatus === 'function'
            ? formatTreatmentStatus(merged.status_tratamento || 'avaliacao')
            : { label: merged.status_tratamento || 'Em avaliacao' };
        const allergies = Array.isArray(clinicalRecord.alergias) ? clinicalRecord.alergias : [];
        const meds = Array.isArray(clinicalRecord.medicamentos_em_uso) ? clinicalRecord.medicamentos_em_uso : [];
        const administrativeNotes = firstFilled(merged.notes, merged.observacoes_administrativas, '');
        const medicalAttention = [
            allergies.length ? `Alergias: ${allergies.join(', ')}` : '',
            meds.length ? `Medicamentos em uso: ${meds.join(', ')}` : '',
            firstFilled(clinicalRecord.observacoes_medicas, merged.observacoes_clinicas, '')
        ].filter(Boolean).slice(0, 3);
        const attentionText = getPatientAttentionText(summary, future, medicalAttention);
        const treatmentTone = String(merged.status_tratamento || '').toLowerCase().includes('trat') ? 'teal' : 'slate';
        const currentPlan = summary.plano_tratamento || firstFilled(merged.plano_atual, merged.plan_name, '');

        return `
            <div class="pp-page patient-profile-tab-enter">
                <section class="pp-section-card">
                    ${renderSectionIntro('Resumo clinico rapido', 'Visao geral do paciente', 'Leitura imediata para recepcao e equipe clinica.')}
                    <div class="pp-metrics-row">
                        ${renderMetricStat('fa-solid fa-heart-pulse', 'Status do tratamento', treatmentMeta.label, summary.plano_tratamento || 'Sem plano ativo')}
                        ${renderMetricStat('fa-solid fa-rotate-left', 'Retorno recomendado', merged.retorno_recomendado_em ? formatDate(merged.retorno_recomendado_em) : '-', 'Controle de continuidade')}
                        ${renderMetricStat('fa-solid fa-wallet', 'Total recebido', formatMoney(finance.total_recebido || 0), `${Number(finance.total_lancamentos || 0)} lancamento(s)`)}
                        ${renderMetricStat('fa-regular fa-folder-open', 'Documentos ativos', String(fileCount), fileCount ? `${Object.keys(filesByCategory).length} categoria(s)` : 'Sem anexos')}
                    </div>
                </section>

                <section class="pp-grid-two">
                    <article class="pp-section-card">
                        ${renderSectionIntro('Dados pessoais', 'Identificacao e contato', '')}
                        <div class="pp-fields-grid">
                            ${renderFieldBlock('Nascimento', birthLabel ? `${birthLabel}${ageLabel ? ` • ${ageLabel}` : ''}` : '', '')}
                            ${renderFieldBlock('Genero', firstFilled(merged.gender, merged.sexo, merged.genero, ''), '')}
                            ${renderFieldBlock('Contato preferido', getPreferredContact(merged), '')}
                            ${renderFieldBlock('Endereco', firstFilled(merged.address, merged.endereco, merged.endereco_completo, ''), firstFilled(merged.city, merged.cidade, ''))}
                        </div>
                    </article>

                    <article class="pp-section-card">
                        ${renderSectionIntro('Observacoes e plano', 'Informacoes operacionais e clinicas atuais', '')}
                        <div class="pp-split-panels">
                            <div class="pp-soft-panel">
                                ${renderReadArea('Observacoes administrativas', administrativeNotes, 'Nenhuma observacao administrativa registrada')}
                            </div>
                            <div class="pp-soft-panel">
                                <span class="pp-label">Plano atual</span>
                                <div class="pp-plan-name">${renderDisplayValue(currentPlan, 'Sem plano definido')}</div>
                                <div class="pp-helper">Ultima consulta: ${renderDisplayValue(summary.ultima_consulta ? formatDate(summary.ultima_consulta) : '', 'Nao registrada')}</div>
                                <div class="pp-chip-row">
                                    ${renderStatusChip(treatmentMeta.label, treatmentTone)}
                                    ${summary.plano_tratamento ? renderStatusChip(summary.plano_tratamento, 'slate', true) : ''}
                                </div>
                            </div>
                        </div>
                    </article>
                </section>

                <section class="pp-section-card">
                    ${renderSectionIntro('Atencao do dia', 'Sinal importante para a equipe agora', '')}
                    <div class="pp-alert-box${attentionText ? '' : ' is-empty'}">
                        <div class="pp-alert-icon"><i class="fa-solid fa-triangle-exclamation"></i></div>
                        <div>
                            <div class="pp-alert-title">${attentionText ? 'Ponto de atencao' : 'Nenhum alerta critico no momento'}</div>
                            <div class="pp-alert-copy">${renderDisplayValue(attentionText, 'Mantenha esta area para retornos, pendencias, observacoes medicas ou alertas do atendimento.')}</div>
                        </div>
                    </div>
                </section>
            </div>
        `;
    }

    function renderRecordTab() {
        const patient = getPayload().patient || {};
        const merged = getMergedPatient();
        const summary = getPayload().summary || {};
        const structured = patient.anamnese_estruturada || {};
        const clinicalRecord = patient.clinicalRecord || {};
        const history = [...(Array.isArray(patient.anamnese_historico) ? patient.anamnese_historico : []), ...(Array.isArray(patient.evolucao_clinica) ? patient.evolucao_clinica : [])]
            .sort((a, b) => new Date(b.data_hora || b.updatedAt || 0) - new Date(a.data_hora || a.updatedAt || 0))
            .slice(0, 16);
        const readonly = !canEditClinicalData();
        const currentPlan = summary.plano_tratamento || 'Sem plano definido';
        const lastConsult = summary.ultima_consulta || '';
        const returnDate = patient.retorno_recomendado_em || merged.retorno_recomendado_em || '';
        const actionButton = readonly
            ? ''
            : '<button type="button" onclick="openPatientRecordModalForCurrentPatient()" class="pp-btn pp-btn--primary"><i class="fa-solid fa-notes-medical"></i>Editar prontuario</button>';
        return `
            <div class="pp-page patient-profile-tab-enter">
                <section class="pp-record-layout">
                    <article class="pp-section-card">
                        ${renderSectionIntro('Prontuario principal', 'Resumo clinico central', readonly ? 'Somente leitura para este perfil.' : 'Edicao feita em uma janela dedicada para manter a ficha limpa.', actionButton)}
                        <div class="pp-stack-lg">
                            ${renderReadArea('Anamnese', patient.anamnese || merged.anamnese || '', 'Anamnese principal ainda nao registrada.')}
                            ${renderReadArea('Observacoes clinicas', patient.observacoes_clinicas || merged.observacoes_clinicas || merged.notes || '', 'Sem observacoes clinicas registradas.')}
                            ${renderReadArea('Medicacao pos-consulta', patient.medicacao_pos_consulta || merged.medicacao_pos_consulta || '', 'Sem orientacoes ou receituario informados.')}
                            <div class="pp-inline-fields">
                                ${renderFieldBlock('Retorno recomendado', returnDate ? formatDate(returnDate) : '', returnDate ? 'Controle de continuidade do atendimento.' : 'Defina um retorno ao editar o prontuario.')}
                                <div class="pp-stack">
                                    <span class="pp-label">Plano de tratamento</span>
                                    <div class="pp-inline-chip">${escapeHtmlSafe(currentPlan)}</div>
                                </div>
                                <div class="pp-stack">
                                    <span class="pp-label">Ultima consulta</span>
                                    <div class="pp-inline-chip pp-inline-chip--subtle">${renderDisplayValue(lastConsult ? formatDate(lastConsult) : '', 'Nao registrada')}</div>
                                </div>
                            </div>
                        </div>
                    </article>

                    <article class="pp-section-card">
                        ${renderSectionIntro('Anamnese estruturada', 'Resumo detalhado e historico medico', 'Campos organizados para leitura rapida da equipe.')}
                        <div class="pp-stack-lg">
                            <div class="pp-fields-grid">
                                ${renderFieldBlock('Queixa principal', structured.queixa_principal || '', '')}
                                ${renderFieldBlock('Habitos relevantes', structured.habitos_relevantes || '', '')}
                            </div>
                            <div class="pp-split-panels">
                                <div class="pp-soft-panel">
                                    ${renderReadArea('Historico de doenca atual', structured.historico_doenca_atual || '', 'Sem historico detalhado registrado.')}
                                </div>
                                <div class="pp-soft-panel">
                                    ${renderReadArea('Observacoes', structured.observacoes || '', 'Nenhuma observacao complementar adicionada.')}
                                </div>
                            </div>
                            <details class="pp-collapsible" open>
                                <summary>Historico Medico</summary>
                                <div class="pp-collapsible-body">
                                    ${renderReadArea('Alergias', listToTextarea(clinicalRecord.alergias), 'Nenhuma alergia registrada.')}
                                    ${renderReadArea('Doencas preexistentes', listToTextarea(clinicalRecord.doencas_preexistentes), 'Nenhuma doenca preexistente informada.')}
                                    ${renderReadArea('Medicamentos em uso', listToTextarea(clinicalRecord.medicamentos_em_uso), 'Nenhum medicamento em uso informado.')}
                                    ${renderReadArea('Observacoes medicas', clinicalRecord.observacoes_medicas || '', 'Sem observacoes medicas complementares.')}
                                </div>
                            </details>
                        </div>
                    </article>
                </section>

                <section class="pp-section-card">
                    ${renderSectionIntro('Atualizacoes da ficha', 'Historico recente do prontuario', readonly ? '' : 'Use a janela de edicao para registrar novas evolucoes e observacoes.')}
                    <div class="pp-history-list">
                        ${history.length
                            ? history.map((entry) => `
                                <article class="pp-history-card">
                                    <div class="pp-history-card-head">
                                        <div class="pp-history-card-title">${escapeHtmlSafe(entry.procedimento || entry.usuario || 'Atualizacao clinica')}</div>
                                        <div class="pp-history-card-date">${escapeHtmlSafe(formatDate(entry.data_hora || entry.updatedAt || '', true))}</div>
                                    </div>
                                    <div class="pp-history-card-copy">${escapeHtmlSafe(entry.observacao || entry.resumo || 'Registro salvo na ficha')}</div>
                                </article>
                            `).join('')
                            : '<div class="pp-empty-state">Nenhum historico clinico salvo ainda.</div>'}
                    </div>
                    ${readonly ? '' : '<div class="pp-actions-end"><button type="button" onclick="openPatientRecordModalForCurrentPatient()" class="pp-btn pp-btn--secondary"><i class="fa-solid fa-pen"></i>Abrir editor clinico</button></div>'}
                </section>
            </div>
        `;
    }

    function renderOdontogramTab() {
        const readonly = !canEditClinicalData();
        const selected = Number(window.currentSelectedTooth || 0);
        const enabled = featureEnabled('odontograma');
        const snapshot = buildOdontogramSnapshot(window.currentViewingOdontogramEntries || getPayload().odontogram || []);
        const selectedInfo = selected ? snapshot.grouped.get(selected) : null;
        const latest = selectedInfo?.latest || null;
        const visual = getOdontogramVisualState(selectedInfo);
        const procedureMeta = latest ? getProcedureMeta(latest.procedimento_realizado || latest.procedure) : null;
        const actionButton = readonly
            ? ''
            : '<button type="button" onclick="openPatientOdontogramModalForCurrentPatient()" class="pp-btn pp-btn--primary"><i class="fa-solid fa-tooth"></i>Registrar evolucao</button>';
        if (!enabled) {
            return renderPanelMessage('Odontograma indisponivel', 'Esse recurso nao esta liberado no plano atual da clinica.', 'default');
        }
        return `
            <div class="pp-page patient-profile-tab-enter">
                <section class="pp-section-card">
                    ${renderSectionIntro('Odontograma', 'Mapa odontologico completo do paciente', 'Passe o mouse para ver o resumo e clique em um dente para abrir o drawer lateral.', actionButton)}
                    <div id="odontogram-summary-cards" class="pp-odonto-counts"></div>
                    <div class="pp-odonto-layout">
                        <div class="pp-odonto-stage">
                            <div class="pp-odonto-arc">
                                <div class="pp-odonto-arc-label">Superior</div>
                                <div id="odontogram-upper" class="pp-odonto-grid pp-odonto-grid--upper"></div>
                            </div>
                            <div class="pp-odonto-divider"></div>
                            <div class="pp-odonto-arc">
                                <div class="pp-odonto-arc-label">Inferior</div>
                                <div id="odontogram-lower" class="pp-odonto-grid pp-odonto-grid--lower"></div>
                            </div>
                        </div>

                        <aside id="odontogram-selected-details" class="pp-odonto-drawer${selected ? ' is-open' : ''}">
                            <div class="pp-odonto-drawer-placeholder">
                                <div class="pp-odonto-drawer-icon"><i class="fa-solid fa-tooth"></i></div>
                                <div>
                                    <div class="pp-card-title">Selecione um dente</div>
                                    <div class="pp-section-copy">O drawer lateral mostra status, historico e o responsavel do registro mais recente.</div>
                                </div>
                            </div>
                        </aside>
                    </div>
                </section>

                <section class="pp-section-card">
                    ${renderSectionIntro('Registro clinico', 'Lancamento em janela dedicada', readonly ? 'Secretaria pode consultar, mas nao editar.' : 'Abra a janela separada para registrar procedimentos sem poluir a ficha.', actionButton)}
                    <div class="pp-fields-grid">
                        ${renderFieldBlock('Dente selecionado', selected ? `Dente ${selected}` : '', selected ? 'Clique em outro dente para mudar o contexto.' : 'Selecione um dente no mapa acima.')}
                        ${renderFieldBlock('Status atual', selected ? visual.label : '', selected && latest ? `${procedureMeta?.label || 'Sem procedimento'} no registro mais recente.` : 'Nenhum status disponivel.')}
                        ${renderFieldBlock('Ultimo procedimento', latest ? procedureMeta?.label || latest.procedimento_realizado || latest.procedure || '' : '', latest ? formatDate(latest.updatedAt || latest.data || latest.date, true) : 'Nenhum registro anterior.')}
                        ${renderFieldBlock('Responsavel', latest?.dentista_nome || latest?.dentist_name || '', latest?.dentista_id || latest?.dentist_id ? `ID ${latest.dentista_id || latest.dentist_id}` : '')}
                    </div>
                    <div class="pp-actions-end">
                        <div id="selected-tooth-label" class="pp-inline-chip pp-inline-chip--subtle">${selected ? `Dente selecionado: ${selected}` : 'Dente selecionado: nenhum'}</div>
                        <div id="selected-tooth-status" class="pp-inline-chip pp-inline-chip--subtle">${selected ? visual.label : 'Selecione um dente para continuar'}</div>
                    </div>
                </section>

                <section class="pp-section-card">
                    ${renderSectionIntro('Historico odontologico', 'Ultimos registros do odontograma', '')}
                    <div id="view-patient-odontogram-history" class="pp-history-grid"></div>
                </section>
            </div>
        `;
    }

    function renderProceduresTab() {
        const rows = Array.isArray(getPayload().proceduresHistory) ? getPayload().proceduresHistory : [];
        const completed = rows.filter((row) => String(row.status || '').toLowerCase() === 'concluido').length;
        const pending = rows.filter((row) => String(row.status || '').toLowerCase() !== 'concluido').length;
        return `
            <div class="pp-page patient-profile-tab-enter">
                <section class="pp-section-card">
                    ${renderSectionIntro('Procedimentos', 'Atendimentos e tratamentos do paciente', '')}
                    <div class="pp-metrics-row pp-metrics-row--triple">
                        ${renderMetricStat('fa-solid fa-stethoscope', 'Procedimentos', String(rows.length), 'Historico total do paciente')}
                        ${renderMetricStat('fa-solid fa-circle-check', 'Concluidos', String(completed), 'Atendimentos finalizados')}
                        ${renderMetricStat('fa-solid fa-hourglass-half', 'Pendentes', String(pending), 'Agendados ou em andamento')}
                    </div>
                </section>
                <section class="pp-section-card">
                    ${renderSectionIntro('Procedimentos e agenda', 'Consultas registradas e proximos passos', 'Consulte o historico e abra novos tratamentos em uma janela separada.', typeof openTreatmentModal === 'function' && canEditClinicalData() ? '<button type="button" onclick="openTreatmentModalForCurrentPatient()" class="pp-btn pp-btn--primary"><i class="fa-solid fa-plus"></i>Novo tratamento</button>' : '')}
                    <div id="view-patient-appointments" class="pp-list-block"></div>
                </section>
            </div>
        `;
    }

    function renderFinanceTab(patient) {
        const finance = getPayload().financialSummary || {};
        return `
            <div class="pp-page patient-profile-tab-enter">
                <section class="pp-section-card">
                    ${renderSectionIntro('Orcamentos', 'Financeiro e previsao deste paciente', '', getRole() === 'dentista' ? '' : '<button type="button" onclick="openFinancePlanModalForCurrentPatient()" class="pp-btn pp-btn--primary"><i class="fa-solid fa-file-invoice-dollar"></i>Novo parcelamento</button>')}
                    <div class="pp-metrics-row">
                        ${renderMetricStat('fa-solid fa-sack-dollar', 'Recebido', formatMoney(finance.total_recebido || 0), 'Total recebido deste paciente')}
                        ${renderMetricStat('fa-solid fa-clock', 'A receber', formatMoney(finance.total_a_receber || 0), 'Parcelas em aberto')}
                        ${renderMetricStat('fa-solid fa-chart-line', 'Previsto', formatMoney(finance.total_previsto || 0), `${Number(finance.total_lancamentos || 0)} registro(s)`)}
                        ${renderMetricStat('fa-regular fa-calendar-check', 'Ultimo pagamento', finance.ultimo_pagamento ? formatDate(finance.ultimo_pagamento) : '-', 'Atualizado conforme os lancamentos')}
                    </div>
                    <div id="patient-finance-summary" class="pp-finance-summary"></div>
                    <div class="pp-inline-note"><strong>Proximo vencimento:</strong> ${escapeHtmlSafe(finance.proximo_vencimento ? formatDate(finance.proximo_vencimento) : 'Nenhum vencimento em aberto')}</div>
                </section>
            </div>
        `;
    }

    function renderDocumentsTab() {
        return `
            <div class="pp-page patient-profile-tab-enter">
                <section class="pp-section-card">
                    ${renderSectionIntro('Documentos', 'Receitas, exames, contratos e arquivos administrativos', '')}
                    <div class="pp-doc-toolbar">
                        <select id="patient-doc-category" class="pp-select"><option value="geral">Geral</option><option value="exame">Exame</option><option value="receita">Receita</option><option value="financeiro">Financeiro</option></select>
                        <input id="patient-doc-upload-file" type="file" class="hidden" onchange="uploadPatientDocument(event)">
                    </div>
                    <button type="button" class="pp-dropzone" onclick="triggerPatientDocumentUpload()" ondragover="handlePatientProfileDropzoneDrag(event)" ondragleave="handlePatientProfileDropzoneLeave(event)" ondrop="handlePatientDocumentDrop(event)">
                        <i class="fa-solid fa-cloud-arrow-up"></i>
                        <span>Arraste arquivos ou clique para selecionar</span>
                    </button>
                    <div class="pp-doc-toolbar">
                        <select id="patient-doc-filter-category" class="pp-select"><option value="">Todas categorias</option></select>
                        <div id="patient-doc-page-info" class="pp-helper">Carregando arquivos...</div>
                    </div>
                    <div class="pp-table-wrap">
                        <table class="min-w-full divide-y divide-slate-200">
                            <thead><tr class="text-left text-xs font-semibold uppercase tracking-wide text-slate-400"><th class="px-3 py-3">Arquivo</th><th class="px-3 py-3">Categoria</th><th class="px-3 py-3">Data</th><th class="px-3 py-3">IA</th><th class="px-3 py-3">Cliente</th><th class="px-3 py-3 text-center">Acoes</th></tr></thead>
                            <tbody id="patient-documents-table-body"><tr><td colspan="6" class="px-3 py-4 text-sm text-slate-500 text-center">Carregando arquivos...</td></tr></tbody>
                        </table>
                    </div>
                    <div class="pp-pagination">
                        <button id="patient-doc-prev-page" type="button" class="pp-btn pp-btn--secondary">Anterior</button>
                        <button id="patient-doc-next-page" type="button" class="pp-btn pp-btn--secondary">Proxima</button>
                    </div>
                </section>
            </div>
        `;
    }

    function renderMediaTab() {
        const docs = Array.isArray(getState().documentsCache?.data) ? getState().documentsCache.data : [];
        const media = docs.filter((item) => /\.(png|jpe?g|webp|pdf)$/i.test(String(item.originalName || '')));
        if (!media.length) {
            return `
                <div class="pp-page patient-profile-tab-enter">
                    <section class="pp-section-card">
                        ${renderSectionIntro('Fotos e exames', 'Area visual para arquivos do paciente', '')}
                        <select id="patient-doc-category" class="hidden"><option value="exame" selected>Exame</option></select>
                        <input id="patient-doc-upload-file" type="file" class="hidden" onchange="uploadPatientDocument(event)">
                        <button type="button" class="pp-dropzone" onclick="triggerPatientDocumentUpload()" ondragover="handlePatientProfileDropzoneDrag(event)" ondragleave="handlePatientProfileDropzoneLeave(event)" ondrop="handlePatientDocumentDrop(event)">
                            <i class="fa-solid fa-cloud-arrow-up"></i>
                            <span>Arraste arquivos ou clique para selecionar</span>
                        </button>
                        <div class="pp-empty-state">Quando arquivos visuais forem enviados, eles aparecem aqui.</div>
                    </section>
                </div>
            `;
        }
        const patientId = resolvePatientId(getMergedPatient());
        return `
            <div class="pp-page patient-profile-tab-enter">
                <section class="pp-section-card">
                    ${renderSectionIntro('Fotos e exames', 'Arquivos visuais disponiveis na ficha', '')}
                    <select id="patient-doc-category" class="hidden"><option value="exame" selected>Exame</option></select>
                    <input id="patient-doc-upload-file" type="file" class="hidden" onchange="uploadPatientDocument(event)">
                    <button type="button" class="pp-dropzone" onclick="triggerPatientDocumentUpload()" ondragover="handlePatientProfileDropzoneDrag(event)" ondragleave="handlePatientProfileDropzoneLeave(event)" ondrop="handlePatientDocumentDrop(event)">
                        <i class="fa-solid fa-cloud-arrow-up"></i>
                        <span>Arraste arquivos ou clique para selecionar</span>
                    </button>
                    <div class="pp-media-grid">
                        ${media.map((item) => `
                            <article class="pp-media-card">
                                <div class="pp-media-thumb">${/\.(png|jpe?g|webp)$/i.test(String(item.originalName || '')) ? '<i class="fa-regular fa-image"></i>' : '<i class="fa-regular fa-file-pdf"></i>'}</div>
                                <div class="pp-media-name" title="${escapeHtmlSafe(item.originalName || 'Arquivo')}">${escapeHtmlSafe(item.originalName || 'Arquivo')}</div>
                                <div class="pp-media-date">${escapeHtmlSafe(item.uploadedAt ? formatDate(item.uploadedAt, true) : 'Data nao informada')}</div>
                                <button type="button" onclick="openFilePreview('${escapeHtmlSafe(patientId)}', '${escapeHtmlSafe(String(item.id || ''))}')" class="pp-btn pp-btn--secondary pp-btn--full"><i class="fa-regular fa-eye"></i>Abrir arquivo</button>
                            </article>
                        `).join('')}
                    </div>
                </section>
            </div>
        `;
    }

    function renderHistoryTab() {
        const timeline = Array.isArray(getPayload().historyTimeline) ? getPayload().historyTimeline : [];
        if (!timeline.length) return renderPanelMessage('Historico vazio', 'Ainda nao existem eventos suficientes para montar a linha do tempo deste paciente.', 'default');
        return `
            <div class="pp-page patient-profile-tab-enter">
                <section class="pp-section-card">
                    ${renderSectionIntro('Historico completo', 'Linha do tempo do paciente', '', `<span class="pp-inline-chip pp-inline-chip--subtle">${timeline.length} evento(s)</span>`)}
                    <div class="pp-history-list">${timeline.map((item) => `
                        <article class="pp-history-card">
                            <div class="pp-history-card-head">
                                <div class="pp-history-card-title">${escapeHtmlSafe(item.title || 'Atualizacao')}</div>
                                <div class="pp-history-card-date">${escapeHtmlSafe(formatDate(item.date, true))}</div>
                            </div>
                            <div class="pp-history-card-subtitle">${escapeHtmlSafe(item.subtitle || 'Equipe clinica')}</div>
                            <div class="pp-history-card-copy">${escapeHtmlSafe(item.detail || 'Sem detalhes adicionais')}</div>
                        </article>
                    `).join('')}</div>
                </section>
            </div>
        `;
    }

    function syncPatientRecordFormFields() {
        const payloadPatient = getPayload().patient || {};
        const merged = getMergedPatient();
        const summary = getPayload().summary || {};
        const structured = payloadPatient.anamnese_estruturada || {};
        const clinicalRecord = payloadPatient.clinicalRecord || {};
        const setValue = (id, value) => {
            const element = document.getElementById(id);
            if (element) element.value = value;
        };
        const setText = (id, value) => {
            const element = document.getElementById(id);
            if (element) element.textContent = value;
        };

        setValue('view-patient-anamnese', payloadPatient.anamnese || merged.anamnese || '');
        setValue('view-patient-clinical-observations', payloadPatient.observacoes_clinicas || merged.observacoes_clinicas || merged.notes || '');
        setValue('view-patient-medication', payloadPatient.medicacao_pos_consulta || merged.medicacao_pos_consulta || '');
        setValue('view-patient-return-date', typeof normalizeDateForInput === 'function'
            ? normalizeDateForInput(payloadPatient.retorno_recomendado_em || merged.retorno_recomendado_em || '')
            : '');
        setValue('patient-anam-queixa', structured.queixa_principal || '');
        setValue('patient-anam-hda', structured.historico_doenca_atual || '');
        setValue('patient-anam-habitos', structured.habitos_relevantes || '');
        setValue('patient-anam-observacoes', structured.observacoes || '');
        setValue('patient-clinical-allergies', listToTextarea(clinicalRecord.alergias));
        setValue('patient-clinical-preexisting', listToTextarea(clinicalRecord.doencas_preexistentes));
        setValue('patient-clinical-current-meds', listToTextarea(clinicalRecord.medicamentos_em_uso));
        setValue('patient-clinical-notes', clinicalRecord.observacoes_medicas || '');
        setText('patient-record-plan-summary', summary.plano_tratamento || 'Sem plano registrado');
        setText('patient-record-last-consultation', summary.ultima_consulta || '-');
    }

    function renderOdontogramDentistOptions(snapshot) {
        const select = document.getElementById('view-odontogram-dentist');
        if (!select) return;
        const options = getOdontogramDentists();
        const info = snapshot.selected ? snapshot.grouped.get(snapshot.selected) : null;
        const latest = info?.latest || {};
        const latestId = String(latest.dentista_id || latest.dentist_id || '').trim();
        const latestName = normalizeName(latest.dentista_nome || latest.dentist_name || '');
        const actorId = String(currentActor?.dentistId || window._session?.actorDentistId || '').trim();
        let selectedId = latestId;
        if (!selectedId && latestName) {
            selectedId = String(options.find((item) => normalizeName(item.name) === latestName)?.id || '');
        }
        if (!selectedId && actorId) selectedId = actorId;
        if (!selectedId) selectedId = String(options[0]?.id || '');
        select.innerHTML = options.map((item) => `<option value="${escapeHtmlSafe(item.id)}"${String(item.id) === selectedId ? ' selected' : ''}>${escapeHtmlSafe(item.name)}</option>`).join('');
    }

    function syncOdontogramEntryFields(snapshot) {
        const procedureInput = document.getElementById('view-odontogram-procedure');
        const statusSelect = document.getElementById('view-odontogram-status');
        const notesInput = document.getElementById('view-odontogram-notes');
        const pageLabel = document.getElementById('selected-tooth-label');
        const pageStatus = document.getElementById('selected-tooth-status');
        const modalToothSelect = document.getElementById('patient-odontogram-tooth-number');
        const modalSelected = document.getElementById('patient-odontogram-modal-selected');
        const modalStatus = document.getElementById('patient-odontogram-modal-status');
        const modalHistory = document.getElementById('patient-odontogram-modal-history');

        if (modalToothSelect) {
            modalToothSelect.innerHTML = ['<option value="">Selecione um dente</option>']
                .concat(ODONTO_ALL.map((tooth) => `<option value="${tooth}">Dente ${tooth}</option>`))
                .join('');
            modalToothSelect.value = snapshot.selected ? String(snapshot.selected) : '';
        }

        if (!snapshot.selected) {
            if (pageLabel) pageLabel.textContent = 'Dente selecionado: nenhum';
            if (pageStatus) pageStatus.textContent = 'Selecione um dente para continuar';
            if (modalSelected) modalSelected.textContent = 'Nenhum dente selecionado';
            if (modalStatus) modalStatus.textContent = 'Selecione um dente na arcada para preparar o registro.';
            if (modalHistory) modalHistory.textContent = 'Nenhum registro anterior.';
            if (procedureInput) procedureInput.value = '';
            if (statusSelect) statusSelect.value = 'saudavel';
            if (notesInput) notesInput.value = '';
            renderOdontogramDentistOptions(snapshot);
            return;
        }

        const info = snapshot.grouped.get(snapshot.selected) || { entries: [], latest: null };
        const latest = info.latest || null;
        const visual = getOdontogramVisualState(info);
        const meta = latest ? getProcedureMeta(latest.procedimento_realizado || latest.procedure) : null;

        if (pageLabel) pageLabel.textContent = `Dente selecionado: ${snapshot.selected}`;
        if (pageStatus) pageStatus.textContent = visual.label;
        if (modalSelected) modalSelected.textContent = `Dente ${snapshot.selected}`;
        if (modalStatus) modalStatus.textContent = latest ? `${visual.label} - ${meta?.label || 'Sem procedimento'}` : 'Sem historico para este dente';
        if (modalHistory) {
            modalHistory.textContent = latest
                ? `Ultimo registro em ${formatDate(latest.updatedAt || latest.data || latest.date, true)}`
                : 'Nenhum registro anterior.';
        }
        if (procedureInput) procedureInput.value = latest?.procedimento_realizado || latest?.procedure || '';
        if (statusSelect) statusSelect.value = String(latest?.status_dente || 'saudavel').toLowerCase();
        if (notesInput) notesInput.value = latest?.observacao || latest?.notes || '';
        renderOdontogramDentistOptions(snapshot);
    }

    function renderOdontogramSummary(snapshot) {
        const container = document.getElementById('odontogram-summary-cards');
        if (!container) return;
        container.innerHTML = [
            renderStatusChip(`Com historico ${snapshot.summary.withHistory}`, 'violet'),
            renderStatusChip(`Sem historico ${snapshot.summary.withoutHistory}`, 'slate', true),
            renderStatusChip(`Em tratamento ${snapshot.summary.inTreatment}`, 'amber'),
            renderStatusChip(`Finalizados ${snapshot.summary.completed}`, 'emerald')
        ].join('');
    }

    function buildOdontogramToothButton(tooth, snapshot) {
        const info = snapshot.grouped.get(tooth);
        const latest = info?.latest || null;
        const selected = snapshot.selected === tooth;
        const meta = latest ? getProcedureMeta(latest.procedimento_realizado || latest.procedure) : TOOTH_META.avaliacao;
        const visual = getOdontogramVisualState(info);
        const arch = ODONTO_UPPER.includes(tooth) ? 'upper' : 'lower';
        const toothPath = getToothShapePath(tooth);
        const tooltip = latest
            ? `Dente ${tooth} • ${visual.label} • ${meta.label} • ${latest.dentista_nome || latest.dentist_name || 'Equipe clinica'}`
            : `Dente ${tooth} • Sem historico`;
        return `
            <button
                type="button"
                onclick="selectOdontogramTooth(${tooth})"
                onmouseenter="showOdontogramTooltip(event, ${tooth})"
                onmousemove="moveOdontogramTooltip(event)"
                onmouseleave="hideOdontogramTooltip()"
                class="pp-odonto-tooth pp-odonto-tooth--${arch}${selected ? ' is-active' : ''}"
                style="--tooth-fill:${visual.fill};--tooth-border:${visual.border};"
                aria-label="${escapeHtmlSafe(tooltip)}"
            >
                ${arch === 'upper' ? `<span class="pp-odonto-tooth-number">${tooth}</span>` : ''}
                <span class="pp-odonto-tooth-visual">
                    <svg viewBox="0 0 48 70" class="pp-odonto-tooth-svg" aria-hidden="true">
                        <path d="${toothPath}" fill="${visual.fill}" stroke="${selected ? '#0284C7' : visual.border}" stroke-width="${selected ? '2.5' : '1.5'}"></path>
                        ${latest ? buildOdontogramOverlay(latest) : ''}
                    </svg>
                </span>
                ${arch === 'lower' ? `<span class="pp-odonto-tooth-number">${tooth}</span>` : ''}
            </button>
        `;
    }

    function renderSelectedOdontogramDetails(snapshot) {
        const container = document.getElementById('odontogram-selected-details');
        syncOdontogramEntryFields(snapshot);
        if (!container) return;

        if (!snapshot.selected) {
            container.classList.remove('is-open');
            container.innerHTML = `
                <div class="pp-odonto-drawer-placeholder">
                    <div class="pp-odonto-drawer-icon"><i class="fa-solid fa-tooth"></i></div>
                    <div>
                        <div class="pp-card-title">Selecione um dente</div>
                        <div class="pp-section-copy">Ao clicar em um dente, o drawer lateral mostra o historico, o status atual e o responsavel mais recente.</div>
                    </div>
                </div>
            `;
            return;
        }

        const info = snapshot.grouped.get(snapshot.selected) || { entries: [], latest: null };
        const latest = info.latest || null;
        const meta = latest ? getProcedureMeta(latest.procedimento_realizado || latest.procedure) : TOOTH_META.avaliacao;
        const visual = getOdontogramVisualState(info);
        container.classList.add('is-open');
        container.innerHTML = `
            <div class="pp-odonto-drawer-head">
                <div>
                    <div class="pp-section-eyebrow">Dente ${snapshot.selected}</div>
                    <div class="pp-card-title">Detalhes do dente</div>
                </div>
                <div class="pp-actions-inline">
                    ${canEditClinicalData() ? '<button type="button" class="pp-btn pp-btn--primary" onclick="openPatientOdontogramModalForCurrentPatient()"><i class="fa-solid fa-pen"></i>Registrar</button>' : ''}
                    <button type="button" class="pp-btn pp-btn--secondary" onclick="closeOdontogramDrawer()"><i class="fa-solid fa-xmark"></i>Fechar</button>
                </div>
            </div>
            <div class="pp-odonto-drawer-body">
                <div class="pp-odonto-selected-hero">
                    <div class="pp-odonto-selected-visual" style="--tooth-fill:${visual.fill};--tooth-border:${visual.border};">
                        <svg viewBox="0 0 48 70" class="pp-odonto-selected-svg" aria-hidden="true">
                            <path d="${getToothShapePath(snapshot.selected)}" fill="${visual.fill}" stroke="#0284C7" stroke-width="2.4"></path>
                            ${latest ? buildOdontogramOverlay(latest) : ''}
                        </svg>
                    </div>
                    <div class="pp-odonto-selected-copy">
                        <div class="pp-chip-row">
                            ${renderStatusChip(visual.label, visual.chip)}
                            ${renderStatusChip(latest ? meta.label : 'Sem historico', 'slate', true)}
                        </div>
                        <div class="pp-fields-grid">
                            ${renderFieldBlock('Ultimo registro', latest ? formatDate(latest.updatedAt || latest.data || latest.date, true) : '', '')}
                            ${renderFieldBlock('Responsavel', latest?.dentista_nome || latest?.dentist_name || '', latest?.dentista_id || latest?.dentist_id ? `ID ${latest.dentista_id || latest.dentist_id}` : '')}
                        </div>
                    </div>
                </div>
                <div class="pp-soft-panel">
                    ${renderReadArea('Observacao clinica', latest?.observacao || latest?.notes || '', 'Sem observacao clinica registrada para este dente.')}
                </div>
                <div>
                    <div class="pp-section-eyebrow">Historico deste dente</div>
                    <div class="pp-history-list">
                        ${info.entries.length
                            ? info.entries.slice(0, 8).map((entry) => {
                                const entryMeta = getProcedureMeta(entry.procedimento_realizado || entry.procedure);
                                return `
                                    <article class="pp-history-card">
                                        <div class="pp-history-card-head">
                                            <div class="pp-history-card-title">${escapeHtmlSafe(entryMeta.label)}</div>
                                            <div class="pp-history-card-date">${escapeHtmlSafe(formatDate(entry.updatedAt || entry.data || entry.date, true))}</div>
                                        </div>
                                        <div class="pp-history-card-copy">${escapeHtmlSafe(entry.observacao || entry.notes || 'Sem observacao adicional')}</div>
                                    </article>
                                `;
                            }).join('')
                            : '<div class="pp-empty-state">Nenhum historico encontrado para este dente.</div>'}
                    </div>
                </div>
            </div>
        `;
    }

    function ensureOdontogramTooltip() {
        let tooltip = document.getElementById('patient-odontogram-tooltip');
        if (tooltip) return tooltip;
        tooltip = document.createElement('div');
        tooltip.id = 'patient-odontogram-tooltip';
        tooltip.className = 'pp-odonto-tooltip hidden';
        document.body.appendChild(tooltip);
        return tooltip;
    }

    window.showOdontogramTooltip = function showOdontogramTooltip(event, toothNumber) {
        const snapshot = buildOdontogramSnapshot(window.currentViewingOdontogramEntries || getPayload().odontogram || []);
        const info = snapshot.grouped.get(Number(toothNumber));
        const latest = info?.latest || null;
        const tooltip = ensureOdontogramTooltip();
        if (!tooltip) return;
        if (odontogramTooltipTimer) clearTimeout(odontogramTooltipTimer);
        odontogramTooltipTimer = setTimeout(() => {
            const meta = latest ? getProcedureMeta(latest.procedimento_realizado || latest.procedure) : TOOTH_META.avaliacao;
            const visual = getOdontogramVisualState(info);
            tooltip.innerHTML = `
                <div class="pp-odonto-tooltip-title">Dente ${escapeHtmlSafe(toothNumber)}</div>
                <div class="pp-odonto-tooltip-row">${escapeHtmlSafe(visual.label)}</div>
                <div class="pp-odonto-tooltip-row">${escapeHtmlSafe(latest ? meta.label : 'Sem procedimento')}</div>
                <div class="pp-odonto-tooltip-row">${escapeHtmlSafe(latest?.dentista_nome || latest?.dentist_name || 'Equipe clinica')}</div>
            `;
            tooltip.classList.remove('hidden');
            window.moveOdontogramTooltip(event);
        }, ODONTO_TOOLTIP_DELAY_MS);
    };

    window.moveOdontogramTooltip = function moveOdontogramTooltip(event) {
        const tooltip = document.getElementById('patient-odontogram-tooltip');
        if (!tooltip || tooltip.classList.contains('hidden')) return;
        tooltip.style.left = `${event.clientX + 16}px`;
        tooltip.style.top = `${event.clientY + 16}px`;
    };

    window.hideOdontogramTooltip = function hideOdontogramTooltip() {
        if (odontogramTooltipTimer) clearTimeout(odontogramTooltipTimer);
        const tooltip = document.getElementById('patient-odontogram-tooltip');
        if (tooltip) tooltip.classList.add('hidden');
    };

    window.closeOdontogramDrawer = function closeOdontogramDrawer() {
        window.currentSelectedTooth = null;
        window.renderOdontogram(window.currentViewingOdontogramEntries || getPayload().odontogram || []);
    };

    window.changePatientOdontogramModalTooth = function changePatientOdontogramModalTooth(value) {
        window.currentSelectedTooth = value ? Number(value) : null;
        const entries = window.currentViewingOdontogramEntries || getPayload().odontogram || [];
        const snapshot = buildOdontogramSnapshot(entries);
        syncOdontogramEntryFields(snapshot);
        if (document.getElementById('odontogram-upper') && typeof window.renderOdontogram === 'function') {
            window.renderOdontogram(entries);
        }
    };

    window.renderOdontogram = function renderOdontogramAdvanced(entries) {
        const upperContainer = document.getElementById('odontogram-upper');
        const lowerContainer = document.getElementById('odontogram-lower');
        const historyContainer = document.getElementById('view-patient-odontogram-history');
        if (!upperContainer || !lowerContainer || !historyContainer) return;

        const snapshot = buildOdontogramSnapshot(entries);
        renderOdontogramSummary(snapshot);
        upperContainer.innerHTML = ODONTO_UPPER.map((tooth) => buildOdontogramToothButton(tooth, snapshot)).join('');
        lowerContainer.innerHTML = ODONTO_LOWER.map((tooth) => buildOdontogramToothButton(tooth, snapshot)).join('');
        renderSelectedOdontogramDetails(snapshot);

        historyContainer.innerHTML = snapshot.rows.length
            ? snapshot.rows.slice(0, 18).map((item) => {
                const meta = getProcedureMeta(item.procedimento_realizado || item.procedure);
                const statusMeta = getOdontogramStatusMeta(item.status_dente || 'saudavel');
                return `
                    <article class="pp-history-card">
                        <div class="pp-history-card-head">
                            <div class="pp-history-card-title">Dente ${escapeHtmlSafe(item.dente_numero || item.tooth_number || '-')}</div>
                            <div class="pp-history-card-date">${escapeHtmlSafe(formatDate(item.updatedAt || item.data || item.date, true))}</div>
                        </div>
                        <div class="pp-chip-row">
                            <span class="pp-chip pp-chip--violet-outline" style="background:${meta.soft};color:${meta.stroke};border-color:${meta.stroke}22;">${escapeHtmlSafe(meta.label)}</span>
                            <span class="pp-chip pp-chip--slate-outline" style="background:${statusMeta.soft};color:${statusMeta.color};border-color:${statusMeta.stroke}22;">${escapeHtmlSafe(statusMeta.label)}</span>
                        </div>
                        <div class="pp-history-card-copy">${escapeHtmlSafe(item.observacao || item.notes || 'Sem observacao clinica.')}</div>
                        <div class="pp-history-card-subtitle">${escapeHtmlSafe(item.dentista_nome || item.dentist_name || 'Equipe clinica')}</div>
                    </article>
                `;
            }).join('')
            : '<div class="pp-empty-state">Nenhum registro no odontograma ainda.</div>';
    };

    window.selectOdontogramTooth = function selectOdontogramToothAdvanced(toothNumber) {
        window.currentSelectedTooth = Number(toothNumber);
        window.renderOdontogram(window.currentViewingOdontogramEntries || getPayload().odontogram || []);
    };

    function renderTab(tab) {
        const panel = document.getElementById('patient-profile-tab-panel');
        if (!panel) return;
        const patient = getMergedPatient();
        const appointmentRows = findAppointments(patient);
        updateHeader(patient, appointmentRows);
        if (!patient || !resolvePatientId(patient)) {
            panel.innerHTML = renderPanelMessage('Paciente nao encontrado', 'Nao foi possivel localizar os dados desta ficha.', 'error');
            return;
        }
        if (tab === 'record') panel.innerHTML = renderRecordTab();
        else if (tab === 'odontogram') panel.innerHTML = renderOdontogramTab();
        else if (tab === 'procedures') panel.innerHTML = renderProceduresTab();
        else if (tab === 'finance') panel.innerHTML = renderFinanceTab(patient);
        else if (tab === 'documents') panel.innerHTML = renderDocumentsTab();
        else if (tab === 'media') panel.innerHTML = renderMediaTab();
        else if (tab === 'history') panel.innerHTML = renderHistoryTab();
        else panel.innerHTML = renderProfileTab(patient, appointmentRows);
    }

    async function ensureAppointmentsLoaded(forceReload) {
        if (typeof loadAppointments !== 'function') return;
        const loaded = typeof appointments !== 'undefined' && Array.isArray(appointments) && appointments.length;
        if (!forceReload && loaded) return;
        await loadAppointments();
    }

    async function ensureClinicalData(patientId, forceReload) {
        const state = getState();
        if (!patientId || typeof loadPatientClinicalHistory !== 'function') return null;
        const cacheFresh = state.clinicalLoadedAt && (Date.now() - state.clinicalLoadedAt) < PATIENT_PROFILE_CACHE_TTL_MS;
        if (!forceReload && cacheFresh && state.clinicalData && String(state.patientId || '') === String(patientId)) return state.clinicalData;
        if (!forceReload && state.clinicalPromise) return state.clinicalPromise;
        state.clinicalPromise = Promise.resolve(loadPatientClinicalHistory(patientId))
            .then((data) => {
                state.clinicalData = data || null;
                state.clinicalLoadedAt = Date.now();
                if (data?.patient) state.patient = { ...(state.patient || {}), ...data.patient };
                return state.clinicalData;
            })
            .finally(() => {
                state.clinicalPromise = null;
            });
        return state.clinicalPromise;
    }

    async function ensureDocumentsLoaded(forceReload) {
        const state = getState();
        if (!state.patientId || typeof loadPatientDocuments !== 'function') return null;
        const docsFresh = state.documentsLoadedAt && (Date.now() - state.documentsLoadedAt) < PATIENT_PROFILE_CACHE_TTL_MS;
        if (!forceReload && docsFresh && state.documentsLoaded && state.documentsCache) return state.documentsCache;
        await loadPatientDocuments(forceReload ? 1 : (window.patientDocumentsState?.page || 1));
        state.documentsLoadedAt = Date.now();
        return state.documentsCache;
    }

    function bindDocumentsPanel() {
        const filter = document.getElementById('patient-doc-filter-category');
        const prev = document.getElementById('patient-doc-prev-page');
        const next = document.getElementById('patient-doc-next-page');
        if (filter) filter.onchange = () => typeof loadPatientDocuments === 'function' && loadPatientDocuments(1);
        if (prev) prev.onclick = () => typeof loadPatientDocuments === 'function' && loadPatientDocuments(Math.max(1, Number(window.patientDocumentsState?.page || 1) - 1));
        if (next) next.onclick = () => typeof loadPatientDocuments === 'function' && loadPatientDocuments(Number(window.patientDocumentsState?.page || 1) + 1);
    }

    async function hydrateCurrentTab(tab, forceReload) {
        const patient = getMergedPatient();
        if (tab === 'procedures' && typeof renderPatientProceduresHistory === 'function') {
            renderPatientProceduresHistory(getPayload().proceduresHistory || []);
        }
        if (tab === 'odontogram' && typeof renderOdontogram === 'function') {
            renderOdontogram(window.currentViewingOdontogramEntries || getPayload().odontogram || []);
        }
        if (tab === 'finance' && typeof loadPatientFinanceSummary === 'function') {
            loadPatientFinanceSummary(resolvePatientId(patient));
        }
        if (tab === 'documents') {
            bindDocumentsPanel();
            await ensureDocumentsLoaded(forceReload);
        }
        if (tab === 'media') {
            await ensureDocumentsLoaded(forceReload);
            renderTab('media');
        }
    }

    window.switchPatientProfileTab = async function switchPatientProfileTab(tab, forceReload) {
        const normalizedTab = normalizeTab(tab);
        const state = getState();
        state.activeTab = normalizedTab;
        activateTab(normalizedTab);
        setLoading(true);
        try {
            const patient = findPatient();
            if (!patient) {
                renderTab(normalizedTab);
                return;
            }
            await Promise.all([
                ensureAppointmentsLoaded(!!forceReload),
                ensureClinicalData(resolvePatientId(patient), !!forceReload)
            ]);
            renderTab(normalizedTab);
            await hydrateCurrentTab(normalizedTab, !!forceReload);
        } catch (error) {
            const panel = document.getElementById('patient-profile-tab-panel');
            if (panel) panel.innerHTML = renderPanelMessage('Nao foi possivel carregar a ficha', error?.message || 'Falha ao carregar os dados do paciente.', 'error');
            if (typeof showToast === 'function') showToast('error', error?.message || 'Falha ao carregar a ficha do paciente');
        } finally {
            setLoading(false);
        }
    };

    window.togglePatientProfileActionsMenu = function togglePatientProfileActionsMenu() {
        const menu = document.getElementById('patient-profile-actions-menu');
        if (menu) menu.classList.toggle('hidden');
    };

    window.closePatientProfileActionsMenu = function closePatientProfileActionsMenu() {
        const menu = document.getElementById('patient-profile-actions-menu');
        if (menu) menu.classList.add('hidden');
    };

    window.triggerPatientProfilePhotoUpload = function triggerPatientProfilePhotoUpload() {
        const input = document.getElementById('patient-profile-photo-input');
        if (input) input.click();
    };

    window.handlePatientProfileDropzoneDrag = function handlePatientProfileDropzoneDrag(event) {
        event.preventDefault();
        event.currentTarget?.classList.add('is-dragover');
    };

    window.handlePatientProfileDropzoneLeave = function handlePatientProfileDropzoneLeave(event) {
        event.preventDefault();
        event.currentTarget?.classList.remove('is-dragover');
    };

    window.handlePatientDocumentDrop = function handlePatientDocumentDrop(event) {
        event.preventDefault();
        event.currentTarget?.classList.remove('is-dragover');
        const file = event.dataTransfer?.files?.[0];
        const input = document.getElementById('patient-doc-upload-file');
        if (!file || !input) return;
        try {
            const transfer = new DataTransfer();
            transfer.items.add(file);
            input.files = transfer.files;
        } catch (_) {
            return;
        }
        if (typeof uploadPatientDocument === 'function') {
            uploadPatientDocument({ target: input });
        }
    };

    window.handlePatientProfilePhotoChange = function handlePatientProfilePhotoChange(event) {
        const file = event?.target?.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
            const image = document.getElementById('patient-profile-avatar-image');
            const initials = document.getElementById('patient-profile-avatar-initials');
            if (image) {
                image.src = String(reader.result || '');
                image.classList.remove('hidden');
            }
            if (initials) initials.classList.add('hidden');
        };
        reader.readAsDataURL(file);
    };

    window.openDeleteCurrentViewingPatient = function openDeleteCurrentViewingPatient() {
        const patient = getMergedPatient();
        if (typeof openDeletePatient === 'function' && patient?.phone) {
            openDeletePatient(patient.phone, patient.name || 'Paciente');
        }
    };

    window.openTreatmentModalForCurrentPatient = function openTreatmentModalForCurrentPatient() {
        if (typeof openTreatmentModal === 'function') {
            openTreatmentModal('', {
                source: 'patient-profile',
                patientId: window.currentViewingPatientId || getState().patientId || '',
                patientPhone: window.currentViewingPatientPhone || getState().patientPhone || '',
                returnTab: 'procedures'
            });
        }
    };

    window.openPatientRecordModalForCurrentPatient = function openPatientRecordModalForCurrentPatient() {
        if (!canEditClinicalData()) return;
        syncPatientRecordFormFields();
        if (typeof preparePatientProfileWorkflow === 'function') {
            preparePatientProfileWorkflow({
                modalId: 'patient-record-form-modal',
                returnTab: 'record'
            });
        }
        if (typeof openModal === 'function') openModal('patient-record-form-modal');
    };

    window.openPatientOdontogramModalForCurrentPatient = function openPatientOdontogramModalForCurrentPatient() {
        if (!canEditClinicalData()) return;
        const entries = window.currentViewingOdontogramEntries || getPayload().odontogram || [];
        syncOdontogramEntryFields(buildOdontogramSnapshot(entries));
        if (typeof preparePatientProfileWorkflow === 'function') {
            preparePatientProfileWorkflow({
                modalId: 'patient-odontogram-entry-modal',
                returnTab: 'odontogram'
            });
        }
        if (typeof openModal === 'function') openModal('patient-odontogram-entry-modal');
    };

    window.openFinancePlanModalForCurrentPatient = function openFinancePlanModalForCurrentPatient() {
        if (getRole() === 'dentista') return;
        if (typeof preparePatientProfileWorkflow === 'function') {
            preparePatientProfileWorkflow({
                modalId: 'finance-plan-modal',
                returnTab: 'finance'
            });
        }
        if (typeof openFinancePlanModal === 'function') {
            openFinancePlanModal(resolvePatientId(getMergedPatient()));
        }
    };

    window.editPatientFromView = function editPatientFromView() {
        if (window.currentViewingPatientPhone && typeof openEditPatient === 'function') {
            if (typeof closeModal === 'function') closeModal('patient-view-modal');
            openEditPatient(window.currentViewingPatientPhone);
        }
    };

    window.viewPatientDetails = async function viewPatientDetailsPatched(phone) {
        const rows = typeof patients !== 'undefined' && Array.isArray(patients) ? patients : [];
        const patient = rows.find((item) => item.phone === phone || String(item.id || '') === String(phone));
        if (!patient) {
            if (typeof showToast === 'function') showToast('error', 'Paciente nao encontrado');
            return;
        }

        const previousState = getState();
        const nextPatientId = String(patient.id || patient.phone || '').trim();
        const samePatient = String(previousState.patientId || '') === nextPatientId;
        const canReuseCache = samePatient && previousState.clinicalLoadedAt && (Date.now() - previousState.clinicalLoadedAt) < PATIENT_PROFILE_CACHE_TTL_MS;
        const state = resetStateForPatient(patient);
        if (canReuseCache) {
            state.clinicalData = previousState.clinicalData || null;
            state.clinicalLoadedAt = previousState.clinicalLoadedAt || 0;
            state.documentsCache = previousState.documentsCache || null;
            state.documentsLoaded = previousState.documentsLoaded === true;
            state.documentsLoadedAt = previousState.documentsLoadedAt || 0;
        }
        window.currentViewingPatientPhone = patient.phone || '';
        window.currentViewingPatientId = patient.id || patient.phone;
        window.currentSelectedTooth = null;

        if (window.patientDocumentsState) {
            window.patientDocumentsState.patientId = patient.id || patient.phone;
            window.patientDocumentsState.page = 1;
            window.patientDocumentsState.total = 0;
            window.patientDocumentsState.categoria = '';
        }

        const toothLabel = document.getElementById('selected-tooth-label');
        if (toothLabel) toothLabel.textContent = 'Dente selecionado: nenhum';

        updateHeader(patient, findAppointments(patient));
        window.closePatientProfileActionsMenu();

        if (typeof openModal === 'function') openModal('patient-view-modal');
        await window.switchPatientProfileTab(state.activeTab || 'profile', !canReuseCache);
    };
})();
