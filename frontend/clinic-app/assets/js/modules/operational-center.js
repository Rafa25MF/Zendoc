(function () {
    'use strict';

    const permissionDefinitions = [
        ['canSchedule', 'Gerenciar agenda'],
        ['canManagePatients', 'Gerenciar pacientes'],
        ['canEditClinical', 'Editar dados clínicos'],
        ['canAccessLiveChat', 'Acessar atendimento'],
        ['canManageStock', 'Gerenciar estoque'],
        ['canExport', 'Exportar relatórios'],
        ['canViewStrategicMetrics', 'Ver métricas estratégicas'],
        ['canManageWhatsApp', 'Gerenciar WhatsApp'],
        ['canManageAI', 'Configurar IA'],
        ['canManageSettings', 'Alterar configurações'],
        ['canManageUsers', 'Gerenciar usuários'],
        ['canViewAudit', 'Consultar auditoria']
    ];
    const defaultPermissions = {
        dentista: { canSchedule: true, canManagePatients: true, canEditClinical: true },
        secretaria: { canSchedule: true, canManagePatients: true, canAccessLiveChat: true }
    };
    let operationalTimer = null;
    let sessionWarningKey = '';
    let prefsCache = { order: [], hidden: [], filters: {} };

    function getSession() {
        try { return JSON.parse(sessionStorage.getItem('zendoc_session') || localStorage.getItem('zendoc_session') || 'null'); }
        catch (_) { return null; }
    }

    function notify(type, title, message) {
        if (typeof window.showToast === 'function') {
            try { window.showToast(type, title, message); return; } catch (_) {}
        }
        const container = document.getElementById('toast-container');
        if (!container) return;
        const item = document.createElement('div');
        item.className = `pointer-events-auto rounded-xl border px-4 py-3 shadow-lg text-sm ${type === 'error' ? 'bg-red-50 border-red-200 text-red-700' : type === 'success' ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-amber-50 border-amber-200 text-amber-700'}`;
        item.textContent = `${title}${message ? ` — ${message}` : ''}`;
        container.appendChild(item);
        setTimeout(() => item.remove(), 5500);
    }

    function escapeHtml(value) {
        return String(value ?? '').replace(/[&<>'"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[char]));
    }

    async function readJson(response) {
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw Object.assign(new Error(data.message || data.error || 'Falha na operação.'), { status: response.status, data });
        return data;
    }

    function permissionGridHtml(mode) {
        return `
            <div id="${mode}-employee-permissions" class="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div class="flex items-center justify-between gap-2 mb-3">
                    <div>
                        <p class="text-sm font-semibold text-slate-700">Permissões individuais</p>
                        <p class="text-xs text-slate-500">Defina exatamente o que este usuário pode fazer.</p>
                    </div>
                    <button type="button" data-permission-reset="${mode}" class="text-xs font-semibold text-sky-600 hover:text-sky-700">Usar padrão</button>
                </div>
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    ${permissionDefinitions.map(([key, label]) => `
                        <label class="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700">
                            <input type="checkbox" data-employee-permission="${key}" class="h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500">
                            <span>${label}</span>
                        </label>
                    `).join('')}
                </div>
            </div>`;
    }

    function installPermissionEditors() {
        ['add', 'edit'].forEach((mode) => {
            const form = document.getElementById(`employee-${mode}-form`);
            if (!form || document.getElementById(`${mode}-employee-permissions`)) return;
            const footer = Array.from(form.children).find((child) => child.classList?.contains('border-t'));
            const host = document.createElement('div');
            host.innerHTML = permissionGridHtml(mode);
            form.insertBefore(host.firstElementChild, footer || null);
        });
        document.querySelectorAll('[data-permission-reset]').forEach((button) => {
            button.addEventListener('click', () => {
                const mode = button.dataset.permissionReset;
                const role = document.getElementById(`${mode}-employee-role`)?.value || 'dentista';
                window.setEmployeePermissions(mode, null, role);
            });
        });
        ['add', 'edit'].forEach((mode) => {
            document.getElementById(`${mode}-employee-role`)?.addEventListener('change', (event) => {
                if (mode === 'add') window.setEmployeePermissions(mode, null, event.target.value);
            });
        });
    }

    window.collectEmployeePermissions = function collectEmployeePermissions(mode) {
        const root = document.getElementById(`${mode}-employee-permissions`);
        const result = {};
        root?.querySelectorAll('[data-employee-permission]').forEach((input) => { result[input.dataset.employeePermission] = input.checked === true; });
        return result;
    };

    window.setEmployeePermissions = function setEmployeePermissions(mode, permissions, role) {
        const values = permissions && typeof permissions === 'object' ? permissions : (defaultPermissions[String(role || 'dentista').toLowerCase()] || {});
        const root = document.getElementById(`${mode}-employee-permissions`);
        root?.querySelectorAll('[data-employee-permission]').forEach((input) => { input.checked = values[input.dataset.employeePermission] === true; });
    };

    function installClinicOperationalPanel() {
        const reportsGrid = document.getElementById('home-reports-grid');
        if (!reportsGrid || document.getElementById('clinic-operational-panel')) return;
        const panel = document.createElement('div');
        panel.id = 'clinic-operational-panel';
        panel.className = 'dashboard-panel';
        panel.innerHTML = `
            <div class="flex flex-col gap-3 md:flex-row md:items-center md:justify-between mb-4">
                <div class="flex items-center gap-3">
                    <div class="dashboard-panel-icon bg-amber-100 text-amber-600"><i class="fa-solid fa-triangle-exclamation"></i></div>
                    <div><h3 class="text-base md:text-lg font-semibold text-slate-800">Central operacional</h3><p class="text-xs text-slate-500">Alertas de agenda, estoque e conexão</p></div>
                </div>
                <div class="flex flex-wrap gap-2">
                    <button type="button" id="operational-export-pdf" class="px-3 py-2 rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-semibold"><i class="fa-solid fa-file-pdf mr-1 text-red-500"></i>PDF</button>
                    <button type="button" id="operational-export-excel" class="px-3 py-2 rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-semibold"><i class="fa-solid fa-file-excel mr-1 text-emerald-600"></i>Excel</button>
                    <button type="button" id="operational-refresh" class="px-3 py-2 rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-semibold"><i class="fa-solid fa-rotate"></i></button>
                </div>
            </div>
            <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <button data-operational-target="appointments" class="rounded-xl border border-red-100 bg-red-50 p-3 text-left"><p class="text-xs font-semibold text-red-600">Consultas atrasadas</p><p id="operational-overdue" class="text-2xl font-bold text-red-700 mt-1">—</p></button>
                <button data-operational-target="appointments" class="rounded-xl border border-amber-100 bg-amber-50 p-3 text-left"><p class="text-xs font-semibold text-amber-600">Faltas registradas</p><p id="operational-no-shows" class="text-2xl font-bold text-amber-700 mt-1">—</p></button>
                <button data-operational-target="stock" class="rounded-xl border border-orange-100 bg-orange-50 p-3 text-left"><p class="text-xs font-semibold text-orange-600">Estoque mínimo</p><p id="operational-low-stock" class="text-2xl font-bold text-orange-700 mt-1">—</p></button>
                <button data-operational-target="whatsapp" class="rounded-xl border border-slate-200 bg-slate-50 p-3 text-left"><p class="text-xs font-semibold text-slate-500">WhatsApp</p><p id="operational-whatsapp" class="text-sm font-bold text-slate-700 mt-2">Verificando…</p></button>
            </div>
            <div id="operational-details" class="hidden mt-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600"></div>`;
        reportsGrid.insertAdjacentElement('afterend', panel);
        panel.querySelectorAll('[data-operational-target]').forEach((button) => button.addEventListener('click', () => {
            const target = button.dataset.operationalTarget;
            if (target === 'appointments' && typeof window.showSection === 'function') window.showSection('appointments');
            if (target === 'stock' && typeof window.showSection === 'function') window.showSection('stock');
            if (target === 'whatsapp' && typeof window.toggleQrPanel === 'function') window.toggleQrPanel();
        }));
        document.getElementById('operational-refresh')?.addEventListener('click', loadOperationalSummary);
        document.getElementById('operational-export-pdf')?.addEventListener('click', () => exportOperationalReport('pdf'));
        document.getElementById('operational-export-excel')?.addEventListener('click', () => exportOperationalReport('excel'));
    }

    function setText(id, value) {
        const element = document.getElementById(id);
        if (element) element.textContent = String(value ?? '—');
    }

    async function loadOperationalSummary() {
        const session = getSession();
        if (!session?.tenantId || session.role === 'admin') return;
        try {
            const data = await readJson(await fetch('/api/operations/summary'));
            setText('operational-overdue', data.appointments?.overdue || 0);
            setText('operational-no-shows', data.appointments?.noShows || 0);
            setText('operational-low-stock', data.stock?.low || 0);
            setText('operational-whatsapp', data.whatsapp?.connected ? 'Conectado' : `Desconectado (${data.whatsapp?.status || 'offline'})`);
            const waIcon = document.getElementById('topbar-whatsapp-icon');
            const waButton = document.getElementById('topbar-whatsapp-button');
            if (waIcon) {
                waIcon.className = data.whatsapp?.connected ? 'fa-brands fa-whatsapp text-sm text-emerald-600' : 'fa-solid fa-qrcode text-sm text-amber-600';
            }
            if (waButton) waButton.title = data.whatsapp?.connected ? 'WhatsApp conectado' : `WhatsApp desconectado: ${data.whatsapp?.status || 'offline'}`;
            const detail = document.getElementById('operational-details');
            const alerts = [];
            (data.appointments?.overdueItems || []).slice(0, 3).forEach((item) => alerts.push(`Atrasada: ${item.patientName || item.name || 'Paciente'} — ${item.date || ''} ${item.time || ''}`));
            (data.stock?.items || []).slice(0, 3).forEach((item) => alerts.push(`Estoque: ${item.name || item.sku || 'Item'} abaixo do mínimo`));
            if (detail) {
                detail.classList.toggle('hidden', !alerts.length);
                detail.innerHTML = alerts.map((text) => `<p class="py-1">${escapeHtml(text)}</p>`).join('');
            }
        } catch (_) {}
    }

    async function fetchReportRows() {
        const [appointmentResponse, patientResponse] = await Promise.all([fetch('/api/appointments'), fetch('/api/patients')]);
        const appointments = appointmentResponse.ok ? await appointmentResponse.json() : [];
        const patients = patientResponse.ok ? await patientResponse.json() : [];
        return { appointments: Array.isArray(appointments) ? appointments : [], patients: Array.isArray(patients) ? patients : [] };
    }

    async function exportOperationalReport(format) {
        try {
            const rows = await fetchReportRows();
            const generated = new Date().toLocaleString('pt-BR');
            const appointmentTable = rows.appointments.map((item) => [item.date || '', item.time || '', item.patientName || '', item.doctor || '', item.status || '']);
            if (format === 'excel') {
                const table = `<!doctype html><html><meta charset="utf-8"><table><tr><th>Data</th><th>Hora</th><th>Paciente</th><th>Profissional</th><th>Status</th></tr>${appointmentTable.map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`).join('')}</table></html>`;
                const link = document.createElement('a');
                link.href = URL.createObjectURL(new Blob(['\ufeff', table], { type: 'application/vnd.ms-excel;charset=utf-8' }));
                link.download = `relatorio-zendoc-${new Date().toISOString().slice(0, 10)}.xls`;
                link.click();
                setTimeout(() => URL.revokeObjectURL(link.href), 1000);
                notify('success', 'Relatório Excel gerado', `${appointmentTable.length} consultas exportadas.`);
                return;
            }
            const popup = window.open('', '_blank', 'noopener,noreferrer');
            if (!popup) throw new Error('Permita pop-ups para gerar o PDF.');
            popup.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Relatório Zendoc</title><style>body{font-family:Arial,sans-serif;color:#0f172a;padding:24px}h1{font-size:22px}p{color:#64748b}table{width:100%;border-collapse:collapse;margin-top:20px;font-size:12px}th,td{padding:8px;border:1px solid #e2e8f0;text-align:left}th{background:#f8fafc}@media print{button{display:none}}</style></head><body><h1>Relatório operacional Zendoc</h1><p>Gerado em ${escapeHtml(generated)} • ${rows.patients.length} pacientes • ${rows.appointments.length} consultas</p><button onclick="window.print()">Salvar como PDF</button><table><tr><th>Data</th><th>Hora</th><th>Paciente</th><th>Profissional</th><th>Status</th></tr>${appointmentTable.map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`).join('')}</table></body></html>`);
            popup.document.close();
            setTimeout(() => popup.print(), 350);
        } catch (error) { notify('error', 'Falha na exportação', error.message); }
    }

    async function loadSavedFilters() {
        const session = getSession();
        if (!session?.tenantId || session.role === 'admin') return;
        try {
            prefsCache = await readJson(await fetch('/api/user/dashboard-prefs'));
            const filters = prefsCache.filters || {};
            const values = {
                'appointment-search': filters.appointments?.query || '',
                'appointment-status-filter': filters.appointments?.status || 'all',
                'appointment-date-filter': filters.appointments?.date || '',
                'patient-search': filters.patients?.query || ''
            };
            Object.entries(values).forEach(([id, value]) => {
                const input = document.getElementById(id);
                if (!input || value === undefined) return;
                input.value = value;
                input.dispatchEvent(new Event(input.tagName === 'SELECT' || input.type === 'date' ? 'change' : 'input', { bubbles: true }));
            });
        } catch (_) {}
    }

    let saveFiltersTimer = null;
    function scheduleFilterSave() {
        clearTimeout(saveFiltersTimer);
        saveFiltersTimer = setTimeout(async () => {
            const dateValue = document.getElementById('appointment-date-filter')?.value || '';
            prefsCache.filters = {
                ...(prefsCache.filters || {}),
                appointments: {
                    query: document.getElementById('appointment-search')?.value || '',
                    status: document.getElementById('appointment-status-filter')?.value || 'all',
                    date: dateValue
                },
                patients: { query: document.getElementById('patient-search')?.value || '' }
            };
            try {
                await fetch('/api/user/dashboard-prefs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(prefsCache) });
            } catch (_) {}
        }, 500);
    }

    function installSavedFilterListeners() {
        ['appointment-search', 'appointment-status-filter', 'appointment-date-filter', 'patient-search'].forEach((id) => {
            const input = document.getElementById(id);
            if (!input || input.dataset.savedFilterBound) return;
            input.dataset.savedFilterBound = 'true';
            input.addEventListener(input.tagName === 'SELECT' || input.type === 'date' ? 'change' : 'input', scheduleFilterSave);
        });
    }

    function sessionWarningHtml() {
        return `<div id="session-expiry-warning" class="hidden fixed bottom-4 right-4 z-[10001] w-[min(92vw,360px)] rounded-xl border border-amber-200 bg-amber-50 p-4 shadow-xl">
            <div class="flex gap-3"><div class="text-amber-600"><i class="fa-solid fa-clock"></i></div><div class="flex-1"><p class="text-sm font-semibold text-amber-800">Sua sessão está prestes a expirar</p><p id="session-expiry-text" class="text-xs text-amber-700 mt-1"></p><button id="session-renew-now" class="mt-3 px-3 py-2 rounded-lg bg-amber-600 text-white hover:bg-amber-700 text-xs font-semibold">Renovar sessão</button></div></div>
        </div>`;
    }

    function installSessionWarning() {
        if (!document.getElementById('session-expiry-warning')) document.body.insertAdjacentHTML('beforeend', sessionWarningHtml());
        document.getElementById('session-renew-now')?.addEventListener('click', async () => {
            try {
                if (typeof window.zendocRefreshSession === 'function') await window.zendocRefreshSession();
                document.getElementById('session-expiry-warning')?.classList.add('hidden');
                notify('success', 'Sessão renovada');
            } catch (error) { notify('error', 'Não foi possível renovar', error.message); }
        });
        setInterval(checkSessionExpiry, 15000);
        checkSessionExpiry();
    }

    function checkSessionExpiry() {
        const session = getSession();
        const warning = document.getElementById('session-expiry-warning');
        if (!session?.accessTokenExpiresAt || !warning) return;
        const remaining = new Date(session.accessTokenExpiresAt).getTime() - Date.now();
        const key = session.accessTokenExpiresAt;
        if (remaining > 0 && remaining <= 5 * 60 * 1000) {
            warning.classList.remove('hidden');
            setText('session-expiry-text', `Restam aproximadamente ${Math.max(1, Math.ceil(remaining / 60000))} minuto(s).`);
            if (sessionWarningKey !== key) { sessionWarningKey = key; notify('warning', 'Sessão próxima do vencimento'); }
        } else warning.classList.add('hidden');
    }

    function installAdminHealthPanel() {
        const stat = document.getElementById('admin-stat-tenants');
        const grid = stat?.closest('.grid');
        if (!grid || document.getElementById('admin-operational-health')) return;
        const panel = document.createElement('div');
        panel.id = 'admin-operational-health';
        panel.className = 'bg-white rounded-xl border border-slate-200 shadow-sm p-4 md:p-5 mt-5';
        panel.innerHTML = `
            <div class="flex flex-col gap-3 md:flex-row md:items-center md:justify-between mb-4"><div><h3 class="font-bold text-slate-800"><i class="fa-solid fa-heart-pulse text-sky-600 mr-2"></i>Saúde operacional</h3><p class="text-xs text-slate-500">Tenants, infraestrutura, rotas e segurança</p></div><div class="flex flex-wrap gap-2"><button id="admin-op-backup" class="px-3 py-2 rounded-lg border border-slate-300 text-xs font-semibold hover:bg-slate-50"><i class="fa-solid fa-database mr-1"></i>Backup</button><button id="admin-op-scan" class="px-3 py-2 rounded-lg border border-slate-300 text-xs font-semibold hover:bg-slate-50"><i class="fa-solid fa-magnifying-glass mr-1"></i>Credenciais</button><button id="admin-op-rotate" class="px-3 py-2 rounded-lg border border-slate-300 text-xs font-semibold hover:bg-slate-50"><i class="fa-solid fa-key mr-1"></i>Rotacionar</button><button id="admin-op-refresh" class="px-3 py-2 rounded-lg border border-slate-300 text-xs font-semibold hover:bg-slate-50"><i class="fa-solid fa-rotate"></i></button></div></div>
            <div class="grid grid-cols-2 lg:grid-cols-6 gap-3 mb-4">
                ${[['admin-health-ok','Saudáveis','emerald'],['admin-health-warning','Atenção','amber'],['admin-health-critical','Críticos','red'],['admin-health-routes','Erros de rota','orange'],['admin-health-sessions','Sessões suspeitas','violet'],['admin-health-backup','Backup','sky']].map(([id,label,color]) => `<div class="rounded-xl border border-${color}-100 bg-${color}-50 p-3"><p class="text-[11px] font-semibold text-${color}-600">${label}</p><p id="${id}" class="text-xl font-bold text-${color}-700 mt-1">—</p></div>`).join('')}
            </div>
            <div id="admin-infrastructure-status" class="grid grid-cols-1 md:grid-cols-3 gap-2 mb-4"></div>
            <div class="overflow-x-auto rounded-xl border border-slate-200"><table class="min-w-full text-xs"><thead class="bg-slate-50 text-slate-500"><tr><th class="px-3 py-2 text-left">Clínica</th><th class="px-3 py-2 text-left">Assinatura</th><th class="px-3 py-2 text-left">Última atividade</th><th class="px-3 py-2 text-left">Última falha</th><th class="px-3 py-2 text-left">Saúde</th></tr></thead><tbody id="admin-health-tenants" class="divide-y divide-slate-100"></tbody></table></div>
            <div id="admin-operational-result" class="hidden mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600 max-h-48 overflow-auto"></div>`;
        grid.insertAdjacentElement('afterend', panel);
        document.getElementById('admin-op-refresh').addEventListener('click', loadAdminOperationalHealth);
        document.getElementById('admin-op-backup').addEventListener('click', createAdminBackup);
        document.getElementById('admin-op-scan').addEventListener('click', runCredentialScan);
        document.getElementById('admin-op-rotate').addEventListener('click', rotateOperationalSecrets);
    }

    function formatDate(value) {
        if (!value) return '—';
        const date = new Date(value);
        return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('pt-BR');
    }

    function healthBadge(health) {
        const map = { healthy: ['Saudável', 'bg-emerald-100 text-emerald-700'], warning: ['Atenção', 'bg-amber-100 text-amber-700'], critical: ['Crítico', 'bg-red-100 text-red-700'] };
        const item = map[health] || [health || '—', 'bg-slate-100 text-slate-600'];
        return `<span class="inline-flex px-2 py-1 rounded-full font-semibold ${item[1]}">${item[0]}</span>`;
    }

    async function loadAdminOperationalHealth() {
        const session = getSession();
        if (session?.role !== 'admin') return;
        try {
            const data = await readJson(await fetch('/admin/api/operations/health'));
            setText('admin-health-ok', data.summary?.healthy || 0);
            setText('admin-health-warning', data.summary?.warning || 0);
            setText('admin-health-critical', data.summary?.critical || 0);
            setText('admin-health-routes', data.summary?.routeErrors || 0);
            setText('admin-health-sessions', data.summary?.suspiciousSessions || 0);
            setText('admin-health-backup', data.backups?.last ? (data.backups.invalid ? 'Falha' : 'OK') : 'Ausente');
            const infrastructure = document.getElementById('admin-infrastructure-status');
            if (infrastructure) {
                const mongo = data.infrastructure?.mongo || {};
                const redis = data.infrastructure?.redis || {};
                const wa = data.infrastructure?.whatsapp || {};
                infrastructure.innerHTML = [
                    ['MongoDB', mongo.connected, mongo.configured ? (mongo.error || 'Conexão principal') : 'Fallback JSON ativo'],
                    ['Redis', redis.connected, redis.configured ? (redis.error || 'Conectado') : 'Cache em memória'],
                    ['WhatsApp', wa.connected > 0, `${wa.connected || 0} de ${wa.configured || 0} conectadas`]
                ].map(([label, ok, detail]) => `<div class="rounded-lg border ${ok ? 'border-emerald-200 bg-emerald-50' : 'border-amber-200 bg-amber-50'} px-3 py-2"><p class="font-semibold ${ok ? 'text-emerald-700' : 'text-amber-700'}">${label}: ${ok ? 'OK' : 'Atenção'}</p><p class="text-[11px] text-slate-500 truncate" title="${escapeHtml(detail)}">${escapeHtml(detail)}</p></div>`).join('');
            }
            const tbody = document.getElementById('admin-health-tenants');
            if (tbody) tbody.innerHTML = (data.tenants || []).map((tenant) => `<tr><td class="px-3 py-2"><p class="font-semibold text-slate-700">${escapeHtml(tenant.clinicName)}</p><p class="text-[10px] text-slate-400">${escapeHtml(tenant.tenantId)}</p></td><td class="px-3 py-2">${escapeHtml(tenant.subscriptionStatus)}</td><td class="px-3 py-2">${formatDate(tenant.lastActivity)}</td><td class="px-3 py-2">${tenant.lastFailure ? `${formatDate(tenant.lastFailure)}<br><span class="text-[10px] text-red-500">${escapeHtml(tenant.lastFailureType || '')}</span>` : '—'}</td><td class="px-3 py-2">${healthBadge(tenant.health)}</td></tr>`).join('') || '<tr><td colspan="5" class="px-3 py-6 text-center text-slate-400">Nenhuma clínica registrada</td></tr>';
            if (data.secrets?.rotationDue) notify('warning', 'Rotação de segredos pendente', 'A chave operacional deve ser rotacionada.');
        } catch (_) {}
    }

    function showAdminResult(html) {
        const result = document.getElementById('admin-operational-result');
        if (!result) return;
        result.classList.remove('hidden');
        result.innerHTML = html;
    }

    async function createAdminBackup() {
        try {
            const data = await readJson(await fetch('/admin/api/operations/backups', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }));
            const relativePath = `critical/${data.backup?.fileName || ''}`;
            const test = await readJson(await fetch('/admin/api/operations/backups/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ relativePath }) }));
            notify('success', 'Backup criado e restauração testada', `${data.backup?.fileName || 'Snapshot'} • ${test.result?.tenantCount ?? '—'} clínicas verificadas.`);
            await loadAdminOperationalHealth();
        } catch (error) { notify('error', 'Falha no backup', error.message); }
    }

    async function runCredentialScan() {
        try {
            showAdminResult('<i class="fa-solid fa-spinner fa-spin mr-2"></i>Verificando código e logs…');
            const data = await readJson(await fetch('/admin/api/operations/credentials/scan?refresh=true'));
            showAdminResult(data.total ? `<p class="font-semibold text-red-600 mb-2">${data.total} possível(is) exposição(ões)</p>${(data.findings || []).slice(0, 40).map((item) => `<p>${escapeHtml(item.file)}:${item.line} — ${escapeHtml(item.type)}</p>`).join('')}` : '<p class="font-semibold text-emerald-600">Nenhuma credencial exposta foi detectada no código ou logs examinados.</p>');
        } catch (error) { notify('error', 'Falha na auditoria', error.message); }
    }

    async function rotateOperationalSecrets() {
        if (!window.confirm('Rotacionar a chave operacional e encerrar todas as sessões ativas?')) return;
        try {
            const data = await readJson(await fetch('/admin/api/operations/secrets/rotate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }));
            notify('success', 'Segredo rotacionado', `Versão ${data.rotationVersion}. Faça login novamente.`);
            setTimeout(() => { sessionStorage.removeItem('zendoc_session'); localStorage.removeItem('zendoc_session'); window.location.replace('/acesso/entrar-zendoc-zd8c1t'); }, 1800);
        } catch (error) { notify('error', 'Falha na rotação', error.message); }
    }

    window.resetTenantPasswordWithAudit = async function resetTenantPasswordWithAudit(tenantId, clinicName) {
        const password = window.prompt(`Defina uma senha temporária forte para ${clinicName || tenantId}:`);
        if (!password) return;
        try {
            const data = await readJson(await fetch(`/admin/api/operations/tenants/${encodeURIComponent(tenantId)}/reset-password`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ newPassword: password }) }));
            notify('success', 'Senha redefinida com auditoria', data.sessionsRevoked ? 'Sessões antigas revogadas; troca obrigatória no próximo acesso.' : 'Concluído.');
        } catch (error) { notify('error', 'Falha ao redefinir senha', error.message); }
    };

    window.openEmployeeAuditHistory = async function openEmployeeAuditHistory(userId, employeeName) {
        try {
            const data = await readJson(await fetch(`/api/audit/history?userId=${encodeURIComponent(userId || '')}&limit=300`));
            const overlay = document.createElement('div');
            overlay.className = 'fixed inset-0 z-[10020] bg-slate-950/60 flex items-center justify-center p-4';
            overlay.innerHTML = `<div class="bg-white rounded-2xl shadow-2xl w-full max-w-3xl max-h-[85vh] overflow-hidden"><div class="flex items-center justify-between p-5 border-b border-slate-200"><div><h3 class="font-bold text-slate-800">Histórico de ${escapeHtml(employeeName || 'usuário')}</h3><p class="text-xs text-slate-500">Auditoria completa por usuário</p></div><button class="p-2 text-slate-400 hover:text-slate-700"><i class="fa-solid fa-times"></i></button></div><div class="p-5 overflow-auto max-h-[70vh] space-y-2">${(data.history || []).map((item) => `<div class="rounded-lg border border-slate-200 p-3"><div class="flex justify-between gap-3"><p class="text-sm font-semibold text-slate-700">${escapeHtml(item.action || item.type || 'evento')}</p><span class="text-[10px] text-slate-400">${formatDate(item.timestamp || item.createdAt)}</span></div><p class="text-xs text-slate-500 mt-1">Origem: ${escapeHtml(item.source || 'sistema')} ${item.ip ? `• IP ${escapeHtml(item.ip)}` : ''}</p></div>`).join('') || '<p class="text-sm text-slate-500 text-center py-8">Nenhum evento encontrado.</p>'}</div></div>`;
            overlay.querySelector('button').addEventListener('click', () => overlay.remove());
            overlay.addEventListener('click', (event) => { if (event.target === overlay) overlay.remove(); });
            document.body.appendChild(overlay);
        } catch (error) { notify('error', 'Falha ao carregar auditoria', error.message); }
    };

    function initialize() {
        installPermissionEditors();
        installSessionWarning();
        const session = getSession();
        if (!session) return;
        if (session.role === 'admin') {
            installAdminHealthPanel();
            loadAdminOperationalHealth();
        } else {
            installClinicOperationalPanel();
            installSavedFilterListeners();
            loadSavedFilters();
            loadOperationalSummary();
        }
        operationalTimer = setInterval(() => {
            const current = getSession();
            if (current?.role === 'admin') loadAdminOperationalHealth();
            else loadOperationalSummary();
        }, 60000);
        window.addEventListener('beforeunload', () => clearInterval(operationalTimer), { once: true });
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(initialize, 450), { once: true });
    else setTimeout(initialize, 450);
})();
