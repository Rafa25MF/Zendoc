// === CONFIGURAÇÃO MULTI-TENANT ===
let currentTenantId = null;
let isTestMode = false; // Autenticacao real via rota segura de login
// FIX: features ativas do plano  populado ao carregar tenant
let currentFeatures = {};
// FIX: plano atual do tenant (para atualizacoes em tempo real)
let currentTenantPlan = null;
let currentTenantWhatsAppConfigured = false;
const socket = io();
const MAX_STORED_NOTIFICATIONS = 150;
let notificationsFeed = [];
let isNotificationPanelOpen = false;
let isQrPanelOpen = false;
let isReviewsPanelOpen = false;
let isMobileSidebarOpen = false;
let isAdminMobileMenuOpen = false;
let whatsappPanelState = 'disconnected'; // disconnected | qr | connected | error
let lastQrCodeData = '';
let qrExpiresAtMs = 0;
let qrExpireTimer = null;
let isGeneratingWhatsAppQr = false;
const PANEL_FETCH_TIMEOUT_MS = 8000;
const PANEL_FETCH_MAX_RETRIES = 1;
const DASHBOARD_PERIODS = new Set(['today', '7d', '30d', '3m', '6m']);
let selectedPeriod = '30d';
let dashboardAnalyticsRequestToken = 0;
let dashboardAnalyticsCharts = {};
let chartJsLoadingPromise = null;
let dashboardAnalyticsHasRendered = false;
let stockSectionLoaded = false;
let stockState = {
    products: [],
    locations: [],
    suppliers: [],
    purchaseOrders: [],
    movements: [],
    totalsByProduct: {},
    lots: [],
    belowRows: [],
    expiryLots: [],
    reorderSuggestions: [],
    reportRows: []
};
let stockUiReady = false;
let stockCharts = {};
let stockUiState = {
    activeTab: 'products',
    pages: {
        products: 1,
        movements: 1,
        orders: 1
    },
    filters: {
        products: { search: '', category: '', status: '', location: '' },
        movements: { search: '', type: '', period: 'mes', productId: '' },
        suppliers: { search: '' },
        orders: { search: '', status: '', period: 'mes', supplierId: '' },
        reports: { period: '30d', productId: '' }
    },
    expandedProducts: new Set(),
    expandedOrders: new Set()
};
let vendasState = {
    etapas: [],
    oportunidades: [],
    loading: false
};
let inteligenciaState = {
    tab: 'profissionais',
    rows: [],
    page: 1,
    limit: 10,
    total: 0,
    detail: { nome: '', page: 1, limit: 10, total: 0 }
};
let vendasUiReady = false;
let inteligenciaUiReady = false;
let financeFlowState = {
    tab: 'fluxo',
    periodo: 'mes',
    status: '',
    dentista: '',
    dataInicio: '',
    dataFim: ''
};
let hofState = {
    ready: false,
    tool: 'region',
    gender: 'feminino',
    zoom: 1,
    selected: new Set(),
    drawing: false,
    lastPoint: null,
    lineWidth: 3,
    tooltipTimer: null,
    tooltipVisible: false,
    lastPointer: null
};
let reviewsPanelState = {
    settings: null,
    activeToken: null,
    currentQrDataUrl: '',
    currentReviewUrl: '',
    topbarSummary: null,
    tokenRequestBusy: false
};
let reviewsPageState = {
    filters: {
        ratings: new Set(),
        status: '',
        verified: '',
        targetType: '',
        targetId: '',
        from: '',
        to: '',
        sort: 'recent',
        text: ''
    },
    cursor: null,
    hasNext: false,
    items: [],
    selected: new Set(),
    summary: null
};
let employeeReviewSummaries = {};
let adminKnownTenantIds = new Set();
let adminTenantBaselineLoaded = false;
let securityState = {
    settings: null,
    mfaSetup: null
};


function decodeJwtPayload(token) {
    try {
        const parts = String(token || '').split('.');
        if (parts.length < 2) return null;
        const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
        const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
        const json = atob(padded);
        return JSON.parse(json);
    } catch (_) {
        return null;
    }
}

function hydrateSessionActorFromToken(session) {
    if (!session || typeof session !== 'object') return session;
    const payload = decodeJwtPayload(session.token);
    if (!payload || typeof payload !== 'object') return session;

    if (!session.tenantId && payload.tenantId) session.tenantId = payload.tenantId;
    if (!session.clinicId && payload.clinicId) session.clinicId = payload.clinicId;
    if (!session.loginUser && payload.loginUser) session.loginUser = payload.loginUser;
    if (!session.actorRole && payload.role) session.actorRole = normalizeFrontendRole(payload.role);
    if (!session.actorUserId && payload.userId) session.actorUserId = payload.userId;
    if (!session.actorUserName && payload.userName) session.actorUserName = payload.userName;
    if (!session.actorUserEmail && payload.userEmail) session.actorUserEmail = payload.userEmail;
    if (!session.actorDentistId && payload.dentistId) session.actorDentistId = payload.dentistId;
    if (!session.actorDentistName && payload.dentistName) session.actorDentistName = payload.dentistName;
    return session;
}

const INACTIVITY_TIMEOUT_MS = 15 * 60 * 1000;
let inactivityTimer = null;
let inactivityBound = false;

function performLogout(type, reason) {
    if (reason) showToast('error', reason);
    if (type === 'admin') {
        stopAdminAutoRefresh();
        sessionStorage.removeItem('zendoc_session');
        localStorage.removeItem('zendoc_session');
        localStorage.removeItem('selectedTenant');
        localStorage.removeItem('adminSecret');
        window.location.replace('/acesso/entrar-zendoc-zd8c1t');
        return;
    }
    try {
        const s = window._session;
        if (s && s.tenantId && s.sessionId) {
            navigator.sendBeacon('/api/session/logout', JSON.stringify({ tenantId: s.tenantId, sessionId: s.sessionId }));
        }
    } catch (e) {}
    sessionStorage.removeItem('zendoc_session');
    localStorage.removeItem('zendoc_session');
    localStorage.removeItem('selectedTenant');
    currentTenantId = null;
    window.location.replace('/acesso/entrar-zendoc-zd8c1t');
}

function resetInactivityTimer() {
    if (inactivityTimer) clearTimeout(inactivityTimer);
    inactivityTimer = setTimeout(() => {
        const session = window._session || {};
        const type = session.role === 'admin' ? 'admin' : 'clinic';
        performLogout(type, 'Sessão encerrada por inatividade.');
    }, INACTIVITY_TIMEOUT_MS);
}

function setupInactivityLogout() {
    if (inactivityBound) return;
    inactivityBound = true;
    const events = ['mousemove', 'mousedown', 'keydown', 'scroll', 'touchstart', 'click'];
    events.forEach((evt) => window.addEventListener(evt, resetInactivityTimer, { passive: true }));
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) resetInactivityTimer();
    });
    resetInactivityTimer();
}

function enforceLogoutOnRestart() {}

const SIDEBAR_COLLAPSE_KEY = 'zendoc_sidebar_collapsed_v2';
const SIDEBAR_WIDTH_KEY = 'zendoc_sidebar_width_v1';
const SIDEBAR_WIDTH_MIN = 244;
const SIDEBAR_WIDTH_MAX = 380;
const sidebarState = { collapsed: false, width: 256, resizing: false };

function isDesktopLayout() {
    return window.matchMedia('(min-width: 768px)').matches;
}

function readSidebarState() {
    return localStorage.getItem(SIDEBAR_COLLAPSE_KEY) === '1';
}

function writeSidebarState(collapsed) {
    localStorage.setItem(SIDEBAR_COLLAPSE_KEY, collapsed ? '1' : '0');
}

function clampSidebarWidth(value) {
    const next = Number(value || 256);
    return Math.max(SIDEBAR_WIDTH_MIN, Math.min(SIDEBAR_WIDTH_MAX, next));
}

function readSidebarWidth() {
    return clampSidebarWidth(localStorage.getItem(SIDEBAR_WIDTH_KEY) || 256);
}

function writeSidebarWidth(width) {
    localStorage.setItem(SIDEBAR_WIDTH_KEY, String(clampSidebarWidth(width)));
}

function updateSidebarTooltips() {
    const items = document.querySelectorAll('#main-sidebar .sidebar-nav .sidebar-item');
    items.forEach((btn) => {
        const labelEl = btn.querySelector('.sidebar-label');
        const label = labelEl ? labelEl.textContent.trim() : btn.textContent.trim();
        if (!label) return;
        btn.dataset.tooltip = label;
        btn.setAttribute('aria-label', label);
    });
}

function applySidebarLayout() {
    const collapsed = sidebarState.collapsed && isDesktopLayout();
    document.body.classList.toggle('sidebar-collapsed', collapsed);
    const sidebar = document.getElementById('main-sidebar');
    const desktopWidth = collapsed ? 76 : clampSidebarWidth(sidebarState.width);
    document.documentElement.style.setProperty('--sidebar-width', `${desktopWidth}px`);
    if (sidebar) {
        if (isDesktopLayout()) {
            sidebar.style.width = `${desktopWidth}px`;
            sidebar.style.minWidth = `${desktopWidth}px`;
            sidebar.style.maxWidth = `${desktopWidth}px`;
        } else {
            sidebar.style.removeProperty('width');
            sidebar.style.removeProperty('min-width');
            sidebar.style.removeProperty('max-width');
        }
    }
    const btn = document.getElementById('sidebar-collapse-btn');
    if (btn) {
        btn.setAttribute('aria-pressed', collapsed ? 'true' : 'false');
        btn.title = collapsed ? 'Expandir menu' : 'Recolher menu';
    }
    updateSidebarTooltips();
}

function setSidebarCollapsed(value) {
    sidebarState.collapsed = !!value;
    applySidebarLayout();
    writeSidebarState(sidebarState.collapsed);
}

function toggleSidebarCollapsed() {
    if (!isDesktopLayout()) return;
    setSidebarCollapsed(!sidebarState.collapsed);
}

function startSidebarResize(event) {
    if (!isDesktopLayout() || sidebarState.collapsed) return;
    event.preventDefault();
    sidebarState.resizing = true;
    document.body.classList.add('sidebar-resizing');

    const handleMove = (moveEvent) => {
        if (!sidebarState.resizing) return;
        const nextWidth = clampSidebarWidth(moveEvent.clientX);
        sidebarState.width = nextWidth;
        applySidebarLayout();
    };

    const stopResize = () => {
        if (!sidebarState.resizing) return;
        sidebarState.resizing = false;
        document.body.classList.remove('sidebar-resizing');
        writeSidebarWidth(sidebarState.width);
        window.removeEventListener('mousemove', handleMove);
        window.removeEventListener('mouseup', stopResize);
    };

    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', stopResize);
}

function initSidebarCollapse() {
    sidebarState.collapsed = readSidebarState();
    sidebarState.width = readSidebarWidth();
    const btn = document.getElementById('sidebar-collapse-btn');
    if (btn) btn.addEventListener('click', toggleSidebarCollapsed);
    const resizeHandle = document.getElementById('sidebar-resize-handle');
    if (resizeHandle) resizeHandle.addEventListener('mousedown', startSidebarResize);
    applySidebarLayout();
    window.addEventListener('resize', () => applySidebarLayout());
}

initSidebarCollapse();

// === REDE / TELEMETRIA / FALLBACK ===
const _netUtils = window.ZendocNet || {};
const _panelFallback = window.ZendocPanelFallback || {};
const _waConnector = window.ZendocWhatsAppConnector || {};
const sleep = _netUtils.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
const isAbortError = _netUtils.isAbortError || ((err) => err && (err.name === 'AbortError' || err.code === 'timeout'));
const fetchWithTimeout = _netUtils.fetchWithTimeout || ((url, options, timeoutMs) => fetch(url, options));
const fetchJsonWithRetry = _netUtils.fetchJsonWithRetry || (async (url, options = {}, config = {}) => {
    const timeoutMs = Number.isFinite(config.timeoutMs) ? config.timeoutMs : PANEL_FETCH_TIMEOUT_MS;
    const retries = Number.isFinite(config.retries) ? config.retries : 0;
    let attempt = 0;
    let lastError = null;
    while (attempt <= retries) {
        try {
            const response = await fetchWithTimeout(url, options, timeoutMs);
            const data = await response.json().catch(() => ({}));
            if (!response.ok) {
                const httpError = new Error(data.error || `HTTP ${response.status}`);
                httpError.status = response.status;
                httpError.data = data;
                throw httpError;
            }
            return { response, data };
        } catch (err) {
            lastError = err;
            if (attempt >= retries) break;
            await sleep(400 * Math.pow(2, attempt));
        }
        attempt += 1;
    }
    throw lastError;
});

let _panelErrorShown = false;
let _globalErrorHandlersInstalled = false;

function clearPanelLoadError() {
    if (_panelFallback && typeof _panelFallback.clearPanelLoadError === 'function') {
        _panelFallback.clearPanelLoadError();
    }
    _panelErrorShown = false;
}

function retryPanelLoad() {
    clearPanelLoadError();
    trackTelemetryEvent('painel_fetch_retry', { tenantId: currentTenantId || null });
    initializeTenant().catch(() => {});
}

function showPanelLoadError(message, error) {
    if (_panelErrorShown) return;
    _panelErrorShown = true;
    const detail = error?.message || String(error || '');
    if (_panelFallback && typeof _panelFallback.showPanelLoadError === 'function') {
        _panelFallback.showPanelLoadError(message || 'Erro ao carregar o painel.', {
            onRetry: retryPanelLoad
        });
    } else {
        showToast('error', message || 'Erro ao carregar o painel.');
    }
    trackTelemetryEvent('painel_fetch_500', { tenantId: currentTenantId || null, message: detail });
}

function handleAuthFailure(message) {
    try {
        sessionStorage.removeItem('zendoc_session');
        localStorage.removeItem('zendoc_session');
    } catch (_) {}
    showToast('error', message || 'Sessao expirada. Faca login novamente.');
    setTimeout(() => window.location.replace('/acesso/entrar-zendoc-zd8c1t'), 800);
}

function trackTelemetryEvent(event, data) {
    if (!event) return;
    try {
        const payload = JSON.stringify({ event, data, at: new Date().toISOString() });
        const headers = typeof getApiHeaders === 'function'
            ? getApiHeaders()
            : { 'Content-Type': 'application/json' };
        if (navigator && typeof navigator.sendBeacon === 'function') {
            const blob = new Blob([payload], { type: 'application/json' });
            navigator.sendBeacon('/api/telemetry', blob);
            return;
        }
        fetch('/api/telemetry', { method: 'POST', headers, body: payload, keepalive: true })
            .catch(() => {});
    } catch (_) {}
}

function installGlobalErrorHandlers() {
    if (_globalErrorHandlersInstalled) return;
    _globalErrorHandlersInstalled = true;
    window.addEventListener('error', (event) => {
        if (!event) return;
        console.error('[UI] Erro global:', event.error || event.message);
        showPanelLoadError('Erro inesperado ao renderizar o painel.', event.error || event.message);
    });
    window.addEventListener('unhandledrejection', (event) => {
        console.error('[UI] Promise rejeitada:', event.reason);
        showPanelLoadError('Erro inesperado no carregamento do painel.', event.reason);
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
    });
}

installGlobalErrorHandlers();

// === AUTH GUARD ===
(async function checkAuth() {
    // Show loading guard
    const guard = document.getElementById('auth-guard');
    if (guard) guard.classList.remove('hidden');

    try {
        enforceLogoutOnRestart();
        let rawSession = sessionStorage.getItem('zendoc_session') || localStorage.getItem('zendoc_session') || 'null';
        if (rawSession === 'undefined' || rawSession === 'null' || rawSession === '') rawSession = 'null';
        const session = hydrateSessionActorFromToken(JSON.parse(rawSession));
        if (session && !session.tenantId && session.role !== 'admin') {
            const fallbackTenantId = localStorage.getItem('selectedTenant') || '';
            if (fallbackTenantId) session.tenantId = fallbackTenantId;
        }
        if (!session || !session.token || (!session.tenantId && session.role !== 'admin')) {
            window.location.replace('/acesso/entrar-zendoc-zd8c1t');
            return;
        }

        // Verificar se assinatura está ativa (só para role clinic/chefe/dentista/secretaria)
        if (session.role !== 'admin') {
            try {
                const subCheck = await fetchWithTimeout('/api/subscription/status', {
                    headers: { 'Authorization': 'Bearer ' + session.token }
                }, PANEL_FETCH_TIMEOUT_MS);
                if (subCheck.status === 403) {
                    const subData = await subCheck.json().catch(() => ({}));
                    if (subData.error === 'subscription_expired') {
                        showSubscriptionBlockedScreen(subData.daysUntilDelete, subData.frozenAt);
                        return; // NÃO redirecionar para login, mostrar tela de bloqueio
                    }
                }
                if (subCheck.ok) {
                    const subData = await subCheck.json().catch(() => ({}));
                    if (subData.status === 'suspended' || subData.status === 'frozen') {
                        showSubscriptionBlockedScreen(subData.daysUntilDelete, subData.frozenAt);
                        return;
                    }
                }
            } catch(error) {
                if (isAbortError(error)) {
                    trackTelemetryEvent('painel_fetch_timeout', { endpoint: '/api/subscription/status' });
                }
                // Se falhar a verificação, deixar o fluxo normal continuar
            }
        }

        window._session = session;
        sessionStorage.setItem('zendoc_session', JSON.stringify(session));
        localStorage.setItem('zendoc_session', JSON.stringify(session));
        setupInactivityLogout();
        const paymentSuccess = sessionStorage.getItem('zendoc_payment_success');
        if (paymentSuccess) {
            sessionStorage.removeItem('zendoc_payment_success');
            setTimeout(() => showToast('success', 'Pagamento confirmado! Assinatura ativada.'), 600);
        }
        // Hide guard after init
        setTimeout(() => { if (guard) guard.classList.add('hidden'); }, 500);
    } catch(e) {
        window.location.replace('/acesso/entrar-zendoc-zd8c1t');
    }
})();

function showSubscriptionBlockedScreen(daysUntilDelete, frozenAt) {
    // Esconder o painel principal
    const sidebar = document.getElementById('main-sidebar');
    const topbar  = document.getElementById('main-topbar') || document.querySelector('header');
    const content = document.getElementById('main-content') || document.querySelector('main');
    if (sidebar) sidebar.classList.add('hidden');
    if (topbar)  topbar.classList.add('hidden');
    if (content) content.classList.add('hidden');

    const guard = document.getElementById('auth-guard');
    if (guard) guard.classList.add('hidden');

    const screen = document.getElementById('subscription-blocked-screen');
    if (!screen) return;

    // Preencher dias restantes
    const daysEl = document.getElementById('sub-blocked-days');
    if (daysEl) daysEl.textContent = daysUntilDelete != null ? daysUntilDelete : 90;

    screen.classList.remove('hidden');
}

// === TENANT MANAGEMENT ===
async function loadTenants() {
    try {
        const response = await fetch('/api/tenants');
        const data = await response.json();
        
        const tenantList = document.getElementById('tenant-list');
        tenantList.innerHTML = '';
        
        data.tenants.forEach(tenant => {
            const card = document.createElement('div');
            card.className = 'tenant-card bg-white p-6 rounded-xl border-2 border-slate-200 hover:border-sky-500 transition-all';
            card.onclick = () => selectTenant(tenant.tenantId);
            
            const statusColor = tenant.whatsappConnected ? 'text-emerald-500' : 'text-slate-300';
            
            card.innerHTML = `
                <div class="flex items-start justify-between mb-3">
                    <div class="w-12 h-12 rounded-lg bg-gradient-to-br from-sky-500 to-sky-600 flex items-center justify-center text-white text-xl">
                        <i class="fa-solid fa-notes-medical"></i>
                    </div>
                    <i class="fa-solid fa-circle ${statusColor} text-xs"></i>
                </div>
                <h3 class="font-bold text-slate-800 text-lg mb-1 truncate">${tenant.clinicName}</h3>
                <p class="text-xs text-slate-500">ID: ${tenant.tenantId}</p>
                <div class="mt-4 flex items-center justify-between text-xs">
                    <span class="text-slate-500">
                        <i class="fa-solid fa-clock mr-1"></i>
                        ${new Date(tenant.lastActivity).toLocaleDateString('pt-BR')}
                    </span>
                    <span class="${tenant.whatsappConnected ? 'text-emerald-600' : 'text-slate-400'}">
                        <i class="fa-brands fa-whatsapp mr-1"></i>
                        ${tenant.whatsappConnected ? 'Conectado' : 'Offline'}
                    </span>
                </div>
            `;
            
            tenantList.appendChild(card);
        });
    } catch (error) {
        console.error('Erro ao carregar tenants:', error);
        showToast('error', 'Erro ao carregar contas');
    }
}

function selectTenant(tenantId) {
    stopAdminAutoRefresh();
    currentTenantId = tenantId;
    currentTenantWhatsAppConfigured = false;
    applyStoredThemePreference(false);
    whatsappPanelState = 'disconnected';
    lastQrCodeData = '';
    clearQrExpirationInfo();
    dashboardAnalyticsRequestToken += 1;
    dashboardAnalyticsHasRendered = false;
    destroyDashboardAnalyticsCharts();
    stockSectionLoaded = false;
    localStorage.setItem('selectedTenant', tenantId);
    loadNotificationState();
    updateNotificationCounter();
    closeNotificationPanel(true);
    closeQrPanel(true);
    closeReviewsPanel(true);
    closeAdminMobileMenu();
    closeMobileSidebar();
    syncResponsivePanels();
    syncDashboardPeriodFilter();
    
    // Esconder seletor
    const _s1=document.getElementById('tenant-selector');if(_s1)_s1.classList.add('hidden');
    
    // Mostrar botão de quick switch
    if (isTestMode) {
        const _s2=document.getElementById('tenant-quick-switch');if(_s2)_s2.classList.remove('hidden');
    }
    
    // Autenticar no socket
    socket.emit('authenticate', { tenantId, token: window._session?.token || null });
    
    // Carregar dados
    initializeTenant();
}

function showTenantSelector() {
    const _s3=document.getElementById('tenant-selector');if(_s3)_s3.classList.remove('hidden');
    loadTenants();
}

function showCreateTenantModal() {
    openModal('create-tenant-modal');
}

async function createNewTenant(event) {
    event.preventDefault();
    
    const clinicName = document.getElementById('new-clinic-name').value;
    const email = document.getElementById('new-clinic-email').value;
    
    try {
        const response = await fetch('/api/tenants/create', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ clinicName, email })
        });
        
        if (response.ok) {
            showToast('success', 'Conta criada com sucesso!');
            closeModal('create-tenant-modal');
            loadTenants();
        } else {
            throw new Error('Falha ao criar conta');
        }
    } catch (error) {
        console.error('Erro ao criar tenant:', error);
        showToast('error', 'Erro ao criar conta');
    }
}

// FIX: applyFeatureVisibility definido abaixo de applyRoleVisibility

function wrapStartupTask(taskPromise, label) {
    let timeoutId;
    const timeoutPromise = new Promise((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error('timeout')), PANEL_FETCH_TIMEOUT_MS);
    });
    return Promise.race([taskPromise, timeoutPromise])
        .catch((error) => {
            if (isAbortError(error) || String(error?.message || '') === 'timeout') {
                trackTelemetryEvent('painel_fetch_timeout', { endpoint: label || 'startup' });
            }
            console.warn('[startup]', label || 'task', error?.message || error);
            return null;
        })
        .finally(() => {
            if (timeoutId) clearTimeout(timeoutId);
        });
}

async function initializeTenant() {
    try {
        checkSubscriptionAlert();
        clearPanelLoadError();
        // Carregar informações do tenant com timeout/retry para evitar spinner infinito
        let tenantInfo = null;
        try {
            const result = await fetchJsonWithRetry(`/api/tenant/info?tenantId=${currentTenantId}`, {
                headers: getApiHeaders()
            }, {
                timeoutMs: PANEL_FETCH_TIMEOUT_MS,
                retries: PANEL_FETCH_MAX_RETRIES,
                retryDelayMs: 800
            });
            tenantInfo = result.data;
            if (!tenantInfo || !tenantInfo.clinicName) {
                trackTelemetryEvent('painel_fetch_500', { endpoint: '/api/tenant/info', reason: 'empty_body' });
                showPanelLoadError('Dados da conta incompletos.', null);
                return;
            }
        } catch (error) {
            const status = error?.status;
            if (status === 401 || status === 403 || status === 404) {
                handleAuthFailure('Sua sessao expirou. Faca login novamente.');
                return;
            }
            if (isAbortError(error)) {
                trackTelemetryEvent('painel_fetch_timeout', { endpoint: '/api/tenant/info' });
            }
            showPanelLoadError('Erro ao carregar dados da conta.', error);
            return;
        }
        // FIX: salvar features globalmente antes de qualquer render
        if (tenantInfo.features && typeof tenantInfo.features === 'object') {
            currentFeatures = tenantInfo.features;
        }
        // FIX: salvar plano atual do tenant
        currentTenantPlan = tenantInfo.plan || currentTenantPlan;
        // FIX: controlar reconexao WhatsApp apenas se configurado
        currentTenantWhatsAppConfigured = !!tenantInfo.whatsappConfigured;
        window.currentTenantWhatsAppConfigured = currentTenantWhatsAppConfigured;
        // FIX: expor globalmente para patient-profile-view.js
        window.currentFeatures = currentFeatures;

        // FIX: controle de visibilidade por feature
        applyFeatureVisibility(tenantInfo.features || {});
        
        document.getElementById('current-clinic-name').textContent = tenantInfo.clinicName;
        if (tenantInfo.actor) {
            currentActor = {
                role: normalizeFrontendRole(tenantInfo.actor.role || (window._session?.actorRole || currentActor.role || 'chefe')),
                userId: tenantInfo.actor.userId || null,
                userName: tenantInfo.actor.userName || null,
                userEmail: tenantInfo.actor.userEmail || null,
                dentistId: tenantInfo.actor.dentistId || null,
                dentistName: tenantInfo.actor.dentistName || null,
                permissions: tenantInfo.actor.permissions || tenantInfo.permissions || {}
            };
            const session = window._session || {};
            session.actorRole = currentActor.role;
            session.actorUserId = currentActor.userId;
            session.actorUserName = currentActor.userName;
            session.actorUserEmail = currentActor.userEmail;
            session.actorDentistId = currentActor.dentistId;
            session.actorDentistName = currentActor.dentistName;
            session.actorPermissions = currentActor.permissions || {};
            window._session = session;
            sessionStorage.setItem('zendoc_session', JSON.stringify(session));
        }
        // FIX: salvar features globalmente e aplicar no sistema de navegação
        if (tenantInfo.features) {
            currentFeatures = tenantInfo.features;
        }
        applyRoleVisibility();
        updateReviewsTopbarButtonVisibility();
        initReviewsPage();
        updateDashboardGreeting();
        if (window.ZendocTutorial) {
            const session = window._session || {};
            const tenantId = currentTenantId || session?.tenantId || '';
            const role = getCurrentActorRole();
            const userName = currentActor?.userName || session?.actorUserName || '';
            setTimeout(() => {
                window.ZendocTutorial.init(tenantId, role, userName);
            }, 800);
        }
        if (window.Onboarding && typeof window.Onboarding.init === 'function') {
            window.Onboarding.init();
        }

        // Carregar todas as seções
        const canManageSettings = currentActor?.permissions?.canManageSettings === true;
        const canManageAI = currentActor?.permissions?.canManageAI === true;
        const canManageWhatsApp = currentActor?.permissions?.canManageWhatsApp === true;
        const canAccessLiveChat = currentActor?.permissions?.canAccessLiveChat === true;
        const startupTasks = [
            wrapStartupTask(loadRealStats(), '/api/dashboard'),
            wrapStartupTask(canManageSettings ? loadClinicData() : loadEmployees(), 'settings:clinic'),
            wrapStartupTask(loadConfig(), '/api/config'),
            wrapStartupTask(canManageAI ? loadAIConfig() : Promise.resolve(), '/api/ai/config'),
            wrapStartupTask(canManageWhatsApp ? initWhatsAppConnector(tenantInfo) : Promise.resolve(), '/api/whatsapp/status'),
            wrapStartupTask(loadClinicModules(), '/api/modules'),
            wrapStartupTask(ensurePatientsForChat(true), '/api/patients'),
            wrapStartupTask(canAccessLiveChat ? loadLiveChatData() : Promise.resolve(), '/api/livechat/messages')
        ];
        await Promise.allSettled(startupTasks);
        // FIX: aplicar politica automaticamente se o plano mudou
        await autoApplyFeaturePolicyIfChanged();
        // FIX: iniciar sincronizacao de plano sem relogar
        startTenantFeaturePolling();
        try {
            await loadReviewsPanelData();
        } catch (_) {}
        await loadCurrentActorReviewSummary();
        
        const storedSection = String(readUiState(currentTenantId).sectionId || 'home');
        const initialSection = canAccessSection(storedSection) ?
            storedSection
            : (getAllowedSectionsByRole(getCurrentActorRole())[0] || 'home');
        showSection(initialSection);
        ensurePageTutorialButtons();
        
        showToast('success', `Conectado a ${tenantInfo.clinicName}`);
    } catch (error) {
        console.error('Erro ao inicializar tenant:', error);
        showToast('error', 'Erro ao carregar dados da conta');
    }
}

function ensurePageTutorialButtons() {
    const tutorialMap = [
        { id: 'home', label: 'Tutorial desta página' },
        { id: 'appointments', label: 'Tutorial desta página' },
        { id: 'patients', label: 'Tutorial desta página' },
        { id: 'treatments', label: 'Tutorial desta página' },
        { id: 'finance', label: 'Tutorial desta página' },
        { id: 'stock', label: 'Tutorial desta página' },
        { id: 'reports', label: 'Tutorial desta página' },
        { id: 'vendas', label: 'Tutorial desta página' },
        { id: 'inteligencia', label: 'Tutorial desta página' },
        { id: 'reviews', label: 'Tutorial desta página' },
        { id: 'livechat', label: 'Tutorial desta página' },
        { id: 'ai', label: 'Tutorial desta página' },
        { id: 'assinatura', label: 'Tutorial desta página' },
        { id: 'settings', label: 'Tutorial desta página' }
    ];
    tutorialMap.forEach(({ id, label }) => {
        const section = document.getElementById(id);
        if (!section) return;
        if (section.querySelector('.ztutorial-page-button')) return;
        const actions = document.createElement('div');
        actions.className = 'ztutorial-page-actions';
        actions.innerHTML = `<button type="button" class="ztutorial-page-button" data-tutorial-page="${id}">${label}</button>`;
        section.insertBefore(actions, section.firstChild);
    });
    document.querySelectorAll('.ztutorial-page-button').forEach((btn) => {
        if (btn.dataset.ztutorialBound === '1') return;
        btn.dataset.ztutorialBound = '1';
        btn.addEventListener('click', (event) => {
            event.preventDefault();
            const pageKey = btn.getAttribute('data-tutorial-page');
            if (window.ZendocTutorial && typeof window.ZendocTutorial.startPageTutorial === 'function') {
                window.ZendocTutorial.startPageTutorial(pageKey);
                return;
            }
            showToast('error', 'Tutorial não disponível no momento.');
        });
    });
}

function openCurrentPageTutorial() {
    const pageKey = currentSectionId || 'home';
    if (window.ZendocTutorial && typeof window.ZendocTutorial.startPageTutorial === 'function') {
        window.ZendocTutorial.startPageTutorial(pageKey);
        return;
    }
    showToast('error', 'Tutorial não disponível no momento.');
}

// === API HELPERS COM TENANT ===
function getApiHeaders() {
    const role = getCurrentActorRole();
    const session = window._session || {};
    const headers = {
        'Content-Type': 'application/json',
        'X-Tenant-ID': currentTenantId,
        'X-User-Role': role
    };
    const dentistId = currentActor?.dentistId || session.actorDentistId || '';
    const dentistName = currentActor?.dentistName || session.actorDentistName || '';
    if (dentistId) headers['X-Actor-Employee-Id'] = String(dentistId);
    if (dentistName) headers['X-Actor-Employee-Name'] = String(dentistName);
    if (session.token) headers.Authorization = `Bearer ${session.token}`;
    return headers;
}

function normalizeFrontendRole(role) {
    const raw = String(role || '').toLowerCase().trim();
    if (raw === 'clinic') return 'chefe';
    if (raw === 'atendente') return 'secretaria';
    if (raw === 'admin') return 'super_admin';
    if (raw === 'super_admin' || raw === 'chefe' || raw === 'dentista' || raw === 'secretaria') return raw;
    return 'chefe';
}

function getCurrentActorRole() {
    const session = hydrateSessionActorFromToken(window._session || {});
    window._session = session;
    if (session.role === 'admin') return 'super_admin';
    if (currentActor?.role) return normalizeFrontendRole(currentActor.role);
    return normalizeFrontendRole(session.actorRole || 'chefe');
}

function getRoleLabel(role) {
    const normalized = normalizeFrontendRole(role);
    if (normalized === 'super_admin') return 'Super Admin';
    if (normalized === 'chefe') return 'Chefe';
    if (normalized === 'dentista') return 'Dentista';
    if (normalized === 'secretaria') return 'Secretária';
    return 'Usuário';
}

function normalizeReviewTargetTypeByRole(role) {
    return normalizeFrontendRole(role || '') === 'dentista' ? 'dentista' : 'funcionario';
}


// FIX: mapa de features -> secao que ela controla (false = some do menu)
const FEATURE_SECTION_MAP = {
    tratamentos: 'treatments',
    livechat: 'livechat',
    relatorioFinanceiro: 'reports',
    dashboardAvancado: 'inteligencia',
    campanhas: 'vendas',
    financeiro: 'finance',
    estoque: 'stock',
    consultas: 'appointments',
    agendamento: 'appointments',
    pacientes: 'patients',
    avaliacoes: 'reviews',
    iaPainel: 'ai',
    configuracoes: 'clinic-config'
};

function getAllowedSectionsByRole(role) {
    const normalized = normalizeFrontendRole(role);
    let base;
    if (normalized === 'chefe')
        base = ['home', 'appointments', 'patients', 'treatments', 'finance', 'stock', 'vendas', 'reports', 'inteligencia', 'reviews', 'livechat', 'ai', 'assinatura', 'clinic-config', 'settings', 'modules'];
    else if (normalized === 'dentista')
        base = ['home', 'appointments', 'patients', 'treatments', 'stock', 'vendas', 'inteligencia'];
    else if (normalized === 'secretaria')
        base = ['home', 'appointments', 'patients', 'finance', 'stock', 'vendas', 'inteligencia', 'reviews', 'livechat'];
    else
        base = ['home'];

    // FIX: remover seções cujas features estão desativadas no plano
    if (currentFeatures && Object.keys(currentFeatures).length > 0) {
        return base.filter(sectionId => {
            for (const [feat, section] of Object.entries(FEATURE_SECTION_MAP)) {
                if (section === sectionId && currentFeatures[feat] === false) return false;
            }
            return true;
        });
    }
    return base;
}

function canAccessSection(sectionId) {
    const role = getCurrentActorRole();
    const allowed = getAllowedSectionsByRole(role);
    return allowed.includes(sectionId);
}

function setupConfigurationSections() {
    const clinicGrid = document.getElementById('clinic-config-grid');
    const advancedGrid = document.getElementById('advanced-settings-grid');
    if (!clinicGrid || !advancedGrid) return;

    [
        'clinic-settings-card',
        'clinic-hours-card',
        'clinic-general-card',
        'clinic-employees-card',
        'clinic-services-card'
    ].forEach((id) => {
        const card = document.getElementById(id);
        if (card && card.parentElement !== clinicGrid) clinicGrid.appendChild(card);
    });

    [
        'clinic-security-card'
    ].forEach((id) => {
        const card = document.getElementById(id);
        if (card && card.parentElement !== advancedGrid) advancedGrid.appendChild(card);
    });
}

function appointmentBelongsToCurrentActor(appointment) {
    const role = getCurrentActorRole();
    if (role === 'chefe' || role === 'secretaria') return true;
    if (role !== 'dentista') return false;
    const dentistId = currentActor?.dentistId || window._session?.actorDentistId || '';
    const dentistName = String(currentActor?.dentistName || window._session?.actorDentistName || '').trim().toLowerCase();
    const aptDentistName = String(appointment?.doctor || '').trim().toLowerCase();
    if (dentistId && String(appointment?.dentista_id || '') === String(dentistId)) return true;
    if (dentistName && aptDentistName && dentistName === aptDentistName) return true;
    return false;
}

function getApiUrl(endpoint) {
    const sep = String(endpoint || '').includes('?') ? '&' : '?';
    return `${endpoint}${sep}tenantId=${encodeURIComponent(currentTenantId || '')}`;
}

function getAuthToken() {
    const session = window._session || (() => {
        try {
            return JSON.parse(sessionStorage.getItem('zendoc_session') || localStorage.getItem('zendoc_session') || 'null') || {};
        } catch (_) {
            return {};
        }
    })();
    return session?.token || null;
}

function isAdminSession() {
    const session = window._session || {};
    return String(session.role || '').toLowerCase() === 'admin';
}

function isMobileViewport() {
    return window.matchMedia('(max-width: 767px)').matches;
}

function syncMobileScrollLock() {
    // Body already uses overflow-hidden in layout base.
}

function openMobileSidebar() {
    if (!isMobileViewport()) return;
    const sidebar = document.getElementById('main-sidebar');
    const overlay = document.getElementById('mobile-sidebar-overlay');
    if (!sidebar || !overlay) return;
    if (isNotificationPanelOpen) closeNotificationPanel(true);
    if (isQrPanelOpen) closeQrPanel(true);
    sidebar.classList.remove('-translate-x-full');
    overlay.classList.remove('hidden');
    isMobileSidebarOpen = true;
    syncMobileScrollLock();
}

function closeMobileSidebar() {
    const sidebar = document.getElementById('main-sidebar');
    const overlay = document.getElementById('mobile-sidebar-overlay');
    if (!sidebar || !overlay) return;
    sidebar.classList.add('-translate-x-full');
    overlay.classList.add('hidden');
    isMobileSidebarOpen = false;
    syncMobileScrollLock();
}

function toggleMobileSidebar() {
    if (!isMobileViewport()) return;
    if (isMobileSidebarOpen) {
        closeMobileSidebar();
        return;
    }
    openMobileSidebar();
}

function openAdminMobileMenu() {
    if (!isMobileViewport()) return;
    const panel = document.getElementById('admin-mobile-menu');
    const overlay = document.getElementById('admin-mobile-menu-overlay');
    if (!panel || !overlay) return;
    if (isNotificationPanelOpen) closeNotificationPanel(true);
    panel.classList.remove('-translate-x-full');
    overlay.classList.remove('hidden');
    isAdminMobileMenuOpen = true;
    syncMobileScrollLock();
}

function closeAdminMobileMenu() {
    const panel = document.getElementById('admin-mobile-menu');
    const overlay = document.getElementById('admin-mobile-menu-overlay');
    if (!panel || !overlay) return;
    panel.classList.add('-translate-x-full');
    overlay.classList.add('hidden');
    isAdminMobileMenuOpen = false;
    syncMobileScrollLock();
}

function toggleAdminMobileMenu() {
    if (!isMobileViewport()) return;
    if (isAdminMobileMenuOpen) {
        closeAdminMobileMenu();
        return;
    }
    openAdminMobileMenu();
}

function syncResponsivePanels() {
    const sidebar = document.getElementById('main-sidebar');
    const sidebarOverlay = document.getElementById('mobile-sidebar-overlay');
    if (sidebar && sidebarOverlay && !isMobileViewport()) {
        sidebar.classList.remove('-translate-x-full');
        sidebarOverlay.classList.add('hidden');
        isMobileSidebarOpen = false;
    } else if (sidebar && !isMobileSidebarOpen) {
        sidebar.classList.add('-translate-x-full');
    }

    const adminMenu = document.getElementById('admin-mobile-menu');
    const adminOverlay = document.getElementById('admin-mobile-menu-overlay');
    if (adminMenu && adminOverlay && !isMobileViewport()) {
        adminMenu.classList.add('-translate-x-full');
        adminOverlay.classList.add('hidden');
        isAdminMobileMenuOpen = false;
    }
    syncMobileScrollLock();
}

function scrollToAdminSection(sectionId) {
    const target = document.getElementById(sectionId);
    const container = document.getElementById('admin-content-scroll');
    if (!target) return;
    if (container && container.contains(target)) {
        const top = Math.max(0, target.offsetTop - 12);
        container.scrollTo({ top, behavior: 'smooth' });
        return;
    }
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function showAdminSection(sectionId) {
    document.querySelectorAll('#admin-content-scroll > [id^="section-admin-"]').forEach(section => {
        section.classList.add('hidden');
    });
    const target = document.getElementById(`section-admin-${sectionId}`);
    if (target) {
        target.classList.remove('hidden');
        scrollToAdminSection(`section-admin-${sectionId}`);
    }

    switch (sectionId) {
        case 'contas':
            loadAdminContas();
            break;
        default:
            break;
    }
    closeAdminMobileMenu();
}

function applyRoleVisibility() {
    const role = getCurrentActorRole();
    const hide = (id, shouldHide) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.classList.toggle('hidden', !!shouldHide);
    };

    const isChief = role === 'chefe';
    const isDentist = role === 'dentista';
    const isSecretary = role === 'secretaria';
    const allowedSections = getAllowedSectionsByRole(role);
    // FIX: nav filtrado por role + features do plano
    const navIds = ['home', 'appointments', 'patients', 'treatments', 'finance', 'stock', 'vendas', 'reports', 'inteligencia', 'reviews', 'livechat', 'ai', 'assinatura', 'settings', 'modules'];
    navIds.forEach((sectionId) => hide(`nav-${sectionId}`, !allowedSections.includes(sectionId)));

    hide('employees-add-btn', !isChief);
    hide('btn-appointment-export', !isChief);
    hide('btn-patient-export', !isChief);
    // FIX: ocultar botões de exportar se feature desativada
    if (currentFeatures.exportacaoDados === false) {
        hide('btn-appointment-export', true);
        hide('btn-patient-export', true);
    }
    // FIX: ocultar botão adicionar funcionário se multi-usuários desativado
    if (currentFeatures.multiUsuarios === false) {
        hide('employees-add-btn', true);
    }
    hide('btn-patient-import', isDentist);
    hide('btn-appointment-new', false);
    hide('toggle-bot', !isChief);
    hide('sidebar-logout-btn', true);
    document.querySelectorAll('.finance-chief-only').forEach((el) => el.classList.toggle('hidden', !isChief));
    document.querySelectorAll('.finance-manage-only').forEach((el) => el.classList.toggle('hidden', isDentist));
    document.querySelectorAll('.stock-manage-only').forEach((el) => el.classList.toggle('hidden', !isChief));
    const financeExpenseBtn = document.getElementById('finance-add-expense-btn');
    if (financeExpenseBtn) financeExpenseBtn.classList.toggle('hidden', isDentist);
    const financeRegisterBtn = document.getElementById('finance-register-payment-btn');
    if (financeRegisterBtn) financeRegisterBtn.classList.toggle('hidden', isDentist);
    const financeExportBtn = document.getElementById('finance-export-btn');
    if (financeExportBtn) financeExportBtn.classList.toggle('hidden', !isChief);

    const addTreatmentBtn = document.querySelector('#treatments button[onclick="openTreatmentModal()"]');
    if (addTreatmentBtn) addTreatmentBtn.classList.toggle('hidden', isSecretary);

    const reviewsPanelSettings = document.getElementById('reviews-panel-settings');
    if (reviewsPanelSettings) reviewsPanelSettings.classList.toggle('hidden', !isChief);

    const clinicalSaveBtn = document.getElementById('save-patient-clinical-btn');
    if (clinicalSaveBtn) clinicalSaveBtn.classList.toggle('hidden', isSecretary);

    const odontogramSaveBtn = document.getElementById('save-odontogram-btn');
    if (odontogramSaveBtn) odontogramSaveBtn.classList.toggle('hidden', isSecretary);

    const treatmentDentistField = document.getElementById('treatment-dentist');
    if (treatmentDentistField) treatmentDentistField.disabled = isDentist;

    const whatsappButton = document.getElementById('topbar-whatsapp-button');
    const reviewsButton = document.getElementById('topbar-reviews-button');
    const whatsappStatus = document.getElementById('whatsapp-status');
    if (whatsappButton) whatsappButton.classList.toggle('hidden', !isChief);
    if (whatsappButton) whatsappButton.classList.toggle('inline-flex', isChief);
    const canUseReviews = isChief || isSecretary;
    if (reviewsButton) reviewsButton.classList.toggle('hidden', !canUseReviews);
    if (reviewsButton) reviewsButton.classList.toggle('inline-flex', canUseReviews);
    if (whatsappStatus) whatsappStatus.classList.add('hidden');
    if (whatsappStatus) whatsappStatus.classList.remove('flex');
    if (!isChief) {
        closeQrPanel(true);
    }
    if (!canUseReviews) {
        closeReviewsPanel(true);
    }
    updateReviewsTopbarButtonVisibility();

    updateTopbarProfileUI();
    applyDashboardRoleLayout();
    syncDashboardPeriodFilter();
    if (currentTenantId && currentSectionId === 'home') {
        loadDashboardAnalytics();
    }

    if (!allowedSections.includes(currentSectionId)) {
        showSection(allowedSections[0] || 'home');
    }
}

// FIX: oculta/mostra elementos do painel usando o sistema nativo de classes hidden
function applyFeatureVisibility(features) {
    if (!features) return;
    currentFeatures = features;

    // FIX: combinar features que controlam a mesma seção
    const effectiveFeatures = { ...features };
    if (effectiveFeatures.agendamento === false) effectiveFeatures.consultas = false;

    // Mapa feature -> IDs e seletores de elementos a ocultar quando desativada
    const featureElements = {
        odontograma: { ids: ['odontogram-tab', 'tab-odontogram', 'save-odontogram-btn'], selectors: ['.odontogram-section', '[data-feature="odontograma"]'] },
        tratamentos: { ids: ['nav-treatments'], selectors: ['.treatment-section', '[data-feature="tratamentos"]'] },
        relatorioFinanceiro: { ids: ['nav-reports'], selectors: ['[data-feature="relatorio-financeiro"]'] },
        exportacaoDados: { ids: ['btn-appointment-export', 'btn-patient-export'], selectors: ['[data-feature="exportacao"]', '.export-btn'] },
        campanhas: { ids: ['nav-vendas'], selectors: ['.module-conversao', '.module-crescimento', '[data-feature="campanhas"]'] },
        dashboardAvancado: { ids: ['nav-inteligencia'], selectors: ['[data-feature="dashboard-avancado"]', '.inteligencia-section'] },
        livechat: { ids: ['nav-livechat', 'topbar-livechat-button'], selectors: ['[data-feature="livechat"]'] },
        multiUsuarios: { ids: ['employees-add-btn'], selectors: ['[data-feature="multi-usuarios"]'] },
        financeiro: { ids: ['nav-finance'], selectors: ['#finance', '#profile-financial-summary', '#intel-finance-summary', '[data-feature="financeiro"]', '[data-feature-tab="financeiro"]'] },
        estoque: { ids: ['nav-stock'], selectors: ['#stock', '[data-feature="estoque"]'] },
        consultas: { ids: ['nav-appointments'], selectors: ['#appointments', '[data-feature="consultas"]'] },
        pacientes: { ids: ['nav-patients'], selectors: ['#patients', '[data-feature="pacientes"]'] },
        avaliacoes: { ids: ['nav-reviews', 'topbar-reviews-button'], selectors: ['#reviews', '[data-feature="avaliacoes"]'] },
        iaPainel: { ids: ['nav-ai'], selectors: ['#ai', '[data-feature="iaPainel"]'] },
        configuracoes: { ids: ['nav-settings'], selectors: ['#settings', '[data-feature="configuracoes"]'] }
    };

    Object.entries(featureElements).forEach(([feat, targets]) => {
        const active = effectiveFeatures[feat] !== false; // default true se não definido
        // IDs
        (targets.ids || []).forEach(id => {
            const el = document.getElementById(id);
            if (el) el.classList.toggle('hidden', !active);
        });
        // Seletores CSS
        (targets.selectors || []).forEach(sel => {
            document.querySelectorAll(sel).forEach(el => {
                el.classList.toggle('hidden', !active);
            });
        });
    });

    // Após ocultar, reaplica o sistema de navegação para redirecionar se necessário
    const allowed = getAllowedSectionsByRole(getCurrentActorRole());
    if (currentSectionId && !allowed.includes(currentSectionId)) {
        showSection(allowed[0] || 'home');
    }

    // FIX: aplica politica automaticamente quando features mudarem
    scheduleAutoApplyFeaturePolicy();
}

function checkSubscriptionAlert() {
    const subStatus = sessionStorage.getItem('subStatusAlert');
    const subEndDate = sessionStorage.getItem('subEndDate');
    if (!subStatus) return;

    // Limpar depois de exibir uma vez
    sessionStorage.removeItem('subStatusAlert');
    sessionStorage.removeItem('subEndDate');

    const endFormatted = subEndDate ? new Date(subEndDate).toLocaleDateString('pt-BR') : null;

    let html = '';
    if (subStatus === 'trial') {
        const dias = endFormatted ?
            Math.max(0, Math.ceil((new Date(subEndDate) - Date.now()) / 86400000))
            : null;
        html = `
      <div style="display:flex;align-items:flex-start;gap:10px">
        <i class="fa-solid fa-flask" style="color:#1d4ed8;margin-top:2px"></i>
        <div>
          <p style="font-weight:600;color:#1e3a8a;font-size:14px">Você está no período de teste gratuito</p>
          <p style="color:#1d4ed8;font-size:13px;margin-top:2px">
            ${dias !== null ? `${dias} dia(s) restante(s)` : ''} ${endFormatted ? `? vence em ${endFormatted}` : ''}.
            <a href="#" onclick="showSection('assinatura');return false" style="font-weight:600;text-decoration:underline">Assine agora para não perder seus dados ?</a>
          </p>
        </div>
      </div>
    `;
    } else if (subStatus === 'grace') {
        html = `
      <div style="display:flex;align-items:flex-start;gap:10px">
        <i class="fa-solid fa-triangle-exclamation" style="color:#92400e;margin-top:2px"></i>
        <div>
          <p style="font-weight:600;color:#78350f;font-size:14px">Pagamento em atraso</p>
          <p style="color:#92400e;font-size:13px;margin-top:2px">
            Regularize até ${endFormatted || 'em breve'} para não perder o acesso.
            <a href="#" onclick="showSection('assinatura');return false" style="font-weight:600;text-decoration:underline">Ver situação ?</a>
          </p>
        </div>
      </div>
    `;
    }

    if (!html) return;

    // Criar banner fixo no topo do painel
    const banner = document.createElement('div');
    banner.id = 'sub-alert-banner';
    banner.style.cssText = `
    position:fixed;top:0;left:0;right:0;z-index:9999;
    padding:10px 20px;
    background:${subStatus === 'trial' ? '#dbeafe' : '#fef3c7'};
    border-bottom:1px solid ${subStatus === 'trial' ? '#bfdbfe' : '#fde68a'};
    font-family:inherit;
  `;
    banner.innerHTML = html + `
    <button onclick="document.getElementById('sub-alert-banner').remove()"
      style="position:absolute;right:16px;top:50%;transform:translateY(-50%);background:none;border:none;cursor:pointer;color:#64748b;font-size:18px">?</button>
  `;
    document.body.prepend(banner);

    // Empurrar o conteúdo do painel para baixo
    const mainContent = document.querySelector('#main-content, .main-content, main, #app-content');
    if (mainContent) mainContent.style.marginTop = '48px';
}

// FIX: gera política de IA conforme features do plano
function buildFeaturePolicyText(features) {
    const disabledRules = [];
    if (features.financeiro === false) {
        disabledRules.push('Nao mencionar financeiro, precos, valores, pagamentos, cobrancas, orcamentos ou parcelamentos.');
    }
    if (features.estoque === false) {
        disabledRules.push('Nao mencionar estoque, inventario, produtos ou pedidos.');
    }
    if (features.avaliacoes === false) {
        disabledRules.push('Nao mencionar avaliacoes, notas ou estrelas.');
    }
    if (features.campanhas === false) {
        disabledRules.push('Nao mencionar campanhas, marketing ou funil de vendas.');
    }
    if (features.agendamento === false || features.consultas === false) {
        disabledRules.push('Nao oferecer ou sugerir agendamento de consultas.');
    }
    if (features.tratamentos === false) {
        disabledRules.push('Nao sugerir ou detalhar tratamentos clinicos.');
    }
    if (features.odontograma === false) {
        disabledRules.push('Nao mencionar odontograma.');
    }
    if (features.pacientes === false) {
        disabledRules.push('Nao mencionar ou acessar dados de pacientes.');
    }
    if (!disabledRules.length) return '';
    return `POLITICA DE FEATURES:\n${disabledRules.map((rule) => `- ${rule}`).join('\n')}`;
}

// FIX: mescla prompt com politica de features sem duplicar
function mergePromptWithFeaturePolicy(prompt, features) {
    const marker = 'POLITICA DE FEATURES:';
    const base = String(prompt || '').split(marker)[0].trim();
    const policy = buildFeaturePolicyText(features || {});
    return policy ? `${base}\n\n${policy}` : base;
}

// FIX: calcula hash das features para detectar mudancas de plano
function getFeaturesHash(features) {
    const keys = Object.keys(features || {}).sort();
    if (!keys.length) return '';
    return keys.map((key) => `${key}:${features[key] === false ? 0 : 1}`).join('|');
}

// FIX: aplica politica automaticamente quando o plano mudar
async function autoApplyFeaturePolicyIfChanged() {
    if (!currentTenantId || isAdminSession()) return;
    const hash = getFeaturesHash(currentFeatures || {});
    const appliedKey = `zendoc_features_policy_applied_${currentTenantId}`;
    const pendingKey = `zendoc_features_policy_pending_${currentTenantId}`;
    const lastApplied = localStorage.getItem(appliedKey);
    if (hash && hash === lastApplied) return;

    const promptEl = document.getElementById('ai-prompt');
    if (!promptEl) {
        if (hash) localStorage.setItem(pendingKey, hash);
        return;
    }

    const basePrompt = String(promptEl.value || '').trim();
    if (!basePrompt) {
        if (hash) localStorage.setItem(pendingKey, hash);
        return;
    }

    const merged = mergePromptWithFeaturePolicy(basePrompt, currentFeatures || {});
    if (merged !== promptEl.value) {
        promptEl.value = merged;
    }

    const canSave = getCurrentActorRole() === 'chefe';
    if (!canSave) {
        if (hash) localStorage.setItem(pendingKey, hash);
        return;
    }

    try {
        await fetch('/api/save', {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify({ type: 'prompt', data: merged })
        });
        if (hash) {
            localStorage.setItem(appliedKey, hash);
            localStorage.removeItem(pendingKey);
        }
    } catch (_) {
        if (hash) localStorage.setItem(pendingKey, hash);
    }
}

// FIX: agenda aplicacao da politica sem duplicar chamadas
let _featurePolicyTimer = null;
function scheduleAutoApplyFeaturePolicy() {
    if (_featurePolicyTimer) clearTimeout(_featurePolicyTimer);
    _featurePolicyTimer = setTimeout(() => {
        autoApplyFeaturePolicyIfChanged().catch(() => {});
    }, 600);
}

// FIX: atualiza features do tenant sem relogar (usado em mudanças de plano)
async function refreshTenantFeaturesFromServer() {
    if (!currentTenantId || isAdminSession()) return;
    try {
        const response = await fetch(`/api/tenant/info?tenantId=${currentTenantId}`, { headers: getApiHeaders() });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) return;
        if (data.features && typeof data.features === 'object') {
            currentFeatures = data.features;
            window.currentFeatures = currentFeatures;
            currentTenantPlan = data.plan || currentTenantPlan;
            applyFeatureVisibility(currentFeatures);
            applyRoleVisibility();
            updateReviewsTopbarButtonVisibility();
        }
    } catch (_) {}
}

// FIX: listener para atualizacoes de plano disparadas pelo admin
function registerPlanUpdateListener() {
    if (window.__planUpdateListener) return;
    window.__planUpdateListener = true;
    window.addEventListener('storage', (event) => {
        if (!event.key || !currentTenantPlan) return;
        const match = event.key.match(/^zendoc_plan_updated_(.+)$/);
        if (!match) return;
        const planId = match[1];
        if (String(planId) !== String(currentTenantPlan)) return;
        refreshTenantFeaturesFromServer();
    });
}

// FIX: polling leve para sincronizar plano sem relogar
let _tenantFeaturePollTimer = null;
function startTenantFeaturePolling() {
    if (_tenantFeaturePollTimer || isAdminSession()) return;
    registerPlanUpdateListener();
    _tenantFeaturePollTimer = setInterval(() => {
        refreshTenantFeaturesFromServer();
    }, 180000);
}

// FIX: expor politica para outros arquivos
function getFeaturePolicyText() {
    return buildFeaturePolicyText(currentFeatures || {});
}
window.getFeaturePolicyText = getFeaturePolicyText;

function applyDashboardRoleLayout() {
    const role = getCurrentActorRole();
    const hide = (id, shouldHide) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.classList.toggle('hidden', !!shouldHide);
    };
    const hideStrategic = role !== 'chefe';
    hide('home-card-ai-performance', hideStrategic);
    hide('home-reports-grid', hideStrategic);
    hide('home-ai-panel', hideStrategic);
}

function getCurrentActorDisplayName() {
    const session = window._session || {};
    const fallbackName = session.loginUser || session.clinicName || session.name || 'Usuário';
    return currentActor?.userName || session.actorUserName || currentActor?.dentistName || fallbackName;
}

const DASHBOARD_GREETING_SECTIONS = [
    'home',
    'appointments',
    'finance',
    'stock',
    'reports',
    'vendas',
    'inteligencia',
    'reviews',
    'treatments',
    'patients',
    'livechat',
    'assinatura',
    'settings',
    'ai'
];

function ensureDashboardGreetings() {
    DASHBOARD_GREETING_SECTIONS.forEach((sectionId) => {
        const section = document.getElementById(sectionId);
        if (!section) return;
        const existing = section.querySelector('.dashboard-greeting');
        if (existing) {
            const title = existing.querySelector('.dashboard-greeting-title');
            const subtitle = existing.querySelector('.dashboard-greeting-subtitle');
            if (title && !title.hasAttribute('data-greeting-title')) {
                title.setAttribute('data-greeting-title', 'true');
            }
            if (subtitle && !subtitle.hasAttribute('data-greeting-subtitle')) {
                subtitle.setAttribute('data-greeting-subtitle', 'true');
            }
            return;
        }
        const greeting = document.createElement('div');
        greeting.className = 'dashboard-greeting';
        greeting.setAttribute('data-dashboard-greeting', sectionId);
        greeting.innerHTML = `
            <div class="dashboard-greeting-title" data-greeting-title>Ola</div>
            <div class="dashboard-greeting-subtitle" data-greeting-subtitle>Bem-vindo de volta ao sistema.</div>
        `;
        section.insertBefore(greeting, section.firstChild);
    });
}


function getTimeGreetingLabel(date) {
    const now = date instanceof Date ? date : new Date();
    const hour = now.getHours();
    if (hour < 12) return 'Bom dia';
    if (hour < 18) return 'Boa tarde';
    return 'Boa noite';
}

function updateDashboardGreeting() {
    ensureDashboardGreetings();
    const name = getCurrentActorDisplayName();
    const greeting = getTimeGreetingLabel();
    const titleText = greeting + ', ' + name;
    const subtitleText = 'Bem-vindo de volta ao sistema.';
    document.querySelectorAll('[data-greeting-title]').forEach((el) => {
        el.textContent = titleText;
    });
    document.querySelectorAll('[data-greeting-subtitle]').forEach((el) => {
        el.textContent = subtitleText;
    });
}

function getEmployeeReviewTargetCandidates(employee) {
    const ids = [
        employee?.id,
        employee?.userId,
        employee?.dentista_id,
        employee?.dentist_id
    ].map((value) => String(value || '').trim()).filter(Boolean);
    return [...new Set(ids)];
}

async function fetchReviewSummaryByCandidates(targetType, candidateIds) {
    for (const targetId of candidateIds) {
        try {
            const response = await fetch(getApiUrl(`/api/reviews/summary/${encodeURIComponent(targetType)}/${encodeURIComponent(targetId)}`), {
                headers: getApiHeaders()
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok || !data?.ok) continue;
            return data.summary || { avg_rating: 0, count: 0 };
        } catch (_) {}
    }
    return null;
}

function updateTopbarProfileUI() {
    const role = getCurrentActorRole();
    const displayName = getCurrentActorDisplayName();
    const roleLabel = getRoleLabel(role);
    const sidebarUserInfo = document.getElementById('sidebar-user-name');
    const topbarUserName = document.getElementById('topbar-user-name');
    const topbarUserRole = document.getElementById('topbar-user-role');
    const avatar = document.getElementById('topbar-avatar');
    const initials = String(displayName || 'ZD')
        .split(' ')
        .filter(Boolean)
        .slice(0, 2)
        .map((part) => part[0]?.toUpperCase() || '')
        .join('') || 'ZD';
    const composed = `${displayName} - ${roleLabel}`;
    if (sidebarUserInfo) sidebarUserInfo.textContent = composed;
    if (topbarUserName) {
        const stars = reviewsPanelState?.topbarSummary;
        const canShowStars = currentFeatures.avaliacoes !== false && !!reviewsPanelState?.settings?.show_stars_on_profiles && !!stars;
        if (canShowStars) {
            topbarUserName.innerHTML = `${escapeHtml(displayName)} <span class="ml-2 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 text-[11px] font-semibold"> ${Number(stars.avg_rating || 0).toFixed(1)} (${Number(stars.count || 0)})</span>`;
        } else {
            topbarUserName.textContent = displayName;
        }
    }
    if (topbarUserRole) topbarUserRole.textContent = roleLabel;
    if (avatar) avatar.textContent = initials;
}

async function loadCurrentActorReviewSummary() {
    try {
        const role = getCurrentActorRole();
        const settings = reviewsPanelState.settings || {};
        if (currentFeatures.avaliacoes === false) {
            reviewsPanelState.topbarSummary = null;
            updateTopbarProfileUI();
            return;
        }
        if (!settings.show_stars_on_profiles) {
            reviewsPanelState.topbarSummary = null;
            updateTopbarProfileUI();
            return;
        }
        if (!currentTenantId || isAdminSession()) {
            reviewsPanelState.topbarSummary = null;
            updateTopbarProfileUI();
            return;
        }
        const actorUserId = String(currentActor?.userId || window._session?.actorUserId || '').trim();
        const actorDentistId = String(currentActor?.dentistId || window._session?.actorDentistId || '').trim();
        const matchedEmployee = (employees || []).find((emp) =>
            String(emp?.id || '') === actorDentistId ||
            String(emp?.id || '') === actorUserId ||
            String(emp?.userId || '') === actorUserId
        ) || null;
        const candidates = matchedEmployee ?
            getEmployeeReviewTargetCandidates(matchedEmployee)
            : [actorDentistId, actorUserId].filter(Boolean);
        const embeddedSummary = matchedEmployee
            ? (employeeReviewSummaries[String(matchedEmployee.id)] || matchedEmployee.review_summary || null)
            : null;
        const summary =
            await fetchReviewSummaryByCandidates(role === 'dentista' ? 'dentista' : 'funcionario', candidates)
            || await fetchReviewSummaryByCandidates('dentista', candidates)
            || await fetchReviewSummaryByCandidates('funcionario', candidates)
            || embeddedSummary;
        if (!summary) {
            reviewsPanelState.topbarSummary = null;
            updateTopbarProfileUI();
            return;
        }
        reviewsPanelState.topbarSummary = summary;
    } catch (_) {
        reviewsPanelState.topbarSummary = null;
    }
    updateTopbarProfileUI();
}

async function loadEmployeeReviewSummaries() {
    employeeReviewSummaries = {};
    if (!reviewsPanelState?.settings?.show_stars_on_profiles) return;
    if (!Array.isArray(employees) || !employees.length || !currentTenantId || isAdminSession()) return;
    const targets = employees.filter((emp) => !!emp.id).slice(0, 80);
    await Promise.all(targets.map(async (emp) => {
        const candidates = getEmployeeReviewTargetCandidates(emp);
        const summary = await fetchReviewSummaryByCandidates(normalizeReviewTargetTypeByRole(emp.role || ''), candidates)
            || await fetchReviewSummaryByCandidates('dentista', candidates)
            || await fetchReviewSummaryByCandidates('funcionario', candidates)
            || emp.review_summary
            || { avg_rating: 0, count: 0 };
        employeeReviewSummaries[String(emp.id)] = summary;
        emp.review_summary = summary;
    }));
}

function closeTopbarProfileMenu() {
    const menu = document.getElementById('topbar-profile-menu');
    if (menu) menu.classList.add('hidden');
}

function toggleTopbarProfileMenu() {
    const menu = document.getElementById('topbar-profile-menu');
    if (!menu) return;
    menu.classList.toggle('hidden');
}

function openProfileModal() {
    closeTopbarProfileMenu();
    const session = window._session || {};
    const name = getCurrentActorDisplayName();
    const email = currentActor?.userEmail || session.actorUserEmail || '-';
    const roleLabel = getRoleLabel(getCurrentActorRole());
    const clinicName = session.clinicName || document.getElementById('current-clinic-name')?.textContent || '-';
    const nameEl = document.getElementById('profile-modal-name');
    const emailEl = document.getElementById('profile-modal-email');
    const roleEl = document.getElementById('profile-modal-role');
    const clinicEl = document.getElementById('profile-modal-clinic');
    if (nameEl) nameEl.textContent = name || '-';
    if (emailEl) emailEl.textContent = email || '-';
    if (roleEl) roleEl.textContent = roleLabel;
    if (clinicEl) clinicEl.textContent = clinicName || '-';
    openModal('profile-modal');
}

function openChangePasswordModal() {
    closeTopbarProfileMenu();
    const currentEl = document.getElementById('change-pass-current');
    const newEl = document.getElementById('change-pass-new');
    const confirmEl = document.getElementById('change-pass-confirm');
    if (currentEl) currentEl.value = '';
    if (newEl) newEl.value = '';
    if (confirmEl) confirmEl.value = '';
    openModal('change-password-modal');
}

async function submitChangePassword(event) {
    if (event) event.preventDefault();
    const currentEl = document.getElementById('change-pass-current');
    const newEl = document.getElementById('change-pass-new');
    const confirmEl = document.getElementById('change-pass-confirm');
    const submitBtn = document.getElementById('change-pass-submit');
    const currentPassword = String(currentEl?.value || '');
    const newPassword = String(newEl?.value || '');
    const confirmPassword = String(confirmEl?.value || '');
    if (!currentPassword || !newPassword || !confirmPassword) {
        showToast('error', 'Preencha todos os campos');
        return;
    }
    if (newPassword.length < 10) {
        showToast('error', 'A nova senha deve ter pelo menos 8 caracteres');
        return;
    }
    if (newPassword !== confirmPassword) {
        showToast('error', 'A confirmação da nova senha não confere');
        return;
    }
    try {
        if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-1"></i>Salvando...';
        }
        const response = await fetch('/api/users/me/password', {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify({ currentPassword, newPassword })
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao alterar senha');
        showToast('success', 'Senha alterada com sucesso');
        closeModal('change-password-modal');
    } catch (error) {
        showToast('error', error.message || 'Erro ao alterar senha');
    } finally {
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.innerHTML = '<i class="fa-solid fa-floppy-disk mr-1"></i>Salvar';
        }
    }
}

function handleTopbarSearchInput(event) {
    if (!event) return;
    const value = String(event.target?.value || '').trim();
    if (!value) return;
}

function handleTopbarSearch(event) {
    if (!event) return;
    if (event.key && event.key !== 'Enter') return;
    const input = document.getElementById('topbar-global-search');
    const query = String(input?.value || '').trim();
    if (!query) return;
    const currentSection = currentSectionId || 'home';
    const map = {
        appointments: { inputId: 'appointment-search', callback: typeof filterAppointments === 'function' ? filterAppointments : null },
        patients: { inputId: 'patient-search', callback: typeof filterPatients === 'function' ? filterPatients : null },
        treatments: { inputId: 'treatment-search', callback: typeof renderTreatments === 'function' ? renderTreatments : null },
        livechat: { inputId: 'livechat-search', callback: typeof filterLiveChatList === 'function' ? filterLiveChatList : null }
    };
    const cfg = map[currentSection];
    if (cfg) {
        const target = document.getElementById(cfg.inputId);
        if (target) {
            target.value = query;
            target.dispatchEvent(new Event('input', { bubbles: true }));
            if (cfg.callback) cfg.callback();
            return;
        }
    }
    const sectionByName = getAllowedSectionsByRole(getCurrentActorRole()).find((section) =>
        section.includes(query.toLowerCase())
    );
    if (sectionByName) {
        showSection(sectionByName);
        return;
    }
    showToast('info', 'Busca aplicada apenas na seção atual');
}

const DOC_TOOLTIP_TEXTS = {
    ia: 'Permite que a Inteligência Artificial utilize este arquivo como contexto para responder o paciente.',
    client: 'Permite que este arquivo seja exibido ao paciente quando solicitado.',
    archive: 'Move o arquivo para a seção de arquivados. Ele continua salvo, mas sai da lista principal.',
    unarchive: 'Retorna o arquivo para a lista principal de documentos ativos.',
    delete: 'Remove o arquivo da visualização principal. Pode ser restaurado caso seja exclusão lógica.',
    download: 'Baixa o arquivo para o seu dispositivo.',
    open: 'Abre o arquivo em um visualizador interno completo e organizado.',
    edit: 'Permite renomear o arquivo e alterar o tipo/categoria.'
};

function initGlobalTooltip() {
    if (window.__globalTooltipInitialized) return;
    window.__globalTooltipInitialized = true;

    const tooltip = document.createElement('div');
    tooltip.id = 'global-tooltip';
    tooltip.className = 'global-tooltip';
    tooltip.setAttribute('role', 'tooltip');
    document.body.appendChild(tooltip);

    let showTimer = null;
    let activeTarget = null;
    let activePointer = { x: 0, y: 0 };
    const staticTooltipBindings = [
        ['#patient-doc-next-page', 'Avanca para a proxima pagina da lista de arquivos.'],
        ['#patient-doc-prev-page', 'Volta para a pagina anterior da lista de arquivos.'],
        ['#patient-view-modal th:nth-child(6)', 'Acoes disponiveis: abrir, baixar, editar e excluir.']
    ];

    function clearShowTimer() {
        if (showTimer) {
            clearTimeout(showTimer);
            showTimer = null;
        }
    }

    function getTarget(node) {
        if (!node || !node.closest) return null;
        return node.closest('[data-tooltip]');
    }

    for (const [selector, text] of staticTooltipBindings) {
        const element = document.querySelector(selector);
        if (!element) continue;
        if (!element.getAttribute('data-tooltip')) element.setAttribute('data-tooltip', text);
        if (!element.getAttribute('aria-label')) element.setAttribute('aria-label', text);
    }

    function positionTooltip(x, y) {
        const gap = 12;
        const maxX = window.innerWidth - tooltip.offsetWidth - 8;
        const maxY = window.innerHeight - tooltip.offsetHeight - 8;
        tooltip.style.left = `${Math.max(8, Math.min(maxX, x + gap))}px`;
        tooltip.style.top = `${Math.max(8, Math.min(maxY, y + gap))}px`;
    }

    function showFor(target, x, y) {
        const text = String(target?.dataset?.tooltip || '').trim();
        if (!text) return;
        activeTarget = target;
        if (!target.getAttribute('aria-label')) target.setAttribute('aria-label', text);
        tooltip.textContent = text;
        tooltip.classList.add('is-visible');
        positionTooltip(x, y);
    }

    function hideTooltip() {
        clearShowTimer();
        activeTarget = null;
        tooltip.classList.remove('is-visible');
    }

    document.addEventListener('mouseover', (event) => {
        const target = getTarget(event.target);
        if (!target) return;
        clearShowTimer();
        activePointer = { x: event.clientX || 0, y: event.clientY || 0 };
        showTimer = setTimeout(() => showFor(target, activePointer.x, activePointer.y), 300);
    });

    document.addEventListener('mousemove', (event) => {
        activePointer = { x: event.clientX || activePointer.x, y: event.clientY || activePointer.y };
        if (activeTarget) positionTooltip(activePointer.x, activePointer.y);
    });

    document.addEventListener('mouseout', (event) => {
        const fromTarget = getTarget(event.target);
        if (!fromTarget) return;
        const to = event.relatedTarget;
        if (to && fromTarget.contains(to)) return;
        hideTooltip();
    });

    document.addEventListener('focusin', (event) => {
        const target = getTarget(event.target);
        if (!target) return;
        clearShowTimer();
        const rect = target.getBoundingClientRect();
        showTimer = setTimeout(() => showFor(target, rect.left + (rect.width / 2), rect.bottom), 300);
    });

    document.addEventListener('focusout', (event) => {
        if (getTarget(event.target)) hideTooltip();
    });

    document.addEventListener('touchstart', (event) => {
        const target = getTarget(event.target);
        if (!target) return;
        clearShowTimer();
        const touch = event.touches && event.touches[0];
        const x = touch ? touch.clientX : 0;
        const y = touch ? touch.clientY : 0;
        showTimer = setTimeout(() => showFor(target, x, y), 300);
    }, { passive: true });

    document.addEventListener('touchend', hideTooltip, { passive: true });
    document.addEventListener('touchcancel', hideTooltip, { passive: true });
    window.addEventListener('scroll', hideTooltip, { passive: true });
}

async function sha256Hex(message) {
    const bytes = new TextEncoder().encode(String(message || ''));
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
}

function findPatientByPhone(phone) {
    const normalized = normalizeChatPhone(phone);
    return patients.find(p => normalizeChatPhone(p.phone) === normalized) || null;
}

function resolveCpfForAppointment(appointment) {
    if (appointment?.cpfMasked) return appointment.cpfMasked;
    const patient = findPatientByPhone(appointment?.phone);
    return patient?.cpfMasked || 'Nao informado';
}

function normalizeCpfInput(value) {
    const digits = String(value || '').replace(/\D/g, '');
    if (!digits) return '';
    return digits.length === 11 ? digits : null;
}

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function getNotificationContextKey() {
    if (isAdminSession()) return 'admin';
    if (currentTenantId) return `tenant_${currentTenantId}`;
    return '';
}

function getNotificationStorageKey() {
    const context = getNotificationContextKey();
    return context ? `zendoc_notifications_${context}` : '';
}

function getNotificationPriority(type) {
    const map = {
        wa_protection_mode: 'critical',
        post_consultation_pain: 'high',
        handoff_started: 'high',
        appointment_canceled_ai: 'high',
        appointment_rebooked_ai: 'high',
        ai_appointment: 'medium',
        reminder_sent: 'medium',
        handoff_message: 'medium',
        handoff_finished: 'low',
        chat_message: 'medium',
        appointment_created: 'medium',
        appointment_updated: 'medium',
        admin_tenant_created: 'medium',
        admin_tenant_updated: 'low',
        admin_tenant_renewed: 'medium',
        admin_tenant_deleted: 'high',
        admin_modules_updated: 'low',
        admin_tenant_expiring: 'high',
        admin_tenant_expired: 'critical',
        whatsapp_status: 'low',
        admin_system: 'low',
        system: 'low'
    };
    return map[String(type || '').trim()] || 'low';
}

function getNotificationVisual(priority) {
    const map = {
        critical: {
            border: 'border-l-red-500',
            badge: 'bg-red-100 text-red-700',
            label: 'Critica'
        },
        high: {
            border: 'border-l-amber-500',
            badge: 'bg-amber-100 text-amber-700',
            label: 'Alta'
        },
        medium: {
            border: 'border-l-sky-500',
            badge: 'bg-sky-100 text-sky-700',
            label: 'Media'
        },
        low: {
            border: 'border-l-slate-400',
            badge: 'bg-slate-100 text-slate-700',
            label: 'Baixa'
        }
    };
    return map[priority] || map.low;
}

function getNotificationTypeLabel(type) {
    const labels = {
        ai_appointment: 'Agendamento IA',
        appointment_created: 'Novo agendamento',
        appointment_updated: 'Alteracao de consulta',
        appointment_canceled_ai: 'Cancelamento',
        appointment_rebooked_ai: 'Remarcacao',
        reminder_sent: 'Lembrete 24h',
        handoff_started: 'Atendimento humano',
        handoff_finished: 'Automacao retomada',
        handoff_message: 'Mensagem em handoff',
        post_consultation_pain: 'Alerta clinico',
        wa_protection_mode: 'Protecao WhatsApp',
        whatsapp_status: 'Status WhatsApp',
        chat_message: 'Mensagem no chat',
        admin_tenant_created: 'Nova conta',
        admin_tenant_updated: 'Conta atualizada',
        admin_tenant_renewed: 'Renovacao',
        admin_tenant_deleted: 'Conta removida',
        admin_modules_updated: 'Modulos',
        admin_tenant_expiring: 'Vencimento proximo',
        admin_tenant_expired: 'Conta vencida',
        admin_system: 'Admin',
        system: 'Sistema'
    };
    return labels[type] || 'Sistema';
}

function formatNotificationTime(ts) {
    const date = new Date(ts || Date.now());
    if (Number.isNaN(date.getTime())) return '-';
    return date.toLocaleString('pt-BR', {
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
    });
}

function saveNotificationState() {
    const storageKey = getNotificationStorageKey();
    if (!storageKey) return;
    try {
        localStorage.setItem(storageKey, JSON.stringify(notificationsFeed.slice(0, MAX_STORED_NOTIFICATIONS)));
    } catch (error) {
        console.error('Erro ao salvar notificacoes:', error);
    }
}

function loadNotificationState() {
    notificationsFeed = [];
    const storageKey = getNotificationStorageKey();
    if (!storageKey) {
        renderNotificationPanel();
        return;
    }
    try {
        const raw = localStorage.getItem(storageKey);
        const parsed = raw ? JSON.parse(raw) : [];
        notificationsFeed = Array.isArray(parsed) ? parsed
            .filter(item => item && typeof item === 'object')
            .map(item => ({
                id: String(item.id || `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`),
                type: String(item.type || 'system'),
                title: String(item.title || 'Notificacao'),
                body: String(item.body || ''),
                priority: ['critical', 'high', 'medium', 'low'].includes(item.priority) ? item.priority : getNotificationPriority(item.type),
                createdAt: item.createdAt || new Date().toISOString(),
                read: !!item.read
            })).slice(0, MAX_STORED_NOTIFICATIONS)
            : [];
    } catch (error) {
        console.error('Erro ao carregar notificacoes:', error);
        notificationsFeed = [];
    }
    renderNotificationPanel();
}

function updateNotificationCounter() {
    const counters = [
        document.getElementById('notification-count'),
        document.getElementById('admin-notification-count')
    ].filter(Boolean);
    if (!counters.length) return;
    const unread = notificationsFeed.filter(item => !item.read).length;
    counters.forEach((counter) => {
        if (!unread) {
            counter.classList.add('hidden');
            counter.textContent = '0';
            return;
        }
        counter.classList.remove('hidden');
        counter.textContent = unread > 99 ? '99+' : String(unread);
    });
}

function renderNotificationPanel() {
    const listEl = document.getElementById('notification-list');
    const summaryEl = document.getElementById('notification-summary');
    const unreadCount = notificationsFeed.filter(item => !item.read).length;
    const total = notificationsFeed.length;

    if (summaryEl) {
        summaryEl.textContent = total ?
            `${unreadCount} nao lidas de ${total} notificacoes`
            : 'Nenhuma notificacao';
    }
    updateNotificationCounter();

    if (!listEl) return;
    if (!total) {
        listEl.innerHTML = '<div class="bg-white border border-slate-200 rounded-xl p-4 text-sm text-slate-500 text-center">Nenhuma notificacao ainda.</div>';
        return;
    }

    listEl.innerHTML = notificationsFeed.map(item => {
        const visual = getNotificationVisual(item.priority);
        const unreadDot = item.read ? '' : '<span class="inline-block w-2 h-2 rounded-full bg-sky-500"></span>';
        return `
            <article class="bg-white border border-slate-200 border-l-4 ${visual.border} rounded-xl p-3 cursor-pointer hover:shadow-sm transition-shadow" onclick="markNotificationAsRead('${item.id}')">
                <div class="flex items-start gap-3">
                    <div class="flex-1 min-w-0">
                        <div class="flex items-center gap-2 mb-1">
                            <span class="inline-flex px-2 py-0.5 rounded-full text-[11px] font-semibold ${visual.badge}">${visual.label}</span>
                            <span class="text-[11px] text-slate-500">${escapeHtml(getNotificationTypeLabel(item.type))}</span>
                            ${unreadDot}
                        </div>
                        <p class="text-sm font-semibold text-slate-800 leading-5">${escapeHtml(item.title)}</p>
                        <p class="text-sm text-slate-600 leading-5 mt-1 break-words">${escapeHtml(item.body || '-')}</p>
                        <p class="text-[11px] text-slate-400 mt-2">${formatNotificationTime(item.createdAt)}</p>
                    </div>
                    <button onclick="deleteNotification('${item.id}', event)" class="h-8 w-8 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors" title="Excluir notificacao">
                        <i class="fa-solid fa-trash-can text-xs"></i>
                    </button>
                </div>
            </article>
        `;
    }).join('');
}

function pushNotification(entry = {}) {
    const storageKey = getNotificationStorageKey();
    if (!storageKey) return;
    const entryId = entry.id ? String(entry.id) : `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    if (notificationsFeed.some(item => String(item.id) === entryId)) return;
    const type = String(entry.type || 'system');
    const title = String(entry.title || 'Nova notificacao').trim();
    const body = String(entry.body || '').trim();
    const createdAt = entry.createdAt || new Date().toISOString();
    const priority = ['critical', 'high', 'medium', 'low'].includes(entry.priority) ?
        entry.priority
        : getNotificationPriority(type);

    const duplicate = notificationsFeed.find(item => {
        if (item.type !== type || item.title !== title || item.body !== body) return false;
        const a = new Date(item.createdAt).getTime();
        const b = new Date(createdAt).getTime();
        return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 4000;
    });
    if (duplicate) return;

    notificationsFeed.unshift({
        id: entryId,
        type,
        title,
        body,
        priority,
        createdAt,
        read: !!entry.read
    });

    if (notificationsFeed.length > MAX_STORED_NOTIFICATIONS) {
        notificationsFeed = notificationsFeed.slice(0, MAX_STORED_NOTIFICATIONS);
    }
    saveNotificationState();
    renderNotificationPanel();
}

function pushAdminNotification(entry = {}) {
    if (!isAdminSession()) return;
    pushNotification(entry);
}

function trackAdminTenantNotifications(tenants = []) {
    if (!isAdminSession() || !Array.isArray(tenants)) return;
    const observedIds = new Set();
    const nowIso = new Date().toISOString();

    tenants.forEach((tenant) => {
        const tenantId = String(tenant?.tenantId || '').trim();
        if (!tenantId) return;
        observedIds.add(tenantId);
        const clinicName = String(tenant?.clinicName || tenantId).trim();

        if (adminTenantBaselineLoaded && !adminKnownTenantIds.has(tenantId)) {
            pushAdminNotification({
                id: `admin-new-tenant-${tenantId}`,
                type: 'admin_tenant_created',
                title: 'Nova conta criada',
                body: `${clinicName} acabou de entrar na plataforma.`,
                priority: 'medium',
                createdAt: tenant?.createdAt || nowIso
            });
        }

        const daysLeftValue = tenant?.daysLeft;
        const daysLeft = daysLeftValue === null || daysLeftValue === undefined || daysLeftValue === '' ?
            NaN
            : Number(daysLeftValue);
        const hasDaysLeft = Number.isFinite(daysLeft);
        if (tenant?.isExpired) {
            const key = String(tenant?.expiresAt || nowIso).slice(0, 10);
            pushAdminNotification({
                id: `admin-expired-${tenantId}-${key}`,
                type: 'admin_tenant_expired',
                title: 'Conta vencida',
                body: `${clinicName} esta com vencimento expirado.`,
                priority: 'critical',
                createdAt: nowIso
            });
            return;
        }
        if (hasDaysLeft && daysLeft >= 0 && daysLeft <= 7) {
            pushAdminNotification({
                id: `admin-expiring-${tenantId}-${daysLeft}`,
                type: 'admin_tenant_expiring',
                title: 'Vencimento proximo',
                body: `${clinicName} vence em ${daysLeft} dia${daysLeft === 1 ? '' : 's'}.`,
                priority: daysLeft <= 2 ? 'high' : 'medium',
                createdAt: nowIso
            });
        }
    });

    adminKnownTenantIds = observedIds;
    adminTenantBaselineLoaded = true;
}

function markNotificationAsRead(notificationId) {
    let changed = false;
    notificationsFeed = notificationsFeed.map(item => {
        if (item.id !== notificationId || item.read) return item;
        changed = true;
        return { ...item, read: true };
    });
    if (!changed) return;
    saveNotificationState();
    renderNotificationPanel();
}

function markAllNotificationsRead() {
    if (!notificationsFeed.length) return;
    notificationsFeed = notificationsFeed.map(item => ({ ...item, read: true }));
    saveNotificationState();
    renderNotificationPanel();
}

function deleteNotification(notificationId, event) {
    if (event) event.stopPropagation();
    const prevLength = notificationsFeed.length;
    notificationsFeed = notificationsFeed.filter(item => item.id !== notificationId);
    if (notificationsFeed.length === prevLength) return;
    saveNotificationState();
    renderNotificationPanel();
}

function closeNotificationPanel(force = false) {
    const overlay = document.getElementById('notification-panel-overlay');
    const panel = document.getElementById('notification-panel');
    if (!overlay || !panel) return;
    isNotificationPanelOpen = false;
    panel.classList.add('translate-x-full');
    if (force) {
        overlay.classList.add('hidden');
        return;
    }
    setTimeout(() => {
        if (!isNotificationPanelOpen) overlay.classList.add('hidden');
    }, 260);
}

function openNotificationPanel() {
    const overlay = document.getElementById('notification-panel-overlay');
    const panel = document.getElementById('notification-panel');
    if (!overlay || !panel) return;
    if (isQrPanelOpen) closeQrPanel(true);
    if (isReviewsPanelOpen) closeReviewsPanel(true);
    if (isMobileSidebarOpen) closeMobileSidebar();
    if (isAdminMobileMenuOpen) closeAdminMobileMenu();
    overlay.classList.remove('hidden');
    requestAnimationFrame(() => panel.classList.remove('translate-x-full'));
    isNotificationPanelOpen = true;
    loadNotificationState();
}

function toggleNotificationPanel() {
    if (isNotificationPanelOpen) {
        closeNotificationPanel();
        return;
    }
    openNotificationPanel();
}

function closeQrPanel(force = false) {
    const overlay = document.getElementById('qr-panel-overlay');
    const panel = document.getElementById('qr-panel');
    if (!overlay || !panel) return;
    isQrPanelOpen = false;
    panel.classList.add('translate-x-full');
    if (force) {
        overlay.classList.add('hidden');
        return;
    }
    setTimeout(() => {
        if (!isQrPanelOpen) overlay.classList.add('hidden');
    }, 260);
}

function openQrPanel() {
    if (getCurrentActorRole() !== 'chefe') {
        showToast('error', 'Apenas o Chefe pode gerenciar o WhatsApp');
        return;
    }
    const overlay = document.getElementById('qr-panel-overlay');
    const panel = document.getElementById('qr-panel');
    if (!overlay || !panel) return;
    if (isNotificationPanelOpen) closeNotificationPanel(true);
    if (isReviewsPanelOpen) closeReviewsPanel(true);
    if (isMobileSidebarOpen) closeMobileSidebar();
    overlay.classList.remove('hidden');
    requestAnimationFrame(() => panel.classList.remove('translate-x-full'));
    isQrPanelOpen = true;
    checkWhatsAppStatus();
}

function toggleQrPanel() {
    if (isQrPanelOpen) {
        closeQrPanel();
        return;
    }
    openQrPanel();
}

function closeReviewsPanel(force = false) {
    const overlay = document.getElementById('reviews-panel-overlay');
    const panel = document.getElementById('reviews-panel');
    if (!overlay || !panel) return;
    isReviewsPanelOpen = false;
    panel.classList.add('translate-x-full');
    if (force) {
        overlay.classList.add('hidden');
        return;
    }
    setTimeout(() => {
        if (!isReviewsPanelOpen) overlay.classList.add('hidden');
    }, 260);
}

function canAccessReviewsPanel() {
    const role = getCurrentActorRole();
    return role === 'chefe' || role === 'secretaria';
}

function updateReviewsTopbarButtonVisibility() {
    const button = document.getElementById('topbar-reviews-button');
    if (!button) return;
    const allow = !isAdminSession() && !!currentTenantId && canAccessReviewsPanel() && currentFeatures.avaliacoes !== false;
    button.classList.toggle('hidden', !allow);
    button.classList.toggle('inline-flex', allow);
}

function renderReviewsPanelState() {
    const status = document.getElementById('reviews-panel-status');
    const qrImage = document.getElementById('reviews-qr-image');
    const qrEmpty = document.getElementById('reviews-qr-empty');
    const qrExpire = document.getElementById('reviews-qr-expire');
    const qrUsage = document.getElementById('reviews-qr-usage');
    const qrLinkRow = document.getElementById('reviews-qr-link-row');
    const qrLinkInput = document.getElementById('reviews-qr-link');
    const qrLinkFeedback = document.getElementById('reviews-qr-link-feedback');
    const starsToggle = document.getElementById('reviews-setting-show-stars');
    const ttlInput = document.getElementById('reviews-setting-ttl');
    const logoToggle = document.getElementById('reviews-setting-show-logo');
    const logoPreview = document.getElementById('reviews-logo-preview');
    const regenerateBtn = document.getElementById('reviews-btn-regenerate');

    const s = reviewsPanelState.settings || {};
    if (starsToggle) starsToggle.checked = s.show_stars_on_profiles === true;
    if (ttlInput) ttlInput.value = Number(s.qrcode_default_ttl_days || 30);
    if (logoToggle) logoToggle.checked = s.show_logo_on_review_page === true;
    if (logoPreview) {
        const logoUrl = String(s.review_page_logo_url || '').trim();
        logoPreview.onerror = () => {
            logoPreview.classList.add('hidden');
            logoPreview.removeAttribute('src');
        };
        logoPreview.classList.toggle('hidden', !logoUrl);
        if (logoUrl) {
            logoPreview.src = logoUrl;
        } else {
            logoPreview.removeAttribute('src');
        }
    }
    if (regenerateBtn) regenerateBtn.disabled = getCurrentActorRole() !== 'chefe';

    if (status) status.textContent = reviewsPanelState.activeToken ? 'QR ativo para avaliações' : 'Nenhum token ativo';
    if (reviewsPanelState.currentQrDataUrl) {
        if (qrImage) {
            qrImage.onerror = () => {
                qrImage.classList.add('hidden');
                qrImage.removeAttribute('src');
                if (qrEmpty) {
                    qrEmpty.textContent = 'Nao foi possivel carregar o QR. Gere novamente.';
                    qrEmpty.classList.remove('hidden');
                }
            };
            qrImage.src = reviewsPanelState.currentQrDataUrl;
            qrImage.classList.remove('hidden');
        }
        if (qrEmpty) qrEmpty.classList.add('hidden');
    } else {
        if (qrImage) {
            qrImage.classList.add('hidden');
            qrImage.removeAttribute('src');
        }
        if (qrEmpty) qrEmpty.classList.remove('hidden');
    }

    const reviewUrl = reviewsPanelState.activeToken ?
        (reviewsPanelState.currentReviewUrl || reviewsPanelState.activeToken?.review_url || '')
        : '';
    if (qrLinkInput) qrLinkInput.value = reviewUrl || '';
    if (qrLinkRow) qrLinkRow.classList.toggle('hidden', !reviewUrl);
    if (qrLinkFeedback) qrLinkFeedback.classList.add('hidden');

    if (qrExpire) qrExpire.textContent = reviewsPanelState.activeToken?.expires_at ? `Valido ate: ${new Date(reviewsPanelState.activeToken.expires_at).toLocaleString('pt-BR')}` : '';
    if (qrUsage) qrUsage.textContent = reviewsPanelState.activeToken ? `Usos: ${Number(reviewsPanelState.activeToken.usage_count || 0)}/${Number(reviewsPanelState.activeToken.max_usage || 0)}` : '';
}

async function copyReviewsQrLink() {
    const input = document.getElementById('reviews-qr-link');
    const feedback = document.getElementById('reviews-qr-link-feedback');
    const link = String(input?.value || '').trim();
    if (!link) {
        showToast('error', 'Link indisponível para copiar');
        return;
    }
    try {
        if (navigator?.clipboard?.writeText) {
            await navigator.clipboard.writeText(link);
        } else {
            input.focus();
            input.select();
            document.execCommand('copy');
        }
        if (feedback) {
            feedback.textContent = 'Link copiado.';
            feedback.classList.remove('hidden');
            setTimeout(() => feedback.classList.add('hidden'), 1800);
        }
    } catch (error) {
        showToast('error', 'Não foi possível copiar o link');
    }
}

async function loadReviewsPanelData() {
    if (currentFeatures.avaliacoes === false) return;
    if (!currentTenantId || isAdminSession()) return;
    const response = await fetch(getApiUrl('/api/reviews/panel/data'), { headers: getApiHeaders() });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Falha ao carregar painel de avaliações');
    reviewsPanelState.settings = data.settings || {};
    reviewsPanelState.activeToken = data.active_token || null;
    reviewsPanelState.currentReviewUrl = reviewsPanelState.activeToken ?
        (data.review_url || data.active_token?.review_url || reviewsPanelState.currentReviewUrl || '')
        : '';
    renderReviewsPanelState();
    await loadCurrentActorReviewSummary();
    await loadEmployeeReviewSummaries();
    renderEmployeesList();
}

async function openReviewsPanel() {
    if (currentFeatures.avaliacoes === false) return;
    if (!canAccessReviewsPanel()) {
        showToast('error', 'Acesso restrito ao Chefe e Secretaria');
        return;
    }
    const overlay = document.getElementById('reviews-panel-overlay');
    const panel = document.getElementById('reviews-panel');
    if (!overlay || !panel) return;
    if (isNotificationPanelOpen) closeNotificationPanel(true);
    if (isQrPanelOpen) closeQrPanel(true);
    if (isMobileSidebarOpen) closeMobileSidebar();
    overlay.classList.remove('hidden');
    requestAnimationFrame(() => panel.classList.remove('translate-x-full'));
    isReviewsPanelOpen = true;
    try {
        await loadReviewsPanelData();
    } catch (error) {
        console.error(error);
        showToast('error', error.message || 'Erro ao abrir avaliações');
    }
}

function toggleReviewsPanel() {
    if (isReviewsPanelOpen) {
        closeReviewsPanel();
        return;
    }
    openReviewsPanel();
}

async function generateReviewsQrToken() {
    if (reviewsPanelState.tokenRequestBusy) return;
    reviewsPanelState.tokenRequestBusy = true;
    try {
        const ttlInput = document.getElementById('reviews-setting-ttl');
        const ttlDays = Math.max(1, Math.min(365, Number(ttlInput?.value || 30) || 30));
        const generateBtn = document.getElementById('reviews-btn-generate');
        if (generateBtn) generateBtn.disabled = true;
        const response = await fetch(getApiUrl('/api/reviews/token/generate'), {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify({
                clinic_id: clinicData?.clinicId || null,
                single_use: false,
                max_usage: 10000,
                ttl_days: ttlDays,
                description: 'QR topbar secretaria - avaliacao'
            })
        });
        const data = await response.json().catch(() => ({}));
        if (response.status === 429) throw new Error('Aguarde alguns segundos antes de gerar um novo QR.');
        if (!response.ok || !data.ok) throw new Error(data.error || 'Falha ao gerar QR');
        reviewsPanelState.currentQrDataUrl = data.qr_data_url || '';
        reviewsPanelState.currentReviewUrl = data.review_url || '';
        reviewsPanelState.activeToken = {
            expires_at: data.expires_at,
            usage_count: data.usage_count,
            max_usage: data.max_usage,
            single_use: data.single_use
        };
        renderReviewsPanelState();
        showToast('success', 'QR de avaliações gerado');
    } catch (error) {
        showToast('error', error.message || 'Erro ao gerar QR de avaliações');
    } finally {
        reviewsPanelState.tokenRequestBusy = false;
        const generateBtn = document.getElementById('reviews-btn-generate');
        if (generateBtn) generateBtn.disabled = false;
    }
}

async function regenerateReviewsQrToken() {
    if (reviewsPanelState.tokenRequestBusy) return;
    if (getCurrentActorRole() !== 'chefe') {
        showToast('error', 'Somente o Chefe pode regenerar o QR');
        return;
    }
    reviewsPanelState.tokenRequestBusy = true;
    try {
        const ttlInput = document.getElementById('reviews-setting-ttl');
        const ttlDays = Math.max(1, Math.min(365, Number(ttlInput?.value || 30) || 30));
        const regenerateBtn = document.getElementById('reviews-btn-regenerate');
        if (regenerateBtn) regenerateBtn.disabled = true;
        const response = await fetch(getApiUrl('/api/reviews/token/regenerate'), {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify({
                clinic_id: clinicData?.clinicId || null,
                single_use: false,
                max_usage: 10000,
                ttl_days: ttlDays,
                invalidate_immediately: true,
                description: 'QR topbar secretaria - avaliacao'
            })
        });
        const data = await response.json().catch(() => ({}));
        if (response.status === 429) throw new Error('Aguarde alguns segundos antes de regenerar o QR.');
        if (!response.ok || !data.ok) throw new Error(data.error || 'Falha ao regenerar QR');
        reviewsPanelState.currentQrDataUrl = data.qr_data_url || '';
        reviewsPanelState.currentReviewUrl = data.review_url || '';
        reviewsPanelState.activeToken = {
            expires_at: data.expires_at,
            usage_count: data.usage_count,
            max_usage: data.max_usage,
            single_use: data.single_use
        };
        renderReviewsPanelState();
        showToast('success', 'QR de avaliações regenerado');
    } catch (error) {
        showToast('error', error.message || 'Erro ao regenerar QR');
    } finally {
        reviewsPanelState.tokenRequestBusy = false;
        const regenerateBtn = document.getElementById('reviews-btn-regenerate');
        if (regenerateBtn) regenerateBtn.disabled = false;
    }
}

async function saveReviewsSettings() {
    if (getCurrentActorRole() !== 'chefe') {
        showToast('error', 'Somente o Chefe pode alterar configuracoes');
        return;
    }
    try {
        const showStars = !!document.getElementById('reviews-setting-show-stars')?.checked;
        const showLogo = !!document.getElementById('reviews-setting-show-logo')?.checked;
        const ttlDays = Math.max(1, Math.min(365, Number(document.getElementById('reviews-setting-ttl')?.value || 30) || 30));

        let response = await fetch(getApiUrl('/api/reviews/settings'), {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify({
                show_stars_on_profiles: showStars,
                show_logo_on_review_page: showLogo,
                qrcode_default_ttl_days: ttlDays
            })
        });
        let data = await response.json().catch(() => ({}));
        if (!response.ok || !data.ok) throw new Error(data.error || 'Falha ao salvar configuracoes');
        reviewsPanelState.settings = data.settings || reviewsPanelState.settings || {};

        const logoInput = document.getElementById('reviews-logo-input');
        const logoFile = logoInput?.files?.[0] || null;
        if (logoFile) {
            const fd = new FormData();
            fd.append('logo', logoFile);
            response = await fetch(getApiUrl('/api/reviews/settings/logo'), {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${window._session?.token || ''}`,
                    'X-Tenant-ID': currentTenantId || ''
                },
                body: fd
            });
            data = await response.json().catch(() => ({}));
            if (!response.ok || !data.ok) throw new Error(data.error || 'Falha no upload da logo');
            reviewsPanelState.settings = data.settings || reviewsPanelState.settings || {};
            if (logoInput) logoInput.value = '';
        }

        renderReviewsPanelState();
        await loadCurrentActorReviewSummary();
        showToast('success', 'Configuracoes de avaliações salvas');
    } catch (error) {
        showToast('error', error.message || 'Erro ao salvar configurações');
    }
}

function clearQrExpirationInfo() {
    qrExpiresAtMs = 0;
    if (qrExpireTimer) {
        clearInterval(qrExpireTimer);
        qrExpireTimer = null;
    }
    const expireEl = document.getElementById('qr-expire-time');
    if (expireEl) {
        expireEl.textContent = '';
        expireEl.classList.add('hidden');
    }
}

function renderQrExpirationInfo() {
    const expireEl = document.getElementById('qr-expire-time');
    if (!expireEl || !qrExpiresAtMs) return;
    const remainingSeconds = Math.max(0, Math.ceil((qrExpiresAtMs - Date.now()) / 1000));
    if (remainingSeconds <= 0) {
        expireEl.textContent = 'QR expirando... aguardando novo código.';
        expireEl.className = 'mt-2 text-xs text-amber-600 font-medium text-center';
        return;
    }
    const mm = String(Math.floor(remainingSeconds / 60)).padStart(2, '0');
    const ss = String(remainingSeconds % 60).padStart(2, '0');
    expireEl.textContent = `Expira em ${mm}:${ss}`;
    expireEl.className = 'mt-2 text-xs text-slate-500 font-medium text-center';
}

function startQrExpirationCountdown(qrExpiresAt) {
    const parsed = new Date(qrExpiresAt).getTime();
    if (!Number.isFinite(parsed)) {
        clearQrExpirationInfo();
        return;
    }
    qrExpiresAtMs = parsed;
    if (qrExpireTimer) clearInterval(qrExpireTimer);
    renderQrExpirationInfo();
    qrExpireTimer = setInterval(renderQrExpirationInfo, 1000);
    const expireEl = document.getElementById('qr-expire-time');
    if (expireEl) expireEl.classList.remove('hidden');
}

function setWhatsAppConnectionUI(state, options = {}) {
    const previousState = whatsappPanelState;
    const qrCode = options.qrCode || '';
    const message = options.message || '';
    const qrExpiresAt = options.qrExpiresAt || '';
    if (qrCode) lastQrCodeData = qrCode;
    whatsappPanelState = state;
    if (state === 'connected' || state === 'qr') hideWhatsAppReconnectPopup();
    const shouldNotifyDisconnection =
        state === 'disconnected' &&
        previousState !== 'disconnected' &&
        getCurrentActorRole() === 'chefe' &&
        !options.suppressDisconnectedNotification;

    const whatsappStatus = document.getElementById('whatsapp-status');
    const topbarButton = document.getElementById('topbar-whatsapp-button');
    const panelStatus = document.getElementById('qr-panel-status');
    const qrImage = document.getElementById('qr-image');
    const qrMessage = document.getElementById('qr-message');
    const qrBlurFallback = document.getElementById('qr-blurred-fallback');

    const updateTopbar = (topbarState) => {
        if (!topbarButton) return;
        topbarButton.classList.remove(
            'border-emerald-200', 'bg-emerald-50', 'text-emerald-700', 'hover:bg-emerald-100',
            'border-amber-200', 'bg-amber-50', 'text-amber-700', 'hover:bg-amber-100',
            'border-red-200', 'bg-red-50', 'text-red-700', 'hover:bg-red-100',
            'border-slate-300', 'bg-white', 'text-slate-600', 'hover:bg-sky-50', 'hover:border-sky-300', 'hover:text-sky-700'
        );
        if (topbarState === 'connected') {
            topbarButton.classList.add('border-emerald-200', 'bg-emerald-50', 'text-emerald-700', 'hover:bg-emerald-100');
            topbarButton.title = 'WhatsApp conectado (abrir QR)';
            return;
        }
        if (topbarState === 'qr') {
            topbarButton.classList.add('border-amber-200', 'bg-amber-50', 'text-amber-700', 'hover:bg-amber-100');
            topbarButton.title = 'Aguardando leitura do QR Code';
            return;
        }
        if (topbarState === 'error') {
            topbarButton.classList.add('border-red-200', 'bg-red-50', 'text-red-700', 'hover:bg-red-100');
            topbarButton.title = 'Erro no WhatsApp';
            return;
        }
        topbarButton.classList.add('border-slate-300', 'bg-white', 'text-slate-600', 'hover:bg-sky-50', 'hover:border-sky-300', 'hover:text-sky-700');
        topbarButton.title = 'QRCode WhatsApp';
    };

    if (qrImage) {
        qrImage.classList.remove('blur-sm', 'opacity-60');
    }

    if (state === 'connected') {
        clearQrExpirationInfo();
        setWhatsAppQrButtonState({ connected: true, hasQr: !!lastQrCodeData });
        updateTopbar('connected');
        if (whatsappStatus) {
            whatsappStatus.innerHTML = '<div class="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></div><span class="text-xs font-medium text-slate-500">WhatsApp Conectado</span>';
        }
        if (panelStatus) panelStatus.textContent = 'WhatsApp conectado';
        if (qrImage) {
            if (lastQrCodeData) {
                qrImage.src = lastQrCodeData;
                qrImage.classList.remove('hidden');
                qrImage.style.display = 'block';
                qrImage.classList.add('blur-sm', 'opacity-60');
            } else {
                qrImage.classList.add('hidden');
                qrImage.style.display = 'none';
            }
        }
        if (qrBlurFallback) qrBlurFallback.classList.toggle('hidden', !!lastQrCodeData);
        if (qrMessage) {
            qrMessage.textContent = message || 'WhatsApp conectado. QR protegido.';
            qrMessage.className = 'text-sm text-emerald-600 font-medium text-center';
        }
        return;
    }

    if (state === 'qr') {
        setWhatsAppQrButtonState({ connected: false, hasQr: !!lastQrCodeData });
        updateTopbar('qr');
        if (qrExpiresAt) startQrExpirationCountdown(qrExpiresAt);
        else clearQrExpirationInfo();
        if (whatsappStatus) {
            whatsappStatus.innerHTML = '<div class="w-2 h-2 rounded-full bg-amber-400 animate-pulse"></div><span class="text-xs font-medium text-slate-500">Aguardando QR Code</span>';
        }
        if (panelStatus) panelStatus.textContent = 'Aguardando leitura do QR Code';
        if (qrImage) {
            if (lastQrCodeData) {
                qrImage.src = lastQrCodeData;
                qrImage.classList.remove('hidden');
                qrImage.style.display = 'block';
            } else {
                qrImage.classList.add('hidden');
                qrImage.style.display = 'none';
            }
        }
        if (qrBlurFallback) qrBlurFallback.classList.add('hidden');
        if (qrMessage) {
            qrMessage.textContent = message || 'Escaneie o QR Code com o WhatsApp.';
            qrMessage.className = 'text-sm text-amber-600 font-medium text-center';
        }
        return;
    }

    if (state === 'error') {
        clearQrExpirationInfo();
        setWhatsAppQrButtonState({ connected: false, hasQr: false });
        updateTopbar('error');
        if (whatsappStatus) {
            whatsappStatus.innerHTML = '<div class="w-2 h-2 rounded-full bg-red-500"></div><span class="text-xs font-medium text-slate-500">Erro de autenticação</span>';
        }
        if (panelStatus) panelStatus.textContent = 'Falha de autenticação';
        if (qrImage) {
            qrImage.classList.add('hidden');
            qrImage.style.display = 'none';
        }
        if (qrBlurFallback) qrBlurFallback.classList.add('hidden');
        if (qrMessage) {
            qrMessage.textContent = message || 'Falha na autenticação. Reconecte o WhatsApp.';
            qrMessage.className = 'text-sm text-red-600 font-medium text-center';
        }
        return;
    }

    clearQrExpirationInfo();
    setWhatsAppQrButtonState({ connected: false, hasQr: false });
    updateTopbar('disconnected');
    if (whatsappStatus) {
        whatsappStatus.innerHTML = '<div class="w-2 h-2 rounded-full bg-slate-300"></div><span class="text-xs font-medium text-slate-500">WhatsApp Desconectado</span>';
    }
    if (panelStatus) panelStatus.textContent = 'WhatsApp desconectado';
    if (qrImage) {
        qrImage.classList.add('hidden');
        qrImage.style.display = 'none';
    }
    if (qrBlurFallback) qrBlurFallback.classList.add('hidden');
    if (qrMessage) {
        qrMessage.textContent = message || 'Conecte para gerar um novo QR Code.';
        qrMessage.className = 'text-sm text-slate-600 font-medium text-center';
    }
    if (shouldNotifyDisconnection) {
        pushNotification({
            type: 'whatsapp_status',
            title: 'WhatsApp desconectado',
            body: message || 'A conexão do WhatsApp foi perdida. Reconecte para continuar.',
            priority: 'high'
        });
        showToast('warning', 'WhatsApp desconectado. Verifique a conexão.');
    }
}

function showWhatsAppReconnectPopup(payload = {}) {
    const popup = document.getElementById('whatsapp-reconnect-popup');
    if (!popup) return;
    const titleEl = document.getElementById('whatsapp-reconnect-popup-title');
    const bodyEl = document.getElementById('whatsapp-reconnect-popup-body');
    if (titleEl) titleEl.textContent = payload.title || 'Reconexao do WhatsApp';
    if (bodyEl) bodyEl.textContent = payload.body || 'O WhatsApp precisa de uma nova conexao para voltar a responder.';
    popup.classList.remove('hidden');
}

function hideWhatsAppReconnectPopup() {
    const popup = document.getElementById('whatsapp-reconnect-popup');
    if (popup) popup.classList.add('hidden');
}

function pushChatMessageNotification(data, phone) {
    if (String(data?.role || '').toLowerCase() !== 'user') return;
    const patientName = getPatientLabel(phone);
    const rawText = getLiveChatMessagePreview(data);
    const preview = rawText.length > 90 ? `${rawText.slice(0, 87)}...` : rawText;
    pushNotification({
        type: 'chat_message',
        title: 'Nova mensagem no chat',
        body: `${patientName}: ${preview || 'Mensagem recebida'}`,
        priority: 'medium'
    });
}

function pushAppointmentNotification(type, appointment = {}) {
    const patient = appointment.patientName || formatPhone(appointment.phone) || 'Paciente';
    const date = appointment.date || '-';
    const time = appointment.time || '-';
    if (type === 'appointment_created') {
        pushNotification({
            type: 'appointment_created',
            title: 'Novo agendamento',
            body: `${patient} - ${date} ${time}`,
            priority: 'medium'
        });
        return;
    }
    const status = String(appointment.status || 'Atualizado');
    pushNotification({
        type: 'appointment_updated',
        title: 'Consulta alterada',
        body: `${patient} - ${date} ${time} (${status})`,
        priority: 'medium'
    });
}

// === SOCKET.IO COM TENANT ===
socket.on('qr_code', (data) => {
    if (data.tenantId !== currentTenantId) return;
    if (getCurrentActorRole() !== 'chefe') return;
    
    console.log('QR Code recebido:', data.qrCode ? 'Sim' : 'Null');
    if (data.qrCode) {
        setWhatsAppConnectionUI('qr', {
            qrCode: data.qrCode,
            qrExpiresAt: data.qrExpiresAt || '',
            message: 'Escaneie o QR Code com o WhatsApp.'
        });
    }
});

socket.on('status', (data) => {
    if (data.tenantId !== currentTenantId) return;
    if (getCurrentActorRole() !== 'chefe') return;
    
    console.log('Status WhatsApp:', data.status);
    const normalizedStatus = String(data.status || '').toLowerCase();
    if (normalizedStatus === 'conectado') {
        setWhatsAppConnectionUI('connected', {
            message: 'WhatsApp conectado. QR protegido.'
        });
        return;
    }
    if (normalizedStatus.includes('aguardando') && normalizedStatus.includes('qr')) {
        setWhatsAppConnectionUI('qr', {
            qrExpiresAt: data.qrExpiresAt || '',
            message: 'Escaneie o QR Code com seu WhatsApp.'
        });
        return;
    }
    if (normalizedStatus === 'desconectado') {
        setWhatsAppConnectionUI('disconnected', {
            message: 'WhatsApp desconectado.'
        });
        return;
    }
    if (normalizedStatus.includes('falha') && normalizedStatus.includes('autent')) {
        setWhatsAppConnectionUI('error', {
            message: 'Falha na autenticação. Reinicie a conexão.'
        });
        return;
    }
    if (data.status === 'Falha na Autenticação') {
        setWhatsAppConnectionUI('error', {
            message: 'Falha na autenticação. Reinicie a conexão.'
        });
        return;
    }
    const qrMessage = document.getElementById('qr-message');
    const qrImage = document.getElementById('qr-image');
    const whatsappStatus = document.getElementById('whatsapp-status');
    
    if (qrMessage) {
        if (data.status === 'Conectado') {
            qrMessage.textContent = 'WhatsApp conectado e sincronizado!';
            qrMessage.className = 'text-sm text-emerald-600 font-medium';
            if (qrImage) qrImage.style.display = 'none';
            if (whatsappStatus) {
                whatsappStatus.innerHTML = '<div class="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></div><span class="text-xs font-medium text-slate-500">WhatsApp Conectado</span>';
            }
        } else if (data.status === 'Aguardando Leitura do QR') {
            qrMessage.textContent = 'Escaneie o QR Code com seu WhatsApp';
            qrMessage.className = 'text-sm text-amber-600 font-medium';
        } else if (data.status === 'Desconectado') {
            qrMessage.textContent = 'WhatsApp desconectado';
            qrMessage.className = 'text-sm text-red-600 font-medium';
            if (whatsappStatus) {
                whatsappStatus.innerHTML = '<div class="w-2 h-2 rounded-full bg-slate-300"></div><span class="text-xs font-medium text-slate-500">WhatsApp Desconectado</span>';
            }
        } else if (data.status === 'Falha na Autenticação') {
            qrMessage.textContent = 'Falha na autenticação - Reinicie a conexão';
            qrMessage.className = 'text-sm text-red-600 font-medium';
        }
    }
});

socket.on('appointment_created', (payload) => {
    if (payload?.tenantId !== currentTenantId) return;
    if (payload?.appointment && !appointmentBelongsToCurrentActor(payload.appointment)) return;
    if (payload?.appointment) {
        pushAppointmentNotification('appointment_created', payload.appointment);
    }
});

socket.on('appointment_updated', (payload) => {
    if (payload?.tenantId !== currentTenantId) return;
    if (payload?.appointment && !appointmentBelongsToCurrentActor(payload.appointment)) return;
    if (payload?.appointment) {
        pushAppointmentNotification('appointment_updated', payload.appointment);
    }
});

socket.on('new_message', (data) => {
    if (data.tenantId !== currentTenantId) return;

    console.log('Nova mensagem:', data);
    const phone = normalizeChatPhone(data.from);
    if (!chatHistory[phone]) {
        chatHistory[phone] = [];
    }
    chatHistory[phone].push({
        text: data.text,
        role: data.role,
        timestamp: data.timestamp || new Date().toISOString(),
        messageType: data.messageType || 'text',
        mediaUrl: data.mediaUrl || '',
        mimeType: data.mimeType || '',
        fileName: data.fileName || ''
    });

    // Atualiza cache de pacientes para converter número em nome no chat ao vivo.
    ensurePatientsForChat();

    if (currentChatUser === phone) {
        displayChat(phone);
    }
    updateChatList();
    pushChatMessageNotification(data, phone);
});
socket.on('init', (data) => {
    console.log('Dados iniciais recebidos:', data);
    if (data.tenantId !== currentTenantId) return;
    if (data.actor) {
        currentActor = {
            role: normalizeFrontendRole(data.actor.role || currentActor.role || window._session?.actorRole || 'chefe'),
            userId: data.actor.userId || currentActor.userId || null,
            userName: data.actor.userName || currentActor.userName || null,
            userEmail: data.actor.userEmail || currentActor.userEmail || null,
            dentistId: data.actor.dentistId || currentActor.dentistId || null,
            dentistName: data.actor.dentistName || currentActor.dentistName || null,
            permissions: currentActor.permissions || {}
        };
        const session = window._session || {};
        session.actorRole = currentActor.role;
        session.actorUserId = currentActor.userId;
        session.actorUserName = currentActor.userName;
        session.actorUserEmail = currentActor.userEmail;
        session.actorDentistId = currentActor.dentistId;
        session.actorDentistName = currentActor.dentistName;
        window._session = session;
        sessionStorage.setItem('zendoc_session', JSON.stringify(session));
        applyRoleVisibility();
    }
});

socket.on('stats', (stats) => {
    if (stats.tenantId !== currentTenantId) return;
    console.log('Estatésticas atualizadas:', stats);
    updateDashboardStats(stats);
});

socket.on('notification', (notification) => {
    console.log('Notificação:', notification);
    if (!isAdminSession() && notification?.tenantId !== currentTenantId) return;
    pushNotification({
        type: notification.type || 'system',
        title: notification.title || 'Nova notificacao',
        body: notification.body || '',
        createdAt: notification.timestamp || new Date().toISOString()
    });
    const toastText = [notification.title, notification.body].filter(Boolean).join(': ');
    if (toastText) showToast('info', toastText);
    if (notification?.type === 'whatsapp_reconnect_failed') {
        showWhatsAppReconnectPopup(notification);
    }
});

socket.on('whatsapp_reconnect_alert', (payload) => {
    if (payload?.tenantId !== currentTenantId) return;
    if (payload?.type === 'whatsapp_reconnect_failed') {
        showWhatsAppReconnectPopup(payload);
    }
});

socket.on('reviews:updated', (payload) => {
    if (isAdminSession()) return;
    if (payload?.tenantId && payload.tenantId !== currentTenantId) return;
    console.info('[reviews] Atualização recebida', payload);
    const tasks = [
        loadReviewsPage(true),
        loadCurrentActorReviewSummary()
    ];
    if (isReviewsPanelOpen) {
        tasks.push(loadReviewsPanelData());
    }
    if (Array.isArray(employees) && employees.length) {
        tasks.push((async () => {
            await loadEmployeeReviewSummaries();
            renderEmployeesList();
        })());
    }
    Promise.allSettled(tasks).catch(() => {});
});


// === UTILITÁRIOS DE TELEFONE ===
function formatPhone(raw) {
    if (!raw) return 'N/A';
    return raw.replace(/@c\.us$/, '').replace(/@.*$/, '');
}

function getPatientLabel(phone) {
    const clean = formatPhone(phone);
    const phoneDigits = normalizeChatPhone(clean);
    const patient = patients.find(p => normalizeChatPhone(p.phone) === phoneDigits);
    if (patient && patient.name) return patient.name;
    return clean;
}

function normalizeChatPhone(raw) {
    const s = String(raw || '').replace(/@c\.us$/, '').replace(/@.*$/, '');
    const digits = s.replace(/\D/g, '');
    return digits || s;
}

async function loadLiveChatData() {
    if (!currentTenantId) return;
    try {
        await ensurePatientsForChat();
        const response = await fetchWithTimeout(getApiUrl('/api/livechat/messages'), {
            headers: getApiHeaders()
        }, PANEL_FETCH_TIMEOUT_MS);
        const data = await response.json().catch(() => ({}));
        // FIX: se 403 por feature bloqueada, não mostra erro  seção já está oculta pelo sistema
        if (response.status === 403 && data.locked) return;
        if (!response.ok) throw new Error('Falha ao carregar conversas');
        chatRetentionHours = Number(data.retentionHours || 48);

        Object.keys(chatHistory).forEach(k => delete chatHistory[k]);
        Object.keys(chatHandoffState).forEach(k => delete chatHandoffState[k]);
        (data.conversations || []).forEach(conv => {
            const phone = normalizeChatPhone(conv.phone);
            chatHistory[phone] = (conv.messages || []).map(m => ({
                id: m.id,
                text: m.text,
                role: m.role,
                timestamp: m.timestamp,
                messageType: m.message_type || 'text',
                mediaUrl: m.media_url || '',
                mimeType: m.mime_type || '',
                fileName: m.file_name || ''
            }));
        });
        Object.entries(data.handoffs || {}).forEach(([phone, info]) => {
            chatHandoffState[normalizeChatPhone(phone)] = !!info?.active;
        });

        const retentionInput = document.getElementById('chat-retention-hours');
        if (retentionInput) retentionInput.value = chatRetentionHours;

        if (currentChatUser && !chatHistory[currentChatUser]) {
            currentChatUser = null;
            const chatMessages = document.getElementById('chat-messages');
            if (chatMessages) {
                chatMessages.innerHTML = '<p class="text-sm text-slate-500 text-center">Selecione uma conversa para visualizar</p>';
            }
        }

        updateChatList();
        if (currentChatUser) displayChat(currentChatUser);
    } catch (error) {
        console.error('Erro ao carregar chat ao vivo:', error);
    }
}

async function saveLiveChatRetention() {
    if (!currentTenantId) return;
    const retentionInput = document.getElementById('chat-retention-hours');
    const value = Number(retentionInput?.value || 48);
    const retentionHours = Math.max(1, Math.min(720, value));
    try {
        const response = await fetch('/api/livechat/config', {
            method: 'PUT',
            headers: getApiHeaders(),
            body: JSON.stringify({ retentionHours })
        });
        const data = await response.json().catch(() => ({}));
        // FIX: se 403 por feature bloqueada, não mostra erro  seção já está oculta pelo sistema
        if (response.status === 403 && data.locked) return;
        if (!response.ok) throw new Error('Falha ao salvar retenção');
        chatRetentionHours = retentionHours;
        if (retentionInput) retentionInput.value = retentionHours;
        showToast('success', `Retenção do chat atualizada para ${retentionHours}h`);
        await loadLiveChatData();
    } catch (error) {
        console.error('Erro ao salvar retenção:', error);
        showToast('error', 'Erro ao salvar retenção');
    }
}

function toggleChatSelection(phone, checked) {
    const key = normalizeChatPhone(phone);
    if (checked) selectedChats.add(key);
    else selectedChats.delete(key);
}

function clearSelectedChats() {
    selectedChats.clear();
    updateChatList();
}

function filterLiveChatList() {
    const input = document.getElementById('livechat-search');
    liveChatSearchQuery = (input?.value || '').trim().toLowerCase();
    updateChatList();
}

async function deleteSelectedChats() {
    if (!currentTenantId) return;
    if (!selectedChats.size) {
        showToast('info', 'Selecione ao menos uma conversa');
        return;
    }
    const ok = await openConfirmDialog({
        title: 'Apagar conversas',
        message: `Apagar ${selectedChats.size} conversa(s) selecionada(s)?`,
        confirmText: 'Apagar',
        tone: 'danger'
    });
    if (!ok) return;
    try {
        const response = await fetch('/api/livechat/messages', {
            method: 'DELETE',
            headers: getApiHeaders(),
            body: JSON.stringify({ phones: Array.from(selectedChats) })
        });
        const data = await response.json().catch(() => ({}));
        // FIX: se 403 por feature bloqueada, não mostra erro  seção já está oculta pelo sistema
        if (response.status === 403 && data.locked) return;
        if (!response.ok) throw new Error('Falha ao apagar conversas');
        selectedChats.clear();
        if (currentChatUser && !chatHistory[currentChatUser]) currentChatUser = null;
        showToast('success', 'Conversas selecionadas removidas');
        await loadLiveChatData();
    } catch (error) {
        console.error('Erro ao apagar conversas selecionadas:', error);
        showToast('error', 'Erro ao apagar conversas selecionadas');
    }
}

async function deleteAllChats() {
    if (!currentTenantId) return;
    const ok = await openConfirmDialog({
        title: 'Apagar todas as conversas',
        message: 'Apagar todas as conversas do chat ao vivo?',
        confirmText: 'Apagar',
        tone: 'danger'
    });
    if (!ok) return;
    try {
        const response = await fetch('/api/livechat/messages', {
            method: 'DELETE',
            headers: getApiHeaders(),
            body: JSON.stringify({})
        });
        const data = await response.json().catch(() => ({}));
        // FIX: se 403 por feature bloqueada, não mostra erro  seção já está oculta pelo sistema
        if (response.status === 403 && data.locked) return;
        if (!response.ok) throw new Error('Falha ao apagar tudo');
        selectedChats.clear();
        currentChatUser = null;
        showToast('success', 'Todas as conversas foram apagadas');
        await loadLiveChatData();
    } catch (error) {
        console.error('Erro ao apagar todas as conversas:', error);
        showToast('error', 'Erro ao apagar todas as conversas');
    }
}

// === CHAT AO VIVO (persistência no backend) ===
let chatRetentionHours = 48;
const selectedChats = new Set();
let liveChatSearchQuery = '';
const chatHandoffState = {};

// === ESTADO GLOBAL ===
let employees = [];
let appointments = [];
let patients = [];
let treatments = [];
let filesCatalog = [];
const fileDocumentsIndex = new Map();
let filePreviewRequestSeq = 0;
let currentActor = { role: 'chefe', userId: null, userName: null, userEmail: null, dentistId: null, dentistName: null, permissions: {} };
let currentChatUser = null;
let currentSectionId = 'home';
const UI_STATE_STORAGE_PREFIX = 'zendoc_ui_state';
const chatHistory = {};
let clinicData = {
    clinicInfo: { address: '', phone: '' },
    hours: {},
    employees: [],
    systemPrompt: ''
};
let clinicConfig = {
    appointmentInterval: 60,
    maxAppointmentsPerDay: 20,
    minAppointmentNotice: 30,
    services: [
        { id: 'svc-avaliacao', name: 'Avaliação', durationMin: 45, active: true },
        { id: 'svc-limpeza', name: 'Limpeza', durationMin: 45, active: true },
        { id: 'svc-restauracao', name: 'Restauracao', durationMin: 60, active: true },
        { id: 'svc-canal', name: 'Canal', durationMin: 90, active: true },
        { id: 'svc-extracao', name: 'Extracao', durationMin: 60, active: true },
        { id: 'svc-implante', name: 'Implante', durationMin: 120, active: true },
        { id: 'svc-ortodontia', name: 'Ortodontia', durationMin: 60, active: true },
        { id: 'svc-clareamento', name: 'Clareamento', durationMin: 60, active: true },
        { id: 'svc-manutencao', name: 'Manutencao', durationMin: 30, active: true }
    ]
};

let lastDashboardPayload = null;
let homeQuickSettingsRole = 'chefe';
let homeKpiPrefs = { order: [], hidden: [] };
let homeQuickSortableInstance = null;
const HOME_QUICK_ORDER_STORAGE_PREFIX = 'zendoc_home_quick_order_v1';

const HOME_QUICK_ROLE_LABELS = {
    chefe: 'Chefe / Clínica',
    dentista: 'Dentista',
    secretaria: 'Secretária'
};

const HOME_KPI_OPTIONS = [
    { id: 'resumo-dia', label: 'Consultas Hoje', description: 'Mostra o volume principal do dia logo ao entrar.' },
    { id: 'agenda-hoje', label: 'Próximas Consultas', description: 'Mantém a agenda imediata visível sem abrir a seção de Consultas.' },
    { id: 'pacientes-frios', label: 'Pacientes em Tratamento', description: 'Resume rapidamente quem ainda está em acompanhamento.' },
    { id: 'financeiro-mes', label: 'Retornos Pendentes', description: 'Ajuda a equipe a não perder retornos importantes.' }
];

const HOME_QUICK_WIDGET_LIBRARY = {
    chefe: [
        { id: 'operacao-hoje', label: 'Operação de hoje', description: 'Resumo imediato da operação do dia.' },
        { id: 'financeiro-periodo', label: 'Financeiro do período', description: 'Receita estratégica e dentistas com faturamento.' },
        { id: 'pacientes-oportunidade', label: 'Pacientes de oportunidade', description: 'Pacientes frios e foco comercial da clínica.' },
        { id: 'configuracao-clinica', label: 'Configuração da clínica', description: 'Acompanha o checklist inicial e leva direto para configurar.' }
    ],
    dentista: [
        { id: 'agenda-clinica', label: 'Agenda clínica', description: 'Consultas do dia e próximos atendimentos.' },
        { id: 'tratamentos-ativos', label: 'Tratamentos ativos', description: 'Pacientes em tratamento sob sua responsabilidade.' },
        { id: 'retornos-clinicos', label: 'Retornos clínicos', description: 'Acompanha retornos que ainda precisam de ação.' },
        { id: 'permissoes-operacionais', label: 'Permissões do perfil', description: 'Mostra rapidamente o que este perfil pode fazer.' }
    ],
    secretaria: [
        { id: 'agenda-secretaria', label: 'Agenda da recepção', description: 'Consultas de hoje e de amanhã para organizar o fluxo.' },
        { id: 'confirmacoes-pendentes', label: 'Confirmações pendentes', description: 'Mostra os pacientes aguardando confirmação.' },
        { id: 'pacientes-sem-retorno', label: 'Pacientes sem retorno', description: 'Lista rápida para reativação e lembretes.' },
        { id: 'permissoes-operacionais', label: 'Permissões do perfil', description: 'Atalhos autorizados para atendimento rápido.' }
    ]
};

const HOME_QUICK_ACTION_LIBRARY = {
    chefe: [
        { id: 'appointments', label: 'Agenda', icon: 'fa-calendar-check', section: 'appointments', description: 'Abrir a operação do dia.' },
        { id: 'patients', label: 'Pacientes', icon: 'fa-user-group', section: 'patients', description: 'Consultar histórico e relacionamento.' },
        { id: 'finance', label: 'Financeiro', icon: 'fa-wallet', section: 'finance', description: 'Ver receita, despesas e cobranças.' },
        { id: 'settings', label: 'Configurações', icon: 'fa-gear', section: 'clinic-config', description: 'Finalizar cadastros essenciais.' }
    ],
    dentista: [
        { id: 'appointments', label: 'Minha agenda', icon: 'fa-calendar-day', section: 'appointments', description: 'Consultar sua agenda clínica.' },
        { id: 'patients', label: 'Pacientes', icon: 'fa-user-group', section: 'patients', description: 'Abrir prontuários rapidamente.' },
        { id: 'treatments', label: 'Tratamentos', icon: 'fa-stethoscope', section: 'treatments', description: 'Entrar direto na execução clínica.' }
    ],
    secretaria: [
        { id: 'appointments', label: 'Confirmar agenda', icon: 'fa-calendar-check', section: 'appointments', description: 'Atender e confirmar rapidamente.' },
        { id: 'patients', label: 'Pacientes', icon: 'fa-address-book', section: 'patients', description: 'Consultar dados de contato.' },
        { id: 'livechat', label: 'Chat ao vivo', icon: 'fa-comments', section: 'livechat', description: 'Assumir atendimentos quando necessário.' },
        { id: 'reviews', label: 'Avaliações', icon: 'fa-star', section: 'reviews', description: 'Acompanhar QR e reputação da clínica.' }
    ]
};

function buildDefaultHomeQuickProfiles() {
    return {
        chefe: {
            widgets: ['operacao-hoje', 'financeiro-periodo', 'pacientes-oportunidade', 'configuracao-clinica'],
            actions: ['appointments', 'patients', 'finance', 'settings']
        },
        dentista: {
            widgets: ['agenda-clinica', 'tratamentos-ativos', 'retornos-clinicos', 'permissoes-operacionais'],
            actions: ['appointments', 'patients', 'treatments']
        },
        secretaria: {
            widgets: ['agenda-secretaria', 'confirmacoes-pendentes', 'pacientes-sem-retorno', 'permissoes-operacionais'],
            actions: ['appointments', 'patients', 'livechat', 'reviews']
        }
    };
}

function buildRolePermissionPreview(role) {
    const normalized = normalizeFrontendRole(role);
    const isChief = normalized === 'chefe';
    const isDentist = normalized === 'dentista';
    const isSecretary = normalized === 'secretaria';
    return {
        canManageSettings: isChief,
        canManageAI: isChief,
        canManageWhatsApp: isChief,
        canAccessLiveChat: isChief || isSecretary,
        canEditClinical: isChief || isDentist,
        canSchedule: isChief || isDentist || isSecretary,
        canManagePatients: isChief || isDentist || isSecretary
    };
}

function getPermissionChipDefinitions(role) {
    const normalized = normalizeFrontendRole(role);
    const permissions = buildRolePermissionPreview(normalized);
    const definitions = [];
    if (permissions.canSchedule) definitions.push({ icon: 'fa-calendar-check', label: 'Agenda rápida' });
    if (permissions.canManagePatients) definitions.push({ icon: 'fa-user-group', label: 'Pacientes' });
    if (permissions.canEditClinical) definitions.push({ icon: 'fa-notes-medical', label: 'Prontuário clínico' });
    if (permissions.canAccessLiveChat) definitions.push({ icon: 'fa-comments', label: 'Chat ao vivo' });
    if (permissions.canManageWhatsApp) definitions.push({ icon: 'fa-brands fa-whatsapp', label: 'WhatsApp' });
    if (permissions.canManageSettings) definitions.push({ icon: 'fa-gear', label: 'Configurações' });
    if (permissions.canManageAI) definitions.push({ icon: 'fa-robot', label: 'IA' });
    return definitions;
}

function normalizeHomeQuickProfiles(rawProfiles) {
    const defaults = buildDefaultHomeQuickProfiles();
    const source = rawProfiles && typeof rawProfiles === 'object' ? rawProfiles : {};
    const normalized = {};
    Object.keys(defaults).forEach((role) => {
        const roleWidgets = new Set((HOME_QUICK_WIDGET_LIBRARY[role] || []).map((item) => item.id));
        const roleActions = new Set((HOME_QUICK_ACTION_LIBRARY[role] || []).map((item) => item.id));
        const sourceRole = source[role] && typeof source[role] === 'object' ? source[role] : {};
        normalized[role] = {
            widgets: Array.isArray(sourceRole.widgets)
                ? sourceRole.widgets.filter((item) => roleWidgets.has(item))
                : [...defaults[role].widgets],
            actions: Array.isArray(sourceRole.actions)
                ? sourceRole.actions.filter((item) => roleActions.has(item))
                : [...defaults[role].actions]
        };
        if (!normalized[role].widgets.length) normalized[role].widgets = [...defaults[role].widgets];
        if (!normalized[role].actions.length) normalized[role].actions = [...defaults[role].actions];
    });
    return normalized;
}

function getHomeQuickAccessConfig() {
    const raw = clinicConfig?.homeQuickAccess;
    return {
        savedAt: raw?.savedAt || null,
        profiles: normalizeHomeQuickProfiles(raw?.profiles)
    };
}

function getHomeQuickProfile(role) {
    const profiles = getHomeQuickAccessConfig().profiles;
    return profiles[normalizeFrontendRole(role)] || profiles.chefe;
}

function getHomeQuickOrderStorageKey(role) {
    const tenantId = currentTenantId || 'global';
    return `${HOME_QUICK_ORDER_STORAGE_PREFIX}:${tenantId}:${normalizeFrontendRole(role)}`;
}

function readHomeQuickOrder(role, fallback = []) {
    const key = getHomeQuickOrderStorageKey(role);
    try {
        const raw = JSON.parse(localStorage.getItem(key) || '[]');
        if (!Array.isArray(raw) || !raw.length) return [...fallback];
        const allowed = new Set(fallback);
        const ordered = raw.filter((item) => allowed.has(item));
        fallback.forEach((item) => {
            if (!ordered.includes(item)) ordered.push(item);
        });
        return ordered;
    } catch (_) {
        return [...fallback];
    }
}

function writeHomeQuickOrder(role, orderedIds) {
    localStorage.setItem(getHomeQuickOrderStorageKey(role), JSON.stringify(Array.isArray(orderedIds) ? orderedIds : []));
}

function getHomeQuickWidgetDefinition(role, widgetId) {
    return (HOME_QUICK_WIDGET_LIBRARY[normalizeFrontendRole(role)] || []).find((item) => item.id === widgetId) || null;
}

function getHomeQuickActionDefinition(role, actionId) {
    return (HOME_QUICK_ACTION_LIBRARY[normalizeFrontendRole(role)] || []).find((item) => item.id === actionId) || null;
}

function canUseHomeQuickAction(role, actionId) {
    const action = getHomeQuickActionDefinition(role, actionId);
    if (!action) return false;
    return getAllowedSectionsByRole(role).includes(action.section);
}

function formatHomeQuickMoney(value) {
    return Number(value || 0).toLocaleString('pt-BR', {
        style: 'currency',
        currency: 'BRL'
    });
}

function getOnboardingSnapshot() {
    if (window.Onboarding && typeof window.Onboarding.getState === 'function') {
        return window.Onboarding.getState();
    }
    return null;
}

function renderHomeQuickActions(role, actionIds) {
    const actions = actionIds
        .map((actionId) => getHomeQuickActionDefinition(role, actionId))
        .filter((action) => action && canUseHomeQuickAction(role, action.id));
    if (!actions.length) return '';
    return `
        <div class="home-quick-card__actions">
            ${actions.map((action) => `
                <button type="button" class="home-quick-action" onclick="showSection('${action.section}')">
                    <i class="fa-solid ${action.icon}"></i>${escapeHtml(action.label)}
                </button>
            `).join('')}
        </div>
    `;
}

function renderPermissionChips(role) {
    const chips = getPermissionChipDefinitions(role);
    if (!chips.length) return '<p class="home-quick-card__meta">Sem permissões rápidas configuradas para este perfil.</p>';
    return `
        <div class="home-quick-card__chips">
            ${chips.map((chip) => `
                <span class="home-quick-chip"><i class="${chip.icon}"></i>${escapeHtml(chip.label)}</span>
            `).join('')}
        </div>
    `;
}

function buildHomeQuickList(items, formatter, emptyMessage) {
    if (!Array.isArray(items) || !items.length) {
        return `<p class="home-quick-card__meta">${escapeHtml(emptyMessage || 'Nada pendente agora. O fluxo está organizado.')}</p>`;
    }
    return `
        <div class="home-quick-card__list">
            ${items.slice(0, 3).map((item) => formatter(item)).join('')}
        </div>
    `;
}

function buildHomeQuickWidgetCard(role, widgetId, payload, actionIds) {
    const roleDashboard = payload?.roleDashboard || {};
    const metrics = payload?.metrics || {};
    const onboarding = getOnboardingSnapshot();
    const widget = getHomeQuickWidgetDefinition(role, widgetId);
    if (!widget) return '';
    const normalizedRole = normalizeFrontendRole(role);
    const iconMap = {
        'operacao-hoje': 'fa-sun',
        'financeiro-periodo': 'fa-wallet',
        'pacientes-oportunidade': 'fa-bullseye',
        'configuracao-clinica': 'fa-screwdriver-wrench',
        'agenda-clinica': 'fa-calendar-day',
        'tratamentos-ativos': 'fa-heart-pulse',
        'retornos-clinicos': 'fa-arrows-rotate',
        'agenda-secretaria': 'fa-clipboard-list',
        'confirmacoes-pendentes': 'fa-phone-volume',
        'pacientes-sem-retorno': 'fa-user-clock',
        'permissoes-operacionais': 'fa-shield-halved'
    };
    let value = '0';
    let caption = widget.description;
    let body = '';

    switch (widgetId) {
        case 'operacao-hoje':
            value = String(metrics?.appointments?.today || 0);
            caption = 'Consultas ativas hoje';
            body = buildHomeQuickList((payload?.upcomingAppointments || []).slice(0, 3), (item) => `
                <div class="home-quick-card__list-item">
                    <div>
                        <strong>${escapeHtml(item.patientName || 'Paciente')}</strong>
                        <span>${escapeHtml(item.time || '--:--')} • ${escapeHtml(item.procedure || 'Consulta')}</span>
                    </div>
                    <span>${escapeHtml(item.doctor || 'Equipe')}</span>
                </div>
            `, 'Sua agenda está limpa por enquanto.');
            break;
        case 'financeiro-periodo':
            value = formatHomeQuickMoney(metrics?.report?.faturamentoPeriodo || 0);
            caption = 'Faturamento do período atual';
            body = `
                <p class="home-quick-card__meta">Dentistas faturando: <strong>${Number(metrics?.report?.dentistasFaturando || 0)}</strong></p>
                <p class="home-quick-card__meta">Procedimentos realizados: <strong>${Number(metrics?.report?.procedimentosRealizados || 0)}</strong></p>
                ${renderHomeQuickActions(normalizedRole, actionIds)}
            `;
            break;
        case 'pacientes-oportunidade': {
            const coldPatients = roleDashboard?.listas?.pacientes_frios || [];
            value = String(roleDashboard?.cards?.retornos_pendentes || coldPatients.length || 0);
            caption = 'Pacientes frios e retornos em atenção';
            body = buildHomeQuickList(coldPatients, (item) => `
                <div class="home-quick-card__list-item">
                    <div>
                        <strong>${escapeHtml(item.nome || item.name || 'Paciente')}</strong>
                        <span>${escapeHtml(item.ultimo_atendimento || item.lastVisit || 'Sem atendimento recente')}</span>
                    </div>
                    <span>${escapeHtml(item.telefone || item.phone || '')}</span>
                </div>
            `, 'Nenhum paciente frio apareceu neste recorte.');
            break;
        }
        case 'configuracao-clinica': {
            const pending = Number(onboarding?.pendingCount || 0);
            value = pending ? String(pending) : 'OK';
            caption = onboarding?.complete ? 'Clínica pronta para uso' : 'Checklist inicial da clínica';
            body = onboarding?.complete
                ? '<p class="home-quick-card__meta">Tudo configurado. Sua operação está pronta para trabalhar sem travas.</p>'
                : `<p class="home-quick-card__meta">${pending} etapa${pending === 1 ? '' : 's'} ainda precisa${pending === 1 ? '' : 'm'} de atenção.</p>`;
            body += `
                <div class="home-quick-card__actions">
                    <button type="button" class="home-quick-action" onclick="showSection('settings')">
                        <i class="fa-solid fa-gear"></i>Configurações
                    </button>
                    <button type="button" class="home-quick-action" onclick="window.Onboarding && window.Onboarding.openGuide && window.Onboarding.openGuide()">
                        <i class="fa-solid fa-wand-magic-sparkles"></i>Configurar
                    </button>
                </div>
            `;
            break;
        }
        case 'agenda-clinica':
            value = String(roleDashboard?.cards?.consultas_hoje || 0);
            caption = 'Consultas do seu dia';
            body = buildHomeQuickList(roleDashboard?.listas?.proximas_consultas_dia || [], (item) => `
                <div class="home-quick-card__list-item">
                    <div>
                        <strong>${escapeHtml(item.patientName || 'Paciente')}</strong>
                        <span>${escapeHtml(item.time || '--:--')} • ${escapeHtml(item.procedure || 'Consulta')}</span>
                    </div>
                    <span>${escapeHtml(item.status || 'Hoje')}</span>
                </div>
            `, 'Sem consultas marcadas para hoje.');
            break;
        case 'tratamentos-ativos':
            value = String(roleDashboard?.cards?.pacientes_em_tratamento || 0);
            caption = 'Pacientes em tratamento ativo';
            body = buildHomeQuickList(roleDashboard?.listas?.pacientes_tratamento_ativo || [], (item) => `
                <div class="home-quick-card__list-item">
                    <div>
                        <strong>${escapeHtml(item.name || 'Paciente')}</strong>
                        <span>${escapeHtml(item.phone || 'Sem telefone')}</span>
                    </div>
                    <span>Ativo</span>
                </div>
            `, 'Nenhum tratamento ativo no momento.');
            break;
        case 'retornos-clinicos':
            value = String(roleDashboard?.cards?.retornos_pendentes || 0);
            caption = 'Retornos ainda aguardando ação';
            body = `
                <p class="home-quick-card__meta">Taxa de comparecimento: <strong>${escapeHtml(roleDashboard?.cards?.taxa_comparecimento || '0%')}</strong></p>
                ${renderHomeQuickActions(normalizedRole, actionIds)}
            `;
            break;
        case 'agenda-secretaria':
            value = String(roleDashboard?.cards?.consultas_hoje || 0);
            caption = 'Atendimentos esperados hoje';
            body = `
                <p class="home-quick-card__meta">Consultas amanhã: <strong>${Number(roleDashboard?.cards?.consultas_amanha || 0)}</strong></p>
                ${renderHomeQuickActions(normalizedRole, actionIds)}
            `;
            break;
        case 'confirmacoes-pendentes':
            value = String(roleDashboard?.cards?.aguardando_confirmacao || 0);
            caption = 'Pacientes aguardando confirmação';
            body = buildHomeQuickList(roleDashboard?.listas?.pendentes_confirmacao || [], (item) => `
                <div class="home-quick-card__list-item">
                    <div>
                        <strong>${escapeHtml(item.patientName || 'Paciente')}</strong>
                        <span>${escapeHtml(item.date || '')} • ${escapeHtml(item.time || '--:--')}</span>
                    </div>
                    <span>${escapeHtml(item.phone || '')}</span>
                </div>
            `, 'Nenhuma confirmação pendente agora.');
            break;
        case 'pacientes-sem-retorno': {
            const rows = roleDashboard?.listas?.pacientes_sem_retorno_6m || [];
            value = String(rows.length || 0);
            caption = 'Pacientes para reativação';
            body = buildHomeQuickList(rows, (item) => `
                <div class="home-quick-card__list-item">
                    <div>
                        <strong>${escapeHtml(item.nome || item.name || 'Paciente')}</strong>
                        <span>${escapeHtml(item.ultimo_atendimento || item.lastVisit || 'Sem retorno recente')}</span>
                    </div>
                    <span>${escapeHtml(item.telefone || item.phone || '')}</span>
                </div>
            `, 'Nenhum paciente frio apareceu nesse período.');
            break;
        }
        case 'permissoes-operacionais':
            value = normalizedRole === 'dentista' ? 'Perfil' : 'Pronto';
            caption = 'Atalhos e permissões deste perfil';
            body = `
                ${renderPermissionChips(normalizedRole)}
                ${renderHomeQuickActions(normalizedRole, actionIds)}
            `;
            break;
        default:
            body = '<p class="home-quick-card__meta">Esse card ainda não possui conteúdo configurado.</p>';
            break;
    }

    return `
        <article class="home-quick-card" data-home-quick-widget="${widget.id}">
            <div class="home-quick-card__header">
                <div>
                    <div class="home-quick-card__title">${escapeHtml(widget.label)}</div>
                    <div class="home-quick-card__caption">${escapeHtml(caption)}</div>
                </div>
                <div class="flex items-center gap-2">
                    <button type="button" class="home-quick-card__drag" title="Mover card" aria-label="Mover card">
                        <i class="fa-solid fa-grip-vertical"></i>
                    </button>
                    <div class="home-quick-card__icon"><i class="fa-solid ${iconMap[widgetId] || 'fa-bolt'}"></i></div>
                </div>
            </div>
            <div class="home-quick-card__value">${escapeHtml(String(value))}</div>
            ${body}
        </article>
    `;
}

function initHomeQuickSortable(role) {
    const grid = document.getElementById('home-quick-grid-board');
    if (!grid || typeof Sortable === 'undefined') return;
    if (homeQuickSortableInstance) {
        homeQuickSortableInstance.destroy();
        homeQuickSortableInstance = null;
    }
    homeQuickSortableInstance = Sortable.create(grid, {
        animation: 150,
        handle: '.home-quick-card__drag',
        draggable: '.home-quick-card',
        ghostClass: 'widget-card--ghost',
        onEnd: () => {
            const order = Array.from(grid.querySelectorAll('[data-home-quick-widget]'))
                .map((card) => card.getAttribute('data-home-quick-widget'))
                .filter(Boolean);
            writeHomeQuickOrder(role, order);
        }
    });
}

function renderHomeQuickBoard(payload = lastDashboardPayload) {
    const host = document.getElementById('home-quick-start');
    if (!host) return;
    const role = normalizeFrontendRole(getCurrentActorRole());
    const profile = getHomeQuickProfile(role);
    const actions = (profile.actions || []).filter((actionId) => canUseHomeQuickAction(role, actionId));
    if (!payload || !payload.roleDashboard) {
        host.innerHTML = `
            <div class="home-quick-shell">
                <div class="home-quick-shell__header">
                    <div>
                        <div class="home-quick-shell__eyebrow">Início rápido</div>
                        <div class="home-quick-shell__title">Preparando seu painel personalizado</div>
                        <div class="home-quick-shell__subtitle">Assim que os dados da clínica carregarem, esse espaço mostra atalhos rápidos para ${HOME_QUICK_ROLE_LABELS[role] || 'sua equipe'}.</div>
                    </div>
                </div>
                <div class="home-quick-grid">
                    <article class="home-quick-card"><div class="skeleton h-5 w-36 rounded bg-slate-200"></div><div class="skeleton h-10 w-24 rounded bg-slate-200"></div><div class="skeleton h-24 w-full rounded bg-slate-200"></div></article>
                    <article class="home-quick-card"><div class="skeleton h-5 w-40 rounded bg-slate-200"></div><div class="skeleton h-10 w-20 rounded bg-slate-200"></div><div class="skeleton h-24 w-full rounded bg-slate-200"></div></article>
                    <article class="home-quick-card"><div class="skeleton h-5 w-32 rounded bg-slate-200"></div><div class="skeleton h-10 w-24 rounded bg-slate-200"></div><div class="skeleton h-24 w-full rounded bg-slate-200"></div></article>
                </div>
            </div>
        `;
        return;
    }

    const orderedWidgets = readHomeQuickOrder(role, profile.widgets || []);
    const cards = orderedWidgets
        .map((widgetId) => buildHomeQuickWidgetCard(role, widgetId, payload, actions))
        .filter(Boolean)
        .join('');
    const countSummary = role === 'dentista'
        ? `${Number(payload?.roleDashboard?.cards?.consultas_hoje || 0)} consulta(s) hoje`
        : role === 'secretaria'
            ? `${Number(payload?.roleDashboard?.cards?.aguardando_confirmacao || 0)} confirmação(ões) pendente(s)`
            : `${Number(payload?.metrics?.appointments?.today || 0)} atendimento(s) no dia`;

    host.innerHTML = `
        <div class="home-quick-shell">
            <div class="home-quick-shell__header">
                <div>
                    <div class="home-quick-shell__eyebrow">Início rápido</div>
                    <div class="home-quick-shell__title">${HOME_QUICK_ROLE_LABELS[role] || 'Painel rápido'} para ganhar tempo</div>
                    <div class="home-quick-shell__subtitle">Um bloco pensado para ${HOME_QUICK_ROLE_LABELS[role] || 'sua rotina'} abrir o essencial em poucos cliques durante o atendimento.</div>
                </div>
                <div class="home-quick-shell__role">
                    <i class="fa-solid fa-bolt"></i>
                    <span>${escapeHtml(countSummary)}</span>
                </div>
            </div>
            <div id="home-quick-grid-board" class="home-quick-grid">${cards}</div>
        </div>
    `;
    initHomeQuickSortable(role);
}

async function loadHomeKpiPrefs() {
    if (!currentTenantId) return homeKpiPrefs;
    try {
        const response = await fetch('/api/user/dashboard-prefs', {
            headers: getApiHeaders()
        });
        if (!response.ok) return homeKpiPrefs;
        const data = await response.json().catch(() => ({}));
        homeKpiPrefs = {
            order: Array.isArray(data.order) ? data.order : [],
            hidden: Array.isArray(data.hidden) ? data.hidden : []
        };
    } catch (_) {}
    return homeKpiPrefs;
}

async function saveHomeKpiPrefs(nextPrefs) {
    if (!currentTenantId) return false;
    const payload = {
        order: Array.isArray(nextPrefs?.order) ? nextPrefs.order : (homeKpiPrefs.order || []),
        hidden: Array.isArray(nextPrefs?.hidden) ? nextPrefs.hidden : (homeKpiPrefs.hidden || [])
    };
    try {
        const response = await fetch('/api/user/dashboard-prefs', {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify(payload)
        });
        if (!response.ok) throw new Error('Falha ao salvar cards do Início');
        homeKpiPrefs = payload;
        return true;
    } catch (error) {
        console.error('Erro ao salvar preferências do Início:', error);
        showToast('error', 'Não foi possível atualizar os cards do Início');
        return false;
    }
}

function rerenderHomeKpiGrid() {
    const container = document.getElementById('home-kpi-grid');
    if (!container || !window.DashboardGrid) return;
    window.DashboardGrid.renderDashboardGrid(container);
}

function renderHomeKpiSettings() {
    const panel = document.getElementById('settings-home-kpi-panel');
    if (!panel) return;
    const hiddenSet = new Set(homeKpiPrefs.hidden || []);
    panel.innerHTML = `
        <div class="settings-home-box">
            <h4>Restaurar cards fechados com X</h4>
            <p>Esses cards são pessoais do usuário logado. Se algum foi fechado no Início, reative aqui com um clique.</p>
            <div class="settings-home-options">
                ${HOME_KPI_OPTIONS.map((item) => `
                    <label class="settings-home-option">
                        <input type="checkbox" data-home-kpi-id="${item.id}" ${hiddenSet.has(item.id) ? '' : 'checked'}>
                        <div>
                            <strong>${escapeHtml(item.label)}</strong>
                            <span>${escapeHtml(item.description)}</span>
                        </div>
                    </label>
                `).join('')}
            </div>
            <div class="settings-home-actions">
                <button id="settings-home-kpi-restore" type="button" class="px-4 py-2 rounded-xl border border-slate-300 text-slate-700 hover:bg-slate-50 transition-colors text-sm font-semibold">
                    <i class="fa-solid fa-eye mr-2"></i>Mostrar todos
                </button>
            </div>
        </div>
    `;
    panel.querySelectorAll('[data-home-kpi-id]').forEach((checkbox) => {
        checkbox.addEventListener('change', async (event) => {
            const widgetId = event.currentTarget.getAttribute('data-home-kpi-id');
            const nextHidden = new Set(homeKpiPrefs.hidden || []);
            if (event.currentTarget.checked) nextHidden.delete(widgetId);
            else nextHidden.add(widgetId);
            const saved = await saveHomeKpiPrefs({
                ...homeKpiPrefs,
                hidden: [...nextHidden]
            });
            if (saved) {
                rerenderHomeKpiGrid();
                showToast('success', 'Cards do Início atualizados');
            }
        });
    });
    const restoreBtn = document.getElementById('settings-home-kpi-restore');
    if (restoreBtn) {
        restoreBtn.addEventListener('click', async () => {
            const saved = await saveHomeKpiPrefs({
                ...homeKpiPrefs,
                hidden: []
            });
            if (saved) {
                renderHomeKpiSettings();
                rerenderHomeKpiGrid();
                showToast('success', 'Todos os cards do Início foram restaurados');
            }
        });
    }
}

function renderHomeQuickSettingsPanel() {
    const panel = document.getElementById('settings-home-quick-panel');
    const helper = document.getElementById('settings-home-role-helper');
    if (!panel) return;
    const normalizedRole = normalizeFrontendRole(homeQuickSettingsRole);
    const config = getHomeQuickAccessConfig();
    const profile = config.profiles[normalizedRole] || config.profiles.chefe;
    const widgets = HOME_QUICK_WIDGET_LIBRARY[normalizedRole] || [];
    const actions = HOME_QUICK_ACTION_LIBRARY[normalizedRole] || [];
    const multiUserLocked = (normalizedRole === 'dentista' || normalizedRole === 'secretaria') && currentFeatures.multiUsuarios === false;

    panel.innerHTML = `
        <div class="settings-home-box">
            <h4>Informações rápidas</h4>
            <p>Escolha quais blocos aparecem logo no topo do menu Início para ${HOME_QUICK_ROLE_LABELS[normalizedRole] || 'este perfil'}.</p>
            <div class="settings-home-options">
                ${widgets.map((widget) => `
                    <label class="settings-home-option">
                        <input type="checkbox" data-home-quick-widget="${widget.id}" ${profile.widgets.includes(widget.id) ? 'checked' : ''}>
                        <div>
                            <strong>${escapeHtml(widget.label)}</strong>
                            <span>${escapeHtml(widget.description)}</span>
                        </div>
                    </label>
                `).join('')}
            </div>
        </div>
        <div class="settings-home-box">
            <h4>Atalhos permitidos no Início</h4>
            <p>Esses atalhos ficam visíveis no bloco rápido para acelerar o atendimento sem abrir menus desnecessários.</p>
            <div class="settings-home-options">
                ${actions.map((action) => {
                    const allowedByPlan = canUseHomeQuickAction(normalizedRole, action.id);
                    const checked = profile.actions.includes(action.id) && allowedByPlan;
                    return `
                        <label class="settings-home-option ${allowedByPlan ? '' : 'opacity-60'}">
                            <input type="checkbox" data-home-quick-action="${action.id}" ${checked ? 'checked' : ''} ${allowedByPlan ? '' : 'disabled'}>
                            <div>
                                <strong>${escapeHtml(action.label)}</strong>
                                <span>${escapeHtml(allowedByPlan ? action.description : 'Indisponível para este plano ou perfil no momento.')}</span>
                            </div>
                        </label>
                    `;
                }).join('')}
            </div>
        </div>
    `;

    if (helper) {
        helper.textContent = multiUserLocked
            ? 'Os perfis Dentista e Secretária já podem ser preparados aqui, mas novas contas multiusuário dependem do plano com Multiusuários habilitado.'
            : 'As escolhas salvas aqui definem o padrão rápido de cada perfil. Os cards com X continuam sendo pessoais de cada usuário e podem ser restaurados logo abaixo.';
    }
}

function bindHomeQuickSettingsEvents() {
    const tabs = document.getElementById('settings-home-role-tabs');
    const saveBtn = document.getElementById('settings-home-save-btn');
    const resetBtn = document.getElementById('settings-home-reset-btn');
    if (tabs && tabs.dataset.bound !== '1') {
        tabs.dataset.bound = '1';
        tabs.addEventListener('click', (event) => {
            const button = event.target.closest('[data-home-quick-role]');
            if (!button) return;
            homeQuickSettingsRole = normalizeFrontendRole(button.getAttribute('data-home-quick-role'));
            renderHomeQuickSettings();
        });
    }
    if (saveBtn && saveBtn.dataset.bound !== '1') {
        saveBtn.dataset.bound = '1';
        saveBtn.addEventListener('click', saveHomeQuickConfig);
    }
    if (resetBtn && resetBtn.dataset.bound !== '1') {
        resetBtn.dataset.bound = '1';
        resetBtn.addEventListener('click', resetHomeQuickConfig);
    }
}

function renderHomeQuickSettings() {
    const tabs = document.getElementById('settings-home-role-tabs');
    const panel = document.getElementById('settings-home-quick-panel');
    if (!tabs || !panel) return;
    const roles = ['chefe', 'dentista', 'secretaria'];
    if (!roles.includes(homeQuickSettingsRole)) homeQuickSettingsRole = 'chefe';
    tabs.innerHTML = roles.map((role) => `
        <button type="button" class="settings-role-tab ${homeQuickSettingsRole === role ? 'is-active' : ''}" data-home-quick-role="${role}">
            ${escapeHtml(HOME_QUICK_ROLE_LABELS[role])}
        </button>
    `).join('');
    renderHomeQuickSettingsPanel();
    renderHomeKpiSettings();
    bindHomeQuickSettingsEvents();
}

async function saveHomeQuickConfig() {
    if (!currentTenantId) return;
    if (getCurrentActorRole() !== 'chefe') {
        showToast('error', 'Apenas o Chefe pode alterar o Início Rápido');
        return;
    }
    const current = getHomeQuickAccessConfig();
    const profile = {
        widgets: [...new Set(Array.from(document.querySelectorAll('[data-home-quick-widget]:checked')).map((input) => input.getAttribute('data-home-quick-widget')))],
        actions: [...new Set(Array.from(document.querySelectorAll('[data-home-quick-action]:checked')).map((input) => input.getAttribute('data-home-quick-action')))]
    };
    if (!profile.widgets.length) {
        showToast('error', 'Selecione pelo menos um bloco para o Início');
        return;
    }
    if (!profile.actions.length) {
        showToast('error', 'Selecione pelo menos um atalho rápido');
        return;
    }
    current.profiles[homeQuickSettingsRole] = profile;
    clinicConfig.homeQuickAccess = {
        savedAt: new Date().toISOString(),
        profiles: current.profiles
    };
    try {
        const payload = {
            ...clinicConfig,
            homeQuickAccess: clinicConfig.homeQuickAccess
        };
        const response = await fetch('/api/config', {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify(payload)
        });
        if (!response.ok) throw new Error('Falha ao salvar o Início Rápido');
        const data = await response.json().catch(() => ({}));
        clinicConfig = data.config || payload;
        renderHomeQuickSettings();
        renderHomeQuickBoard(lastDashboardPayload);
        if (window.Onboarding && typeof window.Onboarding.refreshStatus === 'function') {
            window.Onboarding.refreshStatus();
        }
        showToast('success', 'Início Rápido salvo com sucesso');
    } catch (error) {
        console.error('Erro ao salvar Início Rápido:', error);
        showToast('error', 'Erro ao salvar o Início Rápido');
    }
}

async function resetHomeQuickConfig() {
    if (!currentTenantId) return;
    if (getCurrentActorRole() !== 'chefe') {
        showToast('error', 'Apenas o Chefe pode redefinir o Início Rápido');
        return;
    }
    clinicConfig.homeQuickAccess = {
        savedAt: new Date().toISOString(),
        profiles: buildDefaultHomeQuickProfiles()
    };
    try {
        const payload = {
            ...clinicConfig,
            homeQuickAccess: clinicConfig.homeQuickAccess
        };
        const response = await fetch('/api/config', {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify(payload)
        });
        if (!response.ok) throw new Error('Falha ao restaurar o Início Rápido');
        const data = await response.json().catch(() => ({}));
        clinicConfig = data.config || payload;
        renderHomeQuickSettings();
        renderHomeQuickBoard(lastDashboardPayload);
        if (window.Onboarding && typeof window.Onboarding.refreshStatus === 'function') {
            window.Onboarding.refreshStatus();
        }
        showToast('success', 'Padrão do Início Rápido restaurado');
    } catch (error) {
        console.error('Erro ao restaurar Início Rápido:', error);
        showToast('error', 'Erro ao restaurar o Início Rápido');
    }
}

let appointmentSearchTimeout;
let currentAppointmentFilter = {
    query: '',
    status: 'all',
    date: '',
    doctor: 'all'
};

let isLoadingPatients = false;
let lastPatientsLoadTime = 0;
const PATIENTS_CACHE_DURATION = 30000;
let pendingExportType = null;
window.patientDocumentsState = {
    patientId: null,
    page: 1,
    pageSize: 10,
    total: 0,
    categoria: ''
};
window.filePreviewState = {
    patientId: null,
    fileId: null,
    blobUrl: null,
    mimeType: '',
    fileName: ''
};
window.currentViewingPatientId = null;
window.currentViewingOdontogramEntries = [];
window.currentSelectedTooth = null;
window.currentViewingPatientPhone = null;

function createEmptyPatientProfileState() {
    return {
        patientId: null,
        patientPhone: null,
        patient: null,
        activeTab: 'profile',
        loadedTabs: {},
        isLoading: false,
        clinicalData: null,
        clinicalPromise: null,
        financeData: null,
        financePromise: null,
        documentsLoaded: false,
        documentsCache: null,
        editingEvolutionId: '',
        filters: {
            treatmentStatus: 'all',
            evolutionStatus: 'all',
            historyStatus: 'all'
        }
    };
}

window.patientProfileState = createEmptyPatientProfileState();

async function ensurePatientsForChat(force = false) {
    if (!currentTenantId) return;
    const now = Date.now();
    if (!force && patients.length && (now - lastPatientsLoadTime) < PATIENTS_CACHE_DURATION) return;
    try {
        const response = await fetchWithTimeout(getApiUrl('/api/patients'), {
            headers: getApiHeaders()
        }, PANEL_FETCH_TIMEOUT_MS);
        if (response.ok) {
            patients = await response.json();
            lastPatientsLoadTime = now;
        }
    } catch (error) {
        console.error('Erro ao sincronizar pacientes para chat:', error);
    }
}

// === WHATSAPP CONNECTION ===
async function connectWhatsApp() {
    return generateWhatsAppQrCode();
}

function setWhatsAppQrButtonState(options = {}) {
    const button = document.getElementById('qr-generate-button');
    if (!button) return;
    const busy = options.busy === true;
    const connected = options.connected === true;
    const hasQr = options.hasQr === true;
    button.disabled = busy || connected;
    if (busy) {
        button.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>Gerando QR Code...';
        return;
    }
    if (connected) {
        button.innerHTML = '<i class="fa-solid fa-check"></i>WhatsApp conectado';
        return;
    }
    button.innerHTML = hasQr
        ? '<i class="fa-solid fa-rotate"></i>Gerar novo QR Code'
        : '<i class="fa-solid fa-qrcode"></i>Gerar QR Code';
}

async function generateWhatsAppQrCode() {
    if (!currentTenantId) {
        showToast('error', 'Selecione uma conta primeiro');
        return;
    }
    if (getCurrentActorRole() !== 'chefe') {
        showToast('error', 'Apenas o Chefe pode conectar o WhatsApp');
        return;
    }
    if (isGeneratingWhatsAppQr) return;
    
    try {
        isGeneratingWhatsAppQr = true;
        setWhatsAppQrButtonState({ busy: true });
        const response = await fetchWithTimeout('/api/whatsapp/generate-qr', {
            method: 'POST',
            headers: getApiHeaders()
        }, PANEL_FETCH_TIMEOUT_MS);
        
        if (response.ok) {
            const data = await response.json();
            currentTenantWhatsAppConfigured = true;
            window.currentTenantWhatsAppConfigured = true;
            if (data.actor) {
                currentActor = {
                    role: normalizeFrontendRole(data.actor.role || currentActor.role),
                    userId: data.actor.userId || currentActor.userId || null,
                    userName: data.actor.userName || currentActor.userName || null,
                    userEmail: data.actor.userEmail || currentActor.userEmail || null,
                    dentistId: data.actor.dentistId || null,
                    dentistName: data.actor.dentistName || null,
                    permissions: data.actor.permissions || currentActor.permissions || {}
                };
                const session = window._session || {};
                session.actorRole = currentActor.role;
                session.actorUserId = currentActor.userId;
                session.actorUserName = currentActor.userName;
                session.actorUserEmail = currentActor.userEmail;
                session.actorDentistId = currentActor.dentistId;
                session.actorDentistName = currentActor.dentistName;
                session.actorPermissions = currentActor.permissions || {};
                window._session = session;
                sessionStorage.setItem('zendoc_session', JSON.stringify(session));
                applyRoleVisibility();
            }
            if (data.status === 'ready') {
                showToast('success', 'WhatsApp já está conectado');
                setWhatsAppConnectionUI('connected', {
                    message: 'WhatsApp conectado. QR protegido.'
                });
            } else if (data.status === 'qr') {
                showToast('success', 'WhatsApp aguardando leitura do QR Code');
                setWhatsAppConnectionUI('qr', {
                    qrCode: data.qrCode || '',
                    qrExpiresAt: data.qrExpiresAt || '',
                    message: 'Escaneie o QR Code com o WhatsApp.'
                });
            } else {
                showToast('success', 'Gerando novo QR Code do WhatsApp...');
                setWhatsAppConnectionUI('qr', {
                    message: 'Preparando a sessao e gerando o QR Code...'
                });
            }
        } else {
            const data = await response.json().catch(() => ({}));
            throw new Error(data.error || 'Falha ao gerar QR Code');
        }
    } catch (error) {
        console.error('Erro ao conectar WhatsApp:', error);
        showToast('error', error.message || 'Erro ao gerar QR Code');
    } finally {
        isGeneratingWhatsAppQr = false;
        setWhatsAppQrButtonState({
            connected: whatsappPanelState === 'connected',
            hasQr: !!lastQrCodeData && whatsappPanelState === 'qr'
        });
    }
}

async function disconnectWhatsApp() {
    if (!currentTenantId) {
        showToast('error', 'Selecione uma conta primeiro');
        return;
    }
    if (getCurrentActorRole() !== 'chefe') {
        showToast('error', 'Apenas o Chefe pode desconectar o WhatsApp');
        return;
    }

    try {
        const response = await fetchWithTimeout('/api/whatsapp/disconnect', {
            method: 'POST',
            headers: getApiHeaders()
        }, PANEL_FETCH_TIMEOUT_MS);

        if (!response.ok) {
            const data = await response.json().catch(() => ({}));
            throw new Error(data.error || 'Falha ao desconectar');
        }

        setWhatsAppConnectionUI('disconnected', {
            message: 'WhatsApp desconectado. Conecte novamente para gerar QR Code.'
        });
        showToast('success', 'WhatsApp desconectado com sucesso');
    } catch (error) {
        console.error('Erro ao desconectar WhatsApp:', error);
        showToast('error', error.message || 'Erro ao desconectar WhatsApp');
    }
}

async function initWhatsAppConnector(tenantInfo) {
    const isConfigured = !!(tenantInfo?.whatsappConfigured || currentTenantWhatsAppConfigured);
    const clinic = { id: currentTenantId, whatsapp_configured: isConfigured };
    if (!isConfigured) {
        setWhatsAppConnectionUI('disconnected', {
            message: 'WhatsApp nao configurado - reconexao desativada.'
        });
        trackTelemetryEvent('whatsapp_reconnect_skipped', { clinicId: currentTenantId || null });
        return { status: 'skipped' };
    }
    if (!_waConnector || typeof _waConnector.initWhatsAppConnector !== 'function') {
        return checkWhatsAppStatus();
    }
    return _waConnector.initWhatsAppConnector(clinic, {
        attemptConnect: () => checkWhatsAppStatus({ throwOnError: true }),
        logger: console,
        telemetry: (event, payload) => trackTelemetryEvent(event, payload),
        maxAttempts: 3,
        baseDelayMs: 1000,
        maxDelayMs: 8000
    });
}

async function checkWhatsAppStatus(options = {}) {
    if (!currentTenantId) return;
    const throwOnError = options.throwOnError === true;
    if (!currentTenantWhatsAppConfigured) {
        setWhatsAppConnectionUI('disconnected', {
            message: 'WhatsApp nao configurado - reconexao desativada.'
        });
        return { skipped: true };
    }
    if (getCurrentActorRole() !== 'chefe') {
        setWhatsAppConnectionUI('disconnected', {
            message: 'Controle de WhatsApp disponível apenas para o Chefe.'
        });
        return;
    }
    
    try {
        const response = await fetchWithTimeout(getApiUrl('/api/whatsapp/status'), {
            headers: getApiHeaders()
        }, PANEL_FETCH_TIMEOUT_MS);
        
        if (!response.ok) {
            const err = new Error(`HTTP ${response.status}`);
            err.status = response.status;
            throw err;
        }
        const status = await response.json();
        if (status.connected) {
            setWhatsAppConnectionUI('connected', {
                message: 'WhatsApp conectado. QR protegido.'
            });
        } else if (status.status === 'qr' && status.qrCode) {
            setWhatsAppConnectionUI('qr', {
                qrCode: status.qrCode,
                qrExpiresAt: status.qrExpiresAt || '',
                message: 'Escaneie o QR Code com o WhatsApp.'
            });
        } else if (status.status === 'initializing' || status.status === 'authenticated') {
            setWhatsAppConnectionUI('qr', {
                qrCode: status.qrCode || '',
                qrExpiresAt: status.qrExpiresAt || '',
                message: 'Preparando a sessao do WhatsApp...'
            });
        } else {
            setWhatsAppConnectionUI('disconnected', {
                message: 'WhatsApp desconectado. Clique em "Gerar QR Code" para iniciar uma nova conexao.'
            });
        }
        return { ok: true };
    } catch (error) {
        console.error('Erro ao verificar status WhatsApp:', error);
        if (isAbortError(error)) {
            trackTelemetryEvent('painel_fetch_timeout', { endpoint: '/api/whatsapp/status' });
        }
        if (throwOnError) throw error;
    }
}

function getUiStateStorageKey(tenantId = currentTenantId) {
    if (isAdminSession()) return `${UI_STATE_STORAGE_PREFIX}:admin`;
    const fallbackTenantId = tenantId || window._session?.tenantId || localStorage.getItem('selectedTenant') || 'default';
    return `${UI_STATE_STORAGE_PREFIX}:tenant:${fallbackTenantId}`;
}

function readUiState(tenantId = currentTenantId) {
    try {
        return JSON.parse(localStorage.getItem(getUiStateStorageKey(tenantId)) || '{}');
    } catch (error) {
        console.warn('Falha ao ler estado da interface:', error);
        return {};
    }
}

function writeUiState(nextState, tenantId = currentTenantId) {
    try {
        localStorage.setItem(getUiStateStorageKey(tenantId), JSON.stringify(nextState || {}));
    } catch (error) {
        console.warn('Falha ao salvar estado da interface:', error);
    }
}

function getActiveUiScrollContainer() {
    return document.getElementById(isAdminSession() ? 'admin-content-scroll' : 'main-content');
}

function getUiScrollSlot(sectionId = currentSectionId) {
    return isAdminSession() ? 'admin' : String(sectionId || 'home');
}

function persistUiScrollForCurrentSection() {
    const container = getActiveUiScrollContainer();
    if (!container) return;
    const state = readUiState();
    const scrollPositions = {
        ...(state.scrollPositions || {}),
        [getUiScrollSlot(currentSectionId)]: Math.max(0, Math.round(container.scrollTop || 0))
    };
    writeUiState({
        ...state,
        sectionId: state.sectionId || currentSectionId || 'home',
        scrollPositions,
        updatedAt: new Date().toISOString()
    });
}

function persistUiSectionSelection(sectionId) {
    const state = readUiState();
    writeUiState({
        ...state,
        sectionId: String(sectionId || 'home'),
        updatedAt: new Date().toISOString()
    });
}

function restoreUiScrollForSection(sectionId = currentSectionId) {
    const container = getActiveUiScrollContainer();
    if (!container) return;
    const state = readUiState();
    const top = Number(state.scrollPositions?.[getUiScrollSlot(sectionId)] || 0);
    container.scrollTop = Number.isFinite(top) ? Math.max(0, top) : 0;
}

function scheduleUiScrollRestore(sectionId = currentSectionId) {
    [0, 140, 420].forEach((delay) => {
        window.setTimeout(() => restoreUiScrollForSection(sectionId), delay);
    });
}

function setupUiStatePersistence() {
    if (window.__uiStatePersistenceReady) return;
    const handler = () => persistUiScrollForCurrentSection();
    const mainContent = document.getElementById('main-content');
    const adminContent = document.getElementById('admin-content-scroll');
    if (mainContent) mainContent.addEventListener('scroll', handler, { passive: true });
    if (adminContent) adminContent.addEventListener('scroll', handler, { passive: true });
    window.addEventListener('beforeunload', handler);
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) handler();
    });
    window.__uiStatePersistenceReady = true;
}

// === NAVEGAÇÃO ===
function showSection(sectionId) {
    if (!canAccessSection(sectionId)) {
        const fallback = getAllowedSectionsByRole(getCurrentActorRole())[0] || 'home';
        sectionId = fallback;
    }
    persistUiScrollForCurrentSection();
    currentSectionId = sectionId;
    persistUiSectionSelection(sectionId);
    closeMobileSidebar();

    document.querySelectorAll('#main-content > section[id]').forEach(section => {
        section.classList.add('hidden');
    });

    const sectionEl = document.getElementById(sectionId);
    if (sectionEl) {
        sectionEl.classList.remove('hidden');
    }

    document.querySelectorAll('.sidebar-nav button').forEach(btn => {
        btn.classList.remove('active', 'bg-sky-50', 'text-sky-700');
        btn.classList.add('text-slate-600', 'hover:bg-slate-50');
    });

    const activeBtn = document.getElementById(`nav-${sectionId}`);
    if (activeBtn) {
        activeBtn.classList.add('active');
        activeBtn.classList.remove('text-slate-600', 'hover:bg-slate-50');
    }

    const titles = {
        'home': 'Visão Geral',
        'appointments': 'Gestão de Consultas',
        'treatments': 'Tratamentos',
        'finance': 'Financeiro',
        'stock': 'Estoque',
        'vendas': 'Funil de Vendas',
        'reports': 'Relatórios Inteligentes',
        'inteligencia': 'Inteligência - Performance',
        'reviews': 'Avaliações',
        'livechat': 'Chat Ao Vivo',
        'settings': 'Configurações',
        'assinatura': 'Minha Assinatura',
        'ai': 'Cérebro da IA',
        'patients': 'Histórico de Pacientes',
        'modules': 'Módulos Premium'
    };

    titles['clinic-config'] = 'Configurar Clinica';

    const pageTitle = document.getElementById('page-title');
    if (pageTitle) {
        pageTitle.textContent = titles[sectionId] || 'Zendoc';
    }
    if (sectionId === 'home') {
        updateDashboardGreeting();
    }

    switch (sectionId) {
        case 'appointments':
            loadAppointments();
            initializeAppointmentFilters();
            break;
        case 'clinic-config':
            setupConfigurationSections();
            loadClinicData();
            loadConfig();
            break;
        case 'settings':
            setupConfigurationSections();
            loadClinicData();
            loadConfig();
            break;
        case 'assinatura':
            loadAssinaturaSection();
            break;
        case 'livechat':
            loadLiveChatData();
            break;
        case 'home':
            renderHomeQuickBoard(lastDashboardPayload);
            loadRealStats();
            break;
        case 'patients':
            setTimeout(() => loadPatients(), 100);
            break;
        case 'treatments':
            loadPatients();
            loadEmployees();
            loadTreatments();
            break;
        case 'finance':
            loadPatients();
            loadFinanceDashboard();
            loadFinanceFlow();
            break;
        case 'stock':
            loadStockSection();
            break;
        case 'vendas':
            loadVendasBoard();
            break;
        case 'reports':
            loadReportsSection();
            break;
        case 'inteligencia':
            loadInteligencia();
            break;
        case 'reviews':
            loadReviewsPage();
            break;
        case 'ai':
            loadAIConfig();
            break;
        case 'modules':
            loadClinicModules();
            break;
    }

    scheduleUiScrollRestore(sectionId);
}

// === CARREGAMENTO DE DADOS ===
async function loadRealStats() {
    if (!currentTenantId) return;
    
    try {
        const response = await fetchWithTimeout(getApiUrl('/api/dashboard'), {
            headers: getApiHeaders()
        }, PANEL_FETCH_TIMEOUT_MS);
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            const err = new Error(data.error || 'Falha ao carregar painel');
            err.status = response.status;
            throw err;
        }

            // Banner de limite de conversas
            const usedPct = data.monthlyUsed != null && data.monthlyLimit > 0
                ? (data.monthlyUsed / data.monthlyLimit) * 100 : 0;

            const bannerContainer = document.getElementById('home-usage-banner');
            if (bannerContainer) {
                if (usedPct >= 100) {
                    bannerContainer.innerHTML = `
        <div class="mb-4 flex items-start gap-3 bg-red-50 border border-red-200 rounded-xl px-4 py-3">
          <svg class="w-5 h-5 text-red-500 mt-0.5 flex-shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
          <div class="flex-1">
            <p class="text-sm font-semibold text-red-800">Limite de conversas atingido</p>
            <p class="text-xs text-red-700 mt-0.5">O assistente IA parou de responder este mês. Faça upgrade para continuar atendendo.</p>
          </div>
          <button onclick="showSection('assinatura')" class="text-xs font-bold text-red-700 bg-red-100 hover:bg-red-200 px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap">
            Ver planos
          </button>
        </div>`;
                    bannerContainer.classList.remove('hidden');
                } else if (usedPct >= 80) {
                    const remaining = (data.monthlyLimit - data.monthlyUsed);
                    bannerContainer.innerHTML = `
        <div class="mb-4 flex items-start gap-3 bg-amber-50 border border-amber-200 rounded-xl px-4 py-3">
          <svg class="w-5 h-5 text-amber-500 mt-0.5 flex-shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"/></svg>
          <div class="flex-1">
            <p class="text-sm font-semibold text-amber-800">Atenção: ${Math.round(usedPct)}% das conversas usadas</p>
            <p class="text-xs text-amber-700 mt-0.5">Restam apenas <strong>${remaining}</strong> conversas neste mês.</p>
          </div>
          <button onclick="showSection('assinatura')" class="text-xs font-bold text-amber-700 bg-amber-100 hover:bg-amber-200 px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap">
            Fazer upgrade
          </button>
        </div>`;
                    bannerContainer.classList.remove('hidden');
                } else {
                    bannerContainer.classList.add('hidden');
                    bannerContainer.innerHTML = '';
                }
            }

            const updateElement = (id, value) => {
                const el = document.getElementById(id);
                if (el) {
                    // Remover skeleton se existir
                    const skeleton = el.querySelector('.skeleton');
                    if (skeleton) {
                        el.innerHTML = value || 0;
                    } else {
                        el.textContent = value || 0;
                    }
                }
            };

            // Atualizar métricas principais
            lastDashboardPayload = data;
            updateElement('count-app-today', data.metrics.appointments.today);
            updateElement('count-next-appointments', (data.upcomingAppointments || []).length);
            updateElement('count-patients-treatment', data.metrics.odontology?.patientsInTreatment || 0);
            updateElement('count-pending-returns', data.metrics.odontology?.pendingReturns || 0);
            updateElement('count-ai-performance', data.metrics.ai?.conversionRate || '0%');
            
            // Atualizar métricas de IA
            updateElement('ai-messages', data.metrics.system.messagesToday);
            updateElement('ai-conversion', data.metrics.ai.conversionRate);
            updateElement('ai-satisfaction', data.metrics.ai.satisfactionRate);

            const parsePercent = (value) => {
                if (typeof value === 'number' && !Number.isNaN(value)) {
                    return Math.min(100, Math.max(0, value));
                }
                const raw = String(value || '').replace('%', '').replace(',', '.').trim();
                const num = parseFloat(raw);
                if (Number.isNaN(num)) return 0;
                return Math.min(100, Math.max(0, num));
            };
            const setBar = (id, percent) => {
                const bar = document.getElementById(id);
                if (bar) bar.style.width = `${Math.min(100, Math.max(0, percent || 0))}%`;
            };
            const messagesToday = Number(data.metrics.system.messagesToday || 0);
            setBar('ai-messages-bar', Math.min(100, Math.max(0, messagesToday)));
            setBar('ai-conversion-bar', parsePercent(data.metrics.ai.conversionRate));
            setBar('ai-performance-bar', parsePercent(data.metrics.ai?.conversionRate || data.metrics.ai?.performanceRate || 0));
            setBar('ai-satisfaction-bar', parsePercent(data.metrics.ai.satisfactionRate));

            // Relatório básico (operacional)
            const report = data.metrics.report || {};
            updateElement('report-total-atendimentos', report.totalAtendimentos || 0);
            updateElement('report-total-agendamentos', report.totalAgendamentos || 0);
            updateElement('report-cancelamentos', report.cancelamentos || 0);
            updateElement('report-faltas', report.faltas || 0);
            updateElement('report-tempo-resposta', `${report.tempoMedioRespostaSegundos || 0}s`);
            
            // Atualizar próximas consultas
            renderUpcomingAppointments(data.upcomingAppointments);
            if (currentSectionId === 'home') {
                renderHomeQuickBoard(data);
                await loadDashboardAnalytics();
            }
            return data;
    } catch (error) {
        console.error('Erro ao carregar estatésticas:', error);
        if (isAbortError(error)) {
            trackTelemetryEvent('painel_fetch_timeout', { endpoint: '/api/dashboard' });
        }
        showPanelLoadError('Erro ao carregar painel.', error);
        // Remover skeleton em caso de erro
        [
            'count-app-today',
            'count-next-appointments',
            'count-patients-treatment',
            'count-pending-returns',
            'count-ai-performance',
            'report-total-atendimentos',
            'report-total-agendamentos',
            'report-cancelamentos',
            'report-faltas',
            'report-tempo-resposta'
        ].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.innerHTML = id === 'count-ai-performance' ? '0%' : '0';
        });
        ['ai-messages-bar', 'ai-conversion-bar', 'ai-performance-bar', 'ai-satisfaction-bar'].forEach(id => {
            const bar = document.getElementById(id);
            if (bar) bar.style.width = '0%';
        });
        if (currentSectionId === 'home') {
            renderHomeQuickBoard(lastDashboardPayload);
            renderDashboardAnalytics({ role: getCurrentActorRole() });
        }
    }
    return null;
}

// -- PATCH 1: renderUpcomingAppointments com botão WhatsApp hover ----------
function syncDashboardPeriodFilter() {
    const select = document.getElementById('analytics-period-filter');
    if (!select) return;
    if (!DASHBOARD_PERIODS.has(selectedPeriod)) selectedPeriod = '30d';
    select.value = selectedPeriod;
}

function handleDashboardPeriodChange(event) {
    const next = String(event?.target?.value || '').trim();
    if (!DASHBOARD_PERIODS.has(next) || next === selectedPeriod) return;
    selectedPeriod = next;
    loadDashboardAnalytics();
}

function showDashboardAnalyticsEmpty(show) {
    const emptyState = document.getElementById('home-analytics-empty');
    if (!emptyState) return;
    emptyState.classList.toggle('hidden', !show);
}

function hideDashboardAnalyticsLayouts() {
    ['home-analytics-chief-layout', 'home-analytics-dentist-layout', 'home-analytics-secretary-layout'].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.classList.add('hidden');
    });
}

function showDashboardAnalyticsLayout(role) {
    hideDashboardAnalyticsLayouts();
    const layoutId = role === 'dentista' ?
        'home-analytics-dentist-layout'
        : role === 'secretaria' ?
            'home-analytics-secretary-layout'
            : 'home-analytics-chief-layout';
    const layout = document.getElementById(layoutId);
    if (layout) layout.classList.remove('hidden');
}

function setDashboardAnalyticsLoadingState(isLoading) {
    const loading = document.getElementById('home-analytics-loading');
    if (loading) {
        const shouldShow = isLoading && !dashboardAnalyticsHasRendered;
        loading.classList.toggle('hidden', !shouldShow);
    }
    if (isLoading) {
        showDashboardAnalyticsEmpty(false);
    }
}

function replayDashboardCanvasAnimations() {
    const section = document.getElementById('home-analytics-section');
    if (!section) return;
    const canvases = section.querySelectorAll('canvas');
    canvases.forEach((canvas, idx) => {
        if (!(canvas instanceof HTMLCanvasElement)) return;
        canvas.style.animation = 'none';
        void canvas.offsetWidth;
        const delay = Math.min(idx * 0.06, 0.3);
        canvas.style.animation = `chartCanvasIn 0.55s ease ${delay}s both`;
    });
}

function destroyDashboardAnalyticsCharts() {
    Object.values(dashboardAnalyticsCharts || {}).forEach((chart) => {
        if (!chart || typeof chart.destroy !== 'function') return;
        try { chart.destroy(); } catch (_) {}
    });
    dashboardAnalyticsCharts = {};
}

function isChartJsAvailable() {
    return typeof window !== 'undefined' && typeof window.Chart === 'function';
}

async function ensureChartJsLoaded() {
    if (isChartJsAvailable()) return true;
    if (chartJsLoadingPromise) return chartJsLoadingPromise;

    chartJsLoadingPromise = new Promise((resolve) => {
        const sources = [
            'https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.2/chart.umd.min.js',
            'https://cdn.jsdelivr.net/npm/chart.js@4.4.2/dist/chart.umd.min.js'
        ];

        const tryLoad = (index) => {
            if (isChartJsAvailable()) {
                resolve(true);
                return;
            }
            if (index >= sources.length) {
                resolve(false);
                return;
            }
            const script = document.createElement('script');
            script.src = sources[index];
            script.async = true;
            script.onload = () => resolve(isChartJsAvailable());
            script.onerror = () => tryLoad(index + 1);
            document.head.appendChild(script);
        };

        tryLoad(0);
    });

    const loaded = await chartJsLoadingPromise;
    chartJsLoadingPromise = null;
    return loaded;
}

function isDarkModeActive() {
    return !!document.body?.classList?.contains('dark');
}

let chartDefaultsApplied = false;
function applyChartDefaults() {
    if (!isChartJsAvailable() || chartDefaultsApplied) return;
    chartDefaultsApplied = true;
    Chart.defaults.font.family = 'Inter, sans-serif';
    Chart.defaults.font.size = 12;
    Chart.defaults.color = getDashboardChartTheme().textMuted;
    if (Chart.defaults.plugins?.legend?.labels) {
        Chart.defaults.plugins.legend.labels.usePointStyle = true;
        Chart.defaults.plugins.legend.labels.pointStyle = 'circle';
        Chart.defaults.plugins.legend.labels.boxWidth = 8;
        Chart.defaults.plugins.legend.labels.padding = 12;
    }
    if (Chart.defaults.plugins?.tooltip) {
        Chart.defaults.plugins.tooltip.cornerRadius = 10;
        Chart.defaults.plugins.tooltip.displayColors = false;
    }
    if (Chart.defaults.elements?.bar) {
        Chart.defaults.elements.bar.borderRadius = 8;
        Chart.defaults.elements.bar.borderSkipped = false;
    }
}

function getDashboardChartTheme() {
    const dark = isDarkModeActive();
    return {
        dark,
        textPrimary: dark ? '#e5e7eb' : '#1f2937',
        textMuted: dark ? '#9ca3af' : '#64748b',
        grid: dark ? 'rgba(148, 163, 184, 0.18)' : 'rgba(148, 163, 184, 0.12)',
        gridSoft: dark ? 'rgba(148, 163, 184, 0.08)' : 'rgba(148, 163, 184, 0.08)',
        tooltipBg: dark ? 'rgba(2, 6, 23, 0.96)' : 'rgba(2, 6, 23, 0.92)',
        tooltipTitle: '#ffffff',
        tooltipBody: dark ? '#e5e7eb' : '#f8fafc',
        tooltipBorder: dark ? 'rgba(148, 163, 184, 0.25)' : 'rgba(148, 163, 184, 0.2)',
        donutCenter: dark ? '#f8fafc' : '#111827',
        donutSub: dark ? '#9ca3af' : '#6b7280',
        fallbackGrid: dark ? '#3b4b63' : '#e2e8f0',
        fallbackLabel: dark ? '#9ca3af' : '#64748b',
        fallbackTextStrong: dark ? '#e5e7eb' : '#1f2937',
        fallbackEmptyDonut: dark ? '#64748b' : '#cbd5e1'
    };
}

function getDashboardTooltipOptions(theme) {
    const t = theme || getDashboardChartTheme();
    return {
        backgroundColor: t.tooltipBg,
        titleColor: t.tooltipTitle,
        bodyColor: t.tooltipBody,
        borderColor: t.tooltipBorder,
        borderWidth: 1,
        cornerRadius: 10,
        padding: 10,
        displayColors: false
    };
}

function getDashboardChartAnimation(baseDelay = 0) {
    return {
        duration: 980,
        easing: 'easeOutQuart',
        delay(context) {
            if (!context || context.type !== 'data') return baseDelay;
            const datasetIndex = Number.isFinite(context.datasetIndex) ? context.datasetIndex : 0;
            const dataIndex = Number.isFinite(context.dataIndex) ? context.dataIndex : 0;
            return baseDelay + (datasetIndex * 80) + (dataIndex * 24);
        }
    };
}

function getDashboardChartScales(theme, opts = {}) {
    const hideXGrid = opts.hideXGrid !== false;
    const hideYGrid = opts.hideYGrid === true;
    const beginAtZero = opts.beginAtZero !== false;
    const xColor = opts.xTickColor || theme.textMuted;
    const yColor = opts.yTickColor || theme.textMuted;
    return {
        y: {
            beginAtZero,
            ticks: { precision: 0, color: yColor },
            grid: { color: hideYGrid ? 'transparent' : theme.grid, drawBorder: false }
        },
        x: {
            ticks: { color: xColor },
            grid: { color: hideXGrid ? 'transparent' : theme.gridSoft, drawBorder: false }
        }
    };
}

const dashboardDonutCenterPlugin = {
    id: 'dashboardDonutCenter',
    afterDraw(chart, _args, opts) {
        const text = String(opts?.text || '').trim();
        const subText = String(opts?.subText || '').trim();
        if (!text || !chart?.chartArea) return;
        const { left, right, top, bottom } = chart.chartArea;
        const x = left + ((right - left) / 2);
        const y = top + ((bottom - top) / 2);
        const ctx = chart.ctx;
        const theme = getDashboardChartTheme();
        ctx.save();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = opts?.color || theme.donutCenter;
        ctx.font = '700 24px "Inter", sans-serif';
        ctx.fillText(text, x, subText ? y - 8 : y);
        if (subText) {
            ctx.fillStyle = opts?.subColor || theme.donutSub;
            ctx.font = '600 11px "Inter", sans-serif';
            ctx.fillText(subText, x, y + 13);
        }
        ctx.restore();
    }
};

function mountDashboardChart(chartKey, canvasId, config) {
    const canvas = document.getElementById(canvasId);
    if (!canvas || !isChartJsAvailable()) return;
    applyChartDefaults();
    if (dashboardAnalyticsCharts[chartKey]) {
        try { dashboardAnalyticsCharts[chartKey].destroy(); } catch (_) {}
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    dashboardAnalyticsCharts[chartKey] = new Chart(ctx, config);
}

function toNumber(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
}

function sumCollection(values, accessor) {
    if (!Array.isArray(values)) return 0;
    return values.reduce((sum, item) => sum + toNumber(accessor ? accessor(item) : item), 0);
}

function hasChiefAnalyticsData(payload) {
    const timeline = sumCollection(payload?.atendimentosPorPeriodo, (item) => item?.value);
    const procedures = sumCollection(payload?.procedimentos, (item) => item?.value);
    const dentists = sumCollection(payload?.porDentista, (item) => item?.value);
    const comparecimento = payload?.comparecimento || {};
    const comparecimentoTotal = toNumber(comparecimento.compareceu) + toNumber(comparecimento.cancelou) + toNumber(comparecimento.faltou);
    return (timeline + procedures + dentists + comparecimentoTotal) > 0;
}

function hasDentistAnalyticsData(payload) {
    const timeline = sumCollection(payload?.consultasSemana || payload?.atendimentosPorPeriodo, (item) => item?.value);
    const statuses = payload?.statusPacientes || {};
    const statusesTotal = Object.values(statuses).reduce((sum, value) => sum + toNumber(value), 0);
    return (timeline + statusesTotal) > 0;
}

function hasSecretaryAnalyticsData(payload) {
    const statuses = sumCollection(payload?.consultasPorStatusSemana, (item) => item?.value);
    const hours = sumCollection(payload?.distribuicaoHorario, (item) => item?.value);
    return (statuses + hours) > 0;
}

function hasDashboardAnalyticsData(role, payload) {
    if (role === 'dentista') return hasDentistAnalyticsData(payload);
    if (role === 'secretaria') return hasSecretaryAnalyticsData(payload);
    return hasChiefAnalyticsData(payload);
}

function renderChiefAnalytics(payload) {
    const theme = getDashboardChartTheme();
    const lineColor = theme.dark ? '#38bdf8' : '#0284c7';
    const lineFill = theme.dark ? 'rgba(56, 189, 248, 0.16)' : 'rgba(2, 132, 199, 0.12)';
    const pointColor = theme.dark ? '#7dd3fc' : '#0369a1';
    const timeline = Array.isArray(payload?.atendimentosPorPeriodo) ? payload.atendimentosPorPeriodo : [];
    const timelineLabels = timeline.map((item) => item?.label || '-');
    const timelineValues = timeline.map((item) => toNumber(item?.value));
    mountDashboardChart('chief_timeline', 'chart-chief-attendances-line', {
        type: 'line',
        data: {
            labels: timelineLabels,
            datasets: [{
                label: 'Consultas concluidas',
                data: timelineValues,
                borderColor: lineColor,
                backgroundColor: lineFill,
                fill: true,
                tension: 0.35,
                borderWidth: 3,
                pointRadius: 3,
                pointHoverRadius: 6,
                pointBackgroundColor: pointColor,
                pointBorderWidth: 0
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: getDashboardChartAnimation(60),
            plugins: {
                legend: { display: false },
                tooltip: getDashboardTooltipOptions(theme)
            },
            scales: getDashboardChartScales(theme, { hideXGrid: true })
        }
    });

    const attendance = payload?.comparecimento || {};
    const compareceu = toNumber(attendance.compareceu);
    const cancelou = toNumber(attendance.cancelou);
    const faltou = toNumber(attendance.faltou);
    const totalAttendance = compareceu + cancelou + faltou;
    const attendanceRate = totalAttendance > 0 ? `${Math.round((compareceu / totalAttendance) * 100)}%` : '0%';
    mountDashboardChart('chief_attendance', 'chart-chief-attendance-donut', {
        type: 'doughnut',
        data: {
            labels: ['Compareceu', 'Cancelou', 'Faltou'],
            datasets: [{
                data: [compareceu, cancelou, faltou],
                backgroundColor: ['#10b981', '#f59e0b', '#ef4444'],
                borderWidth: 2,
                borderColor: theme.dark ? '#22344a' : '#ffffff',
                hoverOffset: 6
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: '70%',
            animation: getDashboardChartAnimation(120),
            plugins: {
                legend: {
                    position: 'bottom',
                    labels: { boxWidth: 10, color: theme.textPrimary, padding: 12 }
                },
                tooltip: getDashboardTooltipOptions(theme),
                dashboardDonutCenter: {
                    text: attendanceRate,
                    subText: 'no período',
                    color: theme.donutCenter,
                    subColor: theme.donutSub
                }
            }
        },
        plugins: [dashboardDonutCenterPlugin]
    });

    const proceduresBase = (Array.isArray(payload?.procedimentos) ? payload.procedimentos : []).slice(0, 5);
    const procedures = proceduresBase.length ? proceduresBase : [{ label: 'Sem dados', value: 0 }];
    mountDashboardChart('chief_procedures', 'chart-chief-procedures-bar', {
        type: 'bar',
        data: {
            labels: procedures.map((item) => item?.label || '-'),
            datasets: [{
                label: 'Quantidade',
                data: procedures.map((item) => toNumber(item?.value)),
                backgroundColor: theme.dark ? '#38bdf8' : '#0ea5e9',
                borderRadius: 8,
                borderSkipped: false
            }]
        },
        options: {
            indexAxis: 'y',
            responsive: true,
            maintainAspectRatio: false,
            animation: getDashboardChartAnimation(180),
            plugins: {
                legend: { display: false },
                tooltip: getDashboardTooltipOptions(theme)
            },
            scales: getDashboardChartScales(theme, { hideYGrid: true })
        }
    });

    const dentistsBase = Array.isArray(payload?.porDentista) ? payload.porDentista : [];
    const dentists = dentistsBase.length ? dentistsBase : [{ label: 'Sem dados', value: 0 }];
    mountDashboardChart('chief_dentists', 'chart-chief-dentists-bar', {
        type: 'bar',
        data: {
            labels: dentists.map((item) => item?.label || '-'),
            datasets: [{
                label: 'Consultas',
                data: dentists.map((item) => toNumber(item?.value)),
                backgroundColor: theme.dark ? '#818cf8' : '#6366f1',
                borderRadius: 8,
                borderSkipped: false
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: getDashboardChartAnimation(230),
            plugins: {
                legend: { display: false },
                tooltip: getDashboardTooltipOptions(theme)
            },
            scales: getDashboardChartScales(theme, { hideXGrid: true })
        }
    });
}

function renderDentistAnalytics(payload) {
    const theme = getDashboardChartTheme();
    const timelineBase = Array.isArray(payload?.consultasSemana) ? payload.consultasSemana : (Array.isArray(payload?.atendimentosPorPeriodo) ? payload.atendimentosPorPeriodo : []);
    const timeline = timelineBase.length ? timelineBase : [{ label: '-', value: 0 }];
    mountDashboardChart('dentist_timeline', 'chart-dentist-week-line', {
        type: 'line',
        data: {
            labels: timeline.map((item) => item?.label || '-'),
            datasets: [{
                label: 'Consultas',
                data: timeline.map((item) => toNumber(item?.value)),
                borderColor: theme.dark ? '#38bdf8' : '#0ea5e9',
                backgroundColor: theme.dark ? 'rgba(56, 189, 248, 0.14)' : 'rgba(14, 165, 233, 0.10)',
                fill: true,
                tension: 0.35,
                borderWidth: 3,
                pointRadius: 3,
                pointHoverRadius: 6,
                pointBorderWidth: 0
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: getDashboardChartAnimation(80),
            plugins: {
                legend: { display: false },
                tooltip: getDashboardTooltipOptions(theme)
            },
            scales: getDashboardChartScales(theme, { hideXGrid: true })
        }
    });

    const statuses = payload?.statusPacientes || {};
    const statusRows = [
        { label: 'Em Tratamento', value: toNumber(statuses.em_tratamento) },
        { label: 'Avaliação', value: toNumber(statuses.avaliacao) },
        { label: 'Pausado', value: toNumber(statuses.pausado) },
        { label: 'Finalizado', value: toNumber(statuses.finalizado) }
    ];
    const total = statusRows.reduce((sum, row) => sum + row.value, 0);
    mountDashboardChart('dentist_status', 'chart-dentist-patient-status-donut', {
        type: 'doughnut',
        data: {
            labels: statusRows.map((row) => row.label),
            datasets: [{
                data: statusRows.map((row) => row.value),
                backgroundColor: ['#06b6d4', '#38bdf8', '#f59e0b', '#22c55e'],
                borderWidth: 2,
                borderColor: theme.dark ? '#22344a' : '#ffffff',
                hoverOffset: 6
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: '70%',
            animation: getDashboardChartAnimation(130),
            plugins: {
                legend: {
                    position: 'bottom',
                    labels: { boxWidth: 10, color: theme.textPrimary, padding: 12 }
                },
                tooltip: getDashboardTooltipOptions(theme),
                dashboardDonutCenter: {
                    text: String(total),
                    subText: 'pacientes',
                    color: theme.donutCenter,
                    subColor: theme.donutSub
                }
            }
        },
        plugins: [dashboardDonutCenterPlugin]
    });
}

function renderSecretaryAnalytics(payload) {
    const theme = getDashboardChartTheme();
    const statusBase = Array.isArray(payload?.consultasPorStatusSemana) ? payload.consultasPorStatusSemana : [];
    const statusRows = statusBase.length ? statusBase : [{ label: 'Sem dados', value: 0 }];
    mountDashboardChart('secretary_status', 'chart-secretary-status-bar', {
        type: 'bar',
        data: {
            labels: statusRows.map((row) => row?.label || '-'),
            datasets: [{
                label: 'Consultas',
                data: statusRows.map((row) => toNumber(row?.value)),
                backgroundColor: ['#0ea5e9', '#22c55e', '#6366f1', '#f59e0b', '#ef4444'],
                borderRadius: 8,
                borderSkipped: false
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: getDashboardChartAnimation(100),
            plugins: {
                legend: { display: false },
                tooltip: getDashboardTooltipOptions(theme)
            },
            scales: getDashboardChartScales(theme, { hideXGrid: true })
        }
    });

    const hourBase = Array.isArray(payload?.distribuicaoHorario) ? payload.distribuicaoHorario : [];
    const hourRows = hourBase.length ? hourBase : [{ label: 'Sem dados', value: 0 }];
    mountDashboardChart('secretary_hour', 'chart-secretary-hour-bar', {
        type: 'bar',
        data: {
            labels: hourRows.map((row) => row?.label || '-'),
            datasets: [{
                label: 'Consultas',
                data: hourRows.map((row) => toNumber(row?.value)),
                backgroundColor: theme.dark ? '#2dd4bf' : '#14b8a6',
                borderRadius: 8,
                borderSkipped: false
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: getDashboardChartAnimation(150),
            plugins: {
                legend: { display: false },
                tooltip: getDashboardTooltipOptions(theme)
            },
            scales: getDashboardChartScales(theme, { hideXGrid: true })
        }
    });
}

function prepareFallbackCanvas(canvasId) {
    const canvas = document.getElementById(canvasId);
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(220, Math.floor(rect.width || canvas.clientWidth || 300));
    const height = Math.max(180, Math.floor(rect.height || canvas.clientHeight || 260));
    const dpr = Math.max(1, Number(window.devicePixelRatio) || 1);
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    return { ctx, width, height };
}

function drawFallbackLineChart(canvasId, labels, values, color = '#0284c7') {
    const setup = prepareFallbackCanvas(canvasId);
    if (!setup) return;
    const { ctx, width, height } = setup;
    const theme = getDashboardChartTheme();
    const left = 38;
    const right = width - 12;
    const top = 16;
    const bottom = height - 28;
    const chartW = Math.max(1, right - left);
    const chartH = Math.max(1, bottom - top);
    const maxVal = Math.max(1, ...values.map((v) => toNumber(v)));

    ctx.strokeStyle = theme.fallbackGrid;
    ctx.lineWidth = 1;
    for (let i = 0; i <= 3; i += 1) {
        const y = top + ((chartH / 3) * i);
        ctx.beginPath();
        ctx.moveTo(left, y);
        ctx.lineTo(right, y);
        ctx.stroke();
    }

    const points = values.map((raw, idx) => {
        const val = toNumber(raw);
        const x = values.length <= 1 ? left + (chartW / 2) : left + ((chartW / (values.length - 1)) * idx);
        const y = bottom - ((val / maxVal) * chartH);
        return { x, y, val };
    });

    ctx.beginPath();
    points.forEach((pt, idx) => {
        if (idx === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
    });
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.2;
    ctx.stroke();

    ctx.fillStyle = color;
    points.forEach((pt) => {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 3.1, 0, Math.PI * 2);
        ctx.fill();
    });

    ctx.fillStyle = theme.fallbackLabel;
    ctx.font = '11px Inter, sans-serif';
    const labelStep = Math.max(1, Math.ceil(labels.length / 6));
    labels.forEach((label, idx) => {
        if (idx % labelStep !== 0 && idx !== labels.length - 1) return;
        const x = labels.length <= 1 ? left + (chartW / 2) : left + ((chartW / (labels.length - 1)) * idx);
        ctx.fillText(String(label || '-'), x - 14, height - 8);
    });
}

function drawFallbackBarChart(canvasId, labels, values, color = '#0ea5e9', horizontal = false) {
    const setup = prepareFallbackCanvas(canvasId);
    if (!setup) return;
    const { ctx, width, height } = setup;
    const theme = getDashboardChartTheme();
    const maxVal = Math.max(1, ...values.map((v) => toNumber(v)));
    ctx.fillStyle = theme.fallbackLabel;
    ctx.font = '11px Inter, sans-serif';
    const drawBar = (x, y, w, h, radius = 6) => {
        if (ctx.roundRect) {
            ctx.beginPath();
            ctx.roundRect(x, y, w, h, radius);
            ctx.fill();
        } else {
            ctx.fillRect(x, y, w, h);
        }
    };

    if (horizontal) {
        const left = 80;
        const right = width - 12;
        const top = 12;
        const rowH = Math.max(18, (height - top - 8) / Math.max(1, labels.length));
        labels.forEach((label, idx) => {
            const y = top + (idx * rowH);
            const val = toNumber(values[idx]);
            const barW = ((right - left) * (val / maxVal));
            ctx.fillStyle = theme.fallbackLabel;
            ctx.fillText(String(label || '-').slice(0, 14), 8, y + 12);
            ctx.fillStyle = color;
            drawBar(left, y, Math.max(2, barW), Math.max(8, rowH - 6));
            ctx.fillStyle = theme.fallbackTextStrong;
            ctx.fillText(String(val), Math.min(right - 16, left + barW + 4), y + 12);
        });
        return;
    }

    const left = 20;
    const right = width - 10;
    const top = 12;
    const bottom = height - 30;
    const chartW = Math.max(1, right - left);
    const chartH = Math.max(1, bottom - top);
    const barW = Math.max(8, (chartW / Math.max(1, labels.length)) * 0.62);

    labels.forEach((label, idx) => {
        const val = toNumber(values[idx]);
        const xCenter = left + ((chartW / Math.max(1, labels.length)) * idx) + (chartW / Math.max(1, labels.length) / 2);
        const barH = (val / maxVal) * chartH;
        const x = xCenter - (barW / 2);
        const y = bottom - barH;
        ctx.fillStyle = color;
        drawBar(x, y, barW, Math.max(2, barH));
        ctx.fillStyle = theme.fallbackLabel;
        ctx.fillText(String(label || '-').slice(0, 8), x - 2, height - 10);
    });
}

function drawFallbackDonutChart(canvasId, values, colors, centerText, subText) {
    const setup = prepareFallbackCanvas(canvasId);
    if (!setup) return;
    const { ctx, width, height } = setup;
    const theme = getDashboardChartTheme();
    const cx = width / 2;
    const cy = (height / 2) - 8;
    const radius = Math.min(width, height) * 0.26;
    const lineW = Math.max(12, radius * 0.42);
    const safeValues = values.map((v) => Math.max(0, toNumber(v)));
    const total = safeValues.reduce((sum, v) => sum + v, 0);

    ctx.lineWidth = lineW;
    if (!total) {
        ctx.strokeStyle = theme.fallbackEmptyDonut;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.stroke();
    } else {
        let start = -Math.PI / 2;
        safeValues.forEach((value, idx) => {
            const angle = (value / total) * Math.PI * 2;
            ctx.strokeStyle = colors[idx] || '#94a3b8';
            ctx.beginPath();
            ctx.arc(cx, cy, radius, start, start + angle);
            ctx.stroke();
            start += angle;
        });
    }

    ctx.fillStyle = theme.donutCenter;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '700 22px Inter, sans-serif';
    ctx.fillText(String(centerText || '0'), cx, cy - 2);
    if (subText) {
        ctx.fillStyle = theme.donutSub;
        ctx.font = '600 11px Inter, sans-serif';
        ctx.fillText(String(subText), cx, cy + 16);
    }
}

function renderDashboardAnalyticsCanvasFallback(role, payload) {
    if (role === 'dentista') {
        const timelineBase = Array.isArray(payload?.consultasSemana) ? payload.consultasSemana : (Array.isArray(payload?.atendimentosPorPeriodo) ? payload.atendimentosPorPeriodo : []);
        const timeline = timelineBase.length ? timelineBase : [{ label: '-', value: 0 }];
        drawFallbackLineChart(
            'chart-dentist-week-line',
            timeline.map((item) => item?.label || '-'),
            timeline.map((item) => item?.value || 0),
            '#0ea5e9'
        );
        const statuses = payload?.statusPacientes || {};
        const values = [
            toNumber(statuses.em_tratamento),
            toNumber(statuses.avaliacao),
            toNumber(statuses.pausado),
            toNumber(statuses.finalizado)
        ];
        drawFallbackDonutChart('chart-dentist-patient-status-donut', values, ['#06b6d4', '#38bdf8', '#f59e0b', '#22c55e'], String(values.reduce((a, b) => a + b, 0)), 'pacientes');
        return;
    }

    if (role === 'secretaria') {
        const statusBase = Array.isArray(payload?.consultasPorStatusSemana) ? payload.consultasPorStatusSemana : [];
        const statusRows = statusBase.length ? statusBase : [{ label: 'Sem dados', value: 0 }];
        drawFallbackBarChart(
            'chart-secretary-status-bar',
            statusRows.map((row) => row?.label || '-'),
            statusRows.map((row) => row?.value || 0),
            '#0ea5e9',
            false
        );
        const hourBase = Array.isArray(payload?.distribuicaoHorario) ? payload.distribuicaoHorario : [];
        const hourRows = hourBase.length ? hourBase : [{ label: 'Sem dados', value: 0 }];
        drawFallbackBarChart(
            'chart-secretary-hour-bar',
            hourRows.map((row) => row?.label || '-'),
            hourRows.map((row) => row?.value || 0),
            '#14b8a6',
            false
        );
        return;
    }

    const timeline = Array.isArray(payload?.atendimentosPorPeriodo) ? payload.atendimentosPorPeriodo : [];
    const timelineRows = timeline.length ? timeline : [{ label: '-', value: 0 }];
    drawFallbackLineChart(
        'chart-chief-attendances-line',
        timelineRows.map((item) => item?.label || '-'),
        timelineRows.map((item) => item?.value || 0),
        '#0284c7'
    );

    const attendance = payload?.comparecimento || {};
    const compareceu = toNumber(attendance.compareceu);
    const cancelou = toNumber(attendance.cancelou);
    const faltou = toNumber(attendance.faltou);
    const total = compareceu + cancelou + faltou;
    const pct = total > 0 ? `${Math.round((compareceu / total) * 100)}%` : '0%';
    drawFallbackDonutChart('chart-chief-attendance-donut', [compareceu, cancelou, faltou], ['#10b981', '#f59e0b', '#ef4444'], pct, 'no periodo');

    const proceduresBase = (Array.isArray(payload?.procedimentos) ? payload.procedimentos : []).slice(0, 5);
    const procedures = proceduresBase.length ? proceduresBase : [{ label: 'Sem dados', value: 0 }];
    drawFallbackBarChart(
        'chart-chief-procedures-bar',
        procedures.map((item) => item?.label || '-'),
        procedures.map((item) => item?.value || 0),
        '#0ea5e9',
        true
    );

    const dentistsBase = Array.isArray(payload?.porDentista) ? payload.porDentista : [];
    const dentists = dentistsBase.length ? dentistsBase : [{ label: 'Sem dados', value: 0 }];
    drawFallbackBarChart(
        'chart-chief-dentists-bar',
        dentists.map((item) => item?.label || '-'),
        dentists.map((item) => item?.value || 0),
        '#6366f1',
        false
    );
}

function renderDashboardAnalytics(payload = {}, options = {}) {
    setDashboardAnalyticsLoadingState(false);
    syncDashboardPeriodFilter();
    if (isChartJsAvailable()) destroyDashboardAnalyticsCharts();

    const role = normalizeFrontendRole(payload?.role || getCurrentActorRole());
    const forceEmpty = options?.forceEmpty === true;

    if (forceEmpty) {
        hideDashboardAnalyticsLayouts();
        showDashboardAnalyticsEmpty(true);
        replayDashboardCanvasAnimations();
        return;
    }

    const hasData = hasDashboardAnalyticsData(role, payload);
    showDashboardAnalyticsLayout(role);
    showDashboardAnalyticsEmpty(!hasData);
    dashboardAnalyticsHasRendered = true;

    if (!isChartJsAvailable() || !hasData) {
        renderDashboardAnalyticsCanvasFallback(role, payload);
        replayDashboardCanvasAnimations();
        return;
    }

    if (role === 'dentista') {
        renderDentistAnalytics(payload);
        replayDashboardCanvasAnimations();
        return;
    }
    if (role === 'secretaria') {
        renderSecretaryAnalytics(payload);
        replayDashboardCanvasAnimations();
        return;
    }
    renderChiefAnalytics(payload);
    replayDashboardCanvasAnimations();
}

async function loadDashboardAnalytics() {
    if (!currentTenantId) return null;
    const section = document.getElementById('home-analytics-section');
    if (!section) return null;

    syncDashboardPeriodFilter();
    setDashboardAnalyticsLoadingState(true);
    const requestToken = ++dashboardAnalyticsRequestToken;
    let timeoutId = null;

    try {
        await Promise.race([
            ensureChartJsLoaded(),
            new Promise((resolve) => setTimeout(() => resolve(isChartJsAvailable()), 2500))
        ]);

        const endpoint = `/api/dashboard/analytics?period=${encodeURIComponent(selectedPeriod)}`;
        const controller = new AbortController();
        timeoutId = setTimeout(() => controller.abort(), 8000);
        const response = await fetch(getApiUrl(endpoint), { headers: getApiHeaders(), signal: controller.signal });
        clearTimeout(timeoutId);
        timeoutId = null;
        const data = await response.json().catch(() => ({}));
        if (requestToken !== dashboardAnalyticsRequestToken) return null;
        if (!response.ok) throw new Error(data.error || 'Falha ao carregar analytics');
        renderDashboardAnalytics(data);
        return data;
    } catch (error) {
        if (requestToken !== dashboardAnalyticsRequestToken) return null;
        console.error('Erro ao carregar analytics:', error);
        renderDashboardAnalytics({ role: getCurrentActorRole() });
        return null;
    } finally {
        if (timeoutId) clearTimeout(timeoutId);
    }
}

function renderUpcomingAppointments(appointments) {
    const container = document.getElementById('upcoming-appointments');
    if (!container) return;

    if (!appointments || appointments.length === 0) {
        container.innerHTML = `<p class="text-xs md:text-sm text-slate-500 text-center py-8">Nenhuma consulta agendada</p>`;
        return;
    }

    const isLate = (dateStr, timeStr) => {
        const [day, month, year] = dateStr.split('/').map(Number);
        const [hours, minutes] = timeStr.split(':').map(Number);
        return new Date(year, month - 1, day, hours, minutes) < new Date();
    };

    const lateAppointments    = [];
    const upcomingAppointments = [];

    appointments.forEach(apt => {
        if (isLate(apt.date, apt.time)) lateAppointments.push({ ...apt, isLate: true });
        else upcomingAppointments.push({ ...apt, isLate: false });
    });

    const sorted = [...lateAppointments, ...upcomingAppointments];

    container.innerHTML = sorted.map(apt => {
        const statusText = apt.isLate ? 'Atrasada' : 'Agendada';
        return `
        <div class="appointment-row ${apt.isLate ? 'is-late' : ''}">
            <div class="appointment-time">
                <span class="appointment-dot"></span>
                <div>
                    <p class="appointment-time-text">${escapeHtml(apt.time || '')}</p>
                    <p class="appointment-date-text">${escapeHtml(apt.date || '')}</p>
                </div>
            </div>
            <div>
                <p class="appointment-name">${escapeHtml(apt.patientName || '')}</p>
                <p class="appointment-sub">${escapeHtml(apt.doctor || 'Profissional não definido')}</p>
            </div>
            <div class="flex items-center gap-2 justify-end">
                <span class="appointment-status">${statusText}</span>
                <button onclick="openSendMsgModal('${apt.id}')" class="appointment-whatsapp" title="Enviar comunicado via WhatsApp">
                    <i class="fa-brands fa-whatsapp"></i>
                </button>
            </div>
        </div>`;
    }).join('');
}



async function loadClinicData() {
    if (!currentTenantId) return;
    
    try {
        const response = await fetchWithTimeout(getApiUrl('/api/clinic'), {
            headers: getApiHeaders()
        }, PANEL_FETCH_TIMEOUT_MS);
        
        if (response.ok) {
            clinicData = await response.json();
            
            // Preencher informações da conta
            if (clinicData.clinicInfo) {
                document.getElementById('clinic-name').value = clinicData.clinicInfo.name || '';
                document.getElementById('clinic-address').value = clinicData.clinicInfo.address || '';
                document.getElementById('clinic-phone').value = clinicData.clinicInfo.phone || '';
                document.getElementById('clinic-email').value = clinicData.clinicInfo.email || '';
            }
            
            // Renderizar horários
            renderHours();
            
            // Preencher prompt
            if (clinicData.systemPrompt) {
                document.getElementById('ai-prompt').value = clinicData.systemPrompt;
            }
            
            // Carregar modo bot
            _currentBotMode = clinicData.botMode || 'hours';
            updateBotStatusUI(clinicData.botActive !== false, clinicData.botMode || 'hours');
            
            // Carregar funcionários
            await loadEmployees();
            applyRoleVisibility();
        }
    } catch (error) {
        console.error('Erro ao carregar dados da conta:', error);
    }
}

// Estado global do modo bot
let _currentBotMode = 'hours'; // 'always' | 'hours' | 'off'

function renderHours() {
    const hoursContainer = document.getElementById('hours-container');
    if (!hoursContainer) return;
    
    const days = {
        'seg': 'Segunda-feira', 'ter': 'Terça-feira', 'qua': 'Quarta-feira',
        'qui': 'Quinta-feira', 'sex': 'Sexta-feira', 'sab': 'Sábado', 'dom': 'Domingo'
    };
    
    // Botão 24h no topo
    const btn24hId = 'btn-24h-mode';
    const is24h    = _currentBotMode === 'always';
    
    const topBar = document.createElement('div');
    topBar.className = 'flex items-center justify-between mb-4 p-3 rounded-xl ' + (is24h ? 'bg-violet-50 border border-violet-200' : 'bg-slate-50 border border-slate-200');
    topBar.innerHTML = `
        <div class="flex items-center gap-3">
            <div class="w-9 h-9 rounded-lg flex items-center justify-center ${is24h ? 'bg-violet-500' : 'bg-slate-300'}">
                <i class="fa-solid fa-infinity text-white text-sm"></i>
            </div>
            <div>
                <p class="text-sm font-semibold ${is24h ? 'text-violet-700' : 'text-slate-700'}">Modo 24h</p>
                <p class="text-xs ${is24h ? 'text-violet-500' : 'text-slate-400'}">${is24h ? 'Ativo - IA responde sempre, informa horários ao paciente' : 'Resposta apenas no horário configurado abaixo'}</p>
            </div>
        </div>
        <button id="${btn24hId}" onclick="toggle24hMode()"
            class="relative inline-flex h-7 w-14 items-center rounded-full transition-colors focus:outline-none ${is24h ? 'bg-violet-500' : 'bg-slate-300'}">
            <span class="inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform ${is24h ? 'translate-x-8' : 'translate-x-1'}"></span>
        </button>
    `;
    hoursContainer.innerHTML = '';
    hoursContainer.appendChild(topBar);
    
    Object.entries(days).forEach(([key, label]) => {
        const dayData = clinicData.hours?.[key] || { active: false, start: '08:00', end: '18:00' };
        const rowOpacity = is24h ? 'opacity-50' : '';
        
        const dayRow = document.createElement('div');
        dayRow.className = `flex items-center gap-3 p-3 bg-slate-50 rounded-lg ${rowOpacity}`;
        dayRow.innerHTML = `
            <input type="checkbox" id="day-${key}" ${dayData.active ? 'checked' : ''} class="w-4 h-4 text-sky-600 rounded" ${is24h ? 'disabled' : ''}>
            <label for="day-${key}" class="text-sm font-medium text-slate-700 w-32">${label}</label>
            <input type="time" id="start-${key}" value="${dayData.start}" class="border border-slate-300 rounded px-2 py-1 text-sm" ${(!dayData.active || is24h) ? 'disabled' : ''}>
            <span class="text-slate-500 text-sm">até</span>
            <input type="time" id="end-${key}" value="${dayData.end}" class="border border-slate-300 rounded px-2 py-1 text-sm" ${(!dayData.active || is24h) ? 'disabled' : ''}>
        `;
        
        const checkbox = dayRow.querySelector(`#day-${key}`);
        if (!is24h) {
            checkbox.addEventListener('change', function() {
                dayRow.querySelector(`#start-${key}`).disabled = !this.checked;
                dayRow.querySelector(`#end-${key}`).disabled   = !this.checked;
            });
        }
        hoursContainer.appendChild(dayRow);
    });
}

async function toggle24hMode() {
    const newMode = _currentBotMode === 'always' ? 'hours' : 'always';
    try {
        const r = await fetch('/api/bot/toggle', {
            method: 'POST', headers: getApiHeaders(),
            body: JSON.stringify({ mode: newMode })
        });
        if (!r.ok) throw new Error();
        _currentBotMode = newMode;
        renderHours();
        updateBotStatusUI(_currentBotMode !== 'off', _currentBotMode);
        showToast('success', newMode === 'always' ? 'Modo 24h ativado! A IA responder? sempre.' : 'Voltando para horário de funcionamento.');
    } catch(e) {
        showToast('error', 'Erro ao alterar modo');
    }
}

async function loadConfig() {
    if (!currentTenantId) return;
    
    try {
        const response = await fetchWithTimeout(getApiUrl('/api/config'), {
            headers: getApiHeaders()
        }, PANEL_FETCH_TIMEOUT_MS);
        
        if (response.ok) {
            clinicConfig = await response.json();
            renderConfigSettings();
            ensureTutorialHelpCard();
            if (getCurrentActorRole() === 'chefe') {
                loadSecuritySettings();
            }
        }
    } catch (error) {
        console.error('Erro ao carregar configurações:', error);
    }
}

function renderConfigSettings() {
    if (Array.isArray(clinicConfig.procedimentosOdontologicos) && clinicConfig.procedimentosOdontologicos.length) {
        const existingServices = sanitizeServicesList(clinicConfig.services);
        const existingByName = new Map(existingServices.map((service) => [String(service.name || '').toLowerCase(), service]));
        clinicConfig.services = clinicConfig.procedimentosOdontologicos.map((proc) => {
            const name = String(proc.nome_procedimento || '').trim();
            const existing = existingByName.get(name.toLowerCase());
            return {
                id: proc.id || existing?.id || `svc-${name.toLowerCase().replace(/\s+/g, '-')}`,
                name,
                durationMin: Math.max(15, Number(proc.duracao_padrao) || existing?.durationMin || 60),
                price: normalizeServicePrice(proc.preco ?? proc.valor ?? proc.price ?? proc.preco_padrao ?? proc.valor_padrao ?? existing?.price),
                type: normalizeServiceType(proc.tipo ?? proc.type ?? existing?.type),
                active: proc.ativo !== false && (existing?.active !== false)
            };
        });
    }
    if (!Array.isArray(clinicConfig.services)) clinicConfig.services = [];
    if (document.getElementById('config-interval')) {
        document.getElementById('config-interval').value = clinicConfig.appointmentInterval || 60;
    }
    if (document.getElementById('config-max-daily')) {
        document.getElementById('config-max-daily').value = clinicConfig.maxAppointmentsPerDay || 20;
    }
    if (document.getElementById('config-notice')) {
        document.getElementById('config-notice').value = clinicConfig.minAppointmentNotice || 30;
    }
    if (document.getElementById('config-block-holidays')) {
        document.getElementById('config-block-holidays').checked = clinicConfig.blockHolidays !== false;
    }
    if (document.getElementById('config-auto-confirm')) {
        document.getElementById('config-auto-confirm').checked = clinicConfig.autoConfirmAppointments !== false;
    }
    renderServicesList();
    updateProcedureSelects();
}

function ensureTutorialHelpCard() {
    return;
    const settingsSection = document.getElementById('settings');
    if (!settingsSection) return;
    if (document.getElementById('zendoc-tutorial-help-card')) return;
    let grid = null;
    try {
        grid = settingsSection.querySelector(':scope > .grid');
    } catch (_) {
        grid = settingsSection.querySelector('.grid');
    }
    if (!grid) return;

    const card = document.createElement('div');
    card.id = 'zendoc-tutorial-help-card';
    card.className = 'rounded-2xl border border-slate-200 bg-white p-5';
    card.innerHTML = `
        <h3 class="font-semibold text-slate-800 mb-1">Ajuda & Tutorial</h3>
        <p class="text-sm text-slate-500 mb-4">Reveja o tutorial de introdução ao sistema a qualquer momento.</p>
        <button onclick="ZendocTutorial && ZendocTutorial.restart()" class="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-sky-50 border border-sky-200 text-sky-700 text-sm font-semibold hover:bg-sky-100 transition-colors">
            <i class="fa-solid fa-graduation-cap"></i> Rever Tutorial
        </button>
    `;

    grid.appendChild(card);
}

function renderSecuritySettings(data) {
    securityState.settings = data || null;
    const settings = data?.settings || {};
    const me = data?.me || {};
    const setValue = (id, value) => { const el = document.getElementById(id); if (el) el.value = value ?? ''; };
    setValue('security-max-sessions', settings.maxSessions || 5);
    setValue('security-session-expiry', settings.purgeWindowDays || 30);
    const mfaStatus = document.getElementById('security-mfa-status');
    const mfaToggleButton = document.getElementById('security-mfa-toggle-btn');
    if (mfaStatus) {
        mfaStatus.textContent = me.mfaEnabled ? 'Proteção em duas etapas ativada.' : 'Proteção em duas etapas desativada.';
    }
    if (mfaToggleButton) {
        mfaToggleButton.textContent = me.mfaEnabled ? 'Desativar MFA' : 'Ativar MFA';
        mfaToggleButton.className = me.mfaEnabled ?
            'w-full px-4 py-2 border border-slate-300 text-slate-700 rounded-lg hover:bg-slate-100 transition-colors'
            : 'w-full px-4 py-2 bg-sky-600 text-white rounded-lg hover:bg-sky-700 transition-colors';
    }
}

async function loadSecuritySettings() {
    if (!currentTenantId || getCurrentActorRole() !== 'chefe') return;
    const session = window._session || {};
    if (!session.token) return;
    try {
        const response = await fetch('/api/security/settings', { headers: getApiHeaders() });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao carregar segurança');
        renderSecuritySettings(data);
    } catch (error) {
        console.error('Erro ao carregar segurança:', error);
    }
}

async function saveSecuritySettings() {
    if (!currentTenantId || getCurrentActorRole() !== 'chefe') return;
    const payload = {
        maxSessions: Number(document.getElementById('security-max-sessions')?.value || 5),
        purgeWindowDays: Number(document.getElementById('security-session-expiry')?.value || 30)
    };
    try {
        const response = await fetch('/api/security/settings', {
            method: 'PUT',
            headers: getApiHeaders(),
            body: JSON.stringify(payload)
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao salvar politicas');
        showToast('success', 'Configurações de segurança salvas');
        renderSecuritySettings({ ...(securityState.settings || {}), ...data, settings: data.settings || payload });
    } catch (error) {
        showToast('error', error.message || 'Erro ao salvar segurança');
    }
}

async function loadSecuritySessions() {
    const box = document.getElementById('security-sessions-list');
    const count = document.getElementById('security-sessions-count');
    if (!box || getCurrentActorRole() !== 'chefe') return;
    try {
        const response = await fetch('/api/security/sessions', { headers: getApiHeaders() });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao carregar sessoes');
        if (count) count.textContent = String(data.total || 0);
        const myUserId = String(currentActor?.userId || window._session?.actorUserId || '').trim();
        const lastLoginEl = document.getElementById('security-last-login');
        const myLastLogin = (data.sessions || []).find((session) => String(session.user_id || '') === myUserId)?.last_seen_at || (data.sessions || [])[0]?.last_seen_at || null;
        if (lastLoginEl) lastLoginEl.textContent = myLastLogin ? new Date(myLastLogin).toLocaleString('pt-BR') : 'Sem registro';
        if (!Array.isArray(data.sessions) || !data.sessions.length) {
            box.innerHTML = '<p>Nenhuma sessão ativa.</p>';
            return;
        }
        box.innerHTML = data.sessions.map((session) => `
            <div class="rounded-lg border border-slate-200 bg-white px-3 py-3 flex items-start justify-between gap-3">
                <div>
                    <p class="font-medium text-slate-800">${escapeHtml(session.user_name || session.user_email || 'Sessao')}</p>
                    <p class="text-xs text-slate-500 mt-1">${escapeHtml(session.ip || 'IP desconhecido')} ? ${escapeHtml(session.device_info?.platform || session.device_info?.userAgent || 'Dispositivo')}</p>
                    <p class="text-xs text-slate-400 mt-1">Ultima atividade: ${session.last_seen_at ? new Date(session.last_seen_at).toLocaleString('pt-BR') : '-'}</p>
                </div>
                <button onclick="revokeSecuritySession('${session.id}')" class="text-red-600 hover:text-red-700 text-sm">Encerrar sessão</button>
            </div>
        `).join('');
    } catch (error) {
        box.innerHTML = `<p>${escapeHtml(error.message || 'Erro ao carregar sessoes')}</p>`;
    }
}

async function revokeSecuritySession(sessionId) {
    if (!sessionId) return;
    try {
        const response = await fetch(`/api/security/sessions/${encodeURIComponent(sessionId)}/revoke`, {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify({})
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao revogar sessão');
        showToast('success', 'Sessao revogada');
        await loadSecuritySessions();
    } catch (error) {
        showToast('error', error.message || 'Erro ao revogar sessão');
    }
}

async function revokeAllSecuritySessions() {
    if (getCurrentActorRole() !== 'chefe') return;
    try {
        const response = await fetch('/api/auth/revoke-all', {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify({})
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao revogar sessões');
        showToast('success', `Sessoes revogadas: ${data.revoked || 0}`);
        await loadSecuritySessions();
    } catch (error) {
        showToast('error', error.message || 'Erro ao revogar sessões');
    }
}

async function loadSecurityAlerts() {
    const box = document.getElementById('security-alerts-list');
    if (!box || getCurrentActorRole() !== 'chefe') return;
    try {
        const response = await fetch('/api/security/alerts?limit=12', { headers: getApiHeaders() });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao carregar alertas');
        if (!Array.isArray(data.alerts) || !data.alerts.length) {
            box.innerHTML = '<p>Nenhum alerta recente.</p>';
            return;
        }
        box.innerHTML = data.alerts.map((alert) => `
            <div class="rounded-lg border ${alert.severity === 'high' ? 'border-red-200 bg-red-50' : 'border-slate-200 bg-white'} px-3 py-3">
                <p class="font-medium ${alert.severity === 'high' ? 'text-red-700' : 'text-slate-800'}">${escapeHtml(alert.message || alert.type || 'Alerta')}</p>
                <p class="text-xs text-slate-500 mt-1">${alert.createdAt ? new Date(alert.createdAt).toLocaleString('pt-BR') : '-'}</p>
            </div>
        `).join('');
    } catch (error) {
        box.innerHTML = `<p>${escapeHtml(error.message || 'Erro ao carregar alertas')}</p>`;
    }
}

async function loadSecurityLockedUsers() {
    const box = document.getElementById('security-locked-users-list');
    if (!box || getCurrentActorRole() !== 'chefe') return;
    try {
        const response = await fetch('/api/security/locked-users', { headers: getApiHeaders() });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao carregar usuarios bloqueados');
        if (!Array.isArray(data.users) || !data.users.length) {
            box.innerHTML = '<p>Nenhum usuario bloqueado.</p>';
            return;
        }
        box.innerHTML = data.users.map((user) => `
            <div class="rounded-lg border border-slate-200 bg-white px-3 py-3 flex items-start justify-between gap-3">
                <div>
                    <p class="font-medium text-slate-800">${escapeHtml(user.nome || user.email || 'Usuario')}</p>
                    <p class="text-xs text-slate-500 mt-1">${escapeHtml(user.role || '')} ? bloqueado ate ${user.lockedUntil ? new Date(user.lockedUntil).toLocaleString('pt-BR') : '-'}</p>
                </div>
                <button onclick="unlockSecurityUser('${user.id}')" class="text-emerald-600 hover:text-emerald-700 text-sm">Desbloquear</button>
            </div>
        `).join('');
    } catch (error) {
        box.innerHTML = `<p>${escapeHtml(error.message || 'Erro ao carregar usuarios bloqueados')}</p>`;
    }
}

function buildDefaultSecuritySettingsFrontend() {
    return {
        maxSessions: 5,
        purgeWindowDays: 30,
        passwordMaxAgeDays: 90
    };
}

renderSecuritySettings = function renderSecuritySettingsPatched(data) {
    securityState.settings = data || null;
    const settings = {
        ...buildDefaultSecuritySettingsFrontend(),
        ...((data && data.settings) || {})
    };
    const me = data?.me || {};
    const setValue = (id, value) => {
        const el = document.getElementById(id);
        if (el) el.value = value ?? '';
    };
    setValue('security-max-sessions', settings.maxSessions || 5);
    setValue('security-session-expiry', settings.purgeWindowDays || 30);
    setValue('security-password-max-age', settings.passwordMaxAgeDays || 90);
    const passwordStatus = document.getElementById('security-password-status');
    if (passwordStatus) {
        const age = Number(me.passwordAgeDays || 0);
        passwordStatus.textContent = me.passwordRotationDue
            ? `A senha atual tem ${age} dia(s) e ja entrou na faixa recomendada de troca.`
            : `A senha atual tem ${age} dia(s). Limite recomendado: ${settings.passwordMaxAgeDays} dia(s).`;
    }
};

saveSecuritySettings = async function saveSecuritySettingsPatched() {
    if (!currentTenantId || getCurrentActorRole() !== 'chefe') return;
    const payload = {
        maxSessions: Number(document.getElementById('security-max-sessions')?.value || 5),
        purgeWindowDays: Number(document.getElementById('security-session-expiry')?.value || 30),
        passwordMaxAgeDays: Number(document.getElementById('security-password-max-age')?.value || 90)
    };
    try {
        const response = await fetch('/api/security/settings', {
            method: 'PUT',
            headers: getApiHeaders(),
            body: JSON.stringify(payload)
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao salvar politicas');
        renderSecuritySettings({
            ...(securityState.settings || {}),
            ...data,
            settings: {
                ...buildDefaultSecuritySettingsFrontend(),
                ...(data.settings || payload)
            }
        });
        showToast('success', 'Seguranca salva com sucesso');
    } catch (error) {
        showToast('error', error.message || 'Erro ao salvar seguranca');
    }
};

resetSecuritySettings = function resetSecuritySettingsPatched() {
    renderSecuritySettings({
        ...(securityState.settings || {}),
        settings: buildDefaultSecuritySettingsFrontend(),
        me: securityState.settings?.me || {}
    });
    saveSecuritySettings();
};

async function unlockSecurityUser(userId) {
    try {
        const response = await fetch(`/api/security/users/${encodeURIComponent(userId)}/unlock`, {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify({})
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao desbloquear usuario');
        showToast('success', 'Usuario desbloqueado');
        await loadSecurityLockedUsers();
    } catch (error) {
        showToast('error', error.message || 'Erro ao desbloquear usuario');
    }
}

async function startSecurityMfaSetup() {
    if (getCurrentActorRole() !== 'chefe') return;
    try {
        const response = await fetch('/api/auth/mfa/setup', {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify({})
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao iniciar MFA');
        securityState.mfaSetup = data;
        const panel = document.getElementById('security-mfa-setup-panel');
        const qr = document.getElementById('security-mfa-qr');
        const recovery = document.getElementById('security-mfa-recovery');
        if (panel) panel.classList.remove('hidden');
        if (qr) qr.innerHTML = `<img src="${data.qrCodeDataUri}" alt="QR Code MFA" class="w-48 h-48 rounded-xl border border-slate-200 bg-white p-2">`;
        if (recovery) recovery.innerHTML = `<p class="font-medium text-slate-700 mb-2">Codigos de recuperacao</p><p class="text-xs leading-6">${(data.recoveryCodes || []).map((code) => `<span class="inline-flex mr-2 mb-2 rounded bg-slate-100 px-2 py-1">${escapeHtml(code)}</span>`).join('')}</p>`;
        showToast('success', 'QR Code MFA gerado');
    } catch (error) {
        showToast('error', error.message || 'Erro ao configurar MFA');
    }
}

async function confirmSecurityMfa() {
    const code = String(document.getElementById('security-mfa-confirm-code')?.value || '').trim();
    if (!code) {
        showToast('error', 'Informe o código TOTP');
        return;
    }
    try {
        const response = await fetch('/api/auth/mfa/confirm', {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify({ code })
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao confirmar MFA');
        showToast('success', 'MFA habilitado com sucesso');
        const panel = document.getElementById('security-mfa-setup-panel');
        if (panel) panel.classList.add('hidden');
        await loadSecuritySettings();
    } catch (error) {
        showToast('error', error.message || 'Erro ao confirmar MFA');
    }
}

async function disableSecurityMfa() {
    const code = await openPromptDialog({
        title: 'Desabilitar MFA',
        message: 'Informe o código atual do autenticador para desabilitar o MFA.',
        label: 'Código TOTP',
        placeholder: 'Digite o código',
        confirmText: 'Desabilitar',
        tone: 'warning'
    });
    if (!code) return;
    try {
        const response = await fetch('/api/auth/mfa/disable', {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify({ code })
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao desabilitar MFA');
        showToast('success', 'MFA desabilitado');
        await loadSecuritySettings();
    } catch (error) {
        showToast('error', error.message || 'Erro ao desabilitar MFA');
    }
}

async function toggleSecurityMfa() {
    const me = securityState?.settings?.me || {};
    if (me.mfaEnabled) {
        await disableSecurityMfa();
        return;
    }
    await startSecurityMfaSetup();
}

function normalizeServiceType(value) {
    const normalized = String(value || '').trim().toLowerCase();
    if (normalized === 'produto' || normalized === 'product') return 'produto';
    return 'servico';
}

function normalizeServicePrice(value) {
    const price = Number(value);
    if (!Number.isFinite(price) || price < 0) return 0;
    return Math.round((price + Number.EPSILON) * 100) / 100;
}

function sanitizeServicesList(rawServices) {
    const services = Array.isArray(rawServices) ? rawServices : [];
    const seen = new Set();
    return services
        .map(s => ({
            id: s?.id || `svc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            name: String(s?.name || '').trim(),
            durationMin: Math.max(15, Number(s?.durationMin) || 60),
            price: normalizeServicePrice(s?.price ?? s?.preco ?? s?.valor),
            type: normalizeServiceType(s?.type ?? s?.tipo),
            active: s?.active !== false
        }))
        .filter(s => {
            if (!s.name) return false;
            const key = s.name.toLowerCase();
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
}

function renderServicesList() {
    const tbody = document.getElementById('services-table-body');
    if (!tbody) return;
    clinicConfig.services = sanitizeServicesList(clinicConfig.services);
    const financeEnabled = currentFeatures.financeiro !== false;
    if (!clinicConfig.services.length) {
        const cols = financeEnabled ? 6 : 5;
        tbody.innerHTML = `<tr><td colspan="${cols}" class="px-4 py-4 text-sm text-slate-500 text-center">Nenhum serviço cadastrado</td></tr>`;
        return;
    }
    tbody.innerHTML = clinicConfig.services.map(service => `
        <tr>
            <td class="px-4 py-3 text-sm text-slate-800">${service.name}</td>
            <td class="px-4 py-3 text-sm text-slate-600">${service.type === 'produto' ? 'Produto' : 'Serviço'}</td>
            <td class="px-4 py-3 text-sm text-slate-600">${service.durationMin} min</td>
            <td class="px-4 py-3 text-sm text-slate-600${financeEnabled ? '' : ' hidden'}">${service.price > 0 ? formatFinanceMoney(service.price) : 'Não definido'}</td>
            <td class="px-4 py-3 text-center">
                <span class="inline-flex items-center px-2 py-1 text-xs font-semibold rounded-full ${service.active ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-700'}">
                    ${service.active ? 'Ativo' : 'Inativo'}
                </span>
            </td>
            <td class="px-4 py-3">
                <div class="flex justify-center gap-2">
                    <button onclick="toggleServiceActive('${service.id}')" class="text-sky-600 hover:text-sky-700 p-2 hover:bg-sky-50 rounded" title="Ativar/Inativar">
                        <i class="fa-solid ${service.active ? 'fa-toggle-on' : 'fa-toggle-off'}"></i>
                    </button>
                    <button onclick="editService('${service.id}')" class="text-amber-600 hover:text-amber-700 p-2 hover:bg-amber-50 rounded" title="Editar">
                        <i class="fa-solid fa-edit"></i>
                    </button>
                    <button onclick="deleteService('${service.id}')" class="text-red-600 hover:text-red-700 p-2 hover:bg-red-50 rounded" title="Excluir">
                        <i class="fa-solid fa-trash"></i>
                    </button>
                </div>
            </td>
        </tr>
    `).join('');
    if (currentSectionId === 'finance' && financeEnabled) {
        renderServicePricingSummary(financeSelectedPeriod);
    }
}

function addService() {
    const nameInput = document.getElementById('service-name-input');
    const durationInput = document.getElementById('service-duration-input');
    const priceInput = document.getElementById('service-price-input');
    const typeInput = document.getElementById('service-type-input');
    const name = String(nameInput?.value || '').trim();
    const durationMin = Math.max(15, Number(durationInput?.value) || 60);
    const financeEnabled = currentFeatures.financeiro !== false;
    const price = financeEnabled ? normalizeServicePrice(priceInput?.value) : 0;
    const type = normalizeServiceType(typeInput?.value || 'servico');
    if (!name) {
        showToast('error', 'Informe o nome do serviço');
        return;
    }
    clinicConfig.services = sanitizeServicesList([
        ...(clinicConfig.services || []),
        { id: `svc-${Date.now()}`, name, durationMin, price, type, active: true }
    ]);
    if (nameInput) nameInput.value = '';
    if (durationInput) durationInput.value = '';
    if (priceInput) priceInput.value = '';
    if (typeInput) typeInput.value = 'servico';
    renderServicesList();
    updateProcedureSelects();
    saveGeneralConfig();
}

function editService(serviceId) {
    openServiceModal(serviceId);
}

function openServiceModal(serviceId) {
    const idInput = document.getElementById('service-id');
    const nameInput = document.getElementById('service-name');
    const durationInput = document.getElementById('service-duration');
    const priceInput = document.getElementById('service-price');
    const typeInput = document.getElementById('service-type');
    const activeInput = document.getElementById('service-active');
    const title = document.getElementById('service-modal-title');
    const service = (clinicConfig.services || []).find(s => s.id === serviceId);
    const financeEnabled = currentFeatures.financeiro !== false;

    if (service) {
        if (title) title.textContent = 'Editar serviço';
        if (idInput) idInput.value = service.id;
        if (nameInput) nameInput.value = service.name || '';
        if (durationInput) durationInput.value = service.durationMin || 60;
        if (priceInput) priceInput.value = financeEnabled ? (service.price || 0) : 0;
        if (typeInput) typeInput.value = normalizeServiceType(service.type);
        if (activeInput) activeInput.checked = service.active !== false;
    } else {
        if (title) title.textContent = 'Novo serviço';
        if (idInput) idInput.value = '';
        if (nameInput) nameInput.value = '';
        if (durationInput) durationInput.value = 60;
        if (priceInput) priceInput.value = financeEnabled ? '' : 0;
        if (typeInput) typeInput.value = 'servico';
        if (activeInput) activeInput.checked = true;
    }
    if (priceInput) priceInput.disabled = !financeEnabled;

    openModal('service-modal');
}

function submitServiceForm(event) {
    event.preventDefault();
    const idInput = document.getElementById('service-id');
    const nameInput = document.getElementById('service-name');
    const durationInput = document.getElementById('service-duration');
    const priceInput = document.getElementById('service-price');
    const typeInput = document.getElementById('service-type');
    const activeInput = document.getElementById('service-active');

    const name = String(nameInput?.value || '').trim();
    if (!name) {
        showToast('error', 'Informe o nome do serviço');
        return;
    }
    const durationMin = Math.max(5, Number(durationInput?.value) || 60);
    const financeEnabled = currentFeatures.financeiro !== false;
    const price = financeEnabled ? normalizeServicePrice(priceInput?.value) : 0;
    const type = normalizeServiceType(typeInput?.value || 'servico');
    const active = activeInput?.checked !== false;
    const id = idInput?.value || `svc-${Date.now()}`;

    const updatedService = { id, name, durationMin, price, type, active };
    const services = Array.isArray(clinicConfig.services) ? [...clinicConfig.services] : [];
    const existingIndex = services.findIndex(s => s.id === id);
    if (existingIndex >= 0) {
        services[existingIndex] = { ...services[existingIndex], ...updatedService };
    } else {
        services.push(updatedService);
    }

    clinicConfig.services = sanitizeServicesList(services);
    renderServicesList();
    updateProcedureSelects();
    saveGeneralConfig();
    closeModal('service-modal');
}

async function deleteService(serviceId) {
    const service = (clinicConfig.services || []).find(s => s.id === serviceId);
    if (!service) return;
    const ok = await openConfirmDialog({
        title: 'Excluir serviço',
        message: `Excluir o serviço "${service.name}"?`,
        confirmText: 'Excluir',
        tone: 'danger'
    });
    if (!ok) return;
    clinicConfig.services = (clinicConfig.services || []).filter(s => s.id !== serviceId);
    renderServicesList();
    updateProcedureSelects();
    saveGeneralConfig();
}

function toggleServiceActive(serviceId) {
    const service = (clinicConfig.services || []).find(s => s.id === serviceId);
    if (!service) return;
    service.active = !service.active;
    renderServicesList();
    updateProcedureSelects();
    saveGeneralConfig();
}

// === FUNCIONÁRIOS ===
async function loadEmployees() {
    if (!currentTenantId) return;
    
    try {
        const response = await fetch(getApiUrl('/api/employees'), {
            headers: getApiHeaders()
        });
        
        if (response.ok) {
            employees = await response.json();
            await loadEmployeeReviewSummaries();
            renderEmployeesList();
            updateDoctorSelects();
            updateProcedureSelects();
            await loadCurrentActorReviewSummary();
        }
    } catch (error) {
        console.error('Erro ao carregar funcionários:', error);
    }
}

function renderEmployeesList() {
    const employeesList = document.getElementById('employees-list');
    if (!employeesList) return;
    const isChief = getCurrentActorRole() === 'chefe';
    
    if (employees.length === 0) {
        employeesList.innerHTML = '<p class="text-sm text-slate-500 text-center py-4">Nenhum funcionario cadastrado</p>';
        return;
    }
    
    employeesList.innerHTML = employees.map(emp => `
        <div class="flex items-center justify-between p-3 bg-slate-50 rounded-lg hover:bg-slate-100 transition-colors group">
            <div class="flex items-center gap-3 flex-1 min-w-0">
                <div class="w-10 h-10 rounded-full bg-sky-100 flex items-center justify-center shrink-0">
                    <i class="fa-solid fa-user-doctor text-sky-600"></i>
                </div>
                <div class="flex-1 min-w-0">
                    <p class="font-medium text-slate-800 text-sm truncate">${escapeHtml(emp.name || 'Funcionário')} ${(() => {
                        const summary = emp.review_summary || employeeReviewSummaries[String(emp.id)] || { avg_rating: 0, count: 0 };
                        const canShow = !!reviewsPanelState?.settings?.show_stars_on_profiles;
                        const count = Number(summary?.count || 0);
                        if (!canShow || count <= 0) return '';
                        const avg = Number(summary?.avg_rating || 0).toFixed(1);
                        return `<span class="ml-2 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 text-[11px] font-semibold"><i class="fa-solid fa-star text-[10px]"></i>${avg} (${count})</span>`;
                    })()}</p>
                    <p class="text-xs text-slate-500">${escapeHtml(getRoleLabel(emp.role || 'dentista'))} • ${escapeHtml(emp.specialty || getRoleLabel(emp.role || 'dentista'))}</p>
                    ${emp.email ? `<p class="text-xs text-slate-400">${escapeHtml(emp.email)}</p>` : ''}
                    ${(emp.phone || emp.commission_percentage !== undefined) ? `<p class="text-xs text-slate-400">${emp.phone ? escapeHtml(emp.phone) : 'Sem telefone'}${emp.commission_percentage !== undefined ? ` • Comissão ${Number(emp.commission_percentage || 0).toLocaleString('pt-BR')}%` : ''}</p>` : ''}
                </div>
            </div>
            <div class="flex items-center gap-2 ${isChief ? 'opacity-0 group-hover:opacity-100 transition-opacity' : ''}">
                <span class="inline-flex items-center px-2 py-1 rounded-full text-xs font-semibold ${String(emp.status || 'ativo').toLowerCase() === 'inativo' ? 'bg-red-100 text-red-700' : 'bg-emerald-100 text-emerald-700'}">
                    ${String(emp.status || 'ativo').toLowerCase() === 'inativo' ? 'Inativo' : 'Ativo'}
                </span>
                ${isChief ? `
                <button onclick="openEmployeeAuditHistory('${emp.userId || ''}', '${String(emp.name || '').replace(/'/g, "\\'")}')"
                        class="text-sky-600 hover:text-sky-700 p-2 hover:bg-sky-50 rounded transition-all"
                        title="Histórico de alterações">
                    <i class="fa-solid fa-clock-rotate-left"></i>
                </button>
                <button onclick="openEditEmployee('${emp.id}')" 
                        class="text-amber-600 hover:text-amber-700 p-2 hover:bg-amber-50 rounded transition-all" 
                        title="Editar">
                    <i class="fa-solid fa-edit"></i>
                </button>
                <button onclick="openDeleteEmployee('${emp.id}', '${emp.name.replace(/'/g, "\\'")}')" 
                        class="text-red-600 hover:text-red-700 p-2 hover:bg-red-50 rounded transition-all" 
                        title="Excluir">
                    <i class="fa-solid fa-trash"></i>
                </button>
                ` : ''}
            </div>
        </div>
    `).join('');
    employeesList.innerHTML = employeesList.innerHTML
        .replaceAll('FuncionÃ¡rio', 'Funcionario')
        .replaceAll('â€¢', '&middot;')
        .replaceAll('ComissÃ£o', 'Comissao');
    employeesList.innerHTML = employeesList.innerHTML
        .replaceAll('Funcion\u00c3\u00a1rio', 'Funcionario')
        .replaceAll('\u00e2\u20ac\u00a2', '&middot;')
        .replaceAll('Comiss\u00c3\u00a3o', 'Comissao');
}

function isClinicalDentist(employee) {
    const role = normalizeFrontendRole(employee?.role || '');
    if (role === 'secretaria') return false;
    if (role === 'dentista') return true;
    const specialty = String(employee?.specialty || '').toLowerCase();
    if (!specialty) return true;
    return !specialty.includes('secret') && !specialty.includes('asb') && !specialty.includes('auxiliar');
}

function updateDoctorSelects() {
    const selects = document.querySelectorAll('#appointment-doctor');
    const doctorOptions = (employees || []).filter((emp) => isClinicalDentist(emp));
    selects.forEach(select => {
        const currentValue = select.value;
        select.innerHTML = '<option value="">Selecione...</option>';
        doctorOptions.forEach(emp => {
            select.innerHTML += `<option value="${emp.name}">${emp.name} - ${emp.specialty || 'Dentista'}</option>`;
        });
        if (currentValue) {
            select.value = currentValue;
        }
    });
}

function updateProcedureSelects() {
    const selects = document.querySelectorAll('#appointment-procedure');
    const activeServices = sanitizeServicesList(clinicConfig.services).filter(s => s.active !== false);
    selects.forEach(select => {
        const currentValue = select.value;
        select.innerHTML = '<option value="">Selecione...</option>';
        activeServices.forEach(service => {
            const priceLabel = service.price > 0 ? ` ? ${formatFinanceMoney(service.price)}` : '';
            select.innerHTML += `<option value="${service.name}">${service.name} (${service.durationMin} min${priceLabel})</option>`;
        });
        if (currentValue && activeServices.some(s => s.name === currentValue)) {
            select.value = currentValue;
        }
    });
}

function openAddEmployeeModal() {
    if (getCurrentActorRole() !== 'chefe') {
        showToast('error', 'Apenas o Chefe pode gerenciar usuários');
        return;
    }
    document.getElementById('add-employee-name').value = '';
    document.getElementById('add-employee-email').value = '';
    document.getElementById('add-employee-password').value = '';
    document.getElementById('add-employee-role').value = 'dentista';
    document.getElementById('add-employee-status').value = 'ativo';
    document.getElementById('add-employee-specialty').value = '';
    document.getElementById('add-employee-cro').value = '';
    document.getElementById('add-employee-phone').value = '';
    document.getElementById('add-employee-commission').value = '';
    if (typeof window.setEmployeePermissions === 'function') window.setEmployeePermissions('add', null, 'dentista');
    openModal('employee-add-modal');
}

async function saveNewEmployee(event) {
    event.preventDefault();
    
    const name = document.getElementById('add-employee-name').value.trim();
    const email = document.getElementById('add-employee-email').value.trim().toLowerCase();
    const password = document.getElementById('add-employee-password').value;
    const role = document.getElementById('add-employee-role').value;
    const status = document.getElementById('add-employee-status').value;
    const specialty = document.getElementById('add-employee-specialty').value;
    const cro = document.getElementById('add-employee-cro').value;
    const phone = document.getElementById('add-employee-phone').value;
    const commission_percentage = Number(document.getElementById('add-employee-commission').value || 0);
    const permissions = typeof window.collectEmployeePermissions === 'function' ? window.collectEmployeePermissions('add') : {};
    
    const created = await addEmployee({ name, email, password, role, status, specialty, cro, phone, commission_percentage, permissions });
    if (created) closeModal('employee-add-modal');
}

function openEditEmployee(employeeId) {
    if (getCurrentActorRole() !== 'chefe') {
        showToast('error', 'Apenas o Chefe pode gerenciar usuários');
        return;
    }
    const employee = employees.find(e => e.id === employeeId);
    if (!employee) {
        showToast('error', 'Funcionário não encontrado');
        return;
    }
    
    document.getElementById('edit-employee-id').value = employee.id;
    document.getElementById('edit-employee-name').value = employee.name;
    document.getElementById('edit-employee-email').value = employee.email || '';
    document.getElementById('edit-employee-password').value = '';
    document.getElementById('edit-employee-role').value = normalizeFrontendRole(employee.role || 'dentista');
    document.getElementById('edit-employee-status').value = String(employee.status || (employee.active === false ? 'inativo' : 'ativo')).toLowerCase();
    document.getElementById('edit-employee-specialty').value = employee.specialty || 'Dentista Clínico Geral';
    document.getElementById('edit-employee-cro').value = employee.cro || '';
    document.getElementById('edit-employee-phone').value = employee.phone || '';
    document.getElementById('edit-employee-commission').value = Number(employee.commission_percentage || 0);
    if (typeof window.setEmployeePermissions === 'function') window.setEmployeePermissions('edit', employee.permissions || null, employee.role || 'dentista');
    
    openModal('employee-edit-modal');
}

async function saveEmployeeEdit(event) {
    event.preventDefault();
    if (!currentTenantId) return;
    
    const employeeId = document.getElementById('edit-employee-id').value;
    const name = document.getElementById('edit-employee-name').value.trim();
    const email = document.getElementById('edit-employee-email').value.trim().toLowerCase();
    const password = document.getElementById('edit-employee-password').value;
    const role = document.getElementById('edit-employee-role').value;
    const status = document.getElementById('edit-employee-status').value;
    const specialty = document.getElementById('edit-employee-specialty').value;
    const cro = document.getElementById('edit-employee-cro').value;
    const phone = document.getElementById('edit-employee-phone').value;
    const commission_percentage = Number(document.getElementById('edit-employee-commission').value || 0);
    const permissions = typeof window.collectEmployeePermissions === 'function' ? window.collectEmployeePermissions('edit') : {};
    
    try {
        const payload = { name, email, role, status, specialty, cro, phone, commission_percentage, permissions };
        if (password) payload.password = password;
        const response = await fetch(`/api/employees/${employeeId}`, {
            method: 'PUT',
            headers: getApiHeaders(),
            body: JSON.stringify(payload)
        });

        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            throw new Error(data.error || 'Falha ao atualizar funcionário');
        }

        showToast('success', 'Funcionário atualizado com sucesso!');
        closeModal('employee-edit-modal');
        await loadEmployees();
    } catch (error) {
        console.error('Erro ao atualizar funcionário:', error);
        showToast('error', error.message || 'Erro ao atualizar funcionário');
    }
}

function openDeleteEmployee(employeeId, employeeName) {
    if (getCurrentActorRole() !== 'chefe') {
        showToast('error', 'Apenas o Chefe pode gerenciar usuários');
        return;
    }
    document.getElementById('delete-employee-id').value = employeeId;
    document.getElementById('delete-employee-name').textContent = employeeName;
    openModal('employee-delete-modal');
}

async function confirmDeleteEmployee() {
    if (!currentTenantId) return;
    const employeeId   = document.getElementById('delete-employee-id').value;
    const deleteSecret = document.getElementById('delete-employee-secret')?.value || '';
    if (!deleteSecret) { showToast('error', 'Informe a senha de exclusão'); return; }
    try {
        const response = await fetch(`/api/employees/${employeeId}`, {
            method: 'DELETE', headers: getApiHeaders(),
            body: JSON.stringify({ deleteSecret, password: deleteSecret })
        });
        const data = await response.json();
        if (response.ok) {
            showToast('success', 'Funcionário removido com sucesso!');
            closeModal('employee-delete-modal');
            const el = document.getElementById('delete-employee-secret');
            if (el) el.value = '';
            await loadEmployees();
        } else { showToast('error', data.error || 'Senha incorreta'); }
    } catch(e) { showToast('error', 'Erro ao remover funcionário'); }
}

async function addEmployee(payload) {
    if (!currentTenantId) return false;
    
    try {
        const response = await fetch('/api/employees', {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify(payload || {})
        });

        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            throw new Error(data.error || 'Falha ao adicionar funcionário');
        }

        showToast('success', 'Funcionário adicionado com sucesso!');
        await loadEmployees();
        return true;
    } catch (error) {
        console.error('Erro ao adicionar funcionário:', error);
        showToast('error', error.message || 'Erro ao adicionar funcionário');
        return false;
    }
}

async function deleteEmployee(employeeId) {
    const employee = employees.find(e => e.id === employeeId);
    if (employee) {
        openDeleteEmployee(employeeId, employee.name || 'este funcionário');
    }
}

// === AGENDAMENTOS ===
async function loadAppointments() {
    if (!currentTenantId) return;
    
    try {
        const response = await fetch(getApiUrl('/api/appointments'), {
            headers: getApiHeaders()
        });
        
        if (response.ok) {
            appointments = await response.json();
            renderAppointments();
            if (currentSectionId === 'finance') {
                renderServicePricingSummary(financeSelectedPeriod);
            }
        }
    } catch (error) {
        console.error('Erro ao carregar agendamentos:', error);
    }
}

function renderAppointments() {
    const tbody = document.getElementById('appointments-table-body');
    if (!tbody) return;
    
    let filteredAppointments = appointments;
    
    // Aplicar filtros
    if (currentAppointmentFilter.query) {
        const query = currentAppointmentFilter.query.toLowerCase();
        filteredAppointments = filteredAppointments.filter(apt => 
            (apt.patientName || '').toLowerCase().includes(query) ||
            (apt.phone || '').includes(query) ||
            String(resolveCpfForAppointment(apt)).toLowerCase().includes(query)
        );
    }
    
    if (currentAppointmentFilter.status !== 'all') {
        filteredAppointments = filteredAppointments.filter(apt => 
            apt.status === currentAppointmentFilter.status
        );
    }
    
    if (currentAppointmentFilter.date) {
        filteredAppointments = filteredAppointments.filter(apt => 
            apt.date === currentAppointmentFilter.date
        );
    }
    
    if (filteredAppointments.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" class="px-6 py-8 text-center text-slate-500">Nenhuma consulta encontrada</td></tr>';
        return;
    }
    
    // Função para verificar status de atraso
    const getDelayStatus = (dateStr, timeStr, status) => {
        if (status === 'Cancelado' || status === 'Realizado') {
            return 'none';
        }
        
        const [day, month, year] = dateStr.split('/').map(Number);
        const [hours, minutes] = timeStr.split(':').map(Number);
        const appointmentDate = new Date(year, month - 1, day, hours, minutes);
        const now = new Date();
        
        // Consulta passou (atrasada)
        if (appointmentDate < now) {
            return 'late';
        }
        
        // Consulta  hoje ou amanhã (atenção)
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const tomorrow = new Date(today);
        tomorrow.setDate(tomorrow.getDate() + 1);
        const appointmentDay = new Date(year, month - 1, day);
        appointmentDay.setHours(0, 0, 0, 0);
        
        if (appointmentDay.getTime() === today.getTime() || appointmentDay.getTime() === tomorrow.getTime()) {
            return 'warning';
        }
        
        return 'none';
    };
    
    tbody.innerHTML = filteredAppointments
        .sort((a, b) => {
            const [dayA, monthA, yearA] = a.date.split('/').map(Number);
            const [dayB, monthB, yearB] = b.date.split('/').map(Number);
            const dateA = new Date(yearA, monthA - 1, dayA);
            const dateB = new Date(yearB, monthB - 1, dayB);
            return dateB - dateA;
        })
        .map(apt => {
            const statusClass = `status-${apt.status.toLowerCase()}`;
            const createdByBadge = apt.createdBy === 'ai'  ?
                '<span class="badge-created-by ai ml-2"><i class="fa-solid fa-robot mr-1"></i>IA</span>'
                : '<span class="badge-created-by human ml-2"><i class="fa-solid fa-user mr-1"></i>Manual</span>';
            
            const delayStatus = getDelayStatus(apt.date, apt.time, apt.status);
            let rowClass = 'table-row-hover';
            let alertBadge = '';
            
            if (delayStatus === 'late') {
                rowClass += ' appointment-delay-row--late';
                alertBadge = '<span class="appointment-delay-badge appointment-delay-badge--late ml-2"><i class="fa-solid fa-exclamation-circle"></i>ATRASADA</span>';
            } else if (delayStatus === 'warning') {
                rowClass += ' appointment-delay-row--warning';
                alertBadge = '<span class="appointment-delay-badge appointment-delay-badge--warning ml-2"><i class="fa-solid fa-clock"></i>PRÓXIMA</span>';
            }
            
            return `
                <tr class="${rowClass}">
                    <td class="px-4 md:px-6 py-4">
                        <div>
                            <p class="font-medium text-slate-800 text-sm">${apt.patientName || 'N/A'}${alertBadge}</p>
                            <p class="text-xs text-slate-500 mt-1">${apt.phone || 'N/A'}</p>
                            ${createdByBadge}
                        </div>
                    </td>
                    <td class="px-4 md:px-6 py-4">
                        <p class="text-sm text-slate-800">${resolveCpfForAppointment(apt)}</p>
                    </td>
                    <td class="px-4 md:px-6 py-4">
                        <p class="text-sm text-slate-800 font-medium">${apt.date}</p>
                        <p class="text-xs text-slate-500 mt-1">${apt.time}</p>
                    </td>
                    <td class="px-4 md:px-6 py-4 hidden md:table-cell">
                        <p class="text-sm text-slate-800">${apt.doctor || 'N/A'}</p>
                        <p class="text-xs text-slate-500 mt-1">${apt.procedure || 'Consulta'}</p>
                    </td>
                    <td class="px-4 md:px-6 py-4">
                        <span class="status-tag ${statusClass}">${apt.status}</span>
                    </td>
                    <td class="px-4 md:px-6 py-4">
                        <div class="flex items-center justify-center gap-2">
                            <button onclick="openSendMsgModal('${apt.id}')" class="text-emerald-600 hover:text-emerald-700 p-2 hover:bg-emerald-50 rounded transition-all" title="Enviar comunicado"><i class="fa-brands fa-whatsapp"></i></button>
                            <button onclick="editAppointment('${apt.id}')" 
                                    class="text-amber-600 hover:text-amber-700 p-2 hover:bg-amber-50 rounded transition-all" 
                                    title="Editar">
                                <i class="fa-solid fa-edit"></i>
                            </button>
                            <button onclick="deleteAppointment('${apt.id}')" 
                                    class="text-red-600 hover:text-red-700 p-2 hover:bg-red-50 rounded transition-all" 
                                    title="Excluir">
                                <i class="fa-solid fa-trash"></i>
                            </button>
                        </div>
                    </td>
                </tr>
            `;
        }).join('');
}

function initializeAppointmentFilters() {
    const searchInput = document.getElementById('appointment-search');
    const statusFilter = document.getElementById('appointment-status-filter');
    const dateFilter = document.getElementById('appointment-date-filter');
    
    if (searchInput) {
        searchInput.addEventListener('input', function() {
            clearTimeout(appointmentSearchTimeout);
            appointmentSearchTimeout = setTimeout(() => {
                currentAppointmentFilter.query = this.value;
                renderAppointments();
            }, 300);
        });
    }
    
    if (statusFilter) {
        statusFilter.addEventListener('change', function() {
            currentAppointmentFilter.status = this.value;
            renderAppointments();
        });
    }
    
    if (dateFilter) {
        dateFilter.addEventListener('change', function() {
            if (this.value) {
                const [year, month, day] = this.value.split('-');
                currentAppointmentFilter.date = `${day}/${month}/${year}`;
            } else {
                currentAppointmentFilter.date = '';
            }
            renderAppointments();
        });
    }
}

function editAppointment(appointmentId) {
    const appointment = appointments.find(a => a.id === appointmentId);
    if (!appointment) return;
    
    document.getElementById('edit-appointment-id').value = appointment.id;
    document.getElementById('appointment-patient-name').value = appointment.patientName;
    document.getElementById('appointment-phone').value = appointment.phone;
    document.getElementById('appointment-cpf').value = '';
    document.getElementById('appointment-cpf').placeholder = resolveCpfForAppointment(appointment);
    
    const [day, month, year] = appointment.date.split('/');
    document.getElementById('appointment-date').value = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
    
    document.getElementById('appointment-time').value = appointment.time;
    document.getElementById('appointment-doctor').value = appointment.doctor || '';
    document.getElementById('appointment-procedure').value = appointment.procedure || '';
    document.getElementById('appointment-notes').value = appointment.notes || '';
    
    const statusRadios = document.querySelectorAll('input[name="status"]');
    statusRadios.forEach(radio => {
        radio.checked = radio.value === appointment.status;
    });
    
    document.getElementById('appointment-modal-title').textContent = 'Editar Consulta';
    openModal('appointment-modal');
}

async function saveAppointment(event) {
    event.preventDefault();
    if (!currentTenantId) return;
    
    const appointmentId = document.getElementById('edit-appointment-id').value;
    const patientName = document.getElementById('appointment-patient-name').value;
    const phone = document.getElementById('appointment-phone').value;
    const cpf = document.getElementById('appointment-cpf').value;
    const dateInput = document.getElementById('appointment-date').value;
    const time = document.getElementById('appointment-time').value;
    const doctor = document.getElementById('appointment-doctor').value;
    const procedure = document.getElementById('appointment-procedure').value;
    const notes = document.getElementById('appointment-notes').value;
    const status = document.querySelector('input[name="status"]:checked').value;
    
    const [year, month, day] = dateInput.split('-');
    const date = `${day}/${month}/${year}`;
    
    const appointmentData = {
        patientName,
        phone,
        date,
        time,
        doctor,
        procedure,
        notes,
        status
    };
    const cpfDigits = normalizeCpfInput(cpf);
    if (cpfDigits === null) {
        showToast('error', 'CPF invalido');
        return;
    }
    if (cpfDigits) appointmentData.cpf = cpfDigits;
    
    try {
        let response;
        if (appointmentId) {
            response = await fetch(`/api/appointments/${appointmentId}`, {
                method: 'PUT',
                headers: getApiHeaders(),
                body: JSON.stringify(appointmentData)
            });
        } else {
            response = await fetch('/api/appointments', {
                method: 'POST',
                headers: getApiHeaders(),
                body: JSON.stringify(appointmentData)
            });
        }
        
        if (response.ok) {
            showToast('success', appointmentId ? 'Consulta atualizada!' : 'Consulta criada!');
            closeModal('appointment-modal');
            await loadAppointments();
            await loadPatients(true);
            document.getElementById('appointment-form').reset();
            document.getElementById('edit-appointment-id').value = '';
        } else {
            const error = await response.json();
            throw new Error(error.error || 'Erro ao salvar consulta');
        }
    } catch (error) {
        console.error('Erro ao salvar consulta:', error);
        showToast('error', error.message);
    }
}

function openDeleteAppointment(appointmentId) {
    const appointment = appointments.find(a => a.id === appointmentId);
    if (!appointment) {
        showToast('error', 'Consulta não encontrada');
        return;
    }

    document.getElementById('delete-appointment-id').value = appointmentId;
    document.getElementById('delete-appointment-patient-name').textContent = appointment.patientName || 'N/A';
    document.getElementById('delete-appointment-date-time').textContent =
        `${appointment.date} ?s ${appointment.time}${appointment.doctor ? ' - ' + appointment.doctor : ''}`;

    openModal('appointment-delete-modal');
}

async function confirmDeleteAppointment() {
    if (!currentTenantId) return;
    const appointmentId = document.getElementById('delete-appointment-id').value;
    const deleteSecret  = document.getElementById('delete-appointment-secret')?.value || '';
    if (!deleteSecret) { showToast('error', 'Informe a senha de exclusão'); return; }
    const btn = document.querySelector('#appointment-delete-modal button[onclick="confirmDeleteAppointment()"]');
    if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-2"></i> Excluindo...'; }
    try {
        const response = await fetch(`/api/appointments/${appointmentId}`, {
            method: 'DELETE', headers: getApiHeaders(),
            body: JSON.stringify({ deleteSecret, password: deleteSecret })
        });
        const data = await response.json();
        if (response.ok) {
            closeModal('appointment-delete-modal');
            const el = document.getElementById('delete-appointment-secret');
            if (el) el.value = '';
            showToast('success', 'Consulta excluída com sucesso!');
            await loadAppointments();
        } else { showToast('error', data.error || 'Senha incorreta'); }
    } catch(e) { showToast('error', 'Erro ao excluir consulta'); }
    finally { if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fa-solid fa-trash mr-2"></i> Excluir Consulta'; } }
}
async function deleteAppointment(appointmentId) {
    openDeleteAppointment(appointmentId);
}


// === TRATAMENTOS ===
const TREATMENT_TOOTH_ROWS = {
    upper: [18, 17, 16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26, 27, 28],
    lower: [48, 47, 46, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35, 36, 37, 38]
};

function createEmptyTreatmentModalState() {
    return {
        patientId: '',
        selectedTooth: null,
        odontogramEntries: [],
        returnContext: null,
        deferPatientReturn: false
    };
}

window.treatmentModalState = createEmptyTreatmentModalState();

function getTreatmentModalState() {
    if (!window.treatmentModalState || typeof window.treatmentModalState !== 'object') {
        window.treatmentModalState = createEmptyTreatmentModalState();
    }
    return window.treatmentModalState;
}

function resetTreatmentModalState(keepReturnContext = true) {
    const current = getTreatmentModalState();
    const next = createEmptyTreatmentModalState();
    if (keepReturnContext && current.returnContext) {
        next.returnContext = { ...current.returnContext };
        next.deferPatientReturn = !!current.deferPatientReturn;
    }
    window.treatmentModalState = next;
    const toothInput = document.getElementById('treatment-tooth');
    if (toothInput) toothInput.value = '';
    const regionInput = document.getElementById('treatment-region-value');
    if (regionInput) regionInput.value = '';
    clearHofSelection();
    switchTreatmentRegionTab('teeth');
    renderTreatmentToothSelector();
}

function clearTreatmentReturnContext() {
    const state = getTreatmentModalState();
    state.returnContext = null;
    state.deferPatientReturn = false;
    if (!window.patientProfileWorkflowState?.context) {
        window.__preservePatientProfileOnClose = false;
    }
}

function getTreatmentToothEntryMap() {
    const map = {};
    (getTreatmentModalState().odontogramEntries || [])
        .sort((a, b) => new Date(b.updatedAt || b.data || 0) - new Date(a.updatedAt || a.data || 0))
        .forEach((item) => {
            const tooth = Number(item?.dente_numero || 0);
            if (!tooth || map[tooth]) return;
            map[tooth] = item;
        });
    return map;
}

function renderTreatmentToothSelector() {
    const upperContainer = document.getElementById('treatment-tooth-upper');
    const lowerContainer = document.getElementById('treatment-tooth-lower');
    const summary = document.getElementById('treatment-tooth-summary');
    const toothInput = document.getElementById('treatment-tooth');
    if (!upperContainer || !lowerContainer || !summary || !toothInput) return;

    const state = getTreatmentModalState();
    const selectedTooth = Number(state.selectedTooth || 0);
    const byTooth = getTreatmentToothEntryMap();
    toothInput.value = selectedTooth ? String(selectedTooth) : '';

    const getStatusMeta = (tooth) => {
        const status = String(byTooth[tooth]?.status_dente || '').toLowerCase();
        if (status === 'tratado') return { label: 'Tratado', cls: 'is-treated' };
        if (status === 'em_tratamento') return { label: 'Em tratamento', cls: 'is-progress' };
        return { label: 'Saudavel', cls: 'is-healthy' };
    };

    const renderButton = (tooth) => {
        const meta = getStatusMeta(tooth);
        const isActive = selectedTooth === tooth;
        return `
            <button type="button"
                onclick="selectTreatmentTooth(${tooth})"
                title="Dente ${tooth} - ${meta.label}"
                class="treatment-tooth-btn ${meta.cls} ${isActive ? 'is-active' : ''} flex flex-col items-center justify-center gap-1 px-1">
                <i class="fa-solid fa-tooth text-sm"></i>
                <span class="text-[11px] font-semibold">${tooth}</span>
            </button>
        `;
    };

    upperContainer.innerHTML = TREATMENT_TOOTH_ROWS.upper.map(renderButton).join('');
    lowerContainer.innerHTML = TREATMENT_TOOTH_ROWS.lower.map(renderButton).join('');

    if (!selectedTooth) {
        summary.innerHTML = '<i class="fa-solid fa-tooth text-sky-600"></i>Nenhum dente selecionado';
        return;
    }

    const meta = getStatusMeta(selectedTooth);
    summary.innerHTML = `<i class="fa-solid fa-tooth text-sky-600"></i>Dente ${selectedTooth} selecionado <span class="text-slate-400">?</span> ${meta.label}`;
}

window.selectTreatmentTooth = function selectTreatmentTooth(toothNumber) {
    const state = getTreatmentModalState();
    const tooth = Number(toothNumber || 0);
    state.selectedTooth = state.selectedTooth === tooth ? null : tooth;
    renderTreatmentToothSelector();
};

window.clearTreatmentToothSelection = function clearTreatmentToothSelection() {
    const state = getTreatmentModalState();
    state.selectedTooth = null;
    renderTreatmentToothSelector();
};

const HOF_REGIONS = [
    {
        id: 'testa',
        nome: 'Testa',
        dF: 'M90 40 C110 30 190 30 210 40 C220 70 210 108 190 112 C160 118 140 118 110 112 C90 106 80 70 90 40 Z',
        dM: 'M86 38 C112 26 188 26 214 38 C228 68 216 108 188 116 C160 122 140 122 112 116 C86 108 72 68 86 38 Z',
        check: { x: 150, y: 78 }
    },
    {
        id: 'sobrancelha_direita',
        nome: 'Sobrancelha direita',
        dF: 'M70 124 C90 114 115 114 132 126 C114 134 88 134 70 126 Z',
        dM: 'M68 122 C92 112 118 112 136 124 C118 132 92 132 68 124 Z',
        check: { x: 95, y: 126 }
    },
    {
        id: 'sobrancelha_esquerda',
        nome: 'Sobrancelha esquerda',
        dF: 'M168 126 C185 114 210 114 230 124 C212 134 186 134 168 126 Z',
        dM: 'M164 124 C182 112 208 112 232 122 C208 132 182 132 164 124 Z',
        check: { x: 205, y: 126 }
    },
    {
        id: 'olho_direito',
        nome: 'Olho direito',
        dF: 'M74 148 C90 136 112 136 128 148 C112 160 90 160 74 148 Z',
        dM: 'M72 148 C92 136 116 136 132 148 C116 160 92 160 72 148 Z',
        check: { x: 102, y: 150 }
    },
    {
        id: 'olho_esquerdo',
        nome: 'Olho esquerdo',
        dF: 'M172 148 C188 136 210 136 226 148 C210 160 188 160 172 148 Z',
        dM: 'M168 148 C188 136 212 136 228 148 C212 160 188 160 168 148 Z',
        check: { x: 198, y: 150 }
    },
    {
        id: 'glabela',
        nome: 'Glabela',
        dF: 'M138 118 C145 114 155 114 162 118 C162 134 138 134 138 118 Z',
        dM: 'M136 118 C145 112 155 112 164 118 C164 134 136 134 136 118 Z',
        check: { x: 150, y: 128 }
    },
    {
        id: 'nariz',
        nome: 'Nariz',
        dF: 'M140 160 C146 150 154 150 160 160 C170 178 170 210 150 222 C130 210 130 178 140 160 Z',
        dM: 'M136 158 C146 148 154 148 164 158 C176 178 176 214 150 228 C124 214 124 178 136 158 Z',
        check: { x: 150, y: 196 }
    },
    {
        id: 'maca_direita',
        nome: 'Maçã do rosto direita',
        dF: 'M62 168 C80 156 104 160 116 176 C124 194 112 210 90 214 C70 216 56 200 62 168 Z',
        dM: 'M60 170 C84 160 108 166 120 182 C126 200 112 214 90 218 C68 218 56 200 60 170 Z',
        check: { x: 90, y: 190 }
    },
    {
        id: 'maca_esquerda',
        nome: 'Maçã do rosto esquerda',
        dF: 'M184 176 C196 160 220 156 238 168 C244 200 230 216 210 214 C188 210 176 194 184 176 Z',
        dM: 'M180 182 C192 166 216 160 240 170 C244 200 232 218 210 218 C188 214 174 200 180 182 Z',
        check: { x: 210, y: 190 }
    },
    {
        id: 'bochecha_direita',
        nome: 'Bochecha direita',
        dF: 'M68 216 C86 206 114 210 128 232 C134 252 116 270 90 270 C70 268 58 244 68 216 Z',
        dM: 'M66 218 C90 208 116 214 132 236 C138 258 116 274 90 274 C68 270 56 244 66 218 Z',
        check: { x: 96, y: 242 }
    },
    {
        id: 'bochecha_esquerda',
        nome: 'Bochecha esquerda',
        dF: 'M172 232 C186 210 214 206 232 216 C242 244 230 268 210 270 C184 270 166 252 172 232 Z',
        dM: 'M168 236 C184 214 210 208 234 218 C244 246 232 270 210 274 C184 274 162 258 168 236 Z',
        check: { x: 204, y: 242 }
    },
    {
        id: 'filtro',
        nome: 'Filtro',
        dF: 'M142 226 C146 222 154 222 158 226 C158 236 142 236 142 226 Z',
        dM: 'M140 226 C146 220 154 220 160 226 C160 236 140 236 140 226 Z',
        check: { x: 150, y: 232 }
    },
    {
        id: 'labio_superior',
        nome: 'Lábio superior',
        dF: 'M118 240 C132 232 142 232 150 238 C158 232 168 232 182 240 C170 252 150 256 150 256 C150 256 130 252 118 240 Z',
        dM: 'M116 240 C132 232 144 232 150 238 C156 232 168 232 184 240 C170 254 150 258 150 258 C150 258 130 254 116 240 Z',
        check: { x: 150, y: 248 }
    },
    {
        id: 'labio_inferior',
        nome: 'Lábio inferior',
        dF: 'M120 258 C136 252 164 252 180 258 C174 276 150 280 150 280 C150 280 126 276 120 258 Z',
        dM: 'M118 258 C136 252 164 252 182 258 C174 278 150 284 150 284 C150 284 126 278 118 258 Z',
        check: { x: 150, y: 270 }
    },
    {
        id: 'queixo',
        nome: 'Queixo',
        dF: 'M112 278 C130 268 170 268 188 278 C198 304 188 338 150 360 C112 338 102 304 112 278 Z',
        dM: 'M108 278 C130 266 170 266 192 278 C204 306 194 342 150 362 C106 342 96 306 108 278 Z',
        check: { x: 150, y: 320 }
    },
    {
        id: 'submandibular',
        nome: 'Região submandibular',
        dF: 'M110 330 C126 324 174 324 190 330 C184 350 170 360 150 360 C130 360 116 350 110 330 Z',
        dM: 'M106 332 C126 324 174 324 194 332 C188 352 170 364 150 364 C130 364 112 352 106 332 Z',
        check: { x: 150, y: 348 }
    },
    {
        id: 'orelha_direita',
        nome: 'Orelha direita',
        dF: 'M50 148 C38 164 36 190 44 214 C50 234 66 242 78 232 C84 220 84 180 76 162 C70 150 58 144 50 148 Z',
        dM: 'M48 148 C36 166 34 194 42 218 C50 238 68 246 82 236 C88 222 88 182 80 164 C74 150 58 144 48 148 Z',
        check: { x: 64, y: 196 }
    },
    {
        id: 'orelha_esquerda',
        nome: 'Orelha esquerda',
        dF: 'M250 148 C242 144 230 150 224 162 C216 180 216 220 222 232 C234 242 250 234 256 214 C264 190 262 164 250 148 Z',
        dM: 'M252 148 C242 144 226 150 220 164 C212 182 212 222 218 236 C232 246 250 238 258 218 C266 194 264 166 252 148 Z',
        check: { x: 236, y: 196 }
    },
    {
        id: 'pescoco',
        nome: 'Pescoço',
        dF: 'M110 360 C124 350 176 350 190 360 C204 382 198 398 150 398 C102 398 96 382 110 360 Z',
        dM: 'M106 360 C124 348 176 348 194 360 C210 384 202 400 150 400 C98 400 90 384 106 360 Z',
        check: { x: 150, y: 384 }
    }
];

const HOF_OUTLINE = {
    feminino: 'M150 20 C110 22 78 46 62 82 C46 118 46 160 54 206 C62 252 80 302 118 344 C132 360 148 372 150 372 C152 372 168 360 182 344 C220 302 238 252 246 206 C254 160 254 118 238 82 C222 46 190 22 150 20 Z',
    masculino: 'M150 18 C106 20 72 46 58 84 C44 122 44 164 54 212 C64 262 86 314 126 350 C140 364 148 370 150 370 C152 370 160 364 174 350 C214 314 236 262 246 212 C256 164 256 122 242 84 C228 46 194 20 150 18 Z'
};

const HOF_GUIDE_LINES = [130, 230];
const HOF_REGION_MAP = new Map(HOF_REGIONS.map((region) => [normalizeHofKey(region.nome), region.nome]));

function normalizeHofKey(value) {
    return String(value || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function isHofRegionValue(value) {
    const raw = normalizeHofKey(value);
    if (!raw) return false;
    for (const key of HOF_REGION_MAP.keys()) {
        if (raw.includes(key) || key.includes(raw)) return true;
    }
    return false;
}

function getHofPrimaryColor() {
    const cssValue = getComputedStyle(document.documentElement).getPropertyValue('--primary').trim();
    return cssValue || '#0284c7';
}

function getHofSelectedList() {
    return HOF_REGIONS.filter((region) => hofState.selected.has(region.nome)).map((region) => region.nome);
}

function renderHofSelectedChips() {
    const container = document.getElementById('hof-selected-chips');
    const empty = document.getElementById('hof-selected-empty');
    if (!container || !empty) return;
    const list = getHofSelectedList();
    if (!list.length) {
        container.innerHTML = '';
        empty.classList.remove('hidden');
        return;
    }
    empty.classList.add('hidden');
    container.innerHTML = list.map((name) => `
        <span class="hof-chip">
            ${escapeHtml(name)}
            <button type="button" onclick="removeHofRegion('${String(name).replace(/'/g, "\\'")}')" aria-label="Remover ${escapeHtml(name)}">?</button>
        </span>
    `).join('');
}

function syncHofSelectionOutput() {
    const hidden = document.getElementById('treatment-region-value');
    const list = getHofSelectedList();
    const value = list.join(', ');
    if (hidden) hidden.value = value;
    renderHofSelectedChips();
}

function applyHofSelectionState() {
    document.querySelectorAll('#hof-svg .hof-region').forEach((el) => {
        const region = String(el.getAttribute('data-region') || '').trim();
        const isActive = hofState.selected.has(region);
        el.classList.toggle('is-active', isActive);
        el.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    });
    document.querySelectorAll('#hof-svg .hof-check').forEach((el) => {
        const region = String(el.getAttribute('data-region-check') || '').trim();
        el.classList.toggle('is-visible', hofState.selected.has(region));
    });
    syncHofSelectionOutput();
}

function applyHofGender() {
    const isMale = hofState.gender === 'masculino';
    document.querySelectorAll('#hof-svg [data-d-f][data-d-m]').forEach((el) => {
        const d = isMale ? el.getAttribute('data-d-m') : el.getAttribute('data-d-f');
        if (d) el.setAttribute('d', d);
    });
}

function buildHofSvgMarkup() {
    const lineMarkup = HOF_GUIDE_LINES.map((y) => `<line class="hof-guide" x1="70" y1="${y}" x2="230" y2="${y}"></line>`).join('');
    const outline = hofState.gender === 'masculino' ? HOF_OUTLINE.masculino : HOF_OUTLINE.feminino;
    return `
        <g id="hof-guides">${lineMarkup}</g>
        <path id="hof-face-outline" class="hof-outline" data-d-f="${HOF_OUTLINE.feminino}" data-d-m="${HOF_OUTLINE.masculino}" d="${outline}"></path>
        <g id="hof-regions">
            ${HOF_REGIONS.map((region) => `
                <path class="hof-region" data-region="${region.nome}" data-region-id="${region.id}" data-d-f="${region.dF}" data-d-m="${region.dM}" d="${region.dF}" tabindex="0" role="button" aria-pressed="false" aria-label="${region.nome}">
                    <title>${region.nome}</title>
                </path>
            `).join('')}
        </g>
        <g id="hof-checks">
            ${HOF_REGIONS.map((region) => `<text class="hof-check" data-region-check="${region.nome}" x="${region.check.x}" y="${region.check.y}">?</text>`).join('')}
        </g>
    `;
}

function renderHofSvg() {
    const svg = document.getElementById('hof-svg');
    if (!svg) return;
    svg.innerHTML = buildHofSvgMarkup();
    applyHofGender();
    applyHofSelectionState();
}

function findHofRegionName(raw) {
    const key = normalizeHofKey(raw);
    if (!key) return '';
    if (HOF_REGION_MAP.has(key)) return HOF_REGION_MAP.get(key);
    for (const [normalized, name] of HOF_REGION_MAP.entries()) {
        if (normalized.includes(key) || key.includes(normalized)) return name;
    }
    return '';
}

function setHofSelectionFromString(value) {
    hofState.selected = new Set();
    const raw = String(value || '').trim();
    if (raw) {
        raw.split(',').map((item) => item.trim()).filter(Boolean).forEach((item) => {
            const match = findHofRegionName(item);
            if (match) hofState.selected.add(match);
        });
    }
    applyHofSelectionState();
}

function exportHofSelection() {
    return getHofSelectedList().join(', ');
}

function importHofSelection(value) {
    setHofSelectionFromString(value);
}

function pulseHofRegion(regionName) {
    const safeName = (typeof CSS !== 'undefined' && CSS.escape) ?
        CSS.escape(regionName)
        : String(regionName || '').replace(/["\\]/g, '\\$&');
    const target = document.querySelector(`#hof-svg .hof-region[data-region="${safeName}"]`);
    if (!target) return;
    target.classList.add('is-pulse');
    setTimeout(() => target.classList.remove('is-pulse'), 120);
}

function toggleHofRegion(regionName) {
    if (!regionName) return;
    if (hofState.selected.has(regionName)) {
        hofState.selected.delete(regionName);
    } else {
        hofState.selected.add(regionName);
        pulseHofRegion(regionName);
    }
    applyHofSelectionState();
}

function removeHofRegion(regionName) {
    hofState.selected.delete(regionName);
    applyHofSelectionState();
}

function setHofTool(tool) {
    hofState.tool = tool;
    const regionBtn = document.getElementById('hof-tool-region');
    const drawBtn = document.getElementById('hof-tool-draw');
    if (regionBtn) {
        regionBtn.classList.toggle('bg-sky-600', tool === 'region');
        regionBtn.classList.toggle('text-white', tool === 'region');
        regionBtn.classList.toggle('text-slate-600', tool !== 'region');
    }
    if (drawBtn) {
        drawBtn.classList.toggle('bg-sky-600', tool === 'draw');
        drawBtn.classList.toggle('text-white', tool === 'draw');
        drawBtn.classList.toggle('text-slate-600', tool !== 'draw');
    }
    const canvas = document.getElementById('hof-canvas');
    if (canvas) {
        canvas.style.pointerEvents = tool === 'draw' ? 'auto' : 'none';
        canvas.style.cursor = tool === 'draw' ? 'crosshair' : 'default';
    }
    const brush = document.getElementById('hof-brush-size');
    if (brush) {
        brush.disabled = tool !== 'draw';
        brush.classList.toggle('opacity-50', tool !== 'draw');
    }
}

function setHofView(view) {
    hofState.gender = view;
    const btnF = document.getElementById('hof-view-f');
    const btnM = document.getElementById('hof-view-m');
    if (btnF) {
        btnF.classList.toggle('bg-sky-600', view === 'feminino');
        btnF.classList.toggle('text-white', view === 'feminino');
        btnF.classList.toggle('text-slate-600', view !== 'feminino');
    }
    if (btnM) {
        btnM.classList.toggle('bg-sky-600', view === 'masculino');
        btnM.classList.toggle('text-white', view === 'masculino');
        btnM.classList.toggle('text-slate-600', view !== 'masculino');
    }
    applyHofGender();
}

function applyHofZoom() {
    const frame = document.getElementById('hof-frame');
    if (frame) frame.style.transform = `scale(${hofState.zoom})`;
}

function adjustHofZoom(delta) {
    hofState.zoom = Math.max(0.8, Math.min(1.7, Number(hofState.zoom || 1) + Number(delta || 0) * 0.1));
    applyHofZoom();
}

function resetHofZoom() {
    hofState.zoom = 1;
    applyHofZoom();
}

function clearHofSelection() {
    hofState.selected = new Set();
    applyHofSelectionState();
}

function clearHofCanvas() {
    const canvas = document.getElementById('hof-canvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
}

function resetHofAll() {
    resetHofZoom();
    clearHofSelection();
    clearHofCanvas();
}

function setupHofCanvas() {
    const stage = document.getElementById('hof-frame');
    const canvas = document.getElementById('hof-canvas');
    if (!stage || !canvas) return;
    const rect = stage.getBoundingClientRect();
    const ratio = window.devicePixelRatio || 1;
    canvas.width = rect.width * ratio;
    canvas.height = rect.height * ratio;
    canvas.style.width = `${rect.width}px`;
    canvas.style.height = `${rect.height}px`;
    const ctx = canvas.getContext('2d');
    if (ctx) ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
}

function showHofTooltip(name, event) {
    const tooltip = document.getElementById('hof-tooltip');
    if (!tooltip) return;
    tooltip.textContent = name;
    tooltip.classList.add('is-visible');
    hofState.tooltipVisible = true;
    positionHofTooltip(event);
}

function hideHofTooltip() {
    const tooltip = document.getElementById('hof-tooltip');
    if (!tooltip) return;
    tooltip.classList.remove('is-visible');
    hofState.tooltipVisible = false;
}

function positionHofTooltip(event) {
    const tooltip = document.getElementById('hof-tooltip');
    const stage = document.querySelector('.hof-stage');
    if (!tooltip || !stage) return;
    const rect = stage.getBoundingClientRect();
    const x = (event?.clientX ?? hofState.lastPointer?.x ?? rect.left) - rect.left;
    const y = (event?.clientY ?? hofState.lastPointer?.y ?? rect.top) - rect.top;
    const padding = 12;
    const tooltipRect = tooltip.getBoundingClientRect();
    const maxX = rect.width - tooltipRect.width - padding;
    const maxY = rect.height - tooltipRect.height - padding;
    const left = Math.min(Math.max(x + 12, padding), Math.max(padding, maxX));
    const top = Math.min(Math.max(y - 28, padding), Math.max(padding, maxY));
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
}

function bindHofRegionEvents() {
    const svg = document.getElementById('hof-svg');
    if (!svg) return;
    svg.querySelectorAll('.hof-region').forEach((region) => {
        const name = String(region.getAttribute('data-region') || '').trim();
        region.addEventListener('click', () => {
            if (hofState.tool !== 'region') return;
            toggleHofRegion(name);
        });
        region.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            if (hofState.tool !== 'region') return;
            toggleHofRegion(name);
        });
        region.addEventListener('pointerenter', (event) => {
            hofState.lastPointer = { x: event.clientX, y: event.clientY };
            clearTimeout(hofState.tooltipTimer);
            hofState.tooltipTimer = setTimeout(() => showHofTooltip(name, event), 300);
        });
        region.addEventListener('pointermove', (event) => {
            hofState.lastPointer = { x: event.clientX, y: event.clientY };
            if (hofState.tooltipVisible) positionHofTooltip(event);
        });
        region.addEventListener('pointerleave', () => {
            clearTimeout(hofState.tooltipTimer);
            hideHofTooltip();
        });
    });
}

function bindHofCanvasEvents() {
    const canvas = document.getElementById('hof-canvas');
    if (!canvas || canvas.dataset.bound) return;
    canvas.dataset.bound = 'true';
    canvas.addEventListener('pointerdown', (event) => {
        if (hofState.tool !== 'draw') return;
        canvas.setPointerCapture?.(event.pointerId);
        hofState.drawing = true;
        const rect = canvas.getBoundingClientRect();
        hofState.lastPoint = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    });
    canvas.addEventListener('pointermove', (event) => {
        if (!hofState.drawing || hofState.tool !== 'draw') return;
        const rect = canvas.getBoundingClientRect();
        const x = event.clientX - rect.left;
        const y = event.clientY - rect.top;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        const last = hofState.lastPoint || { x, y };
        const mid = { x: (last.x + x) / 2, y: (last.y + y) / 2 };
        ctx.strokeStyle = getHofPrimaryColor();
        ctx.lineWidth = Math.max(1, Number(hofState.lineWidth || 3));
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(last.x, last.y);
        ctx.quadraticCurveTo(last.x, last.y, mid.x, mid.y);
        ctx.stroke();
        hofState.lastPoint = { x, y };
    });
    canvas.addEventListener('pointerup', (event) => {
        hofState.drawing = false;
        hofState.lastPoint = null;
        canvas.releasePointerCapture?.(event.pointerId);
    });
    canvas.addEventListener('pointerleave', () => {
        hofState.drawing = false;
        hofState.lastPoint = null;
    });
}

function initHofHandlers() {
    if (hofState.ready) return;
    hofState.ready = true;
    renderHofSvg();
    bindHofRegionEvents();
    bindHofCanvasEvents();
    const brush = document.getElementById('hof-brush-size');
    if (brush && !brush.dataset.bound) {
        brush.dataset.bound = 'true';
        brush.value = String(hofState.lineWidth || 3);
        brush.addEventListener('input', () => {
            hofState.lineWidth = Number(brush.value || 3) || 3;
        });
    }
    setHofTool('region');
    setHofView('feminino');
    setupHofCanvas();
    window.addEventListener('resize', () => {
        if (!document.getElementById('treatment-region-hof')?.classList.contains('hidden')) {
            setupHofCanvas();
        }
    }, { passive: true });
}

function switchTreatmentRegionTab(tab) {
    const teethTab = document.getElementById('treatment-region-tab-teeth');
    const hofTab = document.getElementById('treatment-region-tab-hof');
    const teethPanel = document.getElementById('treatment-region-teeth');
    const hofPanel = document.getElementById('treatment-region-hof');
    if (teethTab) teethTab.classList.toggle('is-active', tab === 'teeth');
    if (hofTab) hofTab.classList.toggle('is-active', tab === 'hof');
    if (teethPanel) teethPanel.classList.toggle('hidden', tab !== 'teeth');
    if (hofPanel) hofPanel.classList.toggle('hidden', tab !== 'hof');
    if (tab === 'hof') {
        initHofHandlers();
        setupHofCanvas();
        applyHofZoom();
    }
}

window.handleTreatmentPatientChange = async function handleTreatmentPatientChange() {
    const patientId = String(document.getElementById('treatment-patient')?.value || '').trim();
    const state = getTreatmentModalState();
    const previousPatientId = String(state.patientId || '').trim();
    state.patientId = patientId;
    if (patientId !== previousPatientId) {
        state.selectedTooth = null;
    }
    if (!patientId || !currentTenantId) {
        state.odontogramEntries = [];
        renderTreatmentToothSelector();
        return;
    }
    renderTreatmentToothSelector();
    try {
        const response = await fetch(`/api/patients/${encodeURIComponent(patientId)}/odontogram`, {
            headers: getApiHeaders()
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || 'Falha ao carregar odontograma');
        state.odontogramEntries = Array.isArray(data.entries) ? data.entries : [];
    } catch (error) {
        console.error('Erro ao carregar odontograma do tratamento:', error);
        state.odontogramEntries = [];
    }
    renderTreatmentToothSelector();
};

function prepareTreatmentReturnToPatientProfile(options = {}) {
    const patientId = String(options.patientId || window.patientProfileState?.patientId || '').trim();
    const patientPhone = String(options.patientPhone || window.patientProfileState?.patientPhone || window.currentViewingPatientPhone || '').trim();
    if (!patientId && !patientPhone) return;
    const state = getTreatmentModalState();
    state.returnContext = {
        patientId,
        patientPhone,
        returnTab: String(options.returnTab || 'treatments').trim() || 'treatments'
    };
    state.deferPatientReturn = false;
    window.__preservePatientProfileOnClose = true;
    closeModal('patient-view-modal');
}

function restorePatientProfileAfterTreatment(forceReload = false) {
    const state = getTreatmentModalState();
    const context = state.returnContext;
    if (!context) return;

    const refreshedPatient = (patients || []).find((item) =>
        String(item?.id || '') === String(context.patientId || '')
        || normalizeChatPhone(item?.phone || '') === normalizeChatPhone(context.patientPhone || '')
    );
    if (refreshedPatient && window.patientProfileState) {
        window.patientProfileState.patient = { ...refreshedPatient };
        window.patientProfileState.patientId = refreshedPatient.id || context.patientId;
        window.patientProfileState.patientPhone = refreshedPatient.phone || context.patientPhone;
        window.currentViewingPatientId = refreshedPatient.id || context.patientId;
        window.currentViewingPatientPhone = refreshedPatient.phone || context.patientPhone;
    }

    openModal('patient-view-modal');
    if (typeof window.switchPatientProfileTab === 'function') {
        window.switchPatientProfileTab(context.returnTab || 'treatments', forceReload);
    }
    clearTreatmentReturnContext();
}

function closeTreatmentModal() {
    const state = getTreatmentModalState();
    const shouldReturn = !!state.returnContext && !state.deferPatientReturn;
    closeModal('treatment-modal');
    if (shouldReturn) {
        restorePatientProfileAfterTreatment(false);
        return;
    }
    clearTreatmentReturnContext();
}

window.closeTreatmentModal = closeTreatmentModal;

function getPatientProfileWorkflowState() {
    if (!window.patientProfileWorkflowState || typeof window.patientProfileWorkflowState !== 'object') {
        window.patientProfileWorkflowState = { context: null };
    }
    return window.patientProfileWorkflowState;
}

function clearPatientProfileWorkflow() {
    const state = getPatientProfileWorkflowState();
    state.context = null;
    if (!getTreatmentModalState().returnContext) {
        window.__preservePatientProfileOnClose = false;
    }
}

function preparePatientProfileWorkflow(options = {}) {
    const patientId = String(options.patientId || window.patientProfileState?.patientId || window.currentViewingPatientId || '').trim();
    const patientPhone = String(options.patientPhone || window.patientProfileState?.patientPhone || window.currentViewingPatientPhone || '').trim();
    if (!patientId && !patientPhone) return false;
    const state = getPatientProfileWorkflowState();
    state.context = {
        modalId: String(options.modalId || '').trim(),
        patientId,
        patientPhone,
        returnTab: String(options.returnTab || window.patientProfileState?.activeTab || 'profile').trim() || 'profile'
    };
    window.__preservePatientProfileOnClose = true;
    closeModal('patient-view-modal');
    return true;
}

function restorePatientProfileAfterWorkflow(forceReload = false) {
    const context = getPatientProfileWorkflowState().context;
    if (!context) return;

    const refreshedPatient = (patients || []).find((item) =>
        String(item?.id || '') === String(context.patientId || '')
        || normalizeChatPhone(item?.phone || '') === normalizeChatPhone(context.patientPhone || '')
    );
    if (refreshedPatient && window.patientProfileState) {
        window.patientProfileState.patient = { ...refreshedPatient };
        window.patientProfileState.patientId = refreshedPatient.id || context.patientId;
        window.patientProfileState.patientPhone = refreshedPatient.phone || context.patientPhone;
        window.currentViewingPatientId = refreshedPatient.id || context.patientId;
        window.currentViewingPatientPhone = refreshedPatient.phone || context.patientPhone;
    }

    openModal('patient-view-modal');
    if (typeof window.switchPatientProfileTab === 'function') {
        window.switchPatientProfileTab(context.returnTab || 'profile', forceReload);
    }
    clearPatientProfileWorkflow();
}

function closePatientWorkflowModal(modalId, forceReload = false) {
    const state = getPatientProfileWorkflowState();
    const shouldReturn = !!state.context && (!modalId || !state.context.modalId || String(state.context.modalId) === String(modalId));
    closeModal(modalId);
    if (shouldReturn) {
        restorePatientProfileAfterWorkflow(forceReload);
        return;
    }
    if (state.context && modalId && String(state.context.modalId) === String(modalId)) {
        clearPatientProfileWorkflow();
    }
}

window.preparePatientProfileWorkflow = preparePatientProfileWorkflow;
window.closePatientWorkflowModal = closePatientWorkflowModal;

function getEmployeeById(employeeId) {
    return (employees || []).find((e) => String(e.id) === String(employeeId)) || null;
}

function formatTreatmentStatus(status) {
    const raw = String(status || 'avaliacao').toLowerCase();
    const map = {
        avaliacao: { label: 'Avaliação', cls: 'bg-slate-100 text-slate-700' },
        em_tratamento: { label: 'Em tratamento', cls: 'bg-sky-100 text-sky-700' },
        pausado: { label: 'Pausado', cls: 'bg-amber-100 text-amber-700' },
        finalizado: { label: 'Finalizado', cls: 'bg-emerald-100 text-emerald-700' }
    };
    return map[raw] || map.avaliacao;
}

function buildTreatmentFormOptions(selectedPatientId, selectedDentistId) {
    const patientSelect = document.getElementById('treatment-patient');
    const dentistSelect = document.getElementById('treatment-dentist');
    if (patientSelect) {
        const rows = [...patients].sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'pt-BR'));
        patientSelect.innerHTML = '<option value="">Selecione...</option>' + rows
            .map((p) => `<option value="${p.id}">${p.name || p.phone}</option>`)
            .join('');
        if (selectedPatientId) patientSelect.value = String(selectedPatientId);
    }
    if (dentistSelect) {
        const dentists = (employees || []).filter((e) => e.active !== false && isClinicalDentist(e));
        dentistSelect.innerHTML = '<option value="">Selecione...</option>' + dentists
            .map((e) => `<option value="${e.id}">${e.name}${e.specialty ? ` - ${e.specialty}` : ''}</option>`)
            .join('');
        if (selectedDentistId) dentistSelect.value = String(selectedDentistId);
    }
}

async function loadTreatments() {
    if (!currentTenantId) return;
    try {
        const response = await fetch(getApiUrl('/api/treatments'), {
            headers: getApiHeaders()
        });
        const data = await response.json();
        // FIX: se 403 por feature bloqueada, não mostra erro  seção já está oculta pelo sistema
        if (response.status === 403 && data.locked) return;
        if (!response.ok) throw new Error(data.error || 'Falha ao carregar tratamentos');
        treatments = Array.isArray(data.treatments) ? data.treatments : [];
        renderTreatments();
    } catch (error) {
        console.error('Erro ao carregar tratamentos:', error);
        const tbody = document.getElementById('treatments-table-body');
        if (tbody) tbody.innerHTML = '<tr><td colspan="6" class="px-6 py-8 text-center text-red-600">Erro ao carregar tratamentos</td></tr>';
    }
}

function renderTreatments() {
    const tbody = document.getElementById('treatments-table-body');
    if (!tbody) return;

    const query = String(document.getElementById('treatment-search')?.value || '').toLowerCase().trim();
    const statusFilter = String(document.getElementById('treatment-status-filter')?.value || '').toLowerCase().trim();

    const rows = (treatments || [])
        .filter((item) => !statusFilter || String(item.status || '').toLowerCase() === statusFilter)
        .filter((item) => {
            if (!query) return true;
            const patientName = String(item.patientName || '').toLowerCase();
            const plan = String(item.plano_tratamento || '').toLowerCase();
            return patientName.includes(query) || plan.includes(query);
        })
        .sort((a, b) => new Date(b.updatedAt || b.createdAt || 0) - new Date(a.updatedAt || a.createdAt || 0));

    if (!rows.length) {
        tbody.innerHTML = '<tr><td colspan="6" class="px-6 py-8 text-center text-slate-500">Nenhum tratamento encontrado</td></tr>';
        return;
    }

    tbody.innerHTML = rows.map((item) => {
        const status = formatTreatmentStatus(item.status);
        const dentist = getEmployeeById(item.dentista_id);
        const dentistName = dentist?.name || item.dentistName || 'Nao definido';
        const patient = patients.find((p) => String(p.id) === String(item.paciente_id));
        const patientPhone = patient?.phone || '';
        const planPreview = String(item.plano_tratamento || '').trim();
        const toothBadge = item.dente_numero ?
            `<span class="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600"><i class="fa-solid fa-tooth text-sky-600"></i>Dente ${item.dente_numero}</span>`
            : '';
        return `
            <tr class="table-row-hover">
                <td class="px-4 md:px-6 py-4 text-sm font-medium text-slate-800">${item.patientName || patient?.name || 'Paciente'}</td>
                <td class="px-4 md:px-6 py-4 text-sm text-slate-700">${dentistName}</td>
                <td class="px-4 md:px-6 py-4">
                    <span class="inline-flex items-center px-2 py-1 text-xs font-semibold rounded-full ${status.cls}">${status.label}</span>
                </td>
                <td class="px-4 md:px-6 py-4 text-sm text-slate-700">${item.retorno_recomendado_em || '-'}</td>
                <td class="px-4 md:px-6 py-4 text-sm text-slate-600 max-w-[320px]" title="${planPreview || 'Sem plano definido'}">
                    <div class="flex flex-wrap items-center gap-2">
                        ${toothBadge}
                        <span class="truncate">${planPreview || 'Sem plano definido'}</span>
                    </div>
                </td>
                <td class="px-4 md:px-6 py-4">
                    <div class="flex items-center justify-center gap-2">
                        <button onclick="openTreatmentModal('${item.id}')" class="text-amber-600 hover:text-amber-700 p-2 hover:bg-amber-50 rounded transition-all" title="Editar tratamento">
                            <i class="fa-solid fa-edit"></i>
                        </button>
                        <button onclick="${patientPhone ? `viewPatientDetails('${patientPhone}')` : 'void(0)'}" class="text-sky-600 hover:text-sky-700 p-2 hover:bg-sky-50 rounded transition-all ${patientPhone ? '' : 'opacity-50 cursor-not-allowed'}" title="Abrir paciente" ${patientPhone ? '' : 'disabled'}>
                            <i class="fa-solid fa-user"></i>
                        </button>
                    </div>
                </td>
            </tr>
        `;
    }).join('');
}

function openTreatmentModal(treatmentId = '', options = {}) {
    const role = getCurrentActorRole();
    if (role === 'secretaria' && !treatmentId) {
        showToast('error', 'Secretaria nao pode criar tratamento clinico');
        return;
    }

    const modalTitle = document.getElementById('treatment-modal-title');
    const idInput = document.getElementById('edit-treatment-id');
    const patientInput = document.getElementById('treatment-patient');
    const dentistInput = document.getElementById('treatment-dentist');
    const statusInput = document.getElementById('treatment-status');
    const returnDateInput = document.getElementById('treatment-return-date');
    const planInput = document.getElementById('treatment-plan');
    const notesInput = document.getElementById('treatment-clinical-notes');
    if (!idInput) return;

    const treatment = treatmentId ? (treatments || []).find((t) => String(t.id) === String(treatmentId)) : null;
    const selectedPatientId = String(treatment?.paciente_id || options?.patientId || '').trim();
    buildTreatmentFormOptions(selectedPatientId, treatment?.dentista_id || '');
    idInput.value = treatment?.id || '';
    if (modalTitle) modalTitle.textContent = treatment ? 'Editar Tratamento' : 'Novo Tratamento';
    if (patientInput) patientInput.value = selectedPatientId;
    if (dentistInput) {
        if (role === 'dentista') {
            dentistInput.value = currentActor?.dentistId || treatment?.dentista_id || '';
            dentistInput.disabled = true;
        } else {
            dentistInput.value = treatment?.dentista_id || '';
            dentistInput.disabled = false;
        }
    }
    if (statusInput) statusInput.value = treatment?.status || 'avaliacao';
    if (returnDateInput) {
        if (treatment?.retorno_recomendado_em) {
            const [d, m, y] = String(treatment.retorno_recomendado_em).split('/');
            returnDateInput.value = d && m && y ? `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}` : '';
        } else {
            returnDateInput.value = '';
        }
    }
    if (planInput) planInput.value = treatment?.plano_tratamento || '';
    if (notesInput) notesInput.value = treatment?.observacoes_clinicas || '';

    const repeatToggle = document.getElementById('treatment-repeat-toggle');
    const repeatCount = document.getElementById('treatment-repeat-count');
    const repeatValue = document.getElementById('treatment-repeat-value');
    const repeatStart = document.getElementById('treatment-repeat-start');
    if (repeatToggle) repeatToggle.checked = treatment?.repetir_manutencao === true;
    if (repeatCount) repeatCount.value = treatment?.qtd_repeticoes || '';
    if (repeatValue) repeatValue.value = treatment?.valor_mensalidade || '';
    if (repeatStart) {
        if (treatment?.data_primeira_mensalidade) {
            const d = new Date(treatment.data_primeira_mensalidade);
            repeatStart.value = Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
        } else {
            repeatStart.value = '';
        }
    }

    const treatmentState = getTreatmentModalState();
    treatmentState.patientId = selectedPatientId;
    treatmentState.selectedTooth = Number(treatment?.dente_numero || 0) || null;
    treatmentState.odontogramEntries = [];
    treatmentState.deferPatientReturn = false;
    if (options?.source === 'patient-profile') {
        prepareTreatmentReturnToPatientProfile({
            patientId: selectedPatientId,
            patientPhone: options?.patientPhone || window.patientProfileState?.patientPhone || window.currentViewingPatientPhone || '',
            returnTab: options?.returnTab || 'treatments'
        });
    } else {
        clearTreatmentReturnContext();
    }

    const clinicalLocked = role === 'secretaria';
    if (patientInput) patientInput.disabled = !!treatment && clinicalLocked;
    if (returnDateInput) returnDateInput.disabled = clinicalLocked;
    if (planInput) planInput.disabled = clinicalLocked;
    if (notesInput) notesInput.disabled = clinicalLocked;
    if (dentistInput) dentistInput.disabled = clinicalLocked || role === 'dentista';
    const repeatFields = ['treatment-repeat-count', 'treatment-repeat-value', 'treatment-repeat-start'];
    if (repeatToggle) repeatToggle.disabled = clinicalLocked;
    repeatFields.forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.disabled = clinicalLocked;
    });

    const regionValue = String(treatment?.dentes_regiao || '').trim();
    resetHofAll();
    if (regionValue && isHofRegionValue(regionValue)) {
        switchTreatmentRegionTab('hof');
        setHofSelectionFromString(regionValue);
    } else {
        switchTreatmentRegionTab('teeth');
    }

    openModal('treatment-modal');
    renderTreatmentToothSelector();
    handleTreatmentPatientChange();
    bindTreatmentRepeatListeners();
    updateTreatmentRepeatSummary();
    if (!document.getElementById('treatment-region-hof')?.classList.contains('hidden')) {
        setTimeout(setupHofCanvas, 60);
    }
}

let treatmentRepeatPreviewDates = [];

function parseIsoDate(value) {
    if (!value) return null;
    const dt = new Date(value);
    return Number.isNaN(dt.getTime()) ? null : dt;
}

function addMonthsSafe(baseDate, months) {
    const date = new Date(baseDate.getTime());
    const currentDay = date.getDate();
    date.setMonth(date.getMonth() + months, 1);
    const lastDay = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
    date.setDate(Math.min(currentDay, lastDay));
    return date;
}

function updateTreatmentRepeatSummary() {
    const toggle = document.getElementById('treatment-repeat-toggle');
    const fields = document.getElementById('treatment-repeat-fields');
    const totalEl = document.getElementById('treatment-repeat-total');
    const count = Number(document.getElementById('treatment-repeat-count')?.value || 0) || 0;
    const value = Number(document.getElementById('treatment-repeat-value')?.value || 0) || 0;
    const startRaw = document.getElementById('treatment-repeat-start')?.value || '';

    if (fields) fields.classList.toggle('hidden', !(toggle && toggle.checked));
    if (!toggle || !toggle.checked) {
        treatmentRepeatPreviewDates = [];
        if (totalEl) totalEl.textContent = 'Valor total: R$ 0,00';
        return;
    }

    const startDate = parseIsoDate(startRaw);
    treatmentRepeatPreviewDates = [];
    if (count && value && startDate) {
        for (let i = 0; i < count; i += 1) {
            const dt = addMonthsSafe(startDate, i);
            treatmentRepeatPreviewDates.push(dt.toISOString().slice(0, 10));
        }
    }
    const total = count * value;
    if (totalEl) totalEl.textContent = `Valor total: ${formatFinanceMoney(total)}`;
}

function bindTreatmentRepeatListeners() {
    const toggle = document.getElementById('treatment-repeat-toggle');
    if (toggle && !toggle.dataset.bound) {
        toggle.addEventListener('change', updateTreatmentRepeatSummary);
        toggle.dataset.bound = 'true';
    }
    ['treatment-repeat-count', 'treatment-repeat-value', 'treatment-repeat-start'].forEach((id) => {
        const el = document.getElementById(id);
        if (el && !el.dataset.bound) {
            el.addEventListener('input', updateTreatmentRepeatSummary);
            el.dataset.bound = 'true';
        }
    });
}

function openTreatmentDatesModal() {
    const container = document.getElementById('treatment-dates-list');
    if (container) {
        if (!treatmentRepeatPreviewDates.length) {
            container.innerHTML = '<div class="rounded-lg border border-dashed border-slate-200 px-4 py-4 text-sm text-slate-400">Nenhuma data gerada.</div>';
        } else {
            container.innerHTML = treatmentRepeatPreviewDates.map((date, idx) => (
                `<div class="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2"><span>Mensalidade ${idx + 1}</span><span>${date.split('-').reverse().join('/')}</span></div>`
            )).join('');
        }
    }
    openModal('treatment-dates-modal');
}

async function saveTreatment(event) {
    event.preventDefault();
    if (!currentTenantId) return;

    const role = getCurrentActorRole();
    const treatmentId = String(document.getElementById('edit-treatment-id')?.value || '').trim();
    const patientId = String(document.getElementById('treatment-patient')?.value || '').trim();
    const dentistId = String(document.getElementById('treatment-dentist')?.value || '').trim();
    const status = String(document.getElementById('treatment-status')?.value || 'avaliacao').trim();
    const returnDateInput = String(document.getElementById('treatment-return-date')?.value || '').trim();
    const plan = String(document.getElementById('treatment-plan')?.value || '').trim();
    const clinicalNotes = String(document.getElementById('treatment-clinical-notes')?.value || '').trim();
    const selectedTooth = Number(document.getElementById('treatment-tooth')?.value || 0) || null;
    const regionValueRaw = String(document.getElementById('treatment-region-value')?.value || '').trim();
    const regionValue = regionValueRaw || (selectedTooth ? `Dente ${selectedTooth}` : '');
    const repetirManutencao = document.getElementById('treatment-repeat-toggle')?.checked === true;
    const qtdRepeticoes = Number(document.getElementById('treatment-repeat-count')?.value || 0) || 0;
    const valorMensalidade = Number(document.getElementById('treatment-repeat-value')?.value || 0) || 0;
    const dataPrimeira = String(document.getElementById('treatment-repeat-start')?.value || '').trim();

    const retornoRecomendado = returnDateInput
        ? (() => {
            const [y, m, d] = returnDateInput.split('-');
            return y && m && d ? `${d}/${m}/${y}` : null;
        })()
        : null;
    if (!treatmentId && !patientId) {
        showToast('error', 'Selecione um paciente para o tratamento');
        return;
    }
    if (repetirManutencao && (!qtdRepeticoes || !valorMensalidade || !dataPrimeira)) {
        showToast('error', 'Preencha repeticoes, valor e data da primeira mensalidade');
        return;
    }

    let payload = {
        paciente_id: patientId,
        dentista_id: dentistId || null,
        status,
        plano_tratamento: plan,
        retorno_recomendado_em: retornoRecomendado,
        observacoes_clinicas: clinicalNotes,
        dente_numero: selectedTooth,
        dentes_regiao: regionValue,
        repetir_manutencao: repetirManutencao,
        qtd_repeticoes: repetirManutencao ? qtdRepeticoes : null,
        valor_mensalidade: repetirManutencao ? valorMensalidade : null,
        data_primeira_mensalidade: repetirManutencao && dataPrimeira ? dataPrimeira : null
    };

    if (role === 'secretaria') payload = { status };

    try {
        const treatmentState = getTreatmentModalState();
        if (treatmentState.returnContext) treatmentState.deferPatientReturn = true;
        let response;
        if (treatmentId) {
            response = await fetch(`/api/treatments/${encodeURIComponent(treatmentId)}`, {
                method: 'PUT',
                headers: getApiHeaders(),
                body: JSON.stringify(payload)
            });
        } else {
            response = await fetch('/api/treatments', {
                method: 'POST',
                headers: getApiHeaders(),
                body: JSON.stringify(payload)
            });
        }
        const data = await response.json();
        // FIX: se 403 por feature bloqueada, não mostra erro  seção já está oculta pelo sistema
        if (response.status === 403 && data.locked) return;
        if (!response.ok) throw new Error(data.error || 'Falha ao salvar tratamento');
        showToast('success', treatmentId ? 'Tratamento atualizado' : 'Tratamento criado');
        closeModal('treatment-modal');
        await Promise.all([loadTreatments(), loadPatients(true), loadRealStats()]);
        if (treatmentState.returnContext) {
            treatmentState.deferPatientReturn = false;
            restorePatientProfileAfterTreatment(true);
        } else {
            clearTreatmentReturnContext();
        }
    } catch (error) {
        showToast('error', error.message || 'Erro ao salvar tratamento');
    }
}

// === ARQUIVOS ===
const FILE_CATEGORY_CHOICES = ['geral', 'imagem', 'pdf', 'documento', 'planilha', 'texto', 'raio-x'];

function normalizeFileCategory(value) {
    const raw = String(value || '').trim().toLowerCase();
    if (!raw) return 'geral';
    return FILE_CATEGORY_CHOICES.includes(raw) ? raw : 'geral';
}

function formatFileDateTime(value) {
    if (!value) return '-';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '-';
    return date.toLocaleString('pt-BR');
}

function formatFileSize(bytes) {
    const size = Number(bytes || 0);
    if (!Number.isFinite(size) || size <= 0) return '-';
    if (size < 1024) return `${size} B`;
    if (size < (1024 * 1024)) return `${(size / 1024).toFixed(1)} KB`;
    return `${(size / (1024 * 1024)).toFixed(2)} MB`;
}

function upsertFileDocumentIndex(doc, fallbackPatientId = null, fallbackPatientName = null) {
    if (!doc || !doc.id) return null;
    const key = String(doc.id);
    const prev = fileDocumentsIndex.get(key) || {};
    const merged = {
        ...prev,
        ...doc,
        id: key,
        patientId: doc.patientId || prev.patientId || fallbackPatientId || null,
        patientName: doc.patientName || prev.patientName || fallbackPatientName || null,
        categoria: normalizeFileCategory(doc.categoria || prev.categoria || 'geral')
    };
    fileDocumentsIndex.set(key, merged);
    return merged;
}

function getIndexedFileDocument(fileId, fallbackPatientId = null) {
    const key = String(fileId || '');
    if (!key) return null;
    const doc = fileDocumentsIndex.get(key);
    if (!doc) return null;
    if (fallbackPatientId && !doc.patientId) {
        const merged = { ...doc, patientId: fallbackPatientId };
        fileDocumentsIndex.set(key, merged);
        return merged;
    }
    return doc;
}

function resolvePatientNameForDocument(doc) {
    if (doc?.patientName) return doc.patientName;
    const byId = patients.find((p) => String(p.id || '') === String(doc?.patientId || ''));
    if (byId?.name) return byId.name;
    if (String(window.patientDocumentsState?.patientId || '') === String(doc?.patientId || '')) {
        return String(document.getElementById('view-patient-name')?.textContent || 'Paciente');
    }
    return 'Paciente';
}

function resolvePatientPhoneForDocument(doc) {
    if (doc?.patientPhone) return doc.patientPhone;
    const byId = patients.find((p) => String(p.id || '') === String(doc?.patientId || ''));
    return byId?.phone || '';
}

function fillFilePreviewDetails(doc, mimeTypeOverride = '', sizeOverride = null) {
    const set = (id, value) => {
        const el = document.getElementById(id);
        if (el) el.textContent = value;
    };
    const patientName = resolvePatientNameForDocument(doc);
    const patientPhone = resolvePatientPhoneForDocument(doc);
    const subtitle = patientPhone ? `${patientName} - ${formatPhone(patientPhone)}` : patientName;
    const mimeType = String(mimeTypeOverride || doc?.mimeType || doc?.fileType || '').trim();
    const category = normalizeFileCategory(doc?.categoria || 'geral');
    const uploadedAt = formatFileDateTime(doc?.uploadedAt || doc?.createdAt);
    const status = String(doc?.status || 'ativo');
    const size = formatFileSize(sizeOverride === null ? doc?.size : sizeOverride);
    const name = String(doc?.originalName || `arquivo-${doc?.id || '-'}`);

    set('file-preview-title', name);
    set('file-preview-subtitle', subtitle);
    set('file-preview-meta-name', name);
    set('file-preview-meta-patient', subtitle);
    set('file-preview-meta-category', category);
    set('file-preview-meta-uploaded', uploadedAt);
    set('file-preview-meta-type', mimeType || 'nao identificado');
    set('file-preview-meta-size', size);
    set('file-preview-meta-status', status);
}

function cleanupFilePreviewBlob() {
    if (window.filePreviewState?.blobUrl) {
        try { URL.revokeObjectURL(window.filePreviewState.blobUrl); } catch (_) {}
    }
    window.filePreviewState.blobUrl = null;
}

function setFilePreviewLoading(doc) {
    fillFilePreviewDetails(doc);
    const canvas = document.getElementById('file-preview-canvas');
    if (!canvas) return;
    canvas.innerHTML = `
        <div class="h-full w-full flex items-center justify-center">
            <div class="text-center text-slate-300">
                <i class="fa-solid fa-spinner fa-spin text-3xl"></i>
                <p class="mt-3 text-sm">Carregando visualizacao do arquivo...</p>
            </div>
        </div>
    `;
}

async function fetchPatientDocumentBlob(patientId, fileId) {
    const signedResponse = await fetch(`/api/patients/${encodeURIComponent(patientId)}/documents/${encodeURIComponent(fileId)}/signed-url?tenantId=${encodeURIComponent(currentTenantId)}`, {
        headers: getApiHeaders()
    });
    let signedData = {};
    try { signedData = await signedResponse.json(); } catch (_) {}
    if (!signedResponse.ok) throw new Error(signedData.error || 'Falha ao gerar URL segura do arquivo');

    const response = await fetch(signedData.url, { headers: getApiHeaders() });
    if (!response.ok) {
        let message = 'Falha no download do arquivo';
        try {
            const data = await response.json();
            if (data?.error) message = data.error;
        } catch (_) {}
        throw new Error(message);
    }

    const blob = await response.blob();
    const mimeType = String(response.headers.get('Content-Type') || blob.type || '').toLowerCase().trim();
    return {
        blob,
        blobUrl: URL.createObjectURL(blob),
        mimeType
    };
}

async function renderFilePreviewByMime(blob, blobUrl, mimeType, doc) {
    const canvas = document.getElementById('file-preview-canvas');
    if (!canvas) return;

    const type = String(mimeType || '').toLowerCase();
    if (type.startsWith('image/')) {
        canvas.innerHTML = `
            <div class="h-full w-full overflow-auto flex items-center justify-center bg-slate-950">
                <img src="${blobUrl}" alt="${escapeHtml(doc?.originalName || 'Arquivo')}" class="max-w-full max-h-full object-contain rounded-lg shadow-xl">
            </div>
        `;
        return;
    }

    if (type.includes('pdf')) {
        canvas.innerHTML = `<iframe src="${blobUrl}#toolbar=1&navpanes=0&scrollbar=1" class="w-full h-full rounded-lg bg-white" title="Preview de arquivo"></iframe>`;
        return;
    }

    if (type.startsWith('text/') || type.includes('json') || type.includes('csv')) {
        const raw = await blob.text();
        const truncated = raw.length > 120000 ? `${raw.slice(0, 120000)}\n\n[Conteudo truncado para visualizacao]` : raw;
        canvas.innerHTML = `<pre class="h-full w-full overflow-auto bg-slate-950 text-slate-100 text-xs md:text-sm leading-relaxed p-4">${escapeHtml(truncated || '[Arquivo de texto vazio]')}</pre>`;
        return;
    }

    canvas.innerHTML = `
        <div class="h-full w-full flex items-center justify-center p-6 bg-slate-900">
            <div class="max-w-md text-center text-slate-200">
                <i class="fa-regular fa-file-lines text-5xl text-slate-400"></i>
                <p class="mt-4 text-sm">Preview interno não disponível para este tipo de arquivo.</p>
                <p class="text-xs text-slate-400 mt-2">Use o botao de download para abrir no aplicativo apropriado.</p>
                <button onclick="downloadFileFromPreview()" class="mt-4 h-10 px-4 rounded-lg bg-sky-600 text-white hover:bg-sky-700 transition-colors text-sm font-semibold inline-flex items-center gap-2">
                    <i class="fa-solid fa-download"></i> Baixar arquivo
                </button>
            </div>
        </div>
    `;
}

async function loadFilesSection(force = false) {
    if (!currentTenantId) return;
    const category = String(document.getElementById('files-category-filter')?.value || '').trim();
    const status = String(document.getElementById('files-status-filter')?.value || '').trim();
    const qs = new URLSearchParams({ tenantId: currentTenantId });
    if (category) qs.set('categoria', category);
    if (status) qs.set('status', status);
    try {
        const response = await fetch(`/api/files?${qs.toString()}`, { headers: getApiHeaders() });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao carregar arquivos');
        filesCatalog = Array.isArray(data.files) ? data.files : [];
        if (force || !category) {
            const categoryFilter = document.getElementById('files-category-filter');
            if (categoryFilter) {
                const keep = categoryFilter.value;
                const unique = Array.from(new Set(filesCatalog.map((f) => String(f.categoria || 'geral')))).sort();
                categoryFilter.innerHTML = '<option value="">Categoria</option>' + unique.map((c) => `<option value="${c}">${c}</option>`).join('');
                categoryFilter.value = keep || '';
            }
        }
        renderFilesSection();
    } catch (error) {
        console.error('Erro ao carregar arquivos:', error);
        const tbody = document.getElementById('files-table-body');
        if (tbody) tbody.innerHTML = '<tr><td colspan="8" class="px-6 py-8 text-center text-red-600">Erro ao carregar arquivos</td></tr>';
    }
}

function renderFilesSection() {
    const tbody = document.getElementById('files-table-body');
    if (!tbody) return;
    const query = String(document.getElementById('files-search')?.value || '').toLowerCase().trim();
    const category = String(document.getElementById('files-category-filter')?.value || '').toLowerCase().trim();
    const status = String(document.getElementById('files-status-filter')?.value || '').toLowerCase().trim();
    const role = getCurrentActorRole();
    const canToggleAI = role === 'chefe';
    const canToggleClient = ['chefe', 'dentista'].includes(role);
    const canManageFile = ['chefe', 'dentista', 'secretaria'].includes(role);

    const rows = (filesCatalog || [])
        .filter((f) => !category || String(f.categoria || '').toLowerCase() === category)
        .filter((f) => !status || String(f.status || '').toLowerCase() === status)
        .filter((f) => {
            if (!query) return true;
            const blob = `${f.patientName || ''} ${f.originalName || ''} ${f.categoria || ''}`.toLowerCase();
            return blob.includes(query);
        });

    if (!rows.length) {
        tbody.innerHTML = '<tr><td colspan="8" class="px-6 py-8 text-center text-slate-500">Nenhum arquivo encontrado</td></tr>';
        return;
    }

    rows.forEach((file) => upsertFileDocumentIndex(file));

    tbody.innerHTML = rows.map((file) => {
        const uploadedAt = formatFileDateTime(file.uploadedAt || file.createdAt);
        const statusCls = String(file.status || '').toLowerCase() === 'arquivado' ?
            'bg-amber-100 text-amber-700'
            : 'bg-emerald-100 text-emerald-700';
        const safePatientId = String(file.patientId || '').replace(/'/g, "\\'");
        const safeFileId = String(file.id || '').replace(/'/g, "\\'");
        const fileName = escapeHtml(file.originalName || '-');
        const patientName = escapeHtml(file.patientName || 'Paciente');
        const patientPhone = file.patientPhone ? `<p class="text-xs text-slate-400 mt-0.5">${escapeHtml(formatPhone(file.patientPhone))}</p>` : '';
        const editDisabled = canManageFile ? '' : 'disabled';
        return `
            <tr class="table-row-hover">
                <td class="px-4 md:px-6 py-4 text-sm font-medium text-slate-800">
                    <p class="text-sm text-slate-800">${patientName}</p>
                    ${patientPhone}
                </td>
                <td class="px-4 md:px-6 py-4 text-sm text-slate-700 max-w-[260px]">
                    <button onclick="openFilePreview('${safePatientId}', '${safeFileId}')" class="text-left text-sky-700 hover:text-sky-900 hover:underline font-semibold truncate max-w-[230px]" title="${fileName}" data-tooltip="${DOC_TOOLTIP_TEXTS.open}" aria-label="${DOC_TOOLTIP_TEXTS.open}">
                        ${fileName}
                    </button>
                </td>
                <td class="px-4 md:px-6 py-4 text-sm text-slate-700">${escapeHtml(normalizeFileCategory(file.categoria || 'geral'))}</td>
                <td class="px-4 md:px-6 py-4 text-sm text-slate-600">${uploadedAt}</td>
                <td class="px-4 md:px-6 py-4">
                    <span class="inline-flex items-center px-2 py-1 text-xs font-semibold rounded-full ${statusCls}">${escapeHtml(file.status || 'ativo')}</span>
                </td>
                <td class="px-4 md:px-6 py-4 text-center">
                    <div class="inline-flex items-center justify-center gap-1">
                        <input type="checkbox" ${file.permitir_acesso_ia ? 'checked' : ''} ${canToggleAI ? '' : 'disabled'} onchange="toggleFilePermissionFromSection('${safePatientId}', '${safeFileId}', 'ia', this.checked)">
                        ${canToggleAI ? '' : '<i class="fa-solid fa-lock text-xs text-slate-400" title="Apenas o chefe pode liberar IA"></i>'}
                    </div>
                </td>
                <td class="px-4 md:px-6 py-4 text-center">
                    <input type="checkbox" ${file.permitir_exibir_para_cliente ? 'checked' : ''} ${canToggleClient ? '' : 'disabled'} onchange="toggleFilePermissionFromSection('${safePatientId}', '${safeFileId}', 'cliente', this.checked)">
                </td>
                <td class="px-4 md:px-6 py-4">
                    <div class="flex items-center justify-center gap-1">
                        <button onclick="openFilePreview('${safePatientId}', '${safeFileId}')" class="h-8 w-8 inline-flex items-center justify-center rounded-md border border-slate-200 text-slate-600 hover:bg-slate-100" title="Abrir" data-tooltip="${DOC_TOOLTIP_TEXTS.open}" aria-label="${DOC_TOOLTIP_TEXTS.open}">
                            <i class="fa-regular fa-eye"></i>
                        </button>
                        <button onclick="downloadPatientDocument('${safeFileId}', '${safePatientId}')" class="h-8 w-8 inline-flex items-center justify-center rounded-md border border-slate-200 text-sky-600 hover:bg-sky-50" title="Baixar" data-tooltip="${DOC_TOOLTIP_TEXTS.download}" aria-label="${DOC_TOOLTIP_TEXTS.download}">
                            <i class="fa-solid fa-download"></i>
                        </button>
                        <button onclick="openEditFileModal('${safePatientId}', '${safeFileId}')" ${editDisabled} class="h-8 w-8 inline-flex items-center justify-center rounded-md border border-slate-200 text-amber-600 hover:bg-amber-50 disabled:opacity-40 disabled:cursor-not-allowed" title="Editar" data-tooltip="${DOC_TOOLTIP_TEXTS.edit}" aria-label="${DOC_TOOLTIP_TEXTS.edit}">
                            <i class="fa-solid fa-pen"></i>
                        </button>
                        <button onclick="openDeleteFileModal('${safePatientId}', '${safeFileId}')" ${editDisabled} class="h-8 w-8 inline-flex items-center justify-center rounded-md border border-red-200 text-red-600 hover:bg-red-50 disabled:opacity-40 disabled:cursor-not-allowed" title="Excluir" data-tooltip="${DOC_TOOLTIP_TEXTS.delete}" aria-label="${DOC_TOOLTIP_TEXTS.delete}">
                            <i class="fa-solid fa-trash"></i>
                        </button>
                    </div>
                </td>
            </tr>
        `;
    }).join('');
}

async function toggleFilePermissionFromSection(patientId, fileId, target, checked) {
    const role = getCurrentActorRole();
    const canToggle = ['chefe', 'dentista'].includes(role);
    if (!canToggle) {
        showToast('error', 'Sem permissao para alterar este campo');
        return;
    }
    if (target === 'ia' && role !== 'chefe') {
        showToast('error', 'Somente o chefe pode autorizar IA');
        await loadFilesSection();
        return;
    }
    try {
        const current = (filesCatalog || []).find((f) => String(f.id) === String(fileId) && String(f.patientId) === String(patientId));
        if (!current) return;
        const payload = {
            permitir_acesso_ia: target === 'ia' ? !!checked : !!current.permitir_acesso_ia,
            permitir_exibir_para_cliente: target === 'cliente' ? !!checked : !!current.permitir_exibir_para_cliente
        };
        const response = await fetch(`/api/patients/${encodeURIComponent(patientId)}/documents/${encodeURIComponent(fileId)}/permissions`, {
            method: 'PATCH',
            headers: getApiHeaders(),
            body: JSON.stringify(payload)
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao atualizar permissao');
        await loadFilesSection();
    } catch (error) {
        showToast('error', error.message || 'Erro ao atualizar permissao');
        await loadFilesSection();
    }
}

// === PACIENTES ===
async function loadPatients(force = false) {
    if (!currentTenantId) return;
    if (isLoadingPatients) return;
    
    const now = Date.now();
    if (!force && now - lastPatientsLoadTime < PATIENTS_CACHE_DURATION) {
        renderPatients();
        return;
    }
    
    isLoadingPatients = true;
    
    try {
        const response = await fetch(getApiUrl('/api/patients'), {
            headers: getApiHeaders()
        });
        
        if (response.ok) {
            patients = await response.json();
            lastPatientsLoadTime = now;
            renderPatients();
        }
    } catch (error) {
        console.error('Erro ao carregar pacientes:', error);
    } finally {
        isLoadingPatients = false;
    }
}

function renderPatients() {
    const tbody = document.getElementById('patients-table-body');
    if (!tbody) return;
    
    const searchQuery = document.getElementById('patient-search')?.value.toLowerCase() || '';
    
    let filteredPatients = patients;
    if (searchQuery) {
        filteredPatients = patients.filter(p => 
            (p.name || '').toLowerCase().includes(searchQuery) ||
            (p.phone || '').includes(searchQuery) ||
            (p.email || '').toLowerCase().includes(searchQuery) ||
            (p.cpfMasked || '').toLowerCase().includes(searchQuery)
        );
    }
    
    if (filteredPatients.length === 0) {
        tbody.innerHTML = '<tr><td colspan="9" class="px-6 py-8 text-center text-slate-500">Nenhum paciente encontrado</td></tr>';
        return;
    }

    const statusBadge = (status) => {
        const s = String(status || 'Novo lead');
        const map = {
            'Novo lead': 'bg-slate-100 text-slate-700',
            'Agendado': 'bg-sky-100 text-sky-700',
            'Confirmado': 'bg-emerald-100 text-emerald-700',
            'Cancelado': 'bg-red-100 text-red-700',
            'Concluído': 'bg-violet-100 text-violet-700'
        };
        const cls = map[s] || 'bg-slate-100 text-slate-700';
        return `<span class="inline-flex items-center px-2 py-1 text-xs font-semibold rounded-full ${cls}">${s}</span>`;
    };
    const fmtLastContact = (ts) => {
        if (!ts) return 'Sem contato';
        const d = new Date(ts);
        if (Number.isNaN(d.getTime())) return 'Sem contato';
        return d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    };
    
    tbody.innerHTML = filteredPatients.map(patient => `
        <tr class="table-row-hover">
            <td class="px-4 md:px-6 py-4">
                <p class="font-medium text-slate-800 text-sm">${patient.name || 'N/A'}</p>
            </td>
            <td class="px-4 md:px-6 py-4">
                <p class="text-sm text-slate-800">${formatPhone(patient.phone) || 'N/A'}</p>
            </td>
            <td class="px-4 md:px-6 py-4">
                <p class="text-sm text-slate-800">${patient.cpfMasked || 'Nao informado'}</p>
            </td>
            <td class="px-4 md:px-6 py-4 hidden lg:table-cell">
                <p class="text-sm text-slate-800">${patient.email || 'N/A'}</p>
            </td>
            <td class="px-4 md:px-6 py-4">
                ${statusBadge(patient.status)}
            </td>
            <td class="px-4 md:px-6 py-4 hidden xl:table-cell">
                <p class="text-sm text-slate-700">${fmtLastContact(patient.lastContact)}</p>
            </td>
            <td class="px-4 md:px-6 py-4 text-center">
                <span class="inline-flex items-center justify-center px-2 py-1 text-xs font-semibold rounded-full bg-sky-100 text-sky-700">
                    ${patient.totalAppointments || 0}
                </span>
            </td>
            <td class="px-4 md:px-6 py-4 hidden md:table-cell">
                <p class="text-sm text-slate-800">${patient.lastAppointment || 'Nunca'}</p>
            </td>
            <td class="px-4 md:px-6 py-4">
                <div class="flex items-center justify-center gap-2">
                    <button onclick="viewPatientDetails('${patient.phone}')" 
                            class="text-sky-600 hover:text-sky-700 p-2 hover:bg-sky-50 rounded transition-all" 
                            title="Ver detalhes">
                        <i class="fa-solid fa-eye"></i>
                    </button>
                    <button onclick="openEditPatient('${patient.phone}')" 
                            class="text-amber-600 hover:text-amber-700 p-2 hover:bg-amber-50 rounded transition-all" 
                            title="Editar">
                        <i class="fa-solid fa-edit"></i>
                    </button>
                    <button onclick="openDeletePatient('${patient.phone}', '${(patient.name || '').replace(/'/g, "\\'")})')" 
                            class="text-red-600 hover:text-red-700 p-2 hover:bg-red-50 rounded transition-all" 
                            title="Excluir">
                        <i class="fa-solid fa-trash"></i>
                    </button>
                </div>
            </td>
        </tr>
    `).join('');
}

function filterPatients() {
    renderPatients();
}

function triggerPatientDocumentUpload() {
    const input = document.getElementById('patient-doc-upload-file');
    if (input) input.click();
}

async function uploadPatientDocument(event) {
    const file = event?.target?.files?.[0];
    const state = window.patientDocumentsState || {};
    if (!file || !state.patientId || !currentTenantId) return;
    const categoryInput = document.getElementById('patient-doc-category');
    const categoria = String(categoryInput?.value || 'geral').trim() || 'geral';
    try {
        const fd = new FormData();
        fd.append('file', file);
        fd.append('categoria', categoria);
        fd.append('permitir_acesso_ia', 'false');
        fd.append('permitir_exibir_para_cliente', 'false');
        fd.append('versionar', 'true');
        const response = await fetch(`/api/patients/${encodeURIComponent(state.patientId)}/documents/upload`, {
            method: 'POST',
            headers: (() => {
                const headers = {
                    'X-Tenant-ID': currentTenantId,
                    'X-User-Role': getCurrentActorRole()
                };
                const dentistId = currentActor?.dentistId || window._session?.actorDentistId || '';
                const dentistName = currentActor?.dentistName || window._session?.actorDentistName || '';
                if (dentistId) headers['X-Actor-Employee-Id'] = String(dentistId);
                if (dentistName) headers['X-Actor-Employee-Name'] = String(dentistName);
                const token = window._session?.token;
                if (token) headers.Authorization = `Bearer ${token}`;
                return headers;
            })(),
            body: fd
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha no upload');
        showToast('success', 'Arquivo enviado com sucesso');
        if (categoryInput) categoryInput.value = '';
        await loadPatientDocuments(1);
    } catch (e) {
        showToast('error', e.message || 'Erro ao enviar arquivo');
    } finally {
        if (event?.target) event.target.value = '';
    }
}

async function loadPatientDocuments(page = 1) {
    const state = window.patientDocumentsState || {};
    if (!state.patientId || !currentTenantId) return;
    const categoryFilter = document.getElementById('patient-doc-filter-category');
    state.categoria = categoryFilter?.value || '';
    state.page = page;
    const url = `/api/patients/${encodeURIComponent(state.patientId)}/documents?tenantId=${encodeURIComponent(currentTenantId)}&page=${state.page}&pageSize=${state.pageSize}&categoria=${encodeURIComponent(state.categoria)}&status=ativo`;
    try {
        const response = await fetch(url, {
            headers: getApiHeaders()
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao listar arquivos');
        state.total = Number(data.total || 0);
        if (window.patientProfileState && String(window.patientProfileState.patientId || '') === String(state.patientId || '')) {
            window.patientProfileState.documentsCache = {
                data: data.data || [],
                page: Number(data.page || state.page || 1),
                pageSize: Number(data.pageSize || state.pageSize || 10),
                total: Number(data.total || 0)
            };
            window.patientProfileState.documentsLoaded = true;
            window.patientProfileState.documentsLoadedAt = Date.now();
        }
        renderPatientDocumentsTable(data.data || [], data.page, data.pageSize, data.total);
        populatePatientDocumentsCategoryFilter(data.data || []);
    } catch (e) {
        if (window.patientProfileState) window.patientProfileState.documentsLoaded = false;
        const tbody = document.getElementById('patient-documents-table-body');
        if (tbody) tbody.innerHTML = `<tr><td colspan="6" class="px-3 py-4 text-sm text-red-600 text-center">${e.message || 'Erro ao carregar documentos'}</td></tr>`;
    }
}

function populatePatientDocumentsCategoryFilter(rows) {
    const sel = document.getElementById('patient-doc-filter-category');
    if (!sel) return;
    const keep = sel.value;
    const opts = new Set(['']);
    rows.forEach(r => opts.add(String(r.categoria || '')));
    const values = Array.from(opts).filter(v => v !== '').sort();
    sel.innerHTML = '<option value="">Todas categorias</option>' + values.map(v => `<option value="${v}">${v}</option>`).join('');
    sel.value = keep || '';
}

function renderPatientDocumentsTable(rows, page, pageSize, total) {
    const tbody = document.getElementById('patient-documents-table-body');
    const info = document.getElementById('patient-doc-page-info');
    const prev = document.getElementById('patient-doc-prev-page');
    const next = document.getElementById('patient-doc-next-page');
    const canTogglePermissions = ['chefe', 'dentista'].includes(getCurrentActorRole());
    if (!tbody) return;
    if (!rows.length) {
        tbody.innerHTML = '<tr><td colspan="6" class="px-3 py-4 text-sm text-slate-500 text-center">Nenhum arquivo encontrado</td></tr>';
    } else {
        const fallbackPatientId = String(window.patientDocumentsState?.patientId || '');
        const fallbackPatientName = String(document.getElementById('view-patient-name')?.textContent || 'Paciente');
        rows.forEach((doc) => upsertFileDocumentIndex(doc, fallbackPatientId, fallbackPatientName));
        tbody.innerHTML = rows.map((doc) => {
            const safePatientId = String(doc.patientId || fallbackPatientId).replace(/'/g, "\\'");
            const safeFileId = String(doc.id || '').replace(/'/g, "\\'");
            const fileName = escapeHtml(doc.originalName || '-');
            return `
                <tr>
                    <td class="px-3 py-2 text-sm text-slate-800 max-w-[280px]">
                        <button onclick="openFilePreview('${safePatientId}', '${safeFileId}')" class="text-left text-sky-700 hover:text-sky-900 hover:underline font-semibold truncate max-w-[250px]" title="${fileName}" data-tooltip="${DOC_TOOLTIP_TEXTS.open}" aria-label="${DOC_TOOLTIP_TEXTS.open}">
                            ${fileName}
                        </button>
                    </td>
                    <td class="px-3 py-2 text-sm text-slate-600">${escapeHtml(normalizeFileCategory(doc.categoria || 'geral'))}</td>
                    <td class="px-3 py-2 text-sm text-slate-600">${formatFileDateTime(doc.uploadedAt || Date.now())}</td>
                    <td class="px-3 py-2 text-sm">
                        <input type="checkbox" ${doc.permitir_acesso_ia ? 'checked' : ''} ${canTogglePermissions ? '' : 'disabled'} onchange="toggleDocumentPermissions('${doc.id}', this.checked, null)" data-tooltip="${DOC_TOOLTIP_TEXTS.ia}" aria-label="${DOC_TOOLTIP_TEXTS.ia}">
                    </td>
                    <td class="px-3 py-2 text-sm">
                        <input type="checkbox" ${doc.permitir_exibir_para_cliente ? 'checked' : ''} ${canTogglePermissions ? '' : 'disabled'} onchange="toggleDocumentPermissions('${doc.id}', null, this.checked)" data-tooltip="${DOC_TOOLTIP_TEXTS.client}" aria-label="${DOC_TOOLTIP_TEXTS.client}">
                    </td>
                    <td class="px-3 py-2 text-center">
                        <button onclick="openFilePreview('${safePatientId}', '${safeFileId}')" class="text-slate-600 hover:text-slate-700 p-1.5" title="Abrir" data-tooltip="${DOC_TOOLTIP_TEXTS.open}" aria-label="${DOC_TOOLTIP_TEXTS.open}">
                            <i class="fa-regular fa-eye"></i>
                        </button>
                        <button onclick="downloadPatientDocument('${safeFileId}', '${safePatientId}')" class="text-sky-600 hover:text-sky-700 p-1.5" title="Baixar" data-tooltip="${DOC_TOOLTIP_TEXTS.download}" aria-label="${DOC_TOOLTIP_TEXTS.download}">
                            <i class="fa-solid fa-download"></i>
                        </button>
                        <button onclick="openEditFileModal('${safePatientId}', '${safeFileId}')" class="text-amber-600 hover:text-amber-700 p-1.5" title="Editar" data-tooltip="${DOC_TOOLTIP_TEXTS.edit}" aria-label="${DOC_TOOLTIP_TEXTS.edit}">
                            <i class="fa-solid fa-pen"></i>
                        </button>
                        <button onclick="openDeleteFileModal('${safePatientId}', '${safeFileId}')" class="text-red-600 hover:text-red-700 p-1.5" title="Excluir" data-tooltip="${DOC_TOOLTIP_TEXTS.delete}" aria-label="${DOC_TOOLTIP_TEXTS.delete}">
                            <i class="fa-solid fa-trash"></i>
                        </button>
                    </td>
                </tr>
            `;
        }).join('');
    }
    const totalPages = Math.max(1, Math.ceil((total || 0) / (pageSize || 10)));
    if (info) info.textContent = `Página ${page} de ${totalPages} (${total} arquivos)`;
    if (prev) prev.disabled = page <= 1;
    if (next) next.disabled = page >= totalPages;
}

async function toggleDocumentPermissions(fileId, allowIA, allowClient) {
    const state = window.patientDocumentsState || {};
    if (!state.patientId || !fileId) return;
    try {
        const rowsResponse = await fetch(`/api/patients/${encodeURIComponent(state.patientId)}/documents?tenantId=${encodeURIComponent(currentTenantId)}&page=${state.page}&pageSize=${state.pageSize}&status=ativo`, { headers: getApiHeaders() });
        const rowsData = await rowsResponse.json();
        const current = (rowsData.data || []).find(d => d.id === fileId);
        const payload = {
            permitir_acesso_ia: allowIA === null ? !!current?.permitir_acesso_ia : !!allowIA,
            permitir_exibir_para_cliente: allowClient === null ? !!current?.permitir_exibir_para_cliente : !!allowClient
        };
        const response = await fetch(`/api/patients/${encodeURIComponent(state.patientId)}/documents/${encodeURIComponent(fileId)}/permissions`, {
            method: 'PATCH',
            headers: getApiHeaders(),
            body: JSON.stringify(payload)
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao atualizar permissões');
        await loadPatientDocuments(state.page);
    } catch (e) {
        showToast('error', e.message || 'Erro ao atualizar permissões');
    }
}

async function openFilePreview(patientId, fileId) {
    const indexed = getIndexedFileDocument(fileId, patientId);
    const resolvedPatientId = String(patientId || indexed?.patientId || window.patientDocumentsState?.patientId || window.filePreviewState?.patientId || '').trim();
    if (!resolvedPatientId || !fileId) {
        showToast('error', 'Arquivo nao encontrado para visualizacao');
        return;
    }

    const doc = upsertFileDocumentIndex(indexed || { id: String(fileId), patientId: resolvedPatientId }, resolvedPatientId);
    filePreviewRequestSeq += 1;
    const requestSeq = filePreviewRequestSeq;
    cleanupFilePreviewBlob();
    window.filePreviewState.patientId = resolvedPatientId;
    window.filePreviewState.fileId = String(fileId);
    window.filePreviewState.mimeType = String(doc?.mimeType || '');
    window.filePreviewState.fileName = String(doc?.originalName || `arquivo-${fileId}`);
    setFilePreviewLoading(doc || {});
    openModal('file-preview-modal');

    try {
        const fetched = await fetchPatientDocumentBlob(resolvedPatientId, fileId);
        if (requestSeq !== filePreviewRequestSeq) {
            URL.revokeObjectURL(fetched.blobUrl);
            return;
        }
        const merged = upsertFileDocumentIndex({
            ...doc,
            patientId: resolvedPatientId,
            mimeType: fetched.mimeType || doc?.mimeType || '',
            size: Number(doc?.size || fetched.blob.size || 0)
        }, resolvedPatientId);
        window.filePreviewState.blobUrl = fetched.blobUrl;
        window.filePreviewState.mimeType = fetched.mimeType || '';
        window.filePreviewState.fileName = String(merged?.originalName || window.filePreviewState.fileName);
        fillFilePreviewDetails(merged, fetched.mimeType, fetched.blob.size);
        await renderFilePreviewByMime(fetched.blob, fetched.blobUrl, fetched.mimeType, merged);
    } catch (e) {
        if (requestSeq !== filePreviewRequestSeq) return;
        const canvas = document.getElementById('file-preview-canvas');
        if (canvas) {
            canvas.innerHTML = `
                <div class="h-full w-full flex items-center justify-center p-6">
                    <div class="max-w-md text-center text-red-400">
                        <i class="fa-solid fa-triangle-exclamation text-4xl"></i>
                        <p class="mt-3 text-sm">${escapeHtml(e.message || 'Erro ao abrir arquivo')}</p>
                    </div>
                </div>
            `;
        }
        showToast('error', e.message || 'Erro ao abrir arquivo');
    }
}

async function downloadPatientDocument(fileId, patientIdOverride = null) {
    const indexed = getIndexedFileDocument(fileId, patientIdOverride);
    const patientId = String(patientIdOverride || indexed?.patientId || window.patientDocumentsState?.patientId || window.filePreviewState?.patientId || '').trim();
    if (!patientId || !fileId) return;
    try {
        const fetched = await fetchPatientDocumentBlob(patientId, fileId);
        const fileName = String(indexed?.originalName || window.filePreviewState?.fileName || `arquivo-${fileId}`);
        const a = document.createElement('a');
        a.href = fetched.blobUrl;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(fetched.blobUrl);
    } catch (e) {
        showToast('error', e.message || 'Erro ao baixar arquivo');
    }
}

function openEditFileFromPreview() {
    const state = window.filePreviewState || {};
    if (!state.patientId || !state.fileId) return;
    openEditFileModal(state.patientId, state.fileId);
}

function openDeleteFileFromPreview() {
    const state = window.filePreviewState || {};
    if (!state.patientId || !state.fileId) return;
    openDeleteFileModal(state.patientId, state.fileId);
}

function downloadFileFromPreview() {
    const state = window.filePreviewState || {};
    if (!state.patientId || !state.fileId) return;
    downloadPatientDocument(state.fileId, state.patientId);
}

function openEditFileModal(patientId, fileId) {
    const indexed = getIndexedFileDocument(fileId, patientId);
    const resolvedPatientId = String(patientId || indexed?.patientId || '').trim();
    if (!resolvedPatientId || !fileId) {
        showToast('error', 'Arquivo nao encontrado para edicao');
        return;
    }
    const doc = upsertFileDocumentIndex(indexed || { id: String(fileId), patientId: resolvedPatientId }, resolvedPatientId);
    const title = document.getElementById('file-edit-title');
    const subtitle = document.getElementById('file-edit-subtitle');
    const patientIdInput = document.getElementById('file-edit-patient-id');
    const fileIdInput = document.getElementById('file-edit-file-id');
    const nameInput = document.getElementById('file-edit-name');
    const categoryInput = document.getElementById('file-edit-category');

    if (title) title.textContent = doc.originalName || 'Arquivo';
    if (subtitle) subtitle.textContent = resolvePatientNameForDocument(doc);
    if (patientIdInput) patientIdInput.value = resolvedPatientId;
    if (fileIdInput) fileIdInput.value = String(fileId);
    if (nameInput) nameInput.value = String(doc.originalName || '');
    if (categoryInput) categoryInput.value = normalizeFileCategory(doc.categoria || 'geral');
    openModal('file-edit-modal');
}

async function saveFileMetadata(event) {
    event.preventDefault();
    const patientId = String(document.getElementById('file-edit-patient-id')?.value || '').trim();
    const fileId = String(document.getElementById('file-edit-file-id')?.value || '').trim();
    const originalName = String(document.getElementById('file-edit-name')?.value || '').trim();
    const categoria = normalizeFileCategory(document.getElementById('file-edit-category')?.value || 'geral');
    if (!patientId || !fileId) return;
    if (!originalName) {
        showToast('error', 'Informe o nome do arquivo');
        return;
    }

    try {
        const response = await fetch(`/api/patients/${encodeURIComponent(patientId)}/documents/${encodeURIComponent(fileId)}`, {
            method: 'PATCH',
            headers: getApiHeaders(),
            body: JSON.stringify({ originalName, categoria })
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao atualizar arquivo');
        const prev = getIndexedFileDocument(fileId, patientId);
        const merged = upsertFileDocumentIndex({
            ...prev,
            ...(data.file || {}),
            patientId,
            patientName: prev?.patientName
        }, patientId);

        showToast('success', 'Arquivo atualizado com sucesso');
        closeModal('file-edit-modal');
        await Promise.all([
            loadPatientDocuments(window.patientDocumentsState?.page || 1),
            loadFilesSection()
        ]);
        if (String(window.filePreviewState?.fileId || '') === String(fileId)) {
            fillFilePreviewDetails(merged);
        }
    } catch (e) {
        showToast('error', e.message || 'Erro ao editar arquivo');
    }
}

function openDeleteFileModal(patientId, fileId) {
    const indexed = getIndexedFileDocument(fileId, patientId);
    const resolvedPatientId = String(patientId || indexed?.patientId || '').trim();
    if (!resolvedPatientId || !fileId) {
        showToast('error', 'Arquivo nao encontrado para exclusao');
        return;
    }
    const doc = upsertFileDocumentIndex(indexed || { id: String(fileId), patientId: resolvedPatientId }, resolvedPatientId);
    const patientIdInput = document.getElementById('file-delete-patient-id');
    const fileIdInput = document.getElementById('file-delete-file-id');
    if (patientIdInput) patientIdInput.value = resolvedPatientId;
    if (fileIdInput) fileIdInput.value = String(fileId);
    const set = (id, value) => {
        const el = document.getElementById(id);
        if (el) el.textContent = value;
    };
    set('file-delete-name', doc.originalName || '-');
    set('file-delete-patient', resolvePatientNameForDocument(doc));
    set('file-delete-category', normalizeFileCategory(doc.categoria || 'geral'));
    set('file-delete-date', formatFileDateTime(doc.uploadedAt || doc.createdAt));
    openModal('file-delete-modal');
}

async function confirmDeleteFileModal() {
    const patientId = String(document.getElementById('file-delete-patient-id')?.value || '').trim();
    const fileId = String(document.getElementById('file-delete-file-id')?.value || '').trim();
    if (!patientId || !fileId) return;
    try {
        const response = await fetch(`/api/patients/${encodeURIComponent(patientId)}/documents/${encodeURIComponent(fileId)}`, {
            method: 'DELETE',
            headers: getApiHeaders()
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao excluir');
        fileDocumentsIndex.delete(String(fileId));
        closeModal('file-delete-modal');
        if (String(window.filePreviewState?.fileId || '') === String(fileId)) {
            closeModal('file-preview-modal');
        }
        showToast('success', 'Arquivo excluido com sucesso');
        await Promise.all([
            loadPatientDocuments(window.patientDocumentsState?.page || 1),
            loadFilesSection()
        ]);
    } catch (e) {
        showToast('error', e.message || 'Erro ao excluir arquivo');
    }
}

function deletePatientDocument(fileId, patientIdOverride = null) {
    const state = window.patientDocumentsState || {};
    const patientId = String(patientIdOverride || state.patientId || '').trim();
    if (!patientId || !fileId) return;
    openDeleteFileModal(patientId, fileId);
}

function triggerPatientsImport() {
    const input = document.getElementById('patients-import-file');
    if (input) input.click();
}

async function handlePatientsImportFile(event) {
    const file = event?.target?.files?.[0];
    if (!file || !currentTenantId) return;
    const input = document.getElementById('patients-import-file');
    try {
        const fd = new FormData();
        fd.append('file', file);
        const headers = {
            'X-Tenant-ID': currentTenantId,
            'X-User-Role': getCurrentActorRole()
        };
        const dentistId = currentActor?.dentistId || window._session?.actorDentistId || '';
        const dentistName = currentActor?.dentistName || window._session?.actorDentistName || '';
        if (dentistId) headers['X-Actor-Employee-Id'] = String(dentistId);
        if (dentistName) headers['X-Actor-Employee-Name'] = String(dentistName);
        if (window._session?.token) headers.Authorization = `Bearer ${window._session.token}`;
        const response = await fetch('/api/patients/import', {
            method: 'POST',
            headers,
            body: fd
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha na importação');
        const baseMsg = `Importação concluída: ${data.created || 0} novos, ${data.updated || 0} atualizados, ${data.skipped || 0} ignorados.`;
        showToast('success', baseMsg);
        if (Array.isArray(data.errors) && data.errors.length) {
            showToast('info', `Algumas linhas tiveram erro (${data.errors.length}).`);
        }
        await loadPatients(true);
    } catch (error) {
        showToast('error', 'Erro ao importar planilha: ' + (error.message || 'falha'));
    } finally {
        if (input) input.value = '';
    }
}

// === CHAT ===
function updateChatList() {
    const chatList = document.getElementById('chat-list');
    if (!chatList) return;
    
    let chats = Object.keys(chatHistory).sort((a, b) => {
        const lastA = chatHistory[a]?.[chatHistory[a].length - 1];
        const lastB = chatHistory[b]?.[chatHistory[b].length - 1];
        return new Date(lastB?.timestamp || 0) - new Date(lastA?.timestamp || 0);
    });

    if (liveChatSearchQuery) {
        const queryDigits = liveChatSearchQuery.replace(/\D/g, '');
        chats = chats.filter(phone => {
            const clean = formatPhone(phone).toLowerCase();
            const cleanDigits = normalizeChatPhone(clean);
            const label = getPatientLabel(phone).toLowerCase();
            const byText = clean.includes(liveChatSearchQuery) || label.includes(liveChatSearchQuery);
            const byDigits = queryDigits ? cleanDigits.includes(queryDigits) : false;
            return byText || byDigits;
        });
    }
    
    if (chats.length === 0) {
        const msg = liveChatSearchQuery ? 'Nenhuma conversa encontrada para a busca' : 'Nenhuma conversa';
        chatList.innerHTML = `<p class="text-sm text-slate-500 text-center p-4">${msg}</p>`;
        return;
    }
    
    chatList.innerHTML = chats.map(phone => {
        const msgs = chatHistory[phone];
        const lastMessage = msgs[msgs.length - 1];
        const isActive = currentChatUser === phone;
        const isSelected = selectedChats.has(normalizeChatPhone(phone));
        const displayName = getPatientLabel(phone);
        const cleanPh = formatPhone(phone);
        const isNamed = displayName !== cleanPh;
        const rawPreview = getLiveChatMessagePreview(lastMessage);
        const msgPreview = rawPreview.length > 35 ? rawPreview.substring(0, 35) + '...' : rawPreview;
        const timeStr = new Date(lastMessage.timestamp).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
        const isBot = lastMessage.role === 'bot' || lastMessage.role === 'assistant';
        
        return `
            <div onclick="displayChat('${phone}')" class="p-3 hover:bg-slate-50 cursor-pointer rounded-lg transition-colors ${isActive ? 'bg-sky-50 border-l-4 border-l-sky-500' : ''}">
                <div class="flex items-center gap-3">
                    <input type="checkbox" ${isSelected ? 'checked' : ''} onclick="event.stopPropagation()" onchange="toggleChatSelection('${phone}', this.checked)" class="w-4 h-4 text-sky-600 rounded">
                    <div class="w-10 h-10 rounded-full ${isNamed ? 'bg-sky-100' : 'bg-slate-200'} flex items-center justify-center shrink-0">
                        <i class="fa-solid ${isNamed ? 'fa-user-check text-sky-600' : 'fa-user text-slate-500'}"></i>
                    </div>
                    <div class="flex-1 min-w-0">
                        <div class="flex items-center justify-between gap-1">
                            <p class="font-semibold text-slate-800 text-sm truncate">${displayName}</p>
                            <span class="text-xs text-slate-400 shrink-0">${timeStr}</span>
                        </div>
                        ${isNamed ? `<p class="text-xs text-slate-400 truncate">${cleanPh}</p>` : ''}
                        <p class="text-xs text-slate-500 truncate mt-0.5">
                            ${isBot ? '<span class="text-purple-500 font-medium">IA: </span>' : ''}${msgPreview}
                        </p>
                    </div>
                </div>
            </div>
        `;
    }).join('');
}

function getLiveChatMessagePreview(message) {
    const type = String(message?.messageType || 'text').toLowerCase();
    const text = String(message?.text || '').trim();
    if (type === 'audio') return text || 'Audio de voz';
    if (type === 'file') return text || `Arquivo enviado: ${message?.fileName || 'anexo'}`;
    return text || 'Mensagem';
}

function renderLiveChatMessageContent(message) {
    const type = String(message?.messageType || 'text').toLowerCase();
    const text = String(message?.text || '').trim();
    if (type === 'audio' && message?.mediaUrl) {
        return `
            <div class="chat-media-card">
                <div class="chat-media-card__label"><i class="fa-solid fa-microphone"></i>${escapeHtml(message.fileName || 'Audio')}</div>
                <audio class="chat-audio-player" controls preload="none" src="${escapeHtml(message.mediaUrl)}"></audio>
                ${text ? `<p class="text-sm">${escapeHtml(text)}</p>` : ''}
            </div>
        `;
    }
    if (type === 'file') {
        return `
            <div class="chat-media-card">
                <div class="chat-media-card__label"><i class="fa-solid fa-file-arrow-up"></i>${escapeHtml(message.fileName || text || 'Arquivo')}</div>
                ${text ? `<p class="text-sm">${escapeHtml(text)}</p>` : ''}
                ${message?.mediaUrl ? `<a class="chat-media-card__link" href="${escapeHtml(message.mediaUrl)}" target="_blank" rel="noopener noreferrer">Abrir arquivo</a>` : ''}
            </div>
        `;
    }
    return `<p class="text-sm">${escapeHtml(text || 'Mensagem')}</p>`;
}

function displayChat(phone) {
    currentChatUser = phone;
    
    const chatMessages = document.getElementById('chat-messages');
    const chatUserName = document.getElementById('chat-user-name');
    const chatInputArea = document.getElementById('chat-input-area');
    const takeoverBtn = document.getElementById('takeover-human-btn');
    const handoffBtn = document.getElementById('handoff-ai-btn');
    
    if (chatUserName) {
        const label = getPatientLabel(phone);
        const clean = formatPhone(phone);
        chatUserName.textContent = label;
        // Mostrar número limpo como subtítulo se o nome for conhecido
        const subtitleEl = document.getElementById('chat-user-phone');
        if (subtitleEl) subtitleEl.textContent = label !== clean ? clean : '';
    }
    
    if (takeoverBtn) {
        takeoverBtn.classList.remove('hidden');
    }
    if (handoffBtn) {
        handoffBtn.classList.remove('hidden');
    }
    updateChatTakeoverButtons(phone);
    
    if (chatInputArea) {
        chatInputArea.classList.remove('hidden');
    }
    
    if (!chatHistory[phone] || chatHistory[phone].length === 0) {
        chatMessages.innerHTML = '<p class="text-sm text-slate-500 text-center">Nenhuma mensagem ainda</p>';
        return;
    }
    
    const ordered = (chatHistory[phone] || []).map((msg, idx) => ({ ...msg, __idx: idx }))
        .sort((a, b) => {
            const ta = new Date(a.timestamp || 0).getTime();
            const tb = new Date(b.timestamp || 0).getTime();
            if (ta !== tb) return ta - tb;
            return (a.__idx || 0) - (b.__idx || 0);
        });
    chatMessages.innerHTML = ordered.map(msg => {
        const isBot = msg.role === 'bot' || msg.role === 'assistant';
        const isUser = msg.role === 'user';
        const isHuman = msg.role === 'human';
        
        const messageClass = isBot ? 'chat-msg bot' : isUser ? 'chat-msg user' : 'chat-msg human';
        const alignment = isUser ? 'justify-end' : 'justify-start';
        
        return `
            <div class="flex ${alignment}">
                <div class="${messageClass} max-w-md px-4 py-2 shadow-sm">
                    ${renderLiveChatMessageContent(msg)}
                    <p class="text-xs mt-1 opacity-70">${new Date(msg.timestamp).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</p>
                </div>
            </div>
        `;
    }).join('');
    
    chatMessages.scrollTop = chatMessages.scrollHeight;
    updateChatList();
}

function updateChatTakeoverButtons(phone) {
    const takeoverBtn = document.getElementById('takeover-human-btn');
    const handoffBtn = document.getElementById('handoff-ai-btn');
    if (!takeoverBtn && !handoffBtn) return;
    const active = !!chatHandoffState[normalizeChatPhone(phone)];
    if (takeoverBtn) {
        takeoverBtn.dataset.active = active ? 'true' : 'false';
        takeoverBtn.disabled = active;
        takeoverBtn.classList.toggle('opacity-50', active);
        takeoverBtn.classList.toggle('cursor-not-allowed', active);
    }
    if (handoffBtn) {
        handoffBtn.dataset.active = active ? 'true' : 'false';
        handoffBtn.disabled = !active;
        handoffBtn.classList.toggle('opacity-50', !active);
        handoffBtn.classList.toggle('cursor-not-allowed', !active);
    }
}

async function setChatTakeover(active, opts = {}) {
    if (!currentTenantId || !currentChatUser) return;
    const phone = normalizeChatPhone(currentChatUser);
    const response = await fetch('/api/livechat/takeover', {
        method: 'POST',
        headers: getApiHeaders(),
        body: JSON.stringify({ phone, active })
    });
    const data = await response.json().catch(() => ({}));
    // FIX: se 403 por feature bloqueada, não mostra erro  seção já está oculta pelo sistema
    if (response.status === 403 && data.locked) return;
    if (!response.ok) throw new Error(data.error || 'Falha ao atualizar atendimento');
    chatHandoffState[phone] = !!active;
    updateChatTakeoverButtons(phone);
    if (!opts.silent) {
        showToast('success', active ? 'Atendimento humano ativado' : 'Atendimento humano encerrado');
    }
}

function takeover() {
    if (!currentTenantId || !currentChatUser) return;
    const active = !!chatHandoffState[normalizeChatPhone(currentChatUser)];
    setChatTakeover(!active).catch(e => showToast('error', e.message || 'Erro ao alterar conversa'));
}

function assumeChat() {
    if (!currentTenantId || !currentChatUser) return;
    setChatTakeover(true).catch(e => showToast('error', e.message || 'Erro ao assumir conversa'));
}

function passChatToAI() {
    if (!currentTenantId || !currentChatUser) return;
    setChatTakeover(false).catch(e => showToast('error', e.message || 'Erro ao passar para IA'));
}

async function openChatSendFileModal() {
    if (!currentChatUser) {
        showToast('info', 'Selecione uma conversa para enviar um arquivo');
        return;
    }
    try {
        await ensurePatientsForChat();
        const phoneDigits = normalizeChatPhone(currentChatUser);
        const patient = patients.find((p) => normalizeChatPhone(p.phone) === phoneDigits);
        if (!patient) {
            showToast('error', 'Paciente nao encontrado para este chat');
            return;
        }
        window.currentViewingPatientId = patient.id || patient.phone;
        window.currentViewingPatientPhone = patient.phone;
        if (window.patientProfileState) {
            window.patientProfileState.patientId = patient.id || patient.phone;
            window.patientProfileState.patient = { ...patient };
            window.patientProfileState.patientPhone = patient.phone;
        }
        if (typeof window.openSendFileModalFromProfile === 'function') {
            await window.openSendFileModalFromProfile();
        } else {
            showToast('error', 'Modal de envio de arquivos indisponivel');
        }
    } catch (error) {
        showToast('error', error.message || 'Erro ao preparar envio de arquivo');
    }
}

function triggerChatAudioInput() {
    if (!currentChatUser) {
        showToast('info', 'Selecione uma conversa para enviar audio');
        return;
    }
    const input = document.getElementById('chat-audio-input');
    if (input) input.click();
}

async function handleChatAudioSelected(input) {
    const file = input?.files?.[0];
    if (!file) return;
    try {
        await sendChatAudio(file);
        showToast('success', 'Audio enviado com sucesso');
    } catch (error) {
        showToast('error', error.message || 'Erro ao enviar audio');
    } finally {
        if (input) input.value = '';
    }
}

async function sendChatAudio(file) {
    if (!file || !currentChatUser) return;
    if (!chatHandoffState[normalizeChatPhone(currentChatUser)]) {
        await setChatTakeover(true, { silent: true });
    }
    const formData = new FormData();
    formData.append('phone', currentChatUser);
    formData.append('audio', file);
    formData.append('caption', '');
    const headers = getApiHeaders();
    delete headers['Content-Type'];
    const response = await fetch('/api/whatsapp/send-audio', {
        method: 'POST',
        headers,
        body: formData
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Falha ao enviar audio');
    return data;
}

async function sendChatMessage() {
    const input   = document.getElementById('chat-message-input');
    const message = input.value.trim();
    if (!message || !currentChatUser) return;
    input.value = '';
    try {
        if (!chatHandoffState[normalizeChatPhone(currentChatUser)]) {
            await setChatTakeover(true, { silent: true });
        }
        const r = await fetch('/api/whatsapp/send-message', {
            method: 'POST', headers: getApiHeaders(),
            body: JSON.stringify({ phone: currentChatUser, message })
        });
        const d = await r.json();
        if (!r.ok) showToast('error', d.error || 'Erro ao enviar');
    } catch(e) { showToast('error', 'Erro ao enviar mensagem'); }
}

// === CONFIGURAÇÕES ===
async function saveClinicSettings() {
    if (!currentTenantId) return;
    if (getCurrentActorRole() !== 'chefe') {
        showToast('error', 'Apenas o Chefe pode alterar configurações');
        return;
    }
    
    try {
        // Salvar informações da conta
        const clinicInfo = {
            name: document.getElementById('clinic-name').value,
            address: document.getElementById('clinic-address').value,
            phone: document.getElementById('clinic-phone').value,
            email: document.getElementById('clinic-email').value
        };
        
        await fetch('/api/save', {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify({ type: 'clinicInfo', data: clinicInfo })
        });
        
        // Salvar horários
        const days = ['seg', 'ter', 'qua', 'qui', 'sex', 'sab', 'dom'];
        const hours = {};
        
        days.forEach(day => {
            hours[day] = {
                active: document.getElementById(`day-${day}`).checked,
                start: document.getElementById(`start-${day}`).value,
                end: document.getElementById(`end-${day}`).value
            };
        });
        
        await fetch('/api/save', {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify({ type: 'hours', data: hours })
        });
        
        // Salvar prompt da IA
        const systemPrompt = document.getElementById('ai-prompt').value;
        const mergedPrompt = mergePromptWithFeaturePolicy(systemPrompt, currentFeatures || {});
        await fetch('/api/save', {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify({ type: 'prompt', data: mergedPrompt })
        });
        
        showToast('success', 'Configurações salvas com sucesso!');
    } catch (error) {
        console.error('Erro ao salvar configurações:', error);
        showToast('error', 'Erro ao salvar configurações');
    }
}

async function saveGeneralConfig() {
    if (!currentTenantId) return;
    if (getCurrentActorRole() !== 'chefe') {
        showToast('error', 'Apenas o Chefe pode alterar configurações');
        return;
    }
    
    try {
        const config = {
            appointmentInterval: parseInt(document.getElementById('config-interval').value) || 60,
            maxAppointmentsPerDay: parseInt(document.getElementById('config-max-daily').value) || 20,
            minAppointmentNotice: parseInt(document.getElementById('config-notice').value) || 30,
            blockHolidays: document.getElementById('config-block-holidays').checked,
            autoConfirmAppointments: document.getElementById('config-auto-confirm').checked,
            services: sanitizeServicesList(clinicConfig.services),
            procedimentosOdontologicos: sanitizeServicesList(clinicConfig.services).map((service) => ({
                id: service.id,
                nome_procedimento: service.name,
                duracao_padrao: service.durationMin,
                preco: normalizeServicePrice(service.price),
                tipo: normalizeServiceType(service.type),
                descricao: '',
                requer_retorno: false,
                dias_retorno_sugerido: 0,
                ativa_fluxo_pos_consulta: false
            }))
        };
        
        const response = await fetch('/api/config', {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify(config)
        });
        
        if (response.ok) {
            const data = await response.json();
            showToast('success', 'Configurações salvas com sucesso!');
            clinicConfig = data.config || config;
            renderConfigSettings();
        } else {
            throw new Error('Falha ao salvar configurações');
        }
    } catch (error) {
        console.error('Erro ao salvar configurações:', error);
        showToast('error', 'Erro ao salvar configurações');
    }
}

async function refreshOnboardingStatusSafe() {
    if (window.Onboarding && typeof window.Onboarding.refreshStatus === 'function') {
        try {
            return await window.Onboarding.refreshStatus({ silent: true });
        } catch (_) {}
    }
    return null;
}

function buildGeneralConfigProcedures(services) {
    return sanitizeServicesList(services).map((service) => ({
        id: service.id,
        nome_procedimento: service.name,
        duracao_padrao: service.durationMin,
        preco: normalizeServicePrice(service.price),
        tipo: normalizeServiceType(service.type),
        descricao: '',
        requer_retorno: false,
        dias_retorno_sugerido: 0,
        ativa_fluxo_pos_consulta: false
    }));
}

saveClinicSettings = async function saveClinicSettingsPatched() {
    if (!currentTenantId) return false;
    if (getCurrentActorRole() !== 'chefe') {
        showToast('error', 'Apenas o Chefe pode alterar configuracoes');
        return false;
    }

    try {
        const clinicInfo = {
            name: document.getElementById('clinic-name')?.value || '',
            address: document.getElementById('clinic-address')?.value || '',
            phone: document.getElementById('clinic-phone')?.value || '',
            email: document.getElementById('clinic-email')?.value || ''
        };

        await fetch('/api/save', {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify({ type: 'clinicInfo', data: clinicInfo })
        });

        const days = ['seg', 'ter', 'qua', 'qui', 'sex', 'sab', 'dom'];
        const hours = {};
        days.forEach((day) => {
            hours[day] = {
                active: document.getElementById(`day-${day}`)?.checked === true,
                start: document.getElementById(`start-${day}`)?.value || '',
                end: document.getElementById(`end-${day}`)?.value || ''
            };
        });

        await fetch('/api/save', {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify({ type: 'hours', data: hours })
        });

        const systemPrompt = document.getElementById('ai-prompt')?.value || '';
        const mergedPrompt = mergePromptWithFeaturePolicy(systemPrompt, currentFeatures || {});
        await fetch('/api/save', {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify({ type: 'prompt', data: mergedPrompt })
        });

        clinicData = {
            ...clinicData,
            clinicInfo: {
                ...(clinicData?.clinicInfo || {}),
                ...clinicInfo
            },
            hours,
            systemPrompt: mergedPrompt
        };

        if (typeof updateDashboardGreeting === 'function') {
            updateDashboardGreeting();
        }

        await refreshOnboardingStatusSafe();
        showToast('success', 'Configuracoes salvas com sucesso!');
        return true;
    } catch (error) {
        console.error('Erro ao salvar configuracoes:', error);
        showToast('error', 'Erro ao salvar configuracoes');
        return false;
    }
};

saveGeneralConfig = async function saveGeneralConfigPatched() {
    if (!currentTenantId) return false;
    if (getCurrentActorRole() !== 'chefe') {
        showToast('error', 'Apenas o Chefe pode alterar configuracoes');
        return false;
    }

    try {
        const services = sanitizeServicesList(clinicConfig.services);
        const config = {
            ...clinicConfig,
            appointmentInterval: parseInt(document.getElementById('config-interval')?.value, 10) || 60,
            maxAppointmentsPerDay: parseInt(document.getElementById('config-max-daily')?.value, 10) || 20,
            minAppointmentNotice: parseInt(document.getElementById('config-notice')?.value, 10) || 30,
            blockHolidays: document.getElementById('config-block-holidays')?.checked !== false,
            autoConfirmAppointments: document.getElementById('config-auto-confirm')?.checked !== false,
            services,
            procedimentosOdontologicos: buildGeneralConfigProcedures(services),
            homeQuickAccess: getHomeQuickAccessConfig()
        };

        const response = await fetch('/api/config', {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify(config)
        });

        if (!response.ok) {
            throw new Error('Falha ao salvar configuracoes');
        }

        const data = await response.json().catch(() => ({}));
        clinicConfig = data.config || config;
        renderConfigSettings();
        renderHomeQuickSettings();
        renderHomeQuickBoard(lastDashboardPayload);
        await refreshOnboardingStatusSafe();
        showToast('success', 'Configuracoes salvas com sucesso!');
        return true;
    } catch (error) {
        console.error('Erro ao salvar configuracoes:', error);
        showToast('error', 'Erro ao salvar configuracoes');
        return false;
    }
};

const _connectWhatsAppForOnboarding = connectWhatsApp;
connectWhatsApp = async function connectWhatsAppPatched() {
    const result = await _connectWhatsAppForOnboarding.apply(this, arguments);
    await refreshOnboardingStatusSafe();
    return result;
};

const _disconnectWhatsAppForOnboarding = disconnectWhatsApp;
disconnectWhatsApp = async function disconnectWhatsAppPatched() {
    const result = await _disconnectWhatsAppForOnboarding.apply(this, arguments);
    await refreshOnboardingStatusSafe();
    return result;
};

const _saveEmployeeEditForOnboarding = saveEmployeeEdit;
saveEmployeeEdit = async function saveEmployeeEditPatched(event) {
    const result = await _saveEmployeeEditForOnboarding.call(this, event);
    await refreshOnboardingStatusSafe();
    return result;
};

const _confirmDeleteEmployeeForOnboarding = confirmDeleteEmployee;
confirmDeleteEmployee = async function confirmDeleteEmployeePatched() {
    const result = await _confirmDeleteEmployeeForOnboarding.apply(this, arguments);
    await refreshOnboardingStatusSafe();
    return result;
};

const _addEmployeeForOnboarding = addEmployee;
addEmployee = async function addEmployeePatched(payload) {
    const result = await _addEmployeeForOnboarding.call(this, payload);
    await refreshOnboardingStatusSafe();
    return result;
};

async function saveAIConfig() {
    if (!currentTenantId) return;
    if (getCurrentActorRole() !== 'chefe') {
        showToast('error', 'Apenas o Chefe pode alterar configurações de IA');
        return;
    }
    
    try {
        const aiConfig = {
            tone: document.getElementById('ai-tone').value,
            detail: document.getElementById('ai-detail').value,
            useEmojis: document.getElementById('ai-emojis').checked,
            confirmBeforeSchedule: document.getElementById('ai-confirm').checked
        };
        
        const response = await fetch('/api/ai/config', {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify(aiConfig)
        });
        
        if (response.ok) {
            showToast('success', 'Configurações da IA salvas com sucesso!');
        } else {
            throw new Error('Falha ao salvar configurações da IA');
        }
    } catch (error) {
        console.error('Erro ao salvar configurações da IA:', error);
        showToast('error', 'Erro ao salvar configurações da IA');
    }
}

async function loadAIConfig() {
    if (!currentTenantId) return;
    
    try {
        const response = await fetchWithTimeout(getApiUrl('/api/ai/config'), {
            headers: getApiHeaders()
        }, PANEL_FETCH_TIMEOUT_MS);
        
        if (response.ok) {
            const aiConfig = await response.json();
            
            if (document.getElementById('ai-tone')) {
                document.getElementById('ai-tone').value = aiConfig.tone || 'friendly';
            }
            if (document.getElementById('ai-detail')) {
                document.getElementById('ai-detail').value = aiConfig.detail || 'medium';
            }
            if (document.getElementById('ai-emojis')) {
                document.getElementById('ai-emojis').checked = aiConfig.useEmojis !== false;
            }
            if (document.getElementById('ai-confirm')) {
                document.getElementById('ai-confirm').checked = aiConfig.confirmBeforeSchedule !== false;
            }
        }
    } catch (error) {
        console.error('Erro ao carregar configurações da IA:', error);
    }
}

// === EXPORTAÇÃO ===
function buildDefaultAiConfigFrontend() {
    return {
        assistantName: 'Clara',
        primaryGoal: 'schedule',
        tone: 'friendly',
        detail: 'medium',
        maxSuggestions: 3,
        afterHoursMode: 'assist',
        useEmojis: true,
        confirmBeforeSchedule: true,
        collectPatientNameFirst: true,
        offerHumanHandoff: true,
        mentionPriceWhenAsked: true,
        closeWithSignature: true
    };
}

function applyAIConfigToForm(rawConfig) {
    const aiConfig = {
        ...buildDefaultAiConfigFrontend(),
        ...(rawConfig && typeof rawConfig === 'object' ? rawConfig : {})
    };
    const setValue = (id, value) => {
        const el = document.getElementById(id);
        if (el) el.value = value ?? '';
    };
    const setChecked = (id, value) => {
        const el = document.getElementById(id);
        if (el) el.checked = value === true;
    };
    setValue('ai-assistant-name', aiConfig.assistantName || 'Clara');
    setValue('ai-primary-goal', aiConfig.primaryGoal || 'schedule');
    setValue('ai-tone', aiConfig.tone || 'friendly');
    setValue('ai-detail', aiConfig.detail || 'medium');
    setValue('ai-max-suggestions', aiConfig.maxSuggestions || 3);
    setValue('ai-after-hours-mode', aiConfig.afterHoursMode || 'assist');
    setChecked('ai-emojis', aiConfig.useEmojis !== false);
    setChecked('ai-confirm', aiConfig.confirmBeforeSchedule !== false);
    setChecked('ai-collect-name', aiConfig.collectPatientNameFirst !== false);
    setChecked('ai-human-handoff', aiConfig.offerHumanHandoff !== false);
    setChecked('ai-mention-price', aiConfig.mentionPriceWhenAsked !== false);
    setChecked('ai-signature', aiConfig.closeWithSignature !== false);
}

function collectAIConfigFromForm() {
    const defaults = buildDefaultAiConfigFrontend();
    return {
        assistantName: (document.getElementById('ai-assistant-name')?.value || defaults.assistantName).trim() || defaults.assistantName,
        primaryGoal: document.getElementById('ai-primary-goal')?.value || defaults.primaryGoal,
        tone: document.getElementById('ai-tone')?.value || defaults.tone,
        detail: document.getElementById('ai-detail')?.value || defaults.detail,
        maxSuggestions: Number(document.getElementById('ai-max-suggestions')?.value || defaults.maxSuggestions),
        afterHoursMode: document.getElementById('ai-after-hours-mode')?.value || defaults.afterHoursMode,
        useEmojis: document.getElementById('ai-emojis')?.checked !== false,
        confirmBeforeSchedule: document.getElementById('ai-confirm')?.checked !== false,
        collectPatientNameFirst: document.getElementById('ai-collect-name')?.checked !== false,
        offerHumanHandoff: document.getElementById('ai-human-handoff')?.checked !== false,
        mentionPriceWhenAsked: document.getElementById('ai-mention-price')?.checked !== false,
        closeWithSignature: document.getElementById('ai-signature')?.checked !== false
    };
}

saveAIConfig = async function saveAIConfigPatched() {
    if (!currentTenantId) return;
    if (getCurrentActorRole() !== 'chefe') {
        showToast('error', 'Apenas o Chefe pode alterar configuracoes de IA');
        return;
    }

    try {
        const response = await fetch('/api/ai/config', {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify(collectAIConfigFromForm())
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || 'Falha ao salvar configuracoes da IA');
        applyAIConfigToForm(data.aiConfig || data);
        showToast('success', 'Configuracoes da IA salvas com sucesso!');
    } catch (error) {
        console.error('Erro ao salvar configuracoes da IA:', error);
        showToast('error', error.message || 'Erro ao salvar configuracoes da IA');
    }
};

resetAIConfigToDefault = async function resetAIConfigToDefaultPatched() {
    if (!currentTenantId || getCurrentActorRole() !== 'chefe') return;
    try {
        const response = await fetch('/api/ai/config/reset', {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify({})
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || 'Falha ao restaurar configuracoes padrao');
        applyAIConfigToForm(data.aiConfig || buildDefaultAiConfigFrontend());
        showToast('success', 'Configuracoes padrao da IA restauradas');
    } catch (error) {
        console.error('Erro ao restaurar configuracoes da IA:', error);
        showToast('error', error.message || 'Erro ao restaurar configuracoes da IA');
    }
};

loadAIConfig = async function loadAIConfigPatched() {
    if (!currentTenantId) return;
    try {
        const response = await fetchWithTimeout(getApiUrl('/api/ai/config'), {
            headers: getApiHeaders()
        }, PANEL_FETCH_TIMEOUT_MS);
        if (!response.ok) throw new Error('Falha ao carregar configuracoes da IA');
        const aiConfig = await response.json();
        applyAIConfigToForm(aiConfig);
    } catch (error) {
        console.error('Erro ao carregar configuracoes da IA:', error);
        applyAIConfigToForm(buildDefaultAiConfigFrontend());
    }
};

function openExportAuthModal(exportType) {
    pendingExportType = exportType;
    const title = document.getElementById('export-auth-title');
    const desc = document.getElementById('export-auth-description');
    const pass = document.getElementById('export-auth-password');
    const totp = document.getElementById('export-auth-totp');
    if (title) title.textContent = exportType === 'appointments' ? 'Autorizar Exportação de Consultas' : 'Autorizar Exportação de Pacientes';
    if (desc) desc.textContent = 'Informe a senha da conta para liberar este arquivo.';
    if (pass) pass.value = '';
    if (totp) totp.value = '';
    openModal('export-auth-modal');
    if (pass) setTimeout(() => pass.focus(), 60);
}

function closeExportAuthModal() {
    pendingExportType = null;
    const pass = document.getElementById('export-auth-password');
    const totp = document.getElementById('export-auth-totp');
    if (pass) pass.value = '';
    if (totp) totp.value = '';
    closeModal('export-auth-modal');
}

async function confirmExportWithPassword(event) {
    if (event) event.preventDefault();
    if (!currentTenantId || !pendingExportType) return;
    const passInput = document.getElementById('export-auth-password');
    const totpInput = document.getElementById('export-auth-totp');
    const submitBtn = document.getElementById('export-auth-submit');
    const rawPassword = passInput?.value || '';
    const totpCode = String(totpInput?.value || '').trim();
    if (!rawPassword) {
        showToast('error', 'Informe a senha da conta');
        return;
    }
    try {
        if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-2"></i> Validando...';
        }
        if (pendingExportType === 'appointments') await runAppointmentsExport(rawPassword, totpCode);
        if (pendingExportType === 'patients') await runPatientsExport(rawPassword, totpCode);
        closeExportAuthModal();
    } catch (error) {
        console.error('Erro ao exportar:', error);
        showToast('error', error.message || 'Falha na autenticação da exportação');
    } finally {
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.innerHTML = '<i class="fa-solid fa-shield-halved mr-2"></i> Confirmar';
        }
    }
}

function exportAppointments() {
    if (!currentTenantId) return;
    if (getCurrentActorRole() !== 'chefe') {
        showToast('error', 'Apenas o Chefe pode exportar planilhas');
        return;
    }
    openExportAuthModal('appointments');
}

async function runAppointmentsExport(password, totpCode) {
    if (!currentTenantId) return;
    
    const response = await fetch('/api/appointments/export', {
        method: 'POST',
        headers: getApiHeaders(),
        body: JSON.stringify({ password, totpCode })
    });
    // FIX: se 403 por feature bloqueada, não mostra erro  seção já está oculta pelo sistema
    if (response.status === 403) {
        const err = await response.json().catch(() => ({}));
        if (err.locked) return;
    }
    
    if (response.ok) {
        const blob = await response.blob();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `agendamentos-${currentTenantId}-${Date.now()}.csv`;
        document.body.appendChild(a);
        a.click();
        window.URL.revokeObjectURL(url);
        document.body.removeChild(a);
        showToast('success', 'Agendamentos exportados com sucesso!');
    } else {
        let errorMessage = 'Falha ao exportar agendamentos';
        try {
            const err = await response.json();
            errorMessage = err.error || errorMessage;
        } catch (_) {}
        throw new Error(errorMessage);
    }
}

function exportPatients() {
    if (!currentTenantId) return;
    if (getCurrentActorRole() !== 'chefe') {
        showToast('error', 'Apenas o Chefe pode exportar planilhas');
        return;
    }
    openExportAuthModal('patients');
}
    
async function runPatientsExport(password, totpCode) {
    if (!currentTenantId) return;
    const response = await fetch('/api/patients/export', {
        method: 'POST',
        headers: getApiHeaders(),
        body: JSON.stringify({ password, totpCode })
    });
    // FIX: se 403 por feature bloqueada, não mostra erro  seção já está oculta pelo sistema
    if (response.status === 403) {
        const err = await response.json().catch(() => ({}));
        if (err.locked) return;
    }
    
    if (response.ok) {
        const blob = await response.blob();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `pacientes-${currentTenantId}-${Date.now()}.csv`;
        document.body.appendChild(a);
        a.click();
        window.URL.revokeObjectURL(url);
        document.body.removeChild(a);
        showToast('success', 'Pacientes exportados com sucesso!');
    } else {
        let errorMessage = 'Falha ao exportar pacientes';
        try {
            const err = await response.json();
            errorMessage = err.error || errorMessage;
        } catch (_) {}
        throw new Error(errorMessage);
    }
}

// === BOT TOGGLE ===
function updateBotStatusUI(active, mode) {
    _currentBotMode = mode || (active ? 'hours' : 'off');
    const statusText = document.getElementById('status-text');
    const toggleBtn  = document.getElementById('toggle-bot');
    const botCard = document.getElementById('bot-status-card');
    if (!statusText || !toggleBtn) return;
    const isDark = isDarkModeActive();
    const baseBtnClass = isDark ?
        'mt-3 w-full border px-3 py-2.5 rounded-lg text-sm font-semibold transition-all duration-200 backdrop-blur-sm focus:outline-none focus:ring-2 focus:ring-offset-0'
        : 'mt-3 w-full bg-white border px-3 py-2.5 rounded-lg text-sm font-semibold transition-all duration-200 focus:outline-none focus:ring-2 focus:ring-offset-0';
    const baseStatusClass = 'mt-2 inline-flex items-center rounded-md border px-2.5 py-1 text-xs font-semibold tracking-wide';

    let state = 'online';
    if (_currentBotMode === 'off' || !active) {
        state = 'offline';
    } else if (_currentBotMode === 'always') {
        state = 'always';
    }

    if (botCard) {
        botCard.classList.remove('bot-state-offline', 'bot-state-online', 'bot-state-always');
        botCard.classList.add(`bot-state-${state}`);
    }

    if (state === 'offline') {
        statusText.textContent = 'Offline';
        statusText.className = `${baseStatusClass} ${isDark ? 'text-rose-200 border-rose-300/40 bg-rose-500/20' : 'text-red-600 border-red-200 bg-red-50'}`;
        toggleBtn.innerHTML  = '<i class="fa-solid fa-power-off mr-2"></i> Ligar Bot';
        toggleBtn.className = `${baseBtnClass} ${isDark ? 'bg-emerald-500/20 border-emerald-300/40 text-emerald-200 hover:bg-emerald-500/30 focus:ring-emerald-300/30' : 'bg-white border-emerald-200 text-emerald-700 hover:bg-emerald-50 focus:ring-emerald-200'}`;
        return;
    }

    if (state === 'always') {
        statusText.textContent = 'Online 24h';
        statusText.className = `${baseStatusClass} ${isDark ? 'text-violet-200 border-violet-300/40 bg-violet-500/20' : 'text-violet-700 border-violet-200 bg-violet-50'}`;
        toggleBtn.innerHTML  = '<i class="fa-solid fa-power-off mr-2"></i> Desligar Bot';
        toggleBtn.className = `${baseBtnClass} ${isDark ? 'bg-rose-500/20 border-rose-300/40 text-rose-200 hover:bg-rose-500/30 focus:ring-rose-300/30' : 'bg-white border-red-200 text-red-600 hover:bg-red-50 focus:ring-red-200'}`;
        return;
    }

    statusText.textContent = 'Online';
    statusText.className = `${baseStatusClass} ${isDark ? 'text-emerald-200 border-emerald-300/40 bg-emerald-500/20' : 'text-emerald-700 border-emerald-200 bg-emerald-50'}`;
    toggleBtn.innerHTML  = '<i class="fa-solid fa-power-off mr-2"></i> Desligar Bot';
    toggleBtn.className = `${baseBtnClass} ${isDark ? 'bg-rose-500/20 border-rose-300/40 text-rose-200 hover:bg-rose-500/30 focus:ring-rose-300/30' : 'bg-white border-red-200 text-red-600 hover:bg-red-50 focus:ring-red-200'}`;
}

async function toggleBot() {
    if (!currentTenantId) return;
    if (getCurrentActorRole() !== 'chefe') {
        showToast('error', 'Apenas o Chefe pode controlar o bot');
        return;
    }
    try {
        const isOff  = (_currentBotMode === 'off');
        const newMode = isOff ? 'hours' : 'off';
        const response = await fetch('/api/bot/toggle', {
            method: 'POST', headers: getApiHeaders(),
            body: JSON.stringify({ mode: newMode })
        });
        if (response.ok) {
            const data = await response.json();
            updateBotStatusUI(data.botActive, data.botMode);
            if (data.botActive) showToast('success', 'Bot ativado!');
            else                showToast('info', 'Bot desligado permanentemente');
        }
    } catch(e) {
        showToast('error', 'Erro ao alternar bot');
    }
}

// === MODAIS ===
function openModal(modalId) {
    const modal = document.getElementById(modalId);
    if (modal) {
        modal.classList.remove('hidden');
    }
}

function togglePasswordVisibility(inputId, btn) {
    const input = document.getElementById(inputId);
    if (!input) return;
    const isPassword = input.type === 'password';
    input.type = isPassword ? 'text' : 'password';
    const icon = btn?.querySelector('i');
    if (icon) {
        icon.classList.toggle('fa-eye', !isPassword);
        icon.classList.toggle('fa-eye-slash', isPassword);
    }
}

function forceUnlockUI() {
    document.querySelectorAll('.modal-overlay, #admin-mobile-menu-overlay').forEach(el => {
        el.classList.add('hidden');
    });
    document.body.classList.remove('overflow-hidden');
}

function closeModal(modalId) {
    const modal = document.getElementById(modalId);
    if (modal) {
        modal.classList.add('hidden');
    }
    
    // Resetar formulários
    if (modalId === 'appointment-modal') {
        document.getElementById('appointment-form').reset();
        document.getElementById('edit-appointment-id').value = '';
        const appointmentCpf = document.getElementById('appointment-cpf');
        if (appointmentCpf) appointmentCpf.placeholder = '000.000.000-00';
        document.getElementById('appointment-modal-title').textContent = 'Nova Consulta';
    }
    if (modalId === 'treatment-modal') {
        const form = document.getElementById('treatment-form');
        if (form) form.reset();
        const idInput = document.getElementById('edit-treatment-id');
        if (idInput) idInput.value = '';
        resetTreatmentModalState(true);
    }
    if (modalId === 'finance-payment-modal') {
        const form = document.getElementById('finance-payment-form');
        if (form) form.reset();
        const results = document.getElementById('finance-payment-search-results');
        if (results) results.innerHTML = '';
        const summary = document.getElementById('finance-payment-selected-summary');
        if (summary) summary.textContent = 'Selecione uma parcela para conferir o saldo e confirmar em poucos cliques.';
    }
    if (modalId === 'finance-expense-modal') {
        const form = document.getElementById('finance-expense-form');
        if (form) form.reset();
    }
    if (modalId === 'finance-plan-modal') {
        const form = document.getElementById('finance-plan-form');
        if (form) form.reset();
        const treatmentLabel = document.getElementById('finance-plan-treatment-label');
        if (treatmentLabel) treatmentLabel.value = '';
    }
    if (modalId === 'patient-record-form-modal') {
        const form = document.getElementById('patient-record-form');
        if (form) form.reset();
    }
    if (modalId === 'patient-odontogram-entry-modal') {
        const form = document.getElementById('patient-odontogram-entry-form');
        if (form) form.reset();
        const toothSelect = document.getElementById('patient-odontogram-tooth-number');
        if (toothSelect) toothSelect.innerHTML = '<option value="">Selecione um dente</option>';
    }
    if (modalId === 'patient-view-modal') {
        if (!window.__preservePatientProfileOnClose) {
            window.currentViewingPatientId = null;
            window.currentSelectedTooth = null;
            window.currentViewingOdontogramEntries = [];
        }
    }
    if (modalId === 'file-preview-modal') {
        filePreviewRequestSeq += 1;
        cleanupFilePreviewBlob();
        window.filePreviewState.patientId = null;
        window.filePreviewState.fileId = null;
        window.filePreviewState.mimeType = '';
        window.filePreviewState.fileName = '';
        const canvas = document.getElementById('file-preview-canvas');
        if (canvas) {
            canvas.innerHTML = '<div class="h-full w-full flex items-center justify-center text-slate-400 text-sm">Selecione um arquivo para visualizar.</div>';
        }
    }
    if (modalId === 'file-edit-modal') {
        const form = document.getElementById('file-edit-form');
        if (form) form.reset();
    }
    if (modalId === 'file-delete-modal') {
        const patientIdInput = document.getElementById('file-delete-patient-id');
        const fileIdInput = document.getElementById('file-delete-file-id');
        if (patientIdInput) patientIdInput.value = '';
        if (fileIdInput) fileIdInput.value = '';
    }
}

// === DIALOGO GLOBAL (substitui confirm/prompt) ===
let appDialogState = { resolve: null, type: 'confirm' };

function dismissAppDialog() {
    const modal = document.getElementById('app-dialog');
    if (modal) modal.classList.add('hidden');
    const input = document.getElementById('app-dialog-input');
    if (input) input.value = '';
}

function cancelAppDialog() {
    if (appDialogState.resolve) {
        const resolve = appDialogState.resolve;
        const type = appDialogState.type;
        appDialogState.resolve = null;
        dismissAppDialog();
        resolve(type === 'prompt' ? null : false);
        return;
    }
    dismissAppDialog();
}

function confirmAppDialog() {
    if (!appDialogState.resolve) {
        dismissAppDialog();
        return;
    }
    let result = true;
    if (appDialogState.type === 'prompt') {
        const input = document.getElementById('app-dialog-input');
        result = input ? String(input.value || '').trim() : '';
    }
    const resolve = appDialogState.resolve;
    appDialogState.resolve = null;
    dismissAppDialog();
    resolve(result);
}

function applyDialogTone(tone) {
    const iconWrap = document.getElementById('app-dialog-icon');
    const iconEl = iconWrap?.querySelector('i');
    const confirmBtn = document.getElementById('app-dialog-confirm');
    const tones = {
        danger: { icon: 'fa-solid fa-triangle-exclamation', iconClass: 'bg-rose-100 text-rose-600', btnClass: 'bg-rose-600 hover:bg-rose-700' },
        warning: { icon: 'fa-solid fa-circle-exclamation', iconClass: 'bg-amber-100 text-amber-600', btnClass: 'bg-amber-600 hover:bg-amber-700' },
        success: { icon: 'fa-solid fa-circle-check', iconClass: 'bg-emerald-100 text-emerald-600', btnClass: 'bg-emerald-600 hover:bg-emerald-700' },
        info: { icon: 'fa-solid fa-circle-question', iconClass: 'bg-sky-100 text-sky-600', btnClass: 'bg-sky-600 hover:bg-sky-700' }
    };
    const cfg = tones[tone] || tones.info;
    if (iconWrap) iconWrap.className = `h-11 w-11 rounded-full flex items-center justify-center ${cfg.iconClass}`;
    if (iconEl) iconEl.className = cfg.icon;
    if (confirmBtn) confirmBtn.className = `px-4 py-2 text-white rounded-lg transition-colors ${cfg.btnClass}`;
}

function ensureAppDialogEvents() {
    const modal = document.getElementById('app-dialog');
    if (!modal || modal.dataset.bound === 'true') return;
    modal.dataset.bound = 'true';
    modal.addEventListener('click', (event) => {
        if (event.target === modal) cancelAppDialog();
    });
    const cancelBtn = document.getElementById('app-dialog-cancel');
    const confirmBtn = document.getElementById('app-dialog-confirm');
    if (cancelBtn) cancelBtn.addEventListener('click', cancelAppDialog);
    if (confirmBtn) confirmBtn.addEventListener('click', confirmAppDialog);
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && !modal.classList.contains('hidden')) {
            cancelAppDialog();
        }
    });
}

function openConfirmDialog(options = {}) {
    const modal = document.getElementById('app-dialog');
    if (!modal) return Promise.resolve(false);
    ensureAppDialogEvents();
    if (appDialogState.resolve) cancelAppDialog();
    const titleEl = document.getElementById('app-dialog-title');
    const msgEl = document.getElementById('app-dialog-message');
    const inputWrap = document.getElementById('app-dialog-input-wrap');
    const confirmBtn = document.getElementById('app-dialog-confirm');
    const cancelBtn = document.getElementById('app-dialog-cancel');

    if (titleEl) titleEl.textContent = options.title || 'Confirmação';
    if (msgEl) msgEl.textContent = options.message || 'Confirme a ação desejada.';
    if (inputWrap) inputWrap.classList.add('hidden');
    if (confirmBtn) confirmBtn.textContent = options.confirmText || 'Confirmar';
    if (cancelBtn) cancelBtn.textContent = options.cancelText || 'Cancelar';

    applyDialogTone(options.tone || 'danger');
    appDialogState.type = 'confirm';
    modal.classList.remove('hidden');

    return new Promise(resolve => {
        appDialogState.resolve = resolve;
    });
}

function openPromptDialog(options = {}) {
    const modal = document.getElementById('app-dialog');
    if (!modal) return Promise.resolve(null);
    ensureAppDialogEvents();
    if (appDialogState.resolve) cancelAppDialog();
    const titleEl = document.getElementById('app-dialog-title');
    const msgEl = document.getElementById('app-dialog-message');
    const inputWrap = document.getElementById('app-dialog-input-wrap');
    const input = document.getElementById('app-dialog-input');
    const inputLabel = document.getElementById('app-dialog-input-label');
    const confirmBtn = document.getElementById('app-dialog-confirm');
    const cancelBtn = document.getElementById('app-dialog-cancel');

    if (titleEl) titleEl.textContent = options.title || 'Informe os dados';
    if (msgEl) msgEl.textContent = options.message || '';
    if (inputWrap) inputWrap.classList.remove('hidden');
    if (inputLabel) inputLabel.textContent = options.label || 'Resposta';
    if (input) {
        input.type = options.inputType || 'text';
        input.placeholder = options.placeholder || '';
        input.value = options.value || '';
        input.onkeydown = (event) => {
            if (event.key === 'Enter') confirmAppDialog();
        };
        setTimeout(() => input.focus(), 0);
    }
    if (confirmBtn) confirmBtn.textContent = options.confirmText || 'Confirmar';
    if (cancelBtn) cancelBtn.textContent = options.cancelText || 'Cancelar';

    applyDialogTone(options.tone || 'info');
    appDialogState.type = 'prompt';
    modal.classList.remove('hidden');

    return new Promise(resolve => {
        appDialogState.resolve = resolve;
    });
}

window.cancelAppDialog = cancelAppDialog;
window.openConfirmDialog = openConfirmDialog;
window.openPromptDialog = openPromptDialog;

// === TOAST NOTIFICATIONS ===
function showToast(type, message, icon = null) {
    const toastContainer = document.getElementById('toast-container');
    if (!toastContainer) return;

    const variants = {
        success: {
            border: 'border-l-emerald-500',
            badge: 'bg-emerald-100 text-emerald-700',
            icon: 'fa-check',
            iconBg: 'bg-emerald-100 text-emerald-600',
            label: 'Sucesso'
        },
        error: {
            border: 'border-l-rose-500',
            badge: 'bg-rose-100 text-rose-700',
            icon: 'fa-triangle-exclamation',
            iconBg: 'bg-rose-100 text-rose-600',
            label: 'Erro'
        },
        warning: {
            border: 'border-l-amber-500',
            badge: 'bg-amber-100 text-amber-700',
            icon: 'fa-exclamation',
            iconBg: 'bg-amber-100 text-amber-600',
            label: 'Alerta'
        },
        info: {
            border: 'border-l-sky-500',
            badge: 'bg-sky-100 text-sky-700',
            icon: 'fa-circle-info',
            iconBg: 'bg-sky-100 text-sky-600',
            label: 'Info'
        }
    };

    const config = variants[type] || variants.info;
    const toastId = `toast-${Date.now()}`;
    const safeMessage = escapeHtml(String(message || ''));
    const toast = document.createElement('div');
    toast.id = toastId;
    toast.className = `toast-card ${config.border}`;
    toast.innerHTML = `
        <div class="toast-icon ${config.iconBg}">
            <i class="fa-solid ${icon || config.icon}"></i>
        </div>
        <div class="flex-1 min-w-0">
            <div class="flex items-center gap-2 mb-1">
                <span class="inline-flex px-2 py-0.5 rounded-full text-[11px] font-semibold ${config.badge}">${config.label}</span>
                <span class="text-[11px] text-slate-500">${formatNotificationTime(new Date().toISOString())}</span>
            </div>
            <p class="text-sm font-semibold text-slate-800 leading-5">${safeMessage}</p>
        </div>
        <button type="button" onclick="removeToast('${toastId}')" class="toast-close" aria-label="Fechar notificacao">
            <i class="fa-solid fa-xmark text-xs"></i>
        </button>
    `;

    toastContainer.appendChild(toast);

    requestAnimationFrame(() => {
        toast.classList.add('is-visible');
    });

    setTimeout(() => {
        removeToast(toastId);
    }, 5000);
}

function removeToast(toastId) {
    const toast = document.getElementById(toastId);
    if (toast) {
        toast.classList.remove('is-visible');
        setTimeout(() => toast.remove(), 350);
    }
}

// === MODAIS DE PACIENTE ===

function normalizeDateForInput(brDate) {
    if (!brDate) return '';
    const [d, m, y] = String(brDate).split('/');
    if (!d || !m || !y) return '';
    return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function normalizeDateForBR(inputDate) {
    if (!inputDate) return null;
    const [y, m, d] = String(inputDate).split('-');
    if (!y || !m || !d) return null;
    return `${d}/${m}/${y}`;
}

function renderPatientProceduresHistory(rows) {
    const container = document.getElementById('view-patient-appointments');
    if (!container) return;
    if (!Array.isArray(rows) || !rows.length) {
        container.innerHTML = '<div class="pp-empty-state">Nenhum procedimento registrado.</div>';
        return;
    }
    container.innerHTML = rows.map((apt) => {
        const statusClass = `status-${String(apt.status || 'agendado').toLowerCase()}`;
        return `
            <article class="pp-history-card">
                <div class="pp-history-card-head">
                    <div class="pp-history-card-title">${apt.date || '-'} as ${apt.time || '-'}</div>
                    <span class="status-tag ${statusClass} text-xs">${apt.status || 'Agendado'}</span>
                </div>
                <div class="pp-history-card-subtitle">${apt.doctor || 'Dentista nao definido'}</div>
                <div class="pp-history-card-copy">${apt.procedure || 'Procedimento'}</div>
            </article>
        `;
    }).join('');
}

function renderOdontogram(entries = []) {
    const upperContainer = document.getElementById('odontogram-upper');
    const lowerContainer = document.getElementById('odontogram-lower');
    const historyContainer = document.getElementById('view-patient-odontogram-history');
    if (!upperContainer || !lowerContainer || !historyContainer) return;

    const byTooth = {};
    [...entries]
        .sort((a, b) => new Date(b.updatedAt || b.data || 0) - new Date(a.updatedAt || a.data || 0))
        .forEach((item) => {
            const tooth = Number(item.dente_numero);
            if (!tooth || byTooth[tooth]) return;
            byTooth[tooth] = item;
        });

    const upperTeeth = [18, 17, 16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26, 27, 28];
    const lowerTeeth = [48, 47, 46, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35, 36, 37, 38];

    const statusClass = (tooth) => {
        const status = String(byTooth[tooth]?.status_dente || 'saudavel').toLowerCase();
        if (status === 'tratado') return 'bg-emerald-100 text-emerald-700 border-emerald-300';
        if (status === 'em_tratamento') return 'bg-amber-100 text-amber-700 border-amber-300';
        return 'bg-slate-100 text-slate-700 border-slate-300';
    };
    const selectedTooth = Number(window.currentSelectedTooth || 0);
    const toothButton = (tooth) => `
        <button type="button" onclick="selectOdontogramTooth(${tooth})"
            class="h-9 w-9 rounded-md border text-xs font-semibold transition-all ${statusClass(tooth)} ${selectedTooth === tooth ? 'ring-2 ring-sky-400' : ''}">
            ${tooth}
        </button>
    `;

    upperContainer.innerHTML = upperTeeth.map(toothButton).join('');
    lowerContainer.innerHTML = lowerTeeth.map(toothButton).join('');

    if (!entries.length) {
        historyContainer.innerHTML = '<p class="text-xs text-slate-500 text-center py-3">Nenhum registro no odontograma</p>';
    } else {
        historyContainer.innerHTML = entries
            .slice(0, 20)
            .map((item) => `
                <div class="p-2 rounded-lg border border-slate-200 bg-white">
                    <p class="text-xs font-semibold text-slate-700">Dente ${item.dente_numero} - ${item.status_dente || 'saudavel'}</p>
                    <p class="text-xs text-slate-600">${item.procedimento_realizado || 'Sem procedimento'} (${item.data || '-'})</p>
                </div>
            `)
            .join('');
    }
}

function selectOdontogramTooth(toothNumber) {
    window.currentSelectedTooth = Number(toothNumber);
    const toothLabel = document.getElementById('selected-tooth-label');
    if (toothLabel) toothLabel.textContent = `Dente selecionado: ${toothNumber}`;
    renderOdontogram(window.currentViewingOdontogramEntries || []);
}

async function loadPatientClinicalHistory(patientId) {
    if (!patientId || !currentTenantId) return null;
    const response = await fetch(`/api/patients/${encodeURIComponent(patientId)}/clinical-history?tenantId=${encodeURIComponent(currentTenantId)}`, {
        headers: getApiHeaders()
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Falha ao carregar historico clinico');

    const patientData = data.patient || {};
    const summary = data.summary || {};
    const anamneseInput = document.getElementById('view-patient-anamnese');
    const obsInput = document.getElementById('view-patient-clinical-observations');
    const medicationInput = document.getElementById('view-patient-medication');
    const retornoInput = document.getElementById('view-patient-return-date');

    if (anamneseInput) anamneseInput.value = patientData.anamnese || '';
    if (obsInput) obsInput.value = patientData.observacoes_clinicas || '';
    if (medicationInput) medicationInput.value = patientData.medicacao_pos_consulta || '';
    if (retornoInput) retornoInput.value = normalizeDateForInput(patientData.retorno_recomendado_em || summary.retorno_recomendado);

    const treatmentStatus = document.getElementById('view-patient-treatment-status');
    if (treatmentStatus) {
        const statusMeta = formatTreatmentStatus(patientData.status_tratamento || 'avaliacao');
        treatmentStatus.className = `inline-flex items-center px-2 py-1 text-xs font-semibold rounded-full ${statusMeta.cls}`;
        treatmentStatus.textContent = statusMeta.label;
    }

    const planSummary = document.getElementById('view-patient-plan-summary');
    if (planSummary) planSummary.textContent = summary.plano_tratamento || 'Sem plano registrado';
    const recordPlanSummary = document.getElementById('patient-record-plan-summary');
    if (recordPlanSummary) recordPlanSummary.textContent = summary.plano_tratamento || 'Sem plano registrado';
    const lastConsult = document.getElementById('view-patient-last-consultation');
    if (lastConsult) lastConsult.textContent = summary.ultima_consulta || '-';
    const recordLastConsult = document.getElementById('patient-record-last-consultation');
    if (recordLastConsult) recordLastConsult.textContent = summary.ultima_consulta || '-';

    window.currentViewingOdontogramEntries = Array.isArray(data.odontogram) ? data.odontogram : [];
    renderOdontogram(window.currentViewingOdontogramEntries);
    renderPatientProceduresHistory(data.proceduresHistory || []);

    const role = getCurrentActorRole();
    const readOnlyClinical = role === 'secretaria';
    if (anamneseInput) anamneseInput.disabled = readOnlyClinical;
    if (obsInput) obsInput.disabled = readOnlyClinical;
    if (medicationInput) medicationInput.disabled = readOnlyClinical;
    if (retornoInput) retornoInput.disabled = readOnlyClinical;

    const profileState = window.patientProfileState;
    if (profileState && String(profileState.patientId || '') === String(patientId)) {
        profileState.clinicalData = data;
        profileState.clinicalLoadedAt = Date.now();
        if (profileState.patient) {
            profileState.patient.anamnese = patientData.anamnese || profileState.patient.anamnese || '';
            profileState.patient.observacoes_clinicas = patientData.observacoes_clinicas || profileState.patient.observacoes_clinicas || '';
            profileState.patient.medicacao_pos_consulta = patientData.medicacao_pos_consulta || profileState.patient.medicacao_pos_consulta || '';
            profileState.patient.retorno_recomendado_em = patientData.retorno_recomendado_em || profileState.patient.retorno_recomendado_em || null;
            profileState.patient.status_tratamento = patientData.status_tratamento || profileState.patient.status_tratamento || 'avaliacao';
        }
    }

    return data;
}

async function savePatientClinicalData() {
    const patientId = window.currentViewingPatientId;
    if (!patientId || !currentTenantId) return;
    if (getCurrentActorRole() === 'secretaria') {
        showToast('error', 'Secretaria nao pode editar dados clinicos');
        return;
    }
    const payload = {
        anamnese: String(document.getElementById('view-patient-anamnese')?.value || '').trim(),
        observacoes_clinicas: String(document.getElementById('view-patient-clinical-observations')?.value || '').trim(),
        medicacao_pos_consulta: String(document.getElementById('view-patient-medication')?.value || '').trim(),
        retorno_recomendado_em: normalizeDateForBR(document.getElementById('view-patient-return-date')?.value || '')
    };

    const parseListTextarea = (raw) => String(raw || '')
        .split(/[\n,;]+/)
        .map((item) => item.trim())
        .filter(Boolean)
        .slice(0, 120);

    const structuredPayload = {
        anamnese_estruturada: {
            queixa_principal: String(document.getElementById('patient-anam-queixa')?.value || '').trim(),
            historico_doenca_atual: String(document.getElementById('patient-anam-hda')?.value || '').trim(),
            habitos_relevantes: String(document.getElementById('patient-anam-habitos')?.value || '').trim(),
            observacoes: String(document.getElementById('patient-anam-observacoes')?.value || '').trim()
        },
        clinicalRecord: {
            alergias: parseListTextarea(document.getElementById('patient-clinical-allergies')?.value),
            doencas_preexistentes: parseListTextarea(document.getElementById('patient-clinical-preexisting')?.value),
            medicamentos_em_uso: parseListTextarea(document.getElementById('patient-clinical-current-meds')?.value),
            observacoes_medicas: String(document.getElementById('patient-clinical-notes')?.value || '').trim()
        }
    };

    const profileState = window.patientProfileState || createEmptyPatientProfileState();
    const existingHistory = Array.isArray(profileState.patient?.anamnese_historico)
        ? [...profileState.patient.anamnese_historico]
        : [];
    const hasSummary = payload.anamnese || payload.observacoes_clinicas || payload.medicacao_pos_consulta || payload.retorno_recomendado_em;
    if (hasSummary) {
        existingHistory.unshift({
            id: `anam-${Date.now()}`,
            data_hora: new Date().toISOString(),
            usuario: currentActor?.userName || getRoleLabel(getCurrentActorRole()),
            resumo: payload.anamnese || payload.observacoes_clinicas || 'Atualizacao de anamnese'
        });
    }
    structuredPayload.anamnese_historico = existingHistory.slice(0, 30);

    try {
        const response = await fetch(`/api/patients/${encodeURIComponent(patientId)}/clinical`, {
            method: 'PUT',
            headers: getApiHeaders(),
            body: JSON.stringify(payload)
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao salvar prontuario');

        const responseProfile = await fetch(`/api/patients/${encodeURIComponent(patientId)}`, {
            method: 'PUT',
            headers: getApiHeaders(),
            body: JSON.stringify(structuredPayload)
        });
        const profileData = await responseProfile.json().catch(() => ({}));
        if (!responseProfile.ok) throw new Error(profileData.error || 'Falha ao salvar anamnese estruturada');

        showToast('success', 'Dados clinicos atualizados');
        await Promise.all([loadPatients(true), loadPatientClinicalHistory(patientId)]);
        const patientRecordModal = document.getElementById('patient-record-form-modal');
        if (patientRecordModal && !patientRecordModal.classList.contains('hidden') && typeof closePatientWorkflowModal === 'function') {
            closePatientWorkflowModal('patient-record-form-modal', true);
            return;
        }
        if (window.patientProfileState) {
            const refreshed = patients.find((p) => String(p.id || p.phone) === String(patientId))
                || patients.find((p) => normalizeChatPhone(p.phone) === normalizeChatPhone(window.currentViewingPatientPhone || ''));
            if (refreshed) window.patientProfileState.patient = { ...refreshed };
            window.patientProfileState.loadedTabs = {
                ...window.patientProfileState.loadedTabs,
                overview: false,
                anamnese: false
            };
            if (typeof switchPatientProfileTab === 'function') {
                switchPatientProfileTab(window.patientProfileState.activeTab || 'overview', true);
            }
        }
    } catch (error) {
        showToast('error', error.message || 'Erro ao salvar prontuario');
    }
}

async function saveOdontogramEntry() {
    const patientId = window.currentViewingPatientId;
    const modalTooth = Number(document.getElementById('patient-odontogram-tooth-number')?.value || 0);
    const tooth = modalTooth || Number(window.currentSelectedTooth || 0);
    if (!patientId || !tooth || !currentTenantId) {
        showToast('error', 'Selecione um dente antes de registrar');
        return;
    }
    if (getCurrentActorRole() === 'secretaria') {
        showToast('error', 'Secretaria nao pode editar odontograma');
        return;
    }
    window.currentSelectedTooth = tooth;
    const payload = {
        dente_numero: tooth,
        procedimento_realizado: String(document.getElementById('view-odontogram-procedure')?.value || '').trim(),
        status_dente: String(document.getElementById('view-odontogram-status')?.value || 'saudavel').trim(),
        observacao: String(document.getElementById('view-odontogram-notes')?.value || '').trim()
    };
    const dentistSelect = document.getElementById('view-odontogram-dentist');
    const selectedOption = dentistSelect?.selectedOptions?.[0] || null;
    if (dentistSelect?.value) {
        payload.dentista_id = String(dentistSelect.value).trim();
        payload.dentista_nome = String(selectedOption?.textContent || '').trim();
    }
    try {
        const response = await fetch(`/api/patients/${encodeURIComponent(patientId)}/odontogram`, {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify(payload)
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao registrar odontograma');
        const procedureInput = document.getElementById('view-odontogram-procedure');
        if (procedureInput) procedureInput.value = '';
        const notesInput = document.getElementById('view-odontogram-notes');
        if (notesInput) notesInput.value = '';
        showToast('success', 'Odontograma atualizado');
        await loadPatientClinicalHistory(patientId);
        const odontogramModal = document.getElementById('patient-odontogram-entry-modal');
        if (odontogramModal && !odontogramModal.classList.contains('hidden') && typeof closePatientWorkflowModal === 'function') {
            closePatientWorkflowModal('patient-odontogram-entry-modal', true);
            return;
        }
    } catch (error) {
        showToast('error', error.message || 'Erro ao salvar odontograma');
    }
}

// Visualizar detalhes do paciente (perfil novo)
async function viewPatientDetails(phone) {
    const patient = patients.find((p) => p.phone === phone);
    if (!patient) {
        showToast('error', 'Paciente nao encontrado');
        return;
    }

    document.getElementById('view-patient-name').textContent = patient.name || 'N/A';
    document.getElementById('view-patient-phone').textContent = patient.phone || 'N/A';
    document.getElementById('view-patient-cpf').textContent = patient.cpfMasked || 'Nao informado';
    document.getElementById('view-patient-email').textContent = patient.email || 'N/A';
    document.getElementById('view-patient-total-appointments').textContent = patient.totalAppointments || 0;
    document.getElementById('view-patient-first-appointment').textContent = patient.firstAppointment || '-';
    document.getElementById('view-patient-last-appointment').textContent = patient.lastAppointment || '-';

    window.currentViewingPatientPhone = phone;
    window.currentViewingPatientId = patient.id || patient.phone;
    window.patientDocumentsState.patientId = patient.id || patient.phone;
    window.patientDocumentsState.page = 1;
    window.currentSelectedTooth = null;

    const toothLabel = document.getElementById('selected-tooth-label');
    if (toothLabel) toothLabel.textContent = 'Dente selecionado: nenhum';

    openModal('patient-view-modal');
    try {
        await loadPatientClinicalHistory(window.currentViewingPatientId);
    } catch (error) {
        showToast('error', error.message || 'Erro ao carregar historico clinico');
    }
    loadPatientDocuments(1);
}

// Abrir modal de edição do paciente sendo visualizado
function editPatientFromView() {
    if (window.currentViewingPatientPhone) {
        closeModal('patient-view-modal');
        openEditPatient(window.currentViewingPatientPhone);
    }
}

// Abrir modal de edição
function openEditPatient(phone) {
    const patient = patients.find(p => p.phone === phone);
    if (!patient) {
        showToast('error', 'Paciente não encontrado');
        return;
    }
    
    document.getElementById('edit-patient-phone-value').value = patient.phone;
    document.getElementById('edit-patient-name').value = patient.name || '';
    document.getElementById('edit-patient-phone-display').value = patient.phone || '';
    document.getElementById('edit-patient-cpf').value = '';
    document.getElementById('edit-patient-cpf').placeholder = patient.cpfMasked || 'Novo CPF (opcional)';
    document.getElementById('edit-patient-email').value = patient.email || '';
    document.getElementById('edit-patient-notes').value = patient.notes || '';
    
    openModal('patient-edit-modal');
}

// Salvar edição de paciente
async function savePatientEdit(event) {
    event.preventDefault();
    if (!currentTenantId) return;
    
    const phone = document.getElementById('edit-patient-phone-value').value;
    const name = document.getElementById('edit-patient-name').value;
    const cpf = document.getElementById('edit-patient-cpf').value;
    const email = document.getElementById('edit-patient-email').value;
    const notes = document.getElementById('edit-patient-notes').value;
    const payload = { name, email, notes };
    const cpfDigits = normalizeCpfInput(cpf);
    if (cpfDigits === null) {
        showToast('warning', 'CPF inválido. Valor ignorado para salvar os demais dados.');
    } else if (cpfDigits) {
        payload.cpf = cpfDigits;
    }
    
    try {
        const response = await fetch(`/api/patients/${encodeURIComponent(phone)}`, {
            method: 'PUT',
            headers: getApiHeaders(),
            body: JSON.stringify(payload)
        });
        
        if (response.ok) {
            showToast('success', 'Paciente atualizado com sucesso!');
            closeModal('patient-edit-modal');
            appointments=appointments.map(a=>a.phone===phone?{...a,patientName:name}:a);
            renderAppointments();
            await loadPatients();
            await loadAppointments();
        } else {
            const error = await response.json();
            throw new Error(error.error || 'Falha ao atualizar paciente');
        }
    } catch (error) {
        console.error('Erro ao atualizar paciente:', error);
        showToast('error', 'Erro ao atualizar paciente');
    }
}

// Abrir modal de confirmação de exclusão
function openDeletePatient(phone, name) {
    document.getElementById('delete-patient-phone').value = phone;
    document.getElementById('delete-patient-name').textContent = name;
    openModal('patient-delete-modal');
}

// Confirmar exclusão de paciente
async function confirmDeletePatient() {
    if (!currentTenantId) return;
    const phone        = document.getElementById('delete-patient-phone').value;
    const deleteSecret = document.getElementById('delete-patient-secret')?.value || '';
    if (!deleteSecret) { showToast('error', 'Informe a senha de exclusão'); return; }
    try {
        const response = await fetch(`/api/patients/${phone}`, {
            method: 'DELETE', headers: getApiHeaders(),
            body: JSON.stringify({ deleteSecret, password: deleteSecret })
        });
        const data = await response.json();
        if (response.ok) {
            showToast('success', 'Paciente removido com sucesso!');
            closeModal('patient-delete-modal');
            const el = document.getElementById('delete-patient-secret');
            if (el) el.value = '';
            await loadPatients();
        } else { showToast('error', data.error || 'Senha incorreta'); }
    } catch(e) { showToast('error', 'Erro ao remover paciente'); }
}
// Função antiga mantida por compatibilidade
function viewPatientDetails_old(phone) {
    viewPatientDetails(phone);
}

function editPatient(phone) {
    openEditPatient(phone);
}

async function deletePatient(phone) {
    const patient = patients.find(p => p.phone === phone);
    if (patient) {
        openDeletePatient(phone, patient.name || 'este paciente');
    }
}

// === LOGOUT ===
function logout(){openConfirmLogout('clinic');}

// === INICIALIZAÇÃO ===
function readStoredSession() {
    try {
        const raw = sessionStorage.getItem('zendoc_session') || localStorage.getItem('zendoc_session') || 'null';
        if (!raw || raw === 'null' || raw === 'undefined') return null;
        return JSON.parse(raw);
    } catch (_) {
        return null;
    }
}

function runWhenDomReady(callback) {
    if (typeof callback !== 'function') return;
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', callback, { once: true });
        return;
    }
    window.setTimeout(callback, 0);
}

function bootTenantSession(session) {
    if (!session) return;
    sessionStorage.setItem('zendoc_session', JSON.stringify(session));
    setupUiStatePersistence();

    if (session.role === 'admin') {
        // Admin: abrir painel admin diretamente
        currentTenantId = null;
        document.getElementById('admin-panel').classList.remove('hidden');
        applyStoredThemePreference(false);
        loadNotificationState();
        closeMobileSidebar();
        syncResponsivePanels();
        // Mostrar indicador na sidebar
        const userInfo = document.getElementById('sidebar-user-name');
        if (userInfo) userInfo.textContent = session.email || 'Administrador';
        loadAdminData();
        startAdminAutoRefresh();
        scheduleUiScrollRestore('admin');
        return;
    }

    if (session.tenantId) {
        currentActor = {
            role: normalizeFrontendRole(session.actorRole || 'chefe'),
            userId: session.actorUserId || null,
            userName: session.actorUserName || null,
            userEmail: session.actorUserEmail || null,
            dentistId: session.actorDentistId || null,
            dentistName: session.actorDentistName || null,
            permissions: session.actorPermissions || {}
        };
        applyRoleVisibility();
        selectTenant(session.tenantId);
        startSessionPing(session);
        return;
    }

    window.location.replace('/acesso/entrar-zendoc-zd8c1t');
}

runWhenDomReady(function() {
    forceUnlockUI();
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') forceUnlockUI();
    });
    document.addEventListener('click', (event) => {
        const container = document.getElementById('topbar-profile-container');
        if (!container) return;
        if (!container.contains(event.target)) closeTopbarProfileMenu();
    });
    window.addEventListener('onboarding:state-changed', () => {
        renderHomeQuickBoard(lastDashboardPayload);
    });

    const stored = readStoredSession();
    const session = hydrateSessionActorFromToken(window._session || stored);
    window._session = session;
    if (session) {
        bootTenantSession(session);
        return;
    }

    // Caso o checkAuth async ainda esteja preenchendo a sessão, tentar mais uma vez
    setTimeout(() => {
        const retry = hydrateSessionActorFromToken(window._session || readStoredSession());
        if (retry) {
            window._session = retry;
            bootTenantSession(retry);
            return;
        }
        window.location.replace('/acesso/entrar-zendoc-zd8c1t');
    }, 500);
});


// ===================================================================
// PAINEL ADMIN - GESTÃO GLOBAL
// ===================================================================

const ADMIN_SECRET = localStorage.getItem('adminSecret') || '';
const ADMIN_PLANS = {
    starter: { name: 'Starter', monthlyAttendances: 200, price: 59 },
    basic: { name: 'Basic', monthlyAttendances: 600, price: 149 },
    pro: { name: 'Pro', monthlyAttendances: 1500, price: 349 },
    enterprise: { name: 'Enterprise', monthlyAttendances: 5000, price: 697 },
    unlimited: { name: 'Unlimited', monthlyAttendances: 99999, price: 1297 }
};
let adminAutoRefreshTimer = null;

function getAdminHeaders() {
    // FIX: enviar token bearer quando existir (admin)
    const session = window._session || (() => {
        try { return JSON.parse(sessionStorage.getItem('zendoc_session') || 'null') || {}; } catch (_) { return {}; }
    })();
    const headers = {
        'Content-Type': 'application/json',
        'X-Admin-Secret': localStorage.getItem('adminSecret') || ''
    };
    if (session?.token) headers.Authorization = `Bearer ${session.token}`;
    return headers;
}

function openAdminPanel() {
    // Admin panel accessed via session (set at login)
    currentTenantId = null;
    document.getElementById('admin-panel').classList.remove('hidden');
    applyStoredThemePreference(false);
    loadNotificationState();
    syncResponsivePanels();
    loadAdminData();
    startAdminAutoRefresh();
    scheduleUiScrollRestore('admin');
}

function closeAdminPanel(){closeAdminMobileMenu();openConfirmLogout('admin');}

function startAdminAutoRefresh() {
    if (adminAutoRefreshTimer) return;
    adminAutoRefreshTimer = setInterval(() => {
        const panel = document.getElementById('admin-panel');
        if (!panel || panel.classList.contains('hidden') || !isAdminSession()) return;
        loadAdminData();
    }, 60000);
}

function stopAdminAutoRefresh() {
    if (!adminAutoRefreshTimer) return;
    clearInterval(adminAutoRefreshTimer);
    adminAutoRefreshTimer = null;
}

let adminTenants = [];

async function loadAdminData() {
    await Promise.all([loadAdminStats(), loadAdminTenants()]);
    await loadAdminPlans();
}

async function loadAdminStats() {
    try {
        const res = await fetch('/admin/api/stats', { headers: getAdminHeaders() });
        if (res.status === 403) {
            localStorage.removeItem('adminSecret');
            showToast('error', 'Chave de admin inválida');
            closeAdminPanel();
            return;
        }
        const data = await res.json();
        
        const set = (id, val) => { const el=document.getElementById(id); if(el) el.textContent=val; };
        set('admin-stat-tenants',  data.totalTenants);
        set('admin-stat-active',   data.activeTenants);
        set('admin-stat-ai-month', data.totalAIAppointmentsMonth);
        set('admin-stat-expiring', data.expiringSoon);
        set('admin-stat-expired',  data.expired);
        set('admin-stat-wa',       data.waConnected || 0);
        set('admin-stat-mrr', data.mrr ? `R$ ${data.mrr.toLocaleString('pt-BR')}` : 'R$ 0');
        
        // Módulos ativos
        if (data.moduleStats) {
            set('admin-stat-mod-conversao',   data.moduleStats.conversao   || 0);
            set('admin-stat-mod-crescimento', data.moduleStats.crescimento || 0);
            set('admin-stat-mod-inteligencia',data.moduleStats.inteligencia|| 0);
        }
        
        // Distribuição de planos
        const planContainer = document.getElementById('admin-plan-distribution');
        if (planContainer && data.plans) {
            planContainer.innerHTML = data.plans.map(p => `
                <div class="flex items-center justify-between p-3 bg-slate-50 rounded-lg">
                    <div class="flex items-center gap-2">
                        <span class="w-2 h-2 rounded-full bg-sky-500"></span>
                        <span class="text-sm font-medium text-slate-700">${p.name}</span>
                        <span class="text-xs text-slate-400">R$ ${p.price}/mês</span>
                    </div>
                    <div class="text-right">
                        <span class="text-sm font-bold text-slate-800">${p.count} conta${p.count!==1?'s':''}</span>
                        <p class="text-xs text-slate-400">R$ ${((p.price||0)*p.count).toLocaleString('pt-BR')}/mês</p>
                    </div>
                </div>
            `).join('');
        }
        
        // Carregar MRR detalhado
        loadAdminMRR();
    } catch (e) {
        console.error('Erro ao carregar stats admin:', e);
    }
}

async function loadAdminMRR() {
    try {
        const res = await fetch('/admin/api/mrr', { headers: getAdminHeaders() });
        if (!res.ok) return;
        const data = await res.json();
        
        const set = (id, val) => { const el=document.getElementById(id); if(el) el.textContent=val; };
        set('admin-mrr-total',    `R$ ${(data.mrr||0).toLocaleString('pt-BR')}`);
        set('admin-mrr-growth',   `+${data.newTenantsThisMonth || 0} este mês`);
        set('admin-mod-total',    data.totalModulesActive || 0);
        set('admin-mod-conversao',   data.moduleStats?.conversao   || 0);
        set('admin-mod-crescimento', data.moduleStats?.crescimento || 0);
        set('admin-mod-inteligencia',data.moduleStats?.inteligencia|| 0);
        
        const mrrBox = document.getElementById('admin-mrr-breakdown');
        if (mrrBox && data.mrrByPlan) {
            mrrBox.innerHTML = Object.entries(data.mrrByPlan).map(([plan,val]) =>
                `<div class="flex justify-between text-xs py-1 border-b border-slate-100">
                    <span class="text-slate-600 capitalize">${plan}</span>
                    <span class="font-semibold text-slate-800">R$ ${Math.round(val).toLocaleString('pt-BR')}</span>
                </div>`
            ).join('');
        }
    } catch(e) {}
}

async function loadAdminProfile() {
    try {
        const res = await fetch('/admin/api/profile', { headers: getAdminHeaders() });
        if (!res.ok) return;
        const data = await res.json();
        const profile = data.profile || {};
        const emailEl = document.getElementById('admin-profile-email');
        const statusEl = document.getElementById('admin-profile-status');
        const newEmailEl = document.getElementById('admin-profile-new-email');
        const currentPassEl = document.getElementById('admin-profile-current-password');
        const newPassEl = document.getElementById('admin-profile-new-password');
        if (emailEl) emailEl.textContent = profile.email || 'admin@zendoc.com';
        if (statusEl) {
            statusEl.textContent = profile.usingCustomPassword
                ? 'Credenciais personalizadas ativas para o admin.'
                : 'Usando credenciais padrao do ambiente. Voce pode personalizar abaixo.';
        }
        if (newEmailEl) newEmailEl.value = profile.email || '';
        if (currentPassEl) currentPassEl.value = '';
        if (newPassEl) newPassEl.value = '';
    } catch (error) {
        console.error('Erro ao carregar perfil admin:', error);
    }
}

async function saveAdminProfile() {
    const currentPassword = document.getElementById('admin-profile-current-password')?.value || '';
    const email = document.getElementById('admin-profile-new-email')?.value || '';
    const newPassword = document.getElementById('admin-profile-new-password')?.value || '';
    if (!currentPassword) {
        showToast('error', 'Informe a senha atual do admin para confirmar');
        return;
    }
    try {
        const res = await fetch('/admin/api/profile', {
            method: 'PUT',
            headers: getAdminHeaders(),
            body: JSON.stringify({
                currentPassword,
                email,
                newPassword
            })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Erro ao atualizar credenciais do admin');
        showToast('success', 'Credenciais do admin atualizadas');
        await loadAdminProfile();
    } catch (error) {
        showToast('error', error.message || 'Erro ao atualizar credenciais do admin');
    }
}

async function loadAdminTenants() {
    try {
        const res = await fetch('/admin/api/tenants', { headers: getAdminHeaders() });
        if (!res.ok) return;
        const data = await res.json();
        adminTenants = Array.isArray(data.tenants) ? data.tenants : [];
        trackAdminTenantNotifications(adminTenants);
        renderAdminTenants();
    } catch (e) {
        console.error('Erro ao carregar tenants admin:', e);
    }
}

// --- ADMIN CONTAS -----------------------------------------
let adminContasData = [];
let adminContasFiltroAtivo = 'all';

async function loadAdminContas() {
    try {
        const res = await fetch('/admin/api/contas', {
            headers: { 'Authorization': 'Bearer ' + getAuthToken() }
        });
        const data = await res.json();
        adminContasData = data.contas || [];

        // Stats
        const t = data.totais || {};
        const set = (id, val) => { const el=document.getElementById(id); if (el) el.textContent = val || 0; };
        set('stat-active', t.active);
        set('stat-trial', t.trial);
        set('stat-grace', t.grace);
        set('stat-suspended', t.suspended);
        set('stat-frozen', t.frozen);

        filtrarContas(adminContasFiltroAtivo);
    } catch(e) {
        console.error('[ADMIN CONTAS]', e);
    }
}

function filtrarContas(status) {
    if (status) adminContasFiltroAtivo = status;
    const search = (document.getElementById('admin-contas-search')?.value || '').toLowerCase();

    // Atualizar botões de filtro
    document.querySelectorAll('.conta-filtro-btn').forEach(btn => {
        const isActive = btn.dataset.status === adminContasFiltroAtivo;
        btn.className = 'conta-filtro-btn px-3 py-1.5 text-xs font-semibold rounded-full border transition-colors ' +
            (isActive ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-slate-600 border-slate-200 hover:border-slate-300');
    });

    let filtered = adminContasData;
    if (adminContasFiltroAtivo !== 'all') {
        filtered = filtered.filter(c => c.status === adminContasFiltroAtivo);
    }
    if (search) {
        filtered = filtered.filter(c =>
            c.clinicName?.toLowerCase().includes(search) ||
            c.email?.toLowerCase().includes(search)
        );
    }

    renderAdminContasTabela(filtered);
}

function renderAdminContasTabela(contas) {
    const tbody = document.getElementById('admin-contas-tbody');
    if (!tbody) return;
    if (!contas.length) {
        tbody.innerHTML = '<tr><td colspan="6" class="text-center py-12 text-slate-400">Nenhuma conta encontrada</td></tr>';
        return;
    }

    const statusMap = {
        active: { label: 'Ativa', cls: 'bg-green-100 text-green-700' },
        trial: { label: 'Trial', cls: 'bg-blue-100 text-blue-700' },
        grace: { label: 'Em atraso', cls: 'bg-amber-100 text-amber-700' },
        suspended: { label: 'Suspensa', cls: 'bg-red-100 text-red-700' },
        frozen: { label: 'Congelada', cls: 'bg-slate-100 text-slate-600' },
        cancelled: { label: 'Cancelada', cls: 'bg-red-50 text-red-400' }
    };

    tbody.innerHTML = contas.map(c => {
        const s = statusMap[c.status] || { label: c.status, cls: 'bg-slate-100 text-slate-500' };
        const endDate = c.isTrial ? c.trialEndsAt : c.currentPeriodEnd;
        const endFormatted = endDate ? new Date(endDate).toLocaleDateString('pt-BR') : '';

        let diasCriticos = '?';
        if (c.status === 'grace' && c.gracePeriodUntil) {
            const d = Math.max(0, Math.ceil((new Date(c.gracePeriodUntil) - Date.now()) / 86400000));
            diasCriticos = `<span class="text-amber-600 font-bold">${d}d para suspender</span>`;
        } else if (c.status === 'frozen' && c.diasAteExclusao !== null) {
            diasCriticos = `<span class="text-red-500 font-bold">${c.diasAteExclusao}d para exclusão</span>`;
        } else if (c.status === 'trial' && c.trialEndsAt) {
            const d = Math.max(0, Math.ceil((new Date(c.trialEndsAt) - Date.now()) / 86400000));
            diasCriticos = `<span class="text-blue-600 font-bold">${d}d restantes</span>`;
        }

        const podeReativar = ['suspended','grace','frozen','cancelled'].includes(c.status);

        return `
          <tr class="border-b border-slate-100 hover:bg-slate-50 transition-colors">
            <td class="px-4 py-3">
              <p class="font-semibold text-slate-800">${c.clinicName || '?'}</p>
              <p class="text-xs text-slate-400">${c.email || '?'}</p>
            </td>
            <td class="px-4 py-3 text-slate-600">${c.planName || '?'}</td>
            <td class="px-4 py-3">
              <span class="text-xs font-bold px-2.5 py-1 rounded-full ${s.cls}">${s.label}</span>
            </td>
            <td class="px-4 py-3 text-slate-600 text-xs">${endFormatted}</td>
            <td class="px-4 py-3 text-xs">${diasCriticos}</td>
            <td class="px-4 py-3">
              ${podeReativar ? `
                <button onclick="adminReativarConta('${c.tenantId}', '${String(c.clinicName || '').replace(/'/g, '')}')"
                  class="px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors">
                  Reativar
                </button>
              ` : '<span class="text-slate-300 text-xs">?</span>'}
            </td>
          </tr>
        `;
    }).join('');
}

async function adminReativarConta(tenantId, clinicName) {
    if (!confirm(`Reativar a conta "${clinicName}" manualmente?\nIsso dar? 30 dias de acesso sem cobrança.`)) return;
    try {
        const res = await fetch(`/admin/api/contas/${tenantId}/reativar`, {
            method: 'POST',
            headers: { 'Authorization': 'Bearer ' + getAuthToken() }
        });
        const data = await res.json();
        if (data.success) {
            showToast('success', `Conta "${clinicName}" reativada com sucesso.`);
            await loadAdminContas();
        } else {
            showToast('error', data.error || 'Erro ao reativar.');
        }
    } catch(e) {
        showToast('error', 'Erro de conexão.');
    }
}

let adminSearchQuery = '';
let adminStatusFilter = 'all';

function filterAdminTenants() {
    adminSearchQuery = document.getElementById('admin-search')?.value.toLowerCase() || '';
    adminStatusFilter = document.getElementById('admin-status-filter')?.value || 'all';
    renderAdminTenants();
}

function renderAdminTenants() {
    const container = document.getElementById('admin-tenants-list');
    if (!container) return;
    
    let list = adminTenants;
    if (adminSearchQuery) {
        list = list.filter(t => 
            t.clinicName.toLowerCase().includes(adminSearchQuery) ||
            t.tenantId.toLowerCase().includes(adminSearchQuery) ||
            (t.loginEmail || '').toLowerCase().includes(adminSearchQuery)
        );
    }
    if (adminStatusFilter === 'active') list = list.filter(t => t.active && !t.isExpired);
    else if (adminStatusFilter === 'expired') list = list.filter(t => t.isExpired);
    else if (adminStatusFilter === 'expiring') list = list.filter(t => !t.isExpired && t.daysLeft !== null && t.daysLeft <= 7);
    
    if (list.length === 0) {
        container.innerHTML = '<tr><td colspan="8" class="px-6 py-8 text-center text-slate-500">Nenhuma conta encontrada</td></tr>';
        return;
    }
    
    container.innerHTML = list.map(t => {
        const usagePct = t.monthlyLimit > 0 ? Math.min(100, Math.round((t.monthlyUsed / t.monthlyLimit) * 100)) : 0;
        const usageColor = usagePct >= 90 ? 'bg-red-500' : usagePct >= 70 ? 'bg-amber-500' : 'bg-emerald-500';
        
        let statusBadge = '';
        if (!t.active) {
            statusBadge = '<span class="inline-flex items-center gap-1 text-xs font-semibold text-slate-600 bg-slate-100 px-2 py-1 rounded-full">Inativo</span>';
        } else if (t.isExpired) {
            statusBadge = '<span class="inline-flex items-center gap-1 text-xs font-semibold text-red-700 bg-red-100 px-2 py-1 rounded-full"><i class="fa-solid fa-circle-exclamation"></i> Expirado</span>';
        } else if (t.daysLeft !== null && t.daysLeft <= 7) {
            statusBadge = `<span class="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 bg-amber-100 px-2 py-1 rounded-full"><i class="fa-solid fa-clock"></i> ${t.daysLeft}d restantes</span>`;
        } else {
            statusBadge = '<span class="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 bg-emerald-100 px-2 py-1 rounded-full"><i class="fa-solid fa-circle-check"></i> Ativo</span>';
        }
        
        const expiresStr = t.expiresAt ? new Date(t.expiresAt).toLocaleDateString('pt-BR') : 'Sem vencimento';
        
        return `
        <tr class="table-row-hover${t.isExpired ? ' opacity-70' : ''}">
            <td class="px-4 py-4">
                <div>
                    <p class="font-semibold text-slate-800 text-sm">${t.clinicName}</p>
                    <p class="text-xs text-slate-400 mt-0.5">${t.tenantId}</p>
                    ${t.loginEmail ? `<p class="text-xs text-sky-600 mt-0.5"><i class="fa-solid fa-envelope mr-1"></i>${t.loginEmail}</p>` : ''}
                </div>
            </td>
            <td class="px-4 py-4">
                <span class="inline-flex items-center gap-1 text-xs font-medium px-2 py-1 rounded-full bg-sky-100 text-sky-700">
                    <i class="fa-solid fa-crown"></i> ${t.planName}
                </span>
            </td>
            <td class="px-4 py-4">
                <div class="space-y-1">
                    <div class="flex items-center justify-between text-xs">
                        <span class="text-slate-600">${t.monthlyUsed} / ${t.monthlyLimit === 99999 ? 'Ilimitado' : t.monthlyLimit}</span>
                        <span class="font-medium text-slate-700">${t.monthlyLimit < 99999 ? usagePct + '%' : ''}</span>
                    </div>
                    ${t.monthlyLimit < 99999 ? `<div class="w-full bg-slate-200 rounded-full h-1.5"><div class="${usageColor} h-1.5 rounded-full" style="width:${usagePct}%"></div></div>` : ''}
                </div>
            </td>
            <td class="px-4 py-4 text-sm text-slate-600">${expiresStr}</td>
            <td class="px-4 py-4">${statusBadge}</td>
            <td class="px-4 py-4">
                <div class="flex items-center gap-1">
                    <span class="text-xs text-slate-500"><i class="fa-solid fa-calendar-check mr-1"></i>${t.totalAppointments}</span>
                    <span class="text-xs text-slate-300 mx-1">|</span>
                    <span class="text-xs text-slate-500"><i class="fa-solid fa-users mr-1"></i>${t.totalPatients}</span>
                </div>
            </td>
            <td class="px-4 py-4">
                <div class="flex items-center gap-1.5">
                    <button onclick="openAdminViewClinic('${t.tenantId}')" class="text-sky-600 hover:text-sky-700 p-1.5 hover:bg-sky-50 rounded transition-all" title="Visualizar"><i class="fa-solid fa-eye text-sm"></i></button>
                    <button onclick="openAdminEditTenant('${t.tenantId}')" class="text-amber-600 hover:text-amber-700 p-1.5 hover:bg-amber-50 rounded transition-all" title="Editar">
                        <i class="fa-solid fa-edit text-sm"></i>
                    </button>
                    <button onclick="openAdminRenewTenant('${t.tenantId}')" class="text-emerald-600 hover:text-emerald-700 p-1.5 hover:bg-emerald-50 rounded transition-all" title="Renovar">
                        <i class="fa-solid fa-rotate text-sm"></i>
                    </button>
                    <button onclick="resetTenantPasswordWithAudit('${t.tenantId}', '${String(t.clinicName || '').replace(/'/g,"\\'")}')" class="text-indigo-600 hover:text-indigo-700 p-1.5 hover:bg-indigo-50 rounded transition-all" title="Redefinir senha com auditoria">
                        <i class="fa-solid fa-key text-sm"></i>
                    </button>
                    <button onclick="openAdminDeleteTenant('${t.tenantId}', '${t.clinicName.replace(/'/g,"\'")}')" class="text-red-600 hover:text-red-700 p-1.5 hover:bg-red-50 rounded transition-all" title="Excluir">
                        <i class="fa-solid fa-trash text-sm"></i>
                    </button>
                    <button onclick="openAdminModulesModal('${t.tenantId}')" class="text-violet-600 hover:text-violet-700 p-1.5 hover:bg-violet-50 rounded transition-all" title="Módulos">
                    </button>
                </div>
            </td>
        </tr>`;
    }).join('');
}

function openAdminCreateTenant() {
    // Populate plan options
    const planSelect = document.getElementById('admin-new-plan');
    if (planSelect && planSelect.options.length <= 1) {
        Object.entries(ADMIN_PLANS).forEach(([key, p]) => {
            planSelect.innerHTML += `<option value="${key}">${p.name} - ${p.monthlyAttendances === 99999 ? 'Ilimitado' : p.monthlyAttendances} atend/mês - R$ ${p.price}/mês</option>`;
        });
        planSelect.value = 'basic';
    }
    updateAdminPlanInfo();
    openModal('admin-create-tenant-modal');
}

function updateAdminPlanInfo() {
    const plan = document.getElementById('admin-new-plan')?.value;
    const months = parseInt(document.getElementById('admin-new-months')?.value) || 1;
    const custom = document.getElementById('admin-new-custom-limit')?.value;
    const p = ADMIN_PLANS[plan];
    if (!p) return;
    
    const limit = custom ? parseInt(custom) : p.monthlyAttendances * months;
    const total = p.price * months;
    const infoEl = document.getElementById('admin-plan-info');
    if (infoEl) {
        infoEl.textContent = `Total: ${limit === 99999 * months ? 'Ilimitado' : limit} atendimentos | R$ ${total.toFixed(0)} por ${months} ${months === 1 ? 'mês' : 'meses'}`;
    }
}

async function saveAdminNewTenant(event) {
    event.preventDefault();
    const data = {
        clinicName: document.getElementById('admin-new-clinic-name').value,
        ownerName: document.getElementById('admin-new-owner-name').value,
        ownerEmail: document.getElementById('admin-new-email').value,
        loginUser: document.getElementById('admin-new-user').value,
        loginPassword: document.getElementById('admin-new-password').value,
        plan: document.getElementById('admin-new-plan').value,
        months: document.getElementById('admin-new-months').value,
        customLimit: document.getElementById('admin-new-custom-limit').value,
        address: document.getElementById('admin-new-address').value,
        phone: document.getElementById('admin-new-phone').value,
        email: document.getElementById('admin-new-email').value
    };
    
    try {
        const res = await fetch('/admin/api/tenants/create', {
            method: 'POST', headers: getAdminHeaders(), body: JSON.stringify(data)
        });
        const result = await res.json();
        if (res.ok) {
            showToast('success', `Conta criada! Limite: ${result.monthlyLimit} atendimentos`);
            pushAdminNotification({
                id: `admin-new-tenant-${result.tenantId || Date.now()}`,
                type: 'admin_tenant_created',
                title: 'Nova conta cadastrada',
                body: `${data.clinicName} foi criada no painel admin.`,
                priority: 'medium',
                createdAt: new Date().toISOString()
            });
            closeModal('admin-create-tenant-modal');
            loadAdminData();
        } else throw new Error(result.error);
    } catch (e) {
        showToast('error', 'Erro ao criar conta: ' + e.message);
    }
}

let adminEditingTenantId = null;

// FIX: sincroniza estado do "seguir plano" no admin
function syncAdminFollowPlanState() {
    const followPlanEl = document.getElementById('admin-edit-follow-plan');
    const shouldLock = !!followPlanEl?.checked;
    const fieldsToLock = ['admin-edit-custom-limit', 'admin-edit-max-dentists', 'admin-edit-max-secretaries'];
    fieldsToLock.forEach((id) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.disabled = shouldLock;
        el.classList.toggle('opacity-60', shouldLock);
        el.classList.toggle('bg-slate-100', shouldLock);
    });
    document.querySelectorAll('#admin-tenant-features-grid .admin-tenant-feature-toggle').forEach(cb => {
        cb.disabled = shouldLock;
        const label = cb.closest('label');
        if (label) {
            label.classList.toggle('opacity-60', shouldLock);
            label.classList.toggle('cursor-not-allowed', shouldLock);
        }
    });
}

function openAdminEditTenant(tenantId) {
    const t = adminTenants.find(x => x.tenantId === tenantId);
    if (!t) return;
    adminEditingTenantId = tenantId;
    
    document.getElementById('admin-edit-clinic-name').value = t.clinicName;
    document.getElementById('admin-edit-email').value = t.loginEmail || t.ownerEmail || '';
    document.getElementById('admin-edit-user').value = t.loginUser || t.loginEmail || t.ownerEmail || '';
    document.getElementById('admin-edit-password').value = '';
    document.getElementById('admin-edit-active').checked = t.active !== false;
    
    // Populate plan select
    const planSelect = document.getElementById('admin-edit-plan');
    const planSource = (adminPlans && Object.keys(adminPlans).length) ? adminPlans : ADMIN_PLANS;
    planSelect.innerHTML = Object.entries(planSource).map(([k,p]) => 
        `<option value="${k}" ${t.plan === k ? 'selected' : ''}>${p.name} - ${p.monthlyAttendances === 99999 ? 'Ilimitado' : p.monthlyAttendances} atend/mês</option>`
    ).join('');
    
    document.getElementById('admin-edit-custom-limit').value = t.monthlyLimit || '';
    document.getElementById('admin-edit-address').value = t.clinicInfo?.address || '';
    document.getElementById('admin-edit-phone').value = t.clinicInfo?.phone || '';
    document.getElementById('admin-edit-max-dentists').value = t.employeeLimits?.dentista ?? '';
    document.getElementById('admin-edit-max-secretaries').value = t.employeeLimits?.secretaria ?? '';
    const followPlanEl = document.getElementById('admin-edit-follow-plan');
    if (followPlanEl) {
        followPlanEl.checked = !!t.followPlan;
        followPlanEl.onchange = syncAdminFollowPlanState;
    }

    const currentPassWrap = document.getElementById('admin-edit-current-password-wrap');
    const currentPassInput = document.getElementById('admin-edit-current-password');
    if (currentPassWrap && currentPassInput) {
        if (t.lastGeneratedPassword) {
            currentPassInput.value = t.lastGeneratedPassword;
            currentPassWrap.classList.remove('hidden');
        } else {
            currentPassInput.value = '';
            currentPassWrap.classList.add('hidden');
        }
    }

    const baseFeatures = t.planFeatures || adminPlans?.[t.plan]?.features || {};
    const overrides = t.featureOverrides || {};
    const effectiveFeatures = t.followPlan ? { ...baseFeatures } : { ...baseFeatures, ...overrides };
    document.querySelectorAll('#admin-tenant-features-grid .admin-tenant-feature-toggle').forEach(cb => {
        const feat = cb.getAttribute('data-feature');
        const value = Object.prototype.hasOwnProperty.call(effectiveFeatures, feat) ? effectiveFeatures[feat] : true;
        cb.checked = value !== false;
    });
    syncAdminFollowPlanState();
    
    openModal('admin-edit-tenant-modal');
}

async function saveAdminEditTenant(event) {
    event.preventDefault();
    const limitDentistsRaw = document.getElementById('admin-edit-max-dentists').value;
    const limitSecretariesRaw = document.getElementById('admin-edit-max-secretaries').value;
    const followPlan = document.getElementById('admin-edit-follow-plan').checked;
    const data = {
        clinicName: document.getElementById('admin-edit-clinic-name').value,
        loginEmail: document.getElementById('admin-edit-email').value,
        loginUser: document.getElementById('admin-edit-user').value,
        loginPassword: document.getElementById('admin-edit-password').value || undefined,
        plan: document.getElementById('admin-edit-plan').value,
        customLimit: followPlan ? '' : document.getElementById('admin-edit-custom-limit').value,
        active: document.getElementById('admin-edit-active').checked,
        address: document.getElementById('admin-edit-address').value,
        phone: document.getElementById('admin-edit-phone').value,
        followPlan,
        employeeLimits: followPlan ? null : {
            dentista: limitDentistsRaw === '' ? null : Number(limitDentistsRaw),
            secretaria: limitSecretariesRaw === '' ? null : Number(limitSecretariesRaw)
        }
    };
    
    try {
        const res = await fetch(`/admin/api/tenants/${adminEditingTenantId}`, {
            method: 'PUT', headers: getAdminHeaders(), body: JSON.stringify(data)
        });
        const result = await res.json();
        if (res.ok) {
            if (followPlan) {
                // FIX: auditoria de ativacao do seguir plano
                pushAdminNotification({
                    id: `admin-features-follow-plan-${adminEditingTenantId}-${Date.now()}`,
                    type: 'admin_features_follow_plan',
                    title: 'Seguir plano ativado',
                    body: `Conta ${data.clinicName}: personalizações bloqueadas e overrides removidos.`,
                    priority: 'medium',
                    createdAt: new Date().toISOString()
                });
                showToast('success', 'Conta atualizada com sucesso!');
                pushAdminNotification({
                    id: `admin-tenant-updated-${adminEditingTenantId}-${Date.now()}`,
                    type: 'admin_tenant_updated',
                    title: 'Conta atualizada',
                    body: `A conta ${data.clinicName} foi atualizada no painel admin.`,
                    priority: 'low',
                    createdAt: new Date().toISOString()
                });
                closeModal('admin-edit-tenant-modal');
                loadAdminData();
                return;
            }
            const t = adminTenants.find(x => x.tenantId === adminEditingTenantId) || {};
            const planKey = document.getElementById('admin-edit-plan').value;
            const baseFeatures = adminPlans?.[planKey]?.features || t.planFeatures || {};
            const existingOverrides = t.featureOverrides || {};
            const desiredFeatures = {};
            document.querySelectorAll('#admin-tenant-features-grid .admin-tenant-feature-toggle').forEach(cb => {
                desiredFeatures[cb.getAttribute('data-feature')] = cb.checked;
            });
            const featureOps = Object.keys(desiredFeatures).map((feat) => {
                const baseVal = Object.prototype.hasOwnProperty.call(baseFeatures, feat) ? baseFeatures[feat] : true;
                if (desiredFeatures[feat] === baseVal) {
                    if (Object.prototype.hasOwnProperty.call(existingOverrides, feat)) {
                        return fetch(`/admin/api/tenants/${adminEditingTenantId}/features/${feat}`, {
                            method: 'DELETE',
                            headers: getAdminHeaders()
                        });
                    }
                    return Promise.resolve();
                }
                return fetch(`/admin/api/tenants/${adminEditingTenantId}/features`, {
                    method: 'PUT',
                    headers: getAdminHeaders(),
                    body: JSON.stringify({ feature: feat, enabled: desiredFeatures[feat] })
                });
            });
            await Promise.all(featureOps);
            // FIX: auditoria de alteracoes de features
            const changes = Object.keys(desiredFeatures).map((feat) => {
                const baseVal = Object.prototype.hasOwnProperty.call(baseFeatures, feat) ? baseFeatures[feat] : true;
                if (desiredFeatures[feat] === baseVal) return null;
                return `${feat}: ${baseVal ? 'on' : 'off'} -> ${desiredFeatures[feat] ? 'on' : 'off'}`;
            }).filter(Boolean);
            if (changes.length) {
                pushAdminNotification({
                    id: `admin-features-updated-${adminEditingTenantId}-${Date.now()}`,
                    type: 'admin_features_updated',
                    title: 'Features atualizadas',
                    body: `Conta ${data.clinicName}: ${changes.join(', ')}`,
                    priority: 'medium',
                    createdAt: new Date().toISOString()
                });
            }
            showToast('success', 'Conta atualizada com sucesso!');
            pushAdminNotification({
                id: `admin-tenant-updated-${adminEditingTenantId}-${Date.now()}`,
                type: 'admin_tenant_updated',
                title: 'Conta atualizada',
                body: `A conta ${data.clinicName} foi atualizada no painel admin.`,
                priority: 'low',
                createdAt: new Date().toISOString()
            });
            closeModal('admin-edit-tenant-modal');
            loadAdminData();
        } else throw new Error(result.error);
    } catch (e) {
        showToast('error', 'Erro ao atualizar: ' + e.message);
    }
}

let adminRenewingTenantId = null;

function openAdminRenewTenant(tenantId) {
    const t = adminTenants.find(x => x.tenantId === tenantId);
    if (!t) return;
    adminRenewingTenantId = tenantId;
    document.getElementById('admin-renew-clinic-name').textContent = t.clinicName;
    document.getElementById('admin-renew-current-exp').textContent = t.expiresAt ? new Date(t.expiresAt).toLocaleDateString('pt-BR') : 'Sem vencimento';
    
    const planSelect = document.getElementById('admin-renew-plan');
    planSelect.innerHTML = Object.entries(ADMIN_PLANS).map(([k,p]) => 
        `<option value="${k}" ${t.plan === k ? 'selected' : ''}>${p.name}</option>`
    ).join('');
    
    openModal('admin-renew-tenant-modal');
}

async function saveAdminRenewTenant(event) {
    event.preventDefault();
    const data = {
        plan: document.getElementById('admin-renew-plan').value,
        months: document.getElementById('admin-renew-months').value,
        customLimit: document.getElementById('admin-renew-custom-limit').value
    };
    
    try {
        const res = await fetch(`/admin/api/tenants/${adminRenewingTenantId}/renew`, {
            method: 'POST', headers: getAdminHeaders(), body: JSON.stringify(data)
        });
        const result = await res.json();
        if (res.ok) {
            showToast('success', `Renovado até ${new Date(result.expiresAt).toLocaleDateString('pt-BR')}`);
            const clinicName = document.getElementById('admin-renew-clinic-name')?.textContent || adminRenewingTenantId;
            pushAdminNotification({
                id: `admin-tenant-renewed-${adminRenewingTenantId}-${new Date(result.expiresAt || Date.now()).toISOString().slice(0, 10)}`,
                type: 'admin_tenant_renewed',
                title: 'Conta renovada',
                body: `${clinicName} renovada ate ${new Date(result.expiresAt).toLocaleDateString('pt-BR')}.`,
                priority: 'medium',
                createdAt: new Date().toISOString()
            });
            closeModal('admin-renew-tenant-modal');
            loadAdminData();
        } else throw new Error(result.error);
    } catch (e) {
        showToast('error', 'Erro ao renovar: ' + e.message);
    }
}

let adminDeletingTenantId = null;

function openAdminDeleteTenant(tenantId, name) {
    adminDeletingTenantId = tenantId;
    document.getElementById('admin-delete-clinic-name').textContent = name;
    openModal('admin-delete-tenant-modal');
}

async function confirmAdminDeleteTenant() {
    try {
        const removedName = document.getElementById('admin-delete-clinic-name')?.textContent || adminDeletingTenantId;
        const res = await fetch(`/admin/api/tenants/${adminDeletingTenantId}`, {
            method: 'DELETE', headers: getAdminHeaders()
        });
        if (res.ok) {
            showToast('success', 'Conta excluída com sucesso!');
            pushAdminNotification({
                id: `admin-tenant-deleted-${adminDeletingTenantId}-${Date.now()}`,
                type: 'admin_tenant_deleted',
                title: 'Conta removida',
                body: `${removedName} foi excluida do painel admin.`,
                priority: 'high',
                createdAt: new Date().toISOString()
            });
            closeModal('admin-delete-tenant-modal');
            loadAdminData();
        } else throw new Error('Falha ao excluir');
    } catch (e) {
        showToast('error', 'Erro ao excluir: ' + e.message);
    }
}

// ===================================================================
// VISUALIZAR CLÍNICA (Admin)
// ===================================================================
let currentViewingClinicId = null;

function openAdminViewClinic(tenantId) {
    const t = adminTenants.find(x => x.tenantId === tenantId);
    if (!t) return;
    currentViewingClinicId = tenantId;

    document.getElementById('view-clinic-name').textContent = t.clinicName;
    document.getElementById('view-clinic-id').textContent = 'ID: ' + t.tenantId;
    document.getElementById('view-clinic-plan-badge').innerHTML = `<i class="fa-solid fa-crown"></i> ${t.planName}`;
    document.getElementById('view-login-email').textContent = t.loginEmail || '(não definido)';
    document.getElementById('view-login-user').textContent = t.loginUser || '(não definido)';
    document.getElementById('view-plan-name').textContent = t.planName;
    document.getElementById('view-monthly-usage').textContent = `${t.monthlyUsed} / ${t.monthlyLimit === 99999 ? 'Ilimitado' : t.monthlyLimit} atendimentos`;
    document.getElementById('view-expires').textContent = t.expiresAt ? new Date(t.expiresAt).toLocaleDateString('pt-BR') : 'Sem vencimento';
    document.getElementById('view-owner-email').textContent = t.loginEmail || '(não definido)';
    document.getElementById('view-clinic-phone').textContent = (t.clinicInfo && t.clinicInfo.phone) || '(não informado)';
    document.getElementById('view-clinic-address').textContent = (t.clinicInfo && t.clinicInfo.address) || '(não informado)';
    document.getElementById('view-stat-appts').textContent = t.totalAppointments || 0;
    document.getElementById('view-stat-patients').textContent = t.totalPatients || 0;
    document.getElementById('view-created-at').textContent = t.createdAt ? new Date(t.createdAt).toLocaleDateString('pt-BR') : '-';

    // Status badge
    const statusEl = document.getElementById('view-clinic-status-badge');
    if (!t.active) {
        statusEl.className = 'inline-flex items-center gap-1 text-xs font-medium px-2 py-1 rounded-full bg-slate-100 text-slate-600';
        statusEl.innerHTML = '<i class="fa-solid fa-circle-xmark"></i> Inativo';
    } else if (t.isExpired) {
        statusEl.className = 'inline-flex items-center gap-1 text-xs font-medium px-2 py-1 rounded-full bg-red-100 text-red-700';
        statusEl.innerHTML = '<i class="fa-solid fa-circle-exclamation"></i> Expirado';
    } else if (t.daysLeft !== null && t.daysLeft <= 7) {
        statusEl.className = 'inline-flex items-center gap-1 text-xs font-medium px-2 py-1 rounded-full bg-amber-100 text-amber-700';
        statusEl.innerHTML = `<i class="fa-solid fa-clock"></i> Vence em ${t.daysLeft}d`;
    } else {
        statusEl.className = 'inline-flex items-center gap-1 text-xs font-medium px-2 py-1 rounded-full bg-emerald-100 text-emerald-700';
        statusEl.innerHTML = '<i class="fa-solid fa-circle-check"></i> Ativo';
    }

    // Reset password view
    document.getElementById('view-password-mask').textContent = '';
    document.getElementById('view-password-mask').style.color = '';
    document.getElementById('view-pw-toggle-btn').innerHTML = '<i class="fa-solid fa-eye"></i> Ver';

    openModal('admin-view-clinic-modal');
}

function togglePasswordView() {
    const mask = document.getElementById('view-password-mask');
    const btn  = document.getElementById('view-pw-toggle-btn');
    if (mask.textContent.includes('')) {
        const t = adminTenants.find(x => x.tenantId === currentViewingClinicId);
        if (t && t.hasPassword) {
            mask.textContent = 'Senha protegida por hash seguro. Use redefinicao para trocar a credencial.';
        } else {
            mask.textContent = 'Nenhuma senha registrada para esta clinica.';
        }
        mask.style.color = '#0f766e';
        btn.innerHTML = '<i class="fa-solid fa-eye-slash"></i> Fechar';
    } else {
        mask.textContent = '';
        mask.style.color = '';
        btn.innerHTML = '<i class="fa-solid fa-eye"></i> Ver';
    }
}

function editFromView() {
    closeModal('admin-view-clinic-modal');
    if (currentViewingClinicId) openAdminEditTenant(currentViewingClinicId);
}

function renewFromView() {
    closeModal('admin-view-clinic-modal');
    if (currentViewingClinicId) openAdminRenewTenant(currentViewingClinicId);
}

// ===================================================================
// GERENCIAMENTO DE PLANOS (Admin)
// ===================================================================
let adminPlans = {};
let editingPlanId = null;

async function loadAdminPlans() {
    try {
        const res = await fetch('/admin/api/plans', { headers: getAdminHeaders() });
        if (!res.ok) return;
        const data = await res.json();
        adminPlans = data.plans || {};
        renderAdminPlans();
    } catch(e) {
        console.error('Erro ao carregar planos:', e);
    }
}

function renderAdminPlans() {
    const tbody = document.getElementById('admin-plans-list');
    if (!tbody) return;
    const formatPlanMoney = (value) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(value || 0));

    const plans = Object.values(adminPlans);
    if (plans.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" class="px-6 py-8 text-center text-slate-400">Nenhum plano cadastrado</td></tr>';
        return;
    }

    // Count tenants per plan
    const planUsage = {};
    adminTenants.forEach(t => {
        planUsage[t.plan] = (planUsage[t.plan] || 0) + 1;
    });

    tbody.innerHTML = plans.map(plan => {
        const usage = planUsage[plan.id] || 0;
        const isActive = plan.active !== false;
        const syncOk = plan.abacate?.lastSyncStatus === 'success';
        return `
        <tr class="hover:bg-slate-50 transition-colors">
            <td class="px-4 py-3">
                <div class="flex items-center gap-3">
                    <div class="w-9 h-9 rounded-lg bg-gradient-to-br from-amber-400 to-amber-600 flex items-center justify-center text-white">
                        <i class="fa-solid fa-crown text-xs"></i>
                    </div>
                    <div>
                        <p class="font-semibold text-slate-800 text-sm">${plan.name}</p>
                        <p class="text-xs text-slate-400">${plan.id}${plan.badge ? ` • ${plan.badge}` : ''}</p>
                    </div>
                </div>
            </td>
            <td class="px-4 py-3">
                <div class="text-sm font-medium text-slate-700">${plan.monthlyAttendances >= 99999 ? 'Ilimitado' : plan.monthlyAttendances.toLocaleString('pt-BR')}</div>
                <div class="text-xs text-slate-400">${plan.monthlyAiConversations ? `${plan.monthlyAiConversations.toLocaleString('pt-BR')} conversas IA` : 'Sem quota IA'}</div>
            </td>
            <td class="px-4 py-3">
                <span class="text-sm font-semibold text-emerald-700">R$ ${plan.price.toFixed(2)}/mês</span>
            </td>
            <td class="px-4 py-3">
                <span class="inline-flex items-center gap-1 text-xs font-medium px-2 py-1 rounded-full ${usage > 0 ? 'bg-sky-100 text-sky-700' : 'bg-slate-100 text-slate-500'}">
                    ${usage} conta${usage !== 1 ? 's' : ''}
                </span>
            </td>
            <td class="px-4 py-3">
                <span class="inline-flex items-center gap-1 text-xs font-semibold px-2 py-1 rounded-full ${isActive ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-500'}">
                    <i class="fa-solid ${isActive ? 'fa-circle-check' : 'fa-circle-xmark'}"></i>
                    ${isActive ? 'Ativo' : 'Inativo'}
                </span>
            </td>
            <td class="px-4 py-3">
                <div class="flex items-center gap-1.5">
                    <button onclick="openViewPlan('${plan.id}')" class="text-sky-600 hover:text-sky-700 p-1.5 hover:bg-sky-50 rounded transition-all" title="Visualizar">
                        <i class="fa-solid fa-eye text-sm"></i>
                    </button>
                    <button onclick="openEditPlan('${plan.id}')" class="text-amber-600 hover:text-amber-700 p-1.5 hover:bg-amber-50 rounded transition-all" title="Editar">
                        <i class="fa-solid fa-edit text-sm"></i>
                    </button>
                    <button onclick="openDeletePlan('${plan.id}', '${plan.name.replace(/'/g,"\'")}')" class="text-red-600 hover:text-red-700 p-1.5 hover:bg-red-50 rounded transition-all" title="Excluir">
                        <i class="fa-solid fa-trash text-sm"></i>
                    </button>
                </div>
            </td>
        </tr>`;
    }).join('');
}

function openViewPlan(planId) {
    const plan = adminPlans[planId];
    if (!plan) return;

    document.getElementById('vp-name').textContent = plan.name;
    document.getElementById('vp-id').textContent = 'ID: ' + plan.id;
    document.getElementById('vp-attendances').textContent = plan.monthlyAttendances >= 99999 ? 'Ilimitado' : plan.monthlyAttendances.toLocaleString('pt-BR');
    document.getElementById('vp-price').textContent = 'R$ ' + plan.price.toFixed(2);
    document.getElementById('vp-description').textContent = plan.description || 'Sem descrição.';
    const status = document.getElementById('vp-status');
    if (plan.active !== false) {
        status.className = 'inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 bg-emerald-100 px-2 py-1 rounded-full';
        status.innerHTML = '<i class="fa-solid fa-circle-check"></i> Ativo';
    } else {
        status.className = 'inline-flex items-center gap-1 text-xs font-semibold text-slate-600 bg-slate-100 px-2 py-1 rounded-full';
        status.innerHTML = '<i class="fa-solid fa-circle-xmark"></i> Inativo';
    }

    window._viewingPlanId = planId;
    openModal('admin-view-plan-modal');
}

function editPlanFromView() {
    closeModal('admin-view-plan-modal');
    if (window._viewingPlanId) openEditPlan(window._viewingPlanId);
}

function openCreatePlan() {
    editingPlanId = null;
    document.getElementById('plan-modal-title').innerHTML = '<i class="fa-solid fa-plus text-sky-500"></i> Criar Novo Plano';
    document.getElementById('plan-edit-id').value = '';
    document.getElementById('plan-edit-id').disabled = false;
    document.getElementById('plan-edit-name').value = '';
    document.getElementById('plan-edit-attendances').value = '';
    document.getElementById('plan-edit-price').value = '';
    document.getElementById('plan-edit-description').value = '';
    document.getElementById('plan-edit-active').checked = true;
    document.getElementById('plan-edit-id-orig').value = '';
    // FIX: limpar checkboxes de features para novo plano
    document.querySelectorAll('#plan-features-grid .plan-feature-toggle').forEach(cb => {
        cb.checked = false;
    });
    // FIX: limpar limites por papel no plano
    document.getElementById('plan-edit-max-dentists').value = '';
    document.getElementById('plan-edit-max-secretaries').value = '';
    openModal('admin-edit-plan-modal');
}

function openEditPlan(planId) {
    const plan = adminPlans[planId];
    if (!plan) return;
    editingPlanId = planId;

    document.getElementById('plan-modal-title').innerHTML = '<i class="fa-solid fa-pen-to-square text-amber-500"></i> Editar Plano';
    document.getElementById('plan-edit-id').value = plan.id;
    document.getElementById('plan-edit-id').disabled = true; // Can't change ID
    document.getElementById('plan-edit-name').value = plan.name;
    document.getElementById('plan-edit-attendances').value = plan.monthlyAttendances;
    document.getElementById('plan-edit-price').value = plan.price;
    document.getElementById('plan-edit-description').value = plan.description || '';
    document.getElementById('plan-edit-active').checked = plan.active !== false;
    document.getElementById('plan-edit-id-orig').value = plan.id;
    // FIX: preencher checkboxes de features
    document.querySelectorAll('#plan-features-grid .plan-feature-toggle').forEach(cb => {
        const feat = cb.getAttribute('data-feature');
        const value = plan.features && Object.prototype.hasOwnProperty.call(plan.features, feat) ? plan.features[feat] : true;
        cb.checked = value !== false;
    });
    // FIX: preencher limites por papel no plano
    document.getElementById('plan-edit-max-dentists').value = plan.employeeLimits?.dentista ?? '';
    document.getElementById('plan-edit-max-secretaries').value = plan.employeeLimits?.secretaria ?? '';
    openModal('admin-edit-plan-modal');
}

async function savePlanEdit(event) {
    event.preventDefault();
    const origId = document.getElementById('plan-edit-id-orig').value;
    const limitDentistsRaw = document.getElementById('plan-edit-max-dentists').value;
    const limitSecretariesRaw = document.getElementById('plan-edit-max-secretaries').value;
    // FIX: coletar features dos checkboxes
    const features = {};
    document.querySelectorAll('#plan-features-grid .plan-feature-toggle').forEach(cb => {
        features[cb.getAttribute('data-feature')] = cb.checked;
    });
    const data = {
        id: document.getElementById('plan-edit-id').value.trim().toLowerCase().replace(/\s+/g, '-'),
        name: document.getElementById('plan-edit-name').value.trim(),
        monthlyAttendances: parseInt(document.getElementById('plan-edit-attendances').value),
        price: parseFloat(document.getElementById('plan-edit-price').value),
        description: document.getElementById('plan-edit-description').value.trim(),
        active: document.getElementById('plan-edit-active').checked,
        features,
        employeeLimits: {
            dentista: limitDentistsRaw === '' ? null : Number(limitDentistsRaw),
            secretaria: limitSecretariesRaw === '' ? null : Number(limitSecretariesRaw)
        }
    };

    try {
        let res;
        if (origId) {
            // Update
            res = await fetch(`/admin/api/plans/${origId}`, {
                method: 'PUT', headers: getAdminHeaders(), body: JSON.stringify(data)
            });
        } else {
            // Create
            res = await fetch('/admin/api/plans', {
                method: 'POST', headers: getAdminHeaders(), body: JSON.stringify(data)
            });
        }
        const result = await res.json();
        if (res.ok) {
            showToast('success', origId ? 'Plano atualizado com sucesso!' : 'Plano criado com sucesso!');
            closeModal('admin-edit-plan-modal');
            await loadAdminPlans();
            // FIX: notificar atualizacao de plano para aplicar politica automaticamente
            try {
                const planId = data.id;
                const hash = getFeaturesHash(data.features || {});
                localStorage.setItem(`zendoc_plan_updated_${planId}`, JSON.stringify({ ts: Date.now(), hash }));
            } catch (_) {}
        } else {
            throw new Error(result.error || 'Erro ao salvar plano');
        }
    } catch(e) {
        showToast('error', 'Erro: ' + e.message);
    }
}

function openDeletePlan(planId, planName) {
    document.getElementById('delete-plan-id').value = planId;
    document.getElementById('delete-plan-name').textContent = planName;
    openModal('admin-delete-plan-modal');
}

async function confirmDeletePlan() {
    const planId = document.getElementById('delete-plan-id').value;
    try {
        const res = await fetch(`/admin/api/plans/${planId}`, {
            method: 'DELETE', headers: getAdminHeaders()
        });
        const result = await res.json();
        if (res.ok) {
            showToast('success', 'Plano excluído com sucesso!');
            closeModal('admin-delete-plan-modal');
            await loadAdminPlans();
        } else {
            throw new Error(result.error || 'Erro ao excluir');
        }
    } catch(e) {
        showToast('error', e.message);
    }
}

function renderAdminPlans() {
    const tbody = document.getElementById('admin-plans-list');
    if (!tbody) return;
    const formatPlanMoney = (value) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(value || 0));
    const plans = Object.values(adminPlans || {});
    if (!plans.length) {
        tbody.innerHTML = '<tr><td colspan="6" class="px-6 py-8 text-center text-slate-400">Nenhum plano cadastrado</td></tr>';
        return;
    }
    const planUsage = {};
    (adminTenants || []).forEach((tenant) => {
        planUsage[tenant.plan] = (planUsage[tenant.plan] || 0) + 1;
    });
    tbody.innerHTML = plans.map((plan) => {
        const usage = planUsage[plan.id] || 0;
        const isActive = plan.active !== false;
        const syncOk = plan.abacate?.lastSyncStatus === 'success';
        return `
        <tr class="hover:bg-slate-50 transition-colors">
            <td class="px-4 py-3">
                <div class="flex items-center gap-3">
                    <div class="w-9 h-9 rounded-lg bg-gradient-to-br from-amber-400 to-amber-600 flex items-center justify-center text-white">
                        <i class="fa-solid fa-crown text-xs"></i>
                    </div>
                    <div>
                        <p class="font-semibold text-slate-800 text-sm">${plan.name}</p>
                        <p class="text-xs text-slate-400">${plan.id}${plan.badge ? ` • ${plan.badge}` : ''}</p>
                    </div>
                </div>
            </td>
            <td class="px-4 py-3">
                <div class="text-sm font-medium text-slate-700">${plan.monthlyAttendances >= 99999 ? 'Ilimitado' : Number(plan.monthlyAttendances || 0).toLocaleString('pt-BR')}</div>
                <div class="text-xs text-slate-400">${plan.monthlyAiConversations ? `${Number(plan.monthlyAiConversations).toLocaleString('pt-BR')} conversas IA` : 'Sem quota IA'}</div>
            </td>
            <td class="px-4 py-3">
                <div class="text-sm font-semibold text-emerald-700">${formatPlanMoney(plan.price)}/mês</div>
                <div class="text-xs text-slate-400">${formatPlanMoney(plan.annualMonthly || plan.price)}/mês no anual</div>
            </td>
            <td class="px-4 py-3">
                <span class="inline-flex items-center gap-1 text-xs font-medium px-2 py-1 rounded-full ${usage > 0 ? 'bg-sky-100 text-sky-700' : 'bg-slate-100 text-slate-500'}">
                    ${usage} conta${usage !== 1 ? 's' : ''}
                </span>
            </td>
            <td class="px-4 py-3">
                <span class="inline-flex items-center gap-1 text-xs font-semibold px-2 py-1 rounded-full ${isActive ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-500'}">
                    <i class="fa-solid ${isActive ? 'fa-circle-check' : 'fa-circle-xmark'}"></i>
                    ${isActive ? 'Ativo' : 'Inativo'}
                </span>
            </td>
            <td class="px-4 py-3">
                <div class="flex items-center gap-1.5">
                    <button onclick="openViewPlan('${plan.id}')" class="text-sky-600 hover:text-sky-700 p-1.5 hover:bg-sky-50 rounded transition-all" title="Visualizar">
                        <i class="fa-solid fa-eye text-sm"></i>
                    </button>
                    <button onclick="openEditPlan('${plan.id}')" class="text-amber-600 hover:text-amber-700 p-1.5 hover:bg-amber-50 rounded transition-all" title="Editar">
                        <i class="fa-solid fa-edit text-sm"></i>
                    </button>
                    <button onclick="syncPlanWithAbacate('${plan.id}')" class="${syncOk ? 'text-emerald-600 hover:text-emerald-700 hover:bg-emerald-50' : 'text-slate-500 hover:text-slate-700 hover:bg-slate-100'} p-1.5 rounded transition-all" title="Sincronizar com Abacate Pay">
                        <i class="fa-solid fa-cloud-arrow-up text-sm"></i>
                    </button>
                    <button onclick="openDeletePlan('${plan.id}', '${String(plan.name || '').replace(/'/g, "\\'")}')" class="text-red-600 hover:text-red-700 p-1.5 hover:bg-red-50 rounded transition-all" title="Excluir">
                        <i class="fa-solid fa-trash text-sm"></i>
                    </button>
                </div>
            </td>
        </tr>`;
    }).join('');
}

function openViewPlan(planId) {
    const plan = adminPlans[planId];
    if (!plan) return;
    document.getElementById('vp-name').textContent = plan.name;
    document.getElementById('vp-id').textContent = 'ID: ' + plan.id;
    document.getElementById('vp-attendances').textContent = plan.monthlyAttendances >= 99999 ? 'Ilimitado' : Number(plan.monthlyAttendances || 0).toLocaleString('pt-BR');
    document.getElementById('vp-price').textContent = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(plan.price || 0));
    document.getElementById('vp-description').textContent = plan.summary || plan.description || 'Sem descrição.';
    const status = document.getElementById('vp-status');
    if (plan.active !== false) {
        status.className = 'inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 bg-emerald-100 px-2 py-1 rounded-full';
        status.innerHTML = '<i class="fa-solid fa-circle-check"></i> Ativo';
    } else {
        status.className = 'inline-flex items-center gap-1 text-xs font-semibold text-slate-600 bg-slate-100 px-2 py-1 rounded-full';
        status.innerHTML = '<i class="fa-solid fa-circle-xmark"></i> Inativo';
    }
    window._viewingPlanId = planId;
    openModal('admin-view-plan-modal');
}

function openCreatePlan() {
    editingPlanId = null;
    document.getElementById('plan-modal-title').innerHTML = '<i class="fa-solid fa-plus text-sky-500"></i> Criar Novo Plano';
    document.getElementById('plan-edit-id').value = '';
    document.getElementById('plan-edit-id').disabled = false;
    document.getElementById('plan-edit-name').value = '';
    document.getElementById('plan-edit-attendances').value = '';
    document.getElementById('plan-edit-price').value = '';
    document.getElementById('plan-edit-annual-monthly').value = '';
    document.getElementById('plan-edit-ai-conversations').value = '';
    document.getElementById('plan-edit-description').value = '';
    document.getElementById('plan-edit-summary').value = '';
    document.getElementById('plan-edit-target-profile').value = '';
    document.getElementById('plan-edit-support-level').value = 'Padrao';
    document.getElementById('plan-edit-onboarding-mode').value = 'Guiado';
    document.getElementById('plan-edit-badge').value = '';
    document.getElementById('plan-edit-grace-days').value = '3';
    document.getElementById('plan-edit-trial-days').value = '7';
    document.getElementById('plan-edit-archive-days').value = '90';
    document.getElementById('plan-edit-ai-input').value = '5000';
    document.getElementById('plan-edit-ai-output').value = '900';
    document.getElementById('plan-edit-abacate-monthly-external').value = '';
    document.getElementById('plan-edit-abacate-annual-external').value = '';
    document.getElementById('plan-edit-abacate-monthly-id').value = '';
    document.getElementById('plan-edit-abacate-annual-id').value = '';
    document.getElementById('plan-edit-active').checked = true;
    document.getElementById('plan-edit-recommended').checked = false;
    document.getElementById('plan-edit-id-orig').value = '';
    document.querySelectorAll('#plan-features-grid .plan-feature-toggle').forEach((cb) => {
        cb.checked = false;
    });
    document.getElementById('plan-edit-max-dentists').value = '';
    document.getElementById('plan-edit-max-secretaries').value = '';
    openModal('admin-edit-plan-modal');
}

function openEditPlan(planId) {
    const plan = adminPlans[planId];
    if (!plan) return;
    editingPlanId = planId;
    document.getElementById('plan-modal-title').innerHTML = '<i class="fa-solid fa-pen-to-square text-amber-500"></i> Editar Plano';
    document.getElementById('plan-edit-id').value = plan.id;
    document.getElementById('plan-edit-id').disabled = true;
    document.getElementById('plan-edit-name').value = plan.name;
    document.getElementById('plan-edit-attendances').value = plan.monthlyAttendances;
    document.getElementById('plan-edit-price').value = plan.price;
    document.getElementById('plan-edit-annual-monthly').value = plan.annualMonthly || plan.price || '';
    document.getElementById('plan-edit-ai-conversations').value = plan.monthlyAiConversations || '';
    document.getElementById('plan-edit-description').value = plan.description || '';
    document.getElementById('plan-edit-summary').value = plan.summary || '';
    document.getElementById('plan-edit-target-profile').value = plan.targetProfile || '';
    document.getElementById('plan-edit-support-level').value = plan.supportLevel || '';
    document.getElementById('plan-edit-onboarding-mode').value = plan.onboardingMode || '';
    document.getElementById('plan-edit-badge').value = plan.badge || '';
    document.getElementById('plan-edit-grace-days').value = plan.graceDays || 3;
    document.getElementById('plan-edit-trial-days').value = plan.trialDays || 7;
    document.getElementById('plan-edit-archive-days').value = plan.archiveDays || 90;
    document.getElementById('plan-edit-ai-input').value = plan.estimatedInputTokensPerConversation || 5000;
    document.getElementById('plan-edit-ai-output').value = plan.estimatedOutputTokensPerConversation || 900;
    document.getElementById('plan-edit-abacate-monthly-external').value = plan.abacate?.monthlyExternalId || '';
    document.getElementById('plan-edit-abacate-annual-external').value = plan.abacate?.annualExternalId || '';
    document.getElementById('plan-edit-abacate-monthly-id').value = plan.abacate?.monthlyProductId || '';
    document.getElementById('plan-edit-abacate-annual-id').value = plan.abacate?.annualProductId || '';
    document.getElementById('plan-edit-active').checked = plan.active !== false;
    document.getElementById('plan-edit-recommended').checked = plan.recommended === true;
    document.getElementById('plan-edit-id-orig').value = plan.id;
    document.querySelectorAll('#plan-features-grid .plan-feature-toggle').forEach((cb) => {
        const feat = cb.getAttribute('data-feature');
        const value = plan.features && Object.prototype.hasOwnProperty.call(plan.features, feat) ? plan.features[feat] : true;
        cb.checked = value !== false;
    });
    document.getElementById('plan-edit-max-dentists').value = plan.employeeLimits?.dentista ?? '';
    document.getElementById('plan-edit-max-secretaries').value = plan.employeeLimits?.secretaria ?? '';
    openModal('admin-edit-plan-modal');
}

async function savePlanEdit(event) {
    event.preventDefault();
    const origId = document.getElementById('plan-edit-id-orig').value;
    const limitDentistsRaw = document.getElementById('plan-edit-max-dentists').value;
    const limitSecretariesRaw = document.getElementById('plan-edit-max-secretaries').value;
    const features = {};
    document.querySelectorAll('#plan-features-grid .plan-feature-toggle').forEach((cb) => {
        features[cb.getAttribute('data-feature')] = cb.checked;
    });
    const data = {
        id: document.getElementById('plan-edit-id').value.trim().toLowerCase().replace(/\s+/g, '-'),
        name: document.getElementById('plan-edit-name').value.trim(),
        monthlyAttendances: parseInt(document.getElementById('plan-edit-attendances').value, 10),
        price: parseFloat(document.getElementById('plan-edit-price').value),
        annualMonthly: parseFloat(document.getElementById('plan-edit-annual-monthly').value || '0'),
        monthlyAiConversations: parseInt(document.getElementById('plan-edit-ai-conversations').value || '0', 10),
        description: document.getElementById('plan-edit-description').value.trim(),
        summary: document.getElementById('plan-edit-summary').value.trim(),
        targetProfile: document.getElementById('plan-edit-target-profile').value.trim(),
        supportLevel: document.getElementById('plan-edit-support-level').value.trim(),
        onboardingMode: document.getElementById('plan-edit-onboarding-mode').value.trim(),
        badge: document.getElementById('plan-edit-badge').value.trim(),
        graceDays: parseInt(document.getElementById('plan-edit-grace-days').value || '3', 10),
        trialDays: parseInt(document.getElementById('plan-edit-trial-days').value || '7', 10),
        archiveDays: parseInt(document.getElementById('plan-edit-archive-days').value || '90', 10),
        estimatedInputTokensPerConversation: parseInt(document.getElementById('plan-edit-ai-input').value || '5000', 10),
        estimatedOutputTokensPerConversation: parseInt(document.getElementById('plan-edit-ai-output').value || '900', 10),
        active: document.getElementById('plan-edit-active').checked,
        recommended: document.getElementById('plan-edit-recommended').checked,
        features,
        employeeLimits: {
            dentista: limitDentistsRaw === '' ? null : Number(limitDentistsRaw),
            secretaria: limitSecretariesRaw === '' ? null : Number(limitSecretariesRaw)
        },
        abacate: {
            monthlyExternalId: document.getElementById('plan-edit-abacate-monthly-external').value.trim(),
            annualExternalId: document.getElementById('plan-edit-abacate-annual-external').value.trim(),
            monthlyProductId: document.getElementById('plan-edit-abacate-monthly-id').value.trim(),
            annualProductId: document.getElementById('plan-edit-abacate-annual-id').value.trim()
        }
    };
    try {
        let res;
        if (origId) {
            res = await fetch(`/admin/api/plans/${origId}`, {
                method: 'PUT',
                headers: getAdminHeaders(),
                body: JSON.stringify(data)
            });
        } else {
            res = await fetch('/admin/api/plans', {
                method: 'POST',
                headers: getAdminHeaders(),
                body: JSON.stringify(data)
            });
        }
        const result = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(result.error || 'Erro ao salvar plano');
        showToast('success', origId ? 'Plano atualizado com sucesso!' : 'Plano criado com sucesso!');
        closeModal('admin-edit-plan-modal');
        await loadAdminPlans();
        try {
            const planId = data.id;
            const hash = getFeaturesHash(data.features || {});
            localStorage.setItem(`zendoc_plan_updated_${planId}`, JSON.stringify({ ts: Date.now(), hash }));
        } catch (_) {}
    } catch (e) {
        showToast('error', 'Erro: ' + e.message);
    }
}

async function syncPlanWithAbacate(planId) {
    if (!planId) return;
    try {
        const res = await fetch(`/admin/api/plans/${planId}/sync-abacate`, {
            method: 'POST',
            headers: getAdminHeaders()
        });
        const result = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(result.error || 'Erro ao sincronizar');
        showToast('success', 'Plano sincronizado com a Abacate Pay.');
        await loadAdminPlans();
    } catch (e) {
        showToast('error', e.message || 'Erro ao sincronizar com a Abacate Pay.');
    }
}

async function syncAllPlansWithAbacate() {
    try {
        const res = await fetch('/admin/api/plans/sync-abacate', {
            method: 'POST',
            headers: getAdminHeaders(),
            body: JSON.stringify({})
        });
        const result = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(result.error || 'Erro ao sincronizar planos');
        const failed = Array.isArray(result.results) ? result.results.filter((item) => !item.success) : [];
        if (failed.length) {
            showToast('warning', `${failed.length} plano(s) não sincronizaram. Confira os detalhes.`);
        } else {
            showToast('success', 'Planos sincronizados com a Abacate Pay.');
        }
        await loadAdminPlans();
    } catch (e) {
        showToast('error', e.message || 'Erro ao sincronizar planos.');
    }
}

// loadAdminPlans is called from loadAdminData (patched above)

// Atualizar renderAdminTenants para incluir botão de visualizar
// (já adicionado no HTML via template literal)
// ===============================================================
// MODAL DE LOGOUT COM LAYOUT BONITO
// ===============================================================
function openConfirmLogout(type){
    const t=document.getElementById('logout-modal-title');
    const m=document.getElementById('logout-modal-msg');
    const b=document.getElementById('logout-modal-confirm');
    if(type==='admin'){
        t.textContent='Sair do Painel Administrativo';
        m.textContent='Tem certeza que deseja sair? Sua sessão de administrador será encerrada.';
        b.onclick=()=>{closeModal('confirm-logout-modal');stopAdminAutoRefresh();sessionStorage.removeItem('zendoc_session');localStorage.removeItem('zendoc_session');localStorage.removeItem('selectedTenant');localStorage.removeItem('adminSecret');window.location.replace('/acesso/entrar-zendoc-zd8c1t');};
    } else {
        t.textContent='Sair da Conta';
        m.textContent='Tem certeza que deseja sair da sua conta? Sua sessão será encerrada.';
        b.onclick=()=>{closeModal('confirm-logout-modal');try{const s=window._session;if(s&&s.tenantId&&s.sessionId)navigator.sendBeacon('/api/session/logout',JSON.stringify({tenantId:s.tenantId,sessionId:s.sessionId}));}catch(e){}sessionStorage.removeItem('zendoc_session');localStorage.removeItem('zendoc_session');localStorage.removeItem('selectedTenant');currentTenantId=null;history.pushState(null,'','/acesso/entrar-zendoc-zd8c1t');window.location.replace('/acesso/entrar-zendoc-zd8c1t');};
    }
    openModal('confirm-logout-modal');
}

// ===============================================================
// PING DE SESSÃO ATIVA
// ===============================================================
function startSessionPing(session){
    if(!session||!session.tenantId||!session.sessionId)return;
    const ping=()=>fetch('/api/session/ping',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({tenantId:session.tenantId,sessionId:session.sessionId,loginUser:session.loginUser||session.clinicName})}).catch(()=>{});
    ping();
    setInterval(ping,60000);
    window.addEventListener('beforeunload',()=>navigator.sendBeacon('/api/session/logout',JSON.stringify({tenantId:session.tenantId,sessionId:session.sessionId})));
}

// ===============================================================
// VISUALIZAÇÃO DE SESSÕES NO MODAL DE CLÍNICA
// ===============================================================
async function loadClinicSessions(tenantId){
    try{
        const r=await fetch('/admin/api/tenants/'+tenantId+'/sessions',{headers:getAdminHeaders()});
        if(!r.ok)return;
        const d=await r.json();
        const box=document.getElementById('view-active-sessions');
        const cnt=document.getElementById('view-sessions-count');
        if(cnt)cnt.textContent=d.sessions.length;
        if(!box)return;
        if(!d.sessions.length){box.innerHTML='<p class="text-xs text-slate-400 text-center py-2">Nenhuma sessão ativa</p>';return;}
        box.innerHTML=d.sessions.map(s=>{
            const t2=new Date(s.connectedAt).toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'});
            return `<div class="flex items-center justify-between py-1.5 border-b border-slate-100 last:border-0"><div class="flex items-center gap-2"><div class="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></div><span class="text-xs font-medium text-slate-700">${s.loginUser||'Usuário'}</span></div><div class="text-right"><p class="text-xs text-slate-500">${s.ip}</p><p class="text-xs text-slate-400">desde ${t2}</p></div></div>`;
        }).join('');
    }catch(e){}
}

// Override openAdminViewClinic para incluir sessões
(function(){
    const orig=openAdminViewClinic;
    openAdminViewClinic=function(tenantId){orig(tenantId);loadClinicSessions(tenantId);};
})();

// ===============================================================
// PROMPT UNIVERSAL (Admin)
// ===============================================================
async function loadUniversalPrompt(){
    try{
        const r=await fetch('/admin/api/universal-prompt',{headers:getAdminHeaders()});
        if(!r.ok)return;
        const d=await r.json();
        const el=document.getElementById('universal-prompt-textarea');
        if(el)el.value=d.prompt||'';
    }catch(e){}
}
async function saveUniversalPrompt(){
    const el=document.getElementById('universal-prompt-textarea');
    if(!el)return;
    try{
        const r=await fetch('/admin/api/universal-prompt',{method:'PUT',headers:getAdminHeaders(),body:JSON.stringify({prompt:el.value})});
        if(r.ok)showToast('success','Prompt universal salvo com sucesso!');
        else throw new Error();
    }catch(e){showToast('error','Erro ao salvar prompt universal');}
}
// Carrega prompt universal junto com dados admin
(function(){
    const orig=loadAdminData;
    loadAdminData=async function(){await orig();loadUniversalPrompt();loadAdminProfile();};
})();

// ===============================================================
// MODAL DE ENVIO DE MENSAGEM WhatsApp (Consultas)
// ===============================================================
let _msgAptId = null;
let _smsgSending = false;
let _smsgGenerating = false;
let _smsgAutoSaving = false;

const SMSG_AUTO_META = {
    reminder: { label: 'Lembrete curto', offsetMin: -120 },
    tomorrow: { label: 'Consulta amanha', offsetMin: -1440 },
    late: { label: 'Aviso de ausencia', offsetMin: 30 }
};

function getCurrentSmsgAppointment() {
    return appointments.find(a => a.id === _msgAptId) || null;
}

function parseSmsgAppointmentDate(apt) {
    if (!apt?.date || !apt?.time) return null;
    const [dd, mm, yyyy] = String(apt.date).split('/').map(Number);
    const [hh, mi] = String(apt.time).split(':').map(Number);
    if (!dd || !mm || !yyyy || Number.isNaN(hh) || Number.isNaN(mi)) return null;
    return new Date(yyyy, mm - 1, dd, hh, mi, 0, 0);
}

function getSmsgTriggerDate(apt, type) {
    const base = parseSmsgAppointmentDate(apt);
    const meta = SMSG_AUTO_META[type];
    if (!base || !meta) return null;
    return new Date(base.getTime() + (meta.offsetMin * 60000));
}

function formatSmsgDateTime(date) {
    if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '';
    const dd = String(date.getDate()).padStart(2, '0');
    const mm = String(date.getMonth() + 1).padStart(2, '0');
    const yyyy = date.getFullYear();
    const hh = String(date.getHours()).padStart(2, '0');
    const mi = String(date.getMinutes()).padStart(2, '0');
    return `${dd}/${mm}/${yyyy} as ${hh}:${mi}`;
}

function getSmsgTypeLabel(type) {
    return SMSG_AUTO_META[type]?.label || 'Comunicado';
}

function getSmsgDefaultMessage(apt, type) {
    if (!apt) return '';
    const name = apt.patientName || 'Paciente';
    const date = apt.date;
    const time = apt.time;
    if (type === 'late') {
        return `Ola, ${name}! Notamos que voce tinha um atendimento marcado para ${date} as ${time} e nao compareceu. Se quiser, podemos ajudar com um novo horario.`;
    }
    if (type === 'tomorrow') {
        return `Ola, ${name}! Lembramos que seu atendimento e amanha, ${date} as ${time}. Chegue com pelo menos 10 minutos de antecedencia para o atendimento.`;
    }
    if (type === 'custom') {
        return document.getElementById('smsg-custom')?.value || '';
    }
    return `Ola, ${name}! Passando para lembrar que sua consulta esta marcada para ${date} as ${time}. Se precisar ajustar algo, responda esta mensagem.`;
}

function updateSmsgAutomationUI() {
    const apt = getCurrentSmsgAppointment();
    const type = document.getElementById('smsg-type')?.value || 'reminder';
    const autoBtn = document.getElementById('smsg-auto-btn');
    const statusEl = document.getElementById('smsg-auto-status');
    const helpEl = document.getElementById('smsg-auto-help');
    const cfg = apt?.aiNoticeAutomation || null;
    const isActive = !!cfg?.enabled;
    const isCurrentTypeActive = isActive && cfg.type === type;
    const selectedTrigger = getSmsgTriggerDate(apt, type);
    const activeTrigger = getSmsgTriggerDate(apt, cfg?.type);

    if (statusEl) {
        if (isActive) {
            statusEl.textContent = `IA ativa - ${getSmsgTypeLabel(cfg.type)}`;
            statusEl.className = 'inline-flex items-center gap-2 rounded-full bg-emerald-100 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-emerald-700 border border-emerald-200';
        } else if (cfg?.sentAt) {
            statusEl.textContent = 'Enviado';
            statusEl.className = 'inline-flex items-center gap-2 rounded-full bg-sky-100 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-sky-700 border border-sky-200';
        } else {
            statusEl.textContent = 'Manual';
            statusEl.className = 'inline-flex items-center gap-2 rounded-full bg-white/80 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-600 border border-white/80';
        }
    }

    if (autoBtn) {
        autoBtn.disabled = _smsgAutoSaving || type === 'custom';
        if (_smsgAutoSaving) {
            autoBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Salvando...';
        } else if (type === 'custom') {
            autoBtn.innerHTML = '<i class="fa-solid fa-lock"></i> Automacao indisponivel';
        } else if (isCurrentTypeActive) {
            autoBtn.innerHTML = '<i class="fa-solid fa-pause"></i> Desativar aviso automatico';
        } else if (isActive) {
            autoBtn.innerHTML = '<i class="fa-solid fa-rotate"></i> Atualizar automacao da IA';
        } else {
            autoBtn.innerHTML = '<i class="fa-solid fa-bolt"></i> Ativar aviso automatico';
        }
    }

    if (!helpEl) return;
    if (type === 'custom') {
        helpEl.textContent = 'Automacao funciona com os tipos prontos. Para mensagem personalizada, a IA pode apenas gerar o texto.';
        return;
    }
    if (isCurrentTypeActive && activeTrigger) {
        helpEl.textContent = `A IA vai enviar esse aviso sozinha em ${formatSmsgDateTime(activeTrigger)}.`;
        return;
    }
    if (isActive && activeTrigger) {
        helpEl.textContent = `Existe uma automacao ativa em "${getSmsgTypeLabel(cfg.type)}", programada para ${formatSmsgDateTime(activeTrigger)}.`;
        return;
    }
    if (cfg?.sentAt) {
        helpEl.textContent = `O ultimo aviso automatico foi enviado em ${formatSmsgDateTime(new Date(cfg.sentAt))}.`;
        return;
    }
    if (selectedTrigger) {
        helpEl.textContent = `Se ativar agora, a IA envia esse ${getSmsgTypeLabel(type).toLowerCase()} automaticamente em ${formatSmsgDateTime(selectedTrigger)}.`;
        return;
    }
    helpEl.textContent = 'A IA pode enviar esse comunicado sozinha no momento certo para a consulta.';
}

function openSendMsgModal(aptId) {
    const apt = appointments.find(a => a.id === aptId);
    if (!apt) return;

    _msgAptId = aptId;
    _smsgSending = false;
    _smsgGenerating = false;
    _smsgAutoSaving = false;

    const smsgPatient = document.getElementById('smsg-patient');
    const smsgDate = document.getElementById('smsg-date');
    const customEl = document.getElementById('smsg-custom');
    if (smsgPatient) smsgPatient.textContent = apt.patientName || 'Paciente';
    if (smsgDate) smsgDate.textContent = `${apt.date} as ${apt.time}`;
    if (customEl) customEl.value = '';

    const now = new Date();
    const aptDt = parseSmsgAppointmentDate(apt);
    const diffMin = aptDt ? (aptDt.getTime() - now.getTime()) / 60000 : 0;
    const sel = document.getElementById('smsg-type');
    if (sel) {
        if (apt.aiNoticeAutomation?.enabled && apt.aiNoticeAutomation.type) {
            sel.value = apt.aiNoticeAutomation.type;
        } else if (diffMin < -30) {
            sel.value = 'late';
        } else if (diffMin > 0 && diffMin < 60 * 24) {
            sel.value = 'tomorrow';
        } else {
            sel.value = 'reminder';
        }
    }

    toggleSmsgCustom();
    updateSmsgPreview();
    updateSmsgAutomationUI();
    openModal('send-msg-modal');
}

function toggleSmsgCustom() {
    const type = document.getElementById('smsg-type')?.value;
    const area = document.getElementById('smsg-custom-area');
    if (area) area.classList.toggle('hidden', type !== 'custom');
    updateSmsgAutomationUI();
}

function updateSmsgPreview() {
    const apt = getCurrentSmsgAppointment();
    if (!apt) return;
    const type = document.getElementById('smsg-type')?.value || 'reminder';
    const msg = getSmsgDefaultMessage(apt, type);
    const prevEl = document.getElementById('smsg-preview');
    const hidden = document.getElementById('smsg-hidden');
    if (prevEl) prevEl.value = msg;
    if (hidden) hidden.value = msg;
    updateSmsgAutomationUI();
}

async function generateSmsgWithAI() {
    if (currentFeatures.iaWhatsapp === false) {
        showToast('error', 'IA no WhatsApp desativada no plano');
        return;
    }
    if (_smsgGenerating) return;
    const apt = getCurrentSmsgAppointment();
    if (!apt) return;

    const type = document.getElementById('smsg-type')?.value || 'reminder';
    const instructions = String(document.getElementById('smsg-custom')?.value || '').trim();
    if (type === 'custom' && !instructions) {
        showToast('error', 'Escreva uma orientacao curta para a IA gerar a mensagem personalizada.');
        return;
    }

    const btn = document.getElementById('smsg-ai-generate-btn');
    _smsgGenerating = true;
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Gerando...';
    }

    try {
        const response = await fetch(`/api/appointments/${encodeURIComponent(apt.id)}/ai-notice/generate`, {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify({ type, instructions })
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || 'Falha ao gerar a mensagem');

        const msg = String(data.message || '').trim() || getSmsgDefaultMessage(apt, type);
        const prevEl = document.getElementById('smsg-preview');
        const hidden = document.getElementById('smsg-hidden');
        if (prevEl) prevEl.value = msg;
        if (hidden) hidden.value = msg;

        const sourceText = data.source === 'ai' ? 'IA' : 'modelo padrao';
        showToast('success', `Mensagem pronta (${sourceText}).`);
    } catch (e) {
        showToast('error', `Erro: ${e.message}`);
    } finally {
        _smsgGenerating = false;
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = '<i class="fa-solid fa-wand-magic-sparkles"></i> Gerar com IA';
        }
    }
}

async function toggleSmsgAutomation() {
    if (_smsgAutoSaving) return;
    const apt = getCurrentSmsgAppointment();
    if (!apt) return;

    const type = document.getElementById('smsg-type')?.value || 'reminder';
    if (type === 'custom') {
        showToast('error', 'Escolha um tipo pronto para ativar o envio automatico da IA.');
        return;
    }

    const cfg = apt.aiNoticeAutomation || {};
    const shouldEnable = !(cfg.enabled && cfg.type === type);

    _smsgAutoSaving = true;
    updateSmsgAutomationUI();

    try {
        const response = await fetch(`/api/appointments/${encodeURIComponent(apt.id)}/ai-notice/automation`, {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify({ enabled: shouldEnable, type })
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || 'Falha ao salvar automacao');

        if (data.appointment) {
            const idx = appointments.findIndex(item => item.id === data.appointment.id);
            if (idx >= 0) {
                appointments[idx] = data.appointment;
            }
        }

        updateSmsgAutomationUI();
        showToast('success', data.message || (shouldEnable ? 'Aviso automatico ativado.' : 'Aviso automatico desativado.'));
    } catch (e) {
        showToast('error', `Erro: ${e.message}`);
    } finally {
        _smsgAutoSaving = false;
        updateSmsgAutomationUI();
    }
}

async function confirmSendMsg() {
    if (_smsgSending) return;
    _smsgSending = true;

    const apt = getCurrentSmsgAppointment();
    if (!apt) {
        _smsgSending = false;
        return;
    }

    const prevEl = document.getElementById('smsg-preview');
    const msg = String(prevEl?.value || document.getElementById('smsg-hidden')?.value || '').trim();
    if (!msg) {
        _smsgSending = false;
        showToast('error', 'Digite ou gere uma mensagem antes de enviar.');
        return;
    }

    const btn = document.getElementById('smsg-send-btn');
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-1"></i>Enviando...';
    }

    try {
        const r = await fetch('/api/whatsapp/send-message', {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify({ phone: apt.phone, message: msg })
        });
        const d = await r.json();
        if (r.ok && d.success) {
            showToast('success', 'Mensagem enviada via WhatsApp!');
            closeModal('send-msg-modal');
        } else {
            throw new Error(d.error || 'Falha');
        }
    } catch (e) {
        showToast('error', `Erro: ${e.message}`);
    } finally {
        _smsgSending = false;
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = '<i class="fa-brands fa-whatsapp mr-1"></i>Enviar';
        }
    }
}

// -- PATCH 4: Mover Prompt Universal para dentro da área scrollável do admin
(function fixUniversalPromptPosition() {
    function movePrompt() {
        const ta = document.getElementById('universal-prompt-textarea');
        if (!ta) return;

        // Subir até encontrar o container .rounded-xl que envolve o bloco inteiro
        let promptSection = ta;
        while (promptSection && !promptSection.matches('.bg-white.rounded-xl')) {
            promptSection = promptSection.parentElement;
        }
        if (!promptSection) return;

        const adminPanel = document.getElementById('admin-panel');
        if (!adminPanel) return;

        const scrollable = adminPanel.querySelector('.flex-1.overflow-y-auto');
        if (!scrollable || scrollable.contains(promptSection)) return;

        // Adicionar margin-bottom para espaçamento
        promptSection.style.marginBottom = '1.5rem';
        scrollable.appendChild(promptSection);
    }

    // Rodar ao abrir o painel de admin (mudança de classe "hidden")
    function watchAdmin() {
        const ap = document.getElementById('admin-panel');
        if (!ap) { setTimeout(watchAdmin, 300); return; }

        const observer = new MutationObserver(() => {
            if (!ap.classList.contains('hidden')) movePrompt();
        });
        observer.observe(ap, { attributes: true, attributeFilter: ['class'] });

        if (!ap.classList.contains('hidden')) movePrompt();
    }

    runWhenDomReady(watchAdmin);
})();

// ===============================================================
// DARK MODE
// ===============================================================
function getThemeStorageKey() {
    if (isAdminSession()) return 'zendoc_theme_admin';
    if (currentTenantId) return `zendoc_theme_tenant_${currentTenantId}`;
    return 'zendoc_theme_global';
}

function updateDarkModeIcon(isDark) {
    document.querySelectorAll('.dark-mode-icon').forEach((icon) => {
        icon.classList.remove('text-amber-500', 'text-slate-600');
        icon.classList.add(isDark ? 'text-amber-500' : 'text-slate-600');
    });
    document.querySelectorAll('.theme-toggle-btn').forEach((btn) => {
        const label = isDark ? 'Ativar modo claro' : 'Ativar modo escuro';
        btn.title = label;
        btn.setAttribute('aria-label', label);
    });
}

function setDarkModeState(isDark) {
    document.body.classList.toggle('dark', !!isDark);
    updateDarkModeIcon(!!isDark);
}

function applyStoredThemePreference(fallbackDarkMode) {
    let persisted = null;
    try {
        persisted = localStorage.getItem(getThemeStorageKey());
    } catch (_) {}
    if (persisted === 'dark') {
        setDarkModeState(true);
        return true;
    }
    if (persisted === 'light') {
        setDarkModeState(false);
        return true;
    }
    setDarkModeState(!!fallbackDarkMode);
    return false;
}

function toggleDarkMode() {
    const isDark = !document.body.classList.contains('dark');
    setDarkModeState(isDark);
    updateBotStatusUI(_currentBotMode !== 'off', _currentBotMode);
    try {
        localStorage.setItem(getThemeStorageKey(), isDark ? 'dark' : 'light');
    } catch (_) {}
    if (!isAdminSession() && currentTenantId) {
        fetch('/api/darkmode', {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify({ darkMode: isDark })
        }).catch(() => {});
    }
    if (currentTenantId && currentSectionId === 'home') {
        loadDashboardAnalytics();
    }
}

// ===============================================================
// SOBRESCREVER initializeTenant PARA CARREGAR DARK MODE
// ===============================================================
(function patchInitializeTenant() {
    const _origInit = initializeTenant;
    initializeTenant = async function() {
        await _origInit();
        let tenantDarkMode = false;
        try {
            const r = await fetch('/api/tenant/info', { headers: getApiHeaders() });
            if (r.ok) {
                const info = await r.json();
                tenantDarkMode = !!info.darkMode;
            }
        } catch(e) { console.error('[preferences]', e); }
        applyStoredThemePreference(tenantDarkMode);
    };
})();

// ===============================================================
// ENTER no campo de chat
// ===============================================================
runWhenDomReady(() => {
    initGlobalTooltip();
    applyStoredThemePreference(false);
    syncResponsivePanels();
    syncDashboardPeriodFilter();
    renderNotificationPanel();
    setWhatsAppConnectionUI('disconnected');
    updateReviewsTopbarButtonVisibility();
    window.addEventListener('resize', syncResponsivePanels, { passive: true });
    document.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return;
        closeMobileSidebar();
        closeAdminMobileMenu();
        if (isNotificationPanelOpen) closeNotificationPanel();
        if (isQrPanelOpen) closeQrPanel();
        if (isReviewsPanelOpen) closeReviewsPanel();
    });
    const chatInput = document.getElementById('chat-message-input');
    if (chatInput) {
        chatInput.addEventListener('keypress', (e) => {
            if (e.key === 'Enter') sendChatMessage();
        });
    }
});

// ===============================================================
// ADMIN - GESTÃO DE MÓDULOS POR TENANT
// ===============================================================
let _adminModulesTenantId = null;

function openAdminModulesModal(tenantId) {
    const t = adminTenants.find(x => x.tenantId === tenantId);
    if (!t) return;
    _adminModulesTenantId = tenantId;
    const modules = t.modules || {};
    
    // Preencher modal (reutilizar admin-edit ou criar dinmico)
    const existing = document.getElementById('admin-modules-modal');
    if (existing) existing.remove();
    
    const modal = document.createElement('div');
    modal.id = 'admin-modules-modal';
    modal.className = 'fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm';
    modal.innerHTML = `
        <div class="bg-white rounded-2xl shadow-2xl w-full max-w-lg mx-4 overflow-hidden">
            <div class="bg-gradient-to-r from-violet-600 to-violet-800 px-6 py-4">
                <div class="flex items-center justify-between">
                    <div>
                        <h3 class="text-lg font-bold text-white">Módulos Premium</h3>
                        <p class="text-violet-200 text-sm">${t.clinicName}</p>
                    </div>
                    <button onclick="document.getElementById('admin-modules-modal').remove()" class="text-white/70 hover:text-white">
                        <i class="fa-solid fa-xmark text-xl"></i>
                    </button>
                </div>
            </div>
            <div class="p-6 space-y-4">
                ${[
                    { key:'conversao', color:'blue', icon:'fa-rotate', name:'Módulo Conversão', desc:'Recuperação, reengajamento, inativos' },
                    { key:'crescimento', color:'green', icon:'fa-arrow-trend-up', name:'Módulo Crescimento', desc:'Avaliações, campanhas, aniversários' },
                    { key:'inteligencia',color:'red', icon:'fa-brain', name:'Módulo Inteligência', desc:'Dashboard avançado, relatórios, receita' }
                ].map(m => `
                    <div class="flex items-center justify-between p-4 rounded-xl border-2 border-${m.color}-100 bg-${m.color}-50">
                        <div class="flex items-center gap-3">
                            <div class="w-10 h-10 rounded-xl bg-${m.color}-500 flex items-center justify-center">
                                <i class="fa-solid ${m.icon} text-white"></i>
                            </div>
                            <div>
                                <p class="font-semibold text-slate-800 text-sm">${m.name}</p>
                                <p class="text-xs text-slate-500">${m.desc}</p>
                            </div>
                        </div>
                        <label class="relative inline-flex cursor-pointer items-center">
                            <input type="checkbox" id="admin-mod-${m.key}" class="sr-only peer" ${modules[m.key] ? 'checked' : ''}>
                            <div class="peer h-6 w-11 rounded-full bg-slate-200 peer-checked:bg-${m.color}-500 transition-colors after:absolute after:left-[2px] after:top-[2px] after:h-5 after:w-5 after:rounded-full after:bg-white after:shadow after:transition-all peer-checked:after:translate-x-full"></div>
                        </label>
                    </div>
                `).join('')}
                <div class="pt-2 border-t border-slate-100">
                    <p class="text-xs text-slate-400 mb-3">Cada módulo ativo adiciona 10% ao valor do plano base.</p>
                    <button onclick="saveAdminModules()" class="w-full bg-violet-600 hover:bg-violet-700 text-white font-semibold py-3 rounded-xl transition-colors">
                        <i class="fa-solid fa-save mr-2"></i> Salvar Módulos
                    </button>
                </div>
            </div>
        </div>
    `;
    document.body.appendChild(modal);
}

async function saveAdminModules() {
    if (!_adminModulesTenantId) return;
    const payload = {
        conversao: !!document.getElementById('admin-mod-conversao')?.checked,
        crescimento: !!document.getElementById('admin-mod-crescimento')?.checked,
        inteligencia: !!document.getElementById('admin-mod-inteligencia')?.checked
    };
    try {
        const r = await fetch(`/admin/api/tenants/${_adminModulesTenantId}/modules`, {
            method: 'PUT', headers: getAdminHeaders(), body: JSON.stringify(payload)
        });
        if (r.ok) {
            showToast('success', 'Módulos salvos com sucesso!');
            const tenant = adminTenants.find(x => x.tenantId === _adminModulesTenantId);
            pushAdminNotification({
                id: `admin-modules-updated-${_adminModulesTenantId}-${Date.now()}`,
                type: 'admin_modules_updated',
                title: 'Modulos atualizados',
                body: `Modulos da conta ${tenant?.clinicName || _adminModulesTenantId} foram atualizados.`,
                priority: 'low',
                createdAt: new Date().toISOString()
            });
            document.getElementById('admin-modules-modal')?.remove();
            loadAdminTenants();
        } else throw new Error();
    } catch(e) { showToast('error', 'Erro ao salvar módulos'); }
}

// ===============================================================
// PAINEL DA CLÍNICA - MÓDULOS (UX Premium)
// ===============================================================
let _clinicModules = {};

async function loadClinicModules() {
    if (!currentTenantId) return;
    try {
        const r = await fetchWithTimeout('/api/modules', { headers: getApiHeaders() }, PANEL_FETCH_TIMEOUT_MS);
        if (!r.ok) return;
        const data = await r.json();
        _clinicModules = data.modules || {};
        renderClinicModulesSection();
    } catch(e) {}
}

function renderClinicModulesSection() {
    const container = document.getElementById('modules-section-container');
    if (!container) return;
    
    const modDefs = [
        { key:'conversao', color:'blue', icon:'fa-rotate', title:'Conversão', subtitle:'Recupere pacientes perdidos', benefit:'+15% de conversão estimada' },
        { key:'crescimento', color:'green', icon:'fa-arrow-trend-up',title:'Crescimento', subtitle:'Fidelize e expanda sua base', benefit:'+20% de retenção estimada' },
        { key:'inteligencia',color:'red', icon:'fa-brain', title:'Inteligência', subtitle:'Dados avançados do seu negócio', benefit:'+30% de visibilidade' }
    ];
    
    container.innerHTML = modDefs.map(m => {
        const mod = _clinicModules[m.key] || { active: false };
        const active = mod.active;
        return `
        <div class="bg-white rounded-2xl border-2 ${active ? 'border-'+m.color+'-300' : 'border-slate-100'} overflow-hidden transition-all hover:shadow-md">
            <div class="p-5">
                <div class="flex items-start justify-between mb-3">
                    <div class="w-12 h-12 rounded-xl ${active ? 'bg-'+m.color+'-500' : 'bg-slate-200'} flex items-center justify-center">
                        <i class="fa-solid ${m.icon} ${active ? 'text-white' : 'text-slate-400'} text-lg"></i>
                    </div>
                    ${active ?
                        `<span class="inline-flex items-center gap-1 text-xs font-bold text-${m.color}-700 bg-${m.color}-100 px-2 py-1 rounded-full"><i class="fa-solid fa-check"></i> Ativo</span>`
                        : `<span class="inline-flex items-center gap-1 text-xs font-bold text-slate-400 bg-slate-100 px-2 py-1 rounded-full"><i class="fa-solid fa-lock"></i> Premium</span>`
                    }
                </div>
                <h3 class="font-bold text-slate-800 mb-0.5">Módulo ${m.title}</h3>
                <p class="text-xs text-slate-500 mb-3">${m.subtitle}</p>
                ${active ? `
                    <div class="space-y-1.5 mb-4">
                        ${(mod.features||[]).map(f => `<p class="text-xs text-slate-600 flex items-start gap-2"><i class="fa-solid fa-check text-${m.color}-500 mt-0.5 shrink-0"></i>${f}</p>`).join('')}
                    </div>
                    <button onclick="openModulePanel('${m.key}')" class="w-full py-2 rounded-lg bg-${m.color}-500 hover:bg-${m.color}-600 text-white text-sm font-semibold transition-colors">
                        <i class="fa-solid fa-chart-line mr-2"></i> Acessar painel
                    </button>
                ` : `
                    <div class="p-3 rounded-xl bg-gradient-to-r from-${m.color}-50 to-slate-50 mb-4 border border-${m.color}-100">
                        <p class="text-xs font-semibold text-${m.color}-700 mb-0.5">${m.benefit}</p>
                        <p class="text-xs text-slate-500">Ative este módulo para desbloquear todas as funcionalidades.</p>
                    </div>
                    <button onclick="requestModuleUpgrade('${m.key}', '${m.title}')"
                        class="w-full py-2 rounded-lg border-2 border-${m.color}-300 text-${m.color}-700 hover:bg-${m.color}-50 text-sm font-semibold transition-colors">
                        <i class="fa-solid fa-bolt mr-2"></i> Ativar Módulo
                    </button>
                `}
            </div>
        </div>`;
    }).join('');
}

async function requestModuleUpgrade(moduleKey, moduleName) {
    try {
        const r = await fetch('/api/modules/request-upgrade', {
            method: 'POST', headers: getApiHeaders(),
            body: JSON.stringify({ moduleKey })
        });
        if (r.ok) showToast('success', `Solicitação do Módulo ${moduleName} enviada! Entraremos em contato em breve.`);
        else showToast('error', 'Erro ao enviar solicitação');
    } catch(e) { showToast('error', 'Erro ao enviar solicitação'); }
}

async function openModulePanel(moduleKey) {
    if (!_clinicModules[moduleKey]?.active) return;
    if (moduleKey === 'inteligencia') {
        showSection('modules');
        loadIntelligenceDashboard();
    } else if (moduleKey === 'conversao') {
        showSection('modules');
        loadConversaoPanel();
    } else if (moduleKey === 'crescimento') {
        showSection('modules');
        loadCrescimentoPanel();
    }
}

async function loadIntelligenceDashboard() {
    const box = document.getElementById('inteligencia-panel');
    if (!box) return;
    try {
        const r = await fetch('/api/modules/inteligencia/dashboard', { headers: getApiHeaders() });
        const d = await r.json().catch(() => ({}));
        // FIX: se 403 por feature bloqueada, não mostra erro  seção já está oculta pelo sistema
        if (r.status === 403 && d.locked) return;
        if (!r.ok) { box.innerHTML = '<p class="text-slate-400 text-sm">Módulo não ativo.</p>'; return; }
        box.innerHTML = `
            <div class="grid grid-cols-2 gap-4 mb-6">
                <div class="bg-sky-50 rounded-xl p-4">
                    <p class="text-xs text-sky-600 font-semibold mb-1">Taxa de Conversão</p>
                    <p class="text-2xl font-bold text-sky-800">${d.conversionRate}</p>
                </div>
                <div class="bg-emerald-50 rounded-xl p-4">
                    <p class="text-xs text-emerald-600 font-semibold mb-1">Receita Est. Total</p>
                    <p class="text-2xl font-bold text-emerald-800">R$ ${(d.receitaTotal||0).toLocaleString('pt-BR')}</p>
                </div>
                <div class="bg-amber-50 rounded-xl p-4">
                    <p class="text-xs text-amber-600 font-semibold mb-1">Taxa de Faltas</p>
                    <p class="text-2xl font-bold text-amber-800">${d.faltaRate}</p>
                </div>
                <div class="bg-violet-50 rounded-xl p-4">
                    <p class="text-xs text-violet-600 font-semibold mb-1">Horário de Pico</p>
                    <p class="text-2xl font-bold text-violet-800">${d.peakHour}</p>
                </div>
            </div>
            <h4 class="font-semibold text-slate-700 mb-3 text-sm">Receita Estimada - Últimos 6 Meses</h4>
            <div class="space-y-2">
                ${(d.monthlyData||[]).map(m => `
                    <div class="flex items-center gap-3">
                        <span class="text-xs text-slate-500 w-14">${m.label}</span>
                        <div class="flex-1 bg-slate-100 rounded-full h-4 overflow-hidden">
                            <div class="h-full bg-emerald-500 rounded-full transition-all" style="width:${Math.min(100,Math.round((m.receitaEstimada||0)/Math.max(...(d.monthlyData||[{receitaEstimada:1}]).map(x=>x.receitaEstimada||1))*100))}%"></div>
                        </div>
                        <span class="text-xs font-semibold text-slate-700 w-24 text-right">R$ ${(m.receitaEstimada||0).toLocaleString('pt-BR')}</span>
                    </div>
                `).join('')}
            </div>
        `;
    } catch(e) { box.innerHTML = '<p class="text-red-400 text-sm">Erro ao carregar dados.</p>'; }
}

async function loadConversaoPanel() {
    const box = document.getElementById('conversao-panel');
    if (!box) return;
    try {
        const r = await fetch('/api/modules/conversao/abandonados', { headers: getApiHeaders() });
        const d = await r.json().catch(() => ({}));
        // FIX: se 403 por feature bloqueada, não mostra erro  seção já está oculta pelo sistema
        if (r.status === 403 && d.locked) return;
        if (!r.ok) { box.innerHTML = '<p class="text-slate-400 text-sm">Módulo não ativo.</p>'; return; }
        if (!d.total) { box.innerHTML = '<p class="text-emerald-600 text-sm text-center py-4">Nenhum paciente abandonado no momento!</p>'; return; }
        box.innerHTML = `
            <p class="text-sm font-semibold text-slate-700 mb-3">${d.total} paciente(s) para reengajar</p>
            <div class="space-y-2">
                ${d.abandonados.slice(0,10).map(p => `
                    <div class="flex items-center justify-between p-3 bg-slate-50 rounded-lg">
                        <div>
                            <p class="text-sm font-medium text-slate-800">${p.name}</p>
                            <p class="text-xs text-slate-500">${p.phone}  Último contato: ${new Date(p.lastContact).toLocaleDateString('pt-BR')}</p>
                        </div>
                        <button onclick="sendReengagementMsg('${p.phone}')" class="text-xs bg-sky-500 hover:bg-sky-600 text-white px-3 py-1.5 rounded-lg font-medium transition-colors">
                            <i class="fa-brands fa-whatsapp mr-1"></i> Reengajar
                        </button>
                    </div>
                `).join('')}
            </div>`;
    } catch(e) {}
}

async function sendReengagementMsg(phone) {
    try {
        const r = await fetch('/api/whatsapp/send-message', {
            method: 'POST', headers: getApiHeaders(),
            body: JSON.stringify({ phone, message: 'Olá! Notei que nossa conversa ficou em aberto. Posso te ajudar a agendar uma consulta? Estamos aqui!' })
        });
        if (r.ok) showToast('success', 'Mensagem de reengajamento enviada!');
        else showToast('error', 'Erro ao enviar mensagem');
    } catch(e) { showToast('error', 'Erro ao enviar mensagem'); }
}

let financeSelectedPeriod = '30d';
let financeDashboardCache = null;
let financeCurrentPatientFinance = null;

function formatFinanceMoney(value) {
    return Number(value || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function getFinanceOutstandingValue(parcela) {
    const remaining = Number(parcela?.valor_restante ?? (Number(parcela?.valor || 0) - Number(parcela?.valor_pago || 0)));
    return Math.max(0, Math.round((remaining + Number.EPSILON) * 100) / 100);
}

function getFinancePeriodRange(period) {
    const now = new Date();
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    switch (period) {
        case 'today':
            break;
        case '7d':
            start.setDate(start.getDate() - 6);
            break;
        case '30d':
            start.setDate(start.getDate() - 29);
            break;
        case '3m':
            start.setMonth(start.getMonth() - 3);
            break;
        case '6m':
            start.setMonth(start.getMonth() - 6);
            break;
        default:
            start.setDate(start.getDate() - 29);
            break;
    }
    return { start, end: now };
}

function getFinancePeriodLabel(period) {
    switch (period) {
        case 'today':
            return 'Hoje';
        case '7d':
            return 'Últimos 7 dias';
        case '30d':
            return 'Últimos 30 dias';
        case '3m':
            return 'Últimos 3 meses';
        case '6m':
            return 'Últimos 6 meses';
        default:
            return 'Período atual';
    }
}

function parseAppointmentDateTime(appointment) {
    const rawDate = appointment?.date || '';
    const rawTime = appointment?.time || '00:00';
    if (!rawDate) return null;
    if (rawDate.includes('/')) {
        const [day, month, year] = rawDate.split('/').map(Number);
        if (!year || !month || !day) return null;
        const [hours, minutes] = rawTime.split(':').map(Number);
        return new Date(year, month - 1, day, hours || 0, minutes || 0);
    }
    if (rawDate.includes('-')) {
        const [year, month, day] = rawDate.split('-').map(Number);
        if (!year || !month || !day) return null;
        const [hours, minutes] = rawTime.split(':').map(Number);
        return new Date(year, month - 1, day, hours || 0, minutes || 0);
    }
    const parsed = new Date(rawDate);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function computeServicePricingSummary(period) {
    const { start, end } = getFinancePeriodRange(period);
    const serviceMap = new Map();
    const serviceById = new Map();
    sanitizeServicesList(clinicConfig.services).forEach((service) => {
        serviceMap.set(String(service.name || '').toLowerCase(), service);
        if (service.id) serviceById.set(String(service.id), service);
    });

    const completedStatuses = new Set(['realizado', 'realizada', 'concluido', 'concluído', 'finalizado', 'finalizada', 'atendido', 'atendida']);
    let totalRevenue = 0;
    let totalCount = 0;
    let missingPrice = 0;
    const topMap = new Map();

    (appointments || []).forEach((apt) => {
        const status = String(apt?.status || '').toLowerCase();
        if (!completedStatuses.has(status)) return;
        const appointmentDate = parseAppointmentDateTime(apt);
        if (!appointmentDate || appointmentDate < start || appointmentDate > end) return;
        const serviceId = String(apt?.procedureId || apt?.serviceId || apt?.procedimento_id || apt?.procedimentoId || '').trim();
        let procedureName = String(apt?.procedure || apt?.service || apt?.procedimento || '').trim();
        const fallbackService = serviceId ? serviceById.get(serviceId) : null;
        if (!procedureName && fallbackService?.name) {
            procedureName = String(fallbackService.name);
        }
        if (!procedureName) return;
        const key = procedureName.toLowerCase();
        const service = fallbackService || serviceMap.get(key);
        const price = normalizeServicePrice(service?.price ?? apt?.price ?? apt?.valor ?? apt?.valor_total);
        totalCount += 1;
        if (price > 0) {
            totalRevenue += price;
        } else {
            missingPrice += 1;
        }

        const prev = topMap.get(key) || { name: procedureName, count: 0, revenue: 0 };
        prev.count += 1;
        prev.revenue += price || 0;
        topMap.set(key, prev);
    });

    const top = Array.from(topMap.values())
        .sort((a, b) => (b.revenue - a.revenue) || (b.count - a.count))
        .slice(0, 5);

    return { totalRevenue, totalCount, missingPrice, top };
}

function renderServicePricingSummary(period) {
    const summary = computeServicePricingSummary(period);
    const revenueEl = document.getElementById('finance-services-revenue');
    const countEl = document.getElementById('finance-services-count');
    const missingEl = document.getElementById('finance-services-missing');
    const topEl = document.getElementById('finance-services-top');
    const periodEl = document.getElementById('finance-services-period');

    if (periodEl) periodEl.textContent = getFinancePeriodLabel(period);
    if (revenueEl) revenueEl.textContent = formatFinanceMoney(summary.totalRevenue);
    if (countEl) countEl.textContent = String(summary.totalCount);
    if (missingEl) missingEl.textContent = String(summary.missingPrice);

    if (!topEl) return;
    if (!summary.top.length) {
        topEl.innerHTML = '<div class="rounded-xl border border-dashed border-slate-200 px-4 py-5 text-sm text-slate-400">Nenhum serviço realizado no período.</div>';
        return;
    }
    topEl.innerHTML = summary.top.map((item) => `
        <div class="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
            <div class="flex items-center justify-between gap-3">
                <div>
                    <p class="font-semibold text-slate-800">${escapeHtml(item.name)}</p>
                    <p class="text-xs text-slate-500 mt-1">${item.count} atendimentos</p>
                </div>
                <span class="text-sm font-semibold text-emerald-700">${formatFinanceMoney(item.revenue)}</span>
            </div>
        </div>
    `).join('');
}

function updateFinanceFilterButtons() {
    ['today', '7d', '30d', '3m', '6m'].forEach((key) => {
        const btn = document.getElementById(`finance-filter-${key}`);
        if (!btn) return;
        if (key === financeSelectedPeriod) {
            btn.classList.add('bg-white', 'text-slate-800', 'shadow-sm');
            btn.classList.remove('text-slate-600');
        } else {
            btn.classList.remove('bg-white', 'text-slate-800', 'shadow-sm');
            btn.classList.add('text-slate-600');
        }
    });
}

function renderFinanceDashboardSkeleton() {
    const bodyIds = ['finance-upcoming-body', 'finance-overdue-body', 'finance-transactions-body'];
    bodyIds.forEach((id) => {
        const tbody = document.getElementById(id);
        if (!tbody) return;
        tbody.innerHTML = `
            <tr><td class="px-5 py-5"><div class="skeleton h-4 w-full rounded bg-slate-200"></div></td></tr>
            <tr><td class="px-5 py-5"><div class="skeleton h-4 w-4/5 rounded bg-slate-200"></div></td></tr>
            <tr><td class="px-5 py-5"><div class="skeleton h-4 w-3/5 rounded bg-slate-200"></div></td></tr>
        `;
    });
}

function renderFinanceListRows(rows, kind) {
    if (!Array.isArray(rows) || !rows.length) {
        return '<tr><td class="px-5 py-6 text-slate-400">Nenhum registro para este período.</td></tr>';
    }

    return rows.map((row) => {
        if (kind === 'transaction') {
            const tone = row.tipo === 'despesa' ? 'amber' : 'emerald';
            return `
                <tr>
                    <td class="px-5 py-4 border-b border-slate-100">
                        <div class="flex items-start justify-between gap-3">
                            <div>
                                <p class="font-semibold text-slate-800">${row.descricao || row.tipo}</p>
                                <p class="text-xs text-slate-500 mt-1">${new Date(row.data).toLocaleString('pt-BR')}</p>
                            </div>
                            <div class="text-right">
                                <p class="font-semibold text-${tone}-700">${formatFinanceMoney(row.valor)}</p>
                                <p class="text-[11px] uppercase tracking-wide text-slate-400 mt-1">${row.status || '-'}</p>
                            </div>
                        </div>
                    </td>
                </tr>
            `;
        }

        const patientName = row.patientName || row.paciente || 'Paciente';
        const dueDate = row.vencimento ? new Date(row.vencimento).toLocaleDateString('pt-BR') : '-';
        const actionButtons = getCurrentActorRole() === 'dentista' ?
            ''
            : `
                <div class="flex items-center gap-2 mt-2">
                    <button data-parcela-pay="${row.id}" onclick="openFinancePaymentModal('${row.id}')" class="text-xs font-semibold text-emerald-700 hover:text-emerald-800">Receber</button>
                    <button onclick="notifyFinanceParcela('${row.id}')" class="text-xs font-semibold text-sky-700 hover:text-sky-800">WhatsApp</button>
                </div>
            `;
        return `
            <tr data-parcela-id="${row.id}" class="${String(row.status) === 'pago' ? 'parcela--paga' : ''}">
                <td class="px-5 py-4 border-b border-slate-100">
                    <div class="flex items-start justify-between gap-3">
                        <div>
                            <p class="font-semibold text-slate-800">${patientName}</p>
                            <p class="text-xs text-slate-500 mt-1">${row.numero === 0 ? 'Entrada' : `Parcela ${row.numero || '-'}`}  ${dueDate}</p>
                            ${actionButtons}
                        </div>
                        <div class="text-right">
                            <p class="font-semibold text-slate-800">${formatFinanceMoney(getFinanceOutstandingValue(row))}</p>
                            <p class="parcela-status text-[11px] uppercase tracking-wide ${String(row.status) === 'atrasado' ? 'text-rose-500' : 'text-slate-400'} mt-1">${row.status || '-'}</p>
                        </div>
                    </div>
                </td>
            </tr>
        `;
    }).join('');
}

function renderFinanceByDentist(rows) {
    const container = document.getElementById('finance-by-dentist');
    if (!container) return;
    if (!Array.isArray(rows) || !rows.length) {
        container.innerHTML = '<div class="rounded-xl border border-dashed border-slate-200 px-4 py-5 text-sm text-slate-400">Sem dados financeiros por dentista.</div>';
        return;
    }
    container.innerHTML = rows.map((row) => `
        <div class="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-4">
            <div class="flex items-center justify-between gap-3">
                <div>
                    <p class="font-semibold text-slate-800">${row.dentista || 'Sem dentista'}</p>
                    <p class="text-xs text-slate-500 mt-1">Recebido ${formatFinanceMoney(row.recebido)}  Em aberto ${formatFinanceMoney(row.aberto)}</p>
                </div>
                <span class="inline-flex items-center rounded-full bg-white border border-slate-200 px-3 py-1 text-xs font-semibold text-slate-600">
                    ${formatFinanceMoney(row.recebido)}
                </span>
            </div>
        </div>
    `).join('');
}

function renderFinanceDashboard(data) {
    financeDashboardCache = data || null;
    const cards = data?.cards || {};
    const setText = (id, value) => {
        const el = document.getElementById(id);
        if (el) el.textContent = formatFinanceMoney(value);
    };
    setText('finance-card-revenue', cards.receitaPeriodo || 0);
    setText('finance-card-expense', cards.despesaPeriodo || 0);
    setText('finance-card-profit', cards.lucroPeriodo || 0);
    setText('finance-card-open', cards.totalAReceber || 0);
    setText('finance-card-overdue', cards.totalEmAtraso || 0);
    setText('finance-card-cash', cards.caixaDoDia || 0);

    const upcoming = Array.isArray(data?.vencimentosProximos) ? data.vencimentosProximos : [];
    const overdue = Array.isArray(data?.parcelasAtrasadas) ? data.parcelasAtrasadas : [];
    const transactions = Array.isArray(data?.ultimasTransacoes) ? data.ultimasTransacoes : [];

    const upcomingBody = document.getElementById('finance-upcoming-body');
    const overdueBody = document.getElementById('finance-overdue-body');
    const transactionsBody = document.getElementById('finance-transactions-body');
    if (upcomingBody) upcomingBody.innerHTML = renderFinanceListRows(upcoming, 'parcel');
    if (overdueBody) overdueBody.innerHTML = renderFinanceListRows(overdue, 'parcel');
    if (transactionsBody) transactionsBody.innerHTML = renderFinanceListRows(transactions, 'transaction');

    const setCount = (id, value) => {
        const el = document.getElementById(id);
        if (el) el.textContent = `${value} itens`;
    };
    setCount('finance-upcoming-count', upcoming.length);
    setCount('finance-overdue-count', overdue.length);
    setCount('finance-transactions-count', transactions.length);
    renderFinanceByDentist(data?.receitaPorDentista || []);
}

// === ESTOQUE ===
function formatStockQuantity(value) {
    const num = Number(value || 0);
    if (!Number.isFinite(num)) return '0';
    return num.toLocaleString('pt-BR');
}

function formatStockDate(value) {
    if (!value) return '-';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '-';
    return date.toLocaleDateString('pt-BR');
}

function canManageStock() {
    const role = getCurrentActorRole();
    return role === 'chefe' || role === 'super_admin';
}

function getStockProductLabel(product) {
    if (!product) return 'Produto';
    return `${product.name || 'Produto'}${product.sku ? ` (${product.sku})` : ''}`;
}

function buildStockSelectOptions(rows, selectedValue, placeholder, labelFn) {
    const safeRows = Array.isArray(rows) ? rows : [];
    const base = placeholder ? `<option value="">${escapeHtml(placeholder)}</option>` : '';
    return base + safeRows.map((row) => {
        const id = String(row.id || row._id || '');
        const label = labelFn ? labelFn(row) : (row.name || row.label || row.sku || row.id || '');
        return `<option value="${escapeHtml(id)}" ${selectedValue && String(selectedValue) === id ? 'selected' : ''}>${escapeHtml(label)}</option>`;
    }).join('');
}

function refreshStockSelectOptions() {
    const productOptions = buildStockSelectOptions(stockState.products, '', 'Selecione um produto', getStockProductLabel);
    const locationOptions = buildStockSelectOptions(stockState.locations, '', 'Selecione um local', (row) => row.name || 'Local');
    const supplierOptions = buildStockSelectOptions(stockState.suppliers, '', 'Sem fornecedor', (row) => row.name || 'Fornecedor');
    const poOptions = buildStockSelectOptions(stockState.purchaseOrders, '', 'Selecione um pedido', (row) => {
        const supplier = stockState.suppliers.find((s) => String(s.id) === String(row.supplier_id));
        return `${row.id || ''}${supplier ? ` - ${supplier.name}` : ''}`;
    });

    const setHtml = (id, html) => {
        const el = document.getElementById(id);
        if (el) el.innerHTML = html;
    };
    setHtml('stock-product-location', locationOptions);
    setHtml('stock-movement-product', productOptions);
    setHtml('stock-movement-location', locationOptions);
    setHtml('stock-transfer-product', productOptions);
    setHtml('stock-transfer-from', locationOptions);
    setHtml('stock-transfer-to', locationOptions);
    setHtml('stock-po-supplier', supplierOptions);
    setHtml('stock-po-receive-id', poOptions);
    setHtml('stock-po-receive-location', locationOptions);
}

const STOCK_PAGE_SIZES = {
    products: 8,
    movements: 10,
    orders: 8
};

function getStockTabStorageKey() {
    return 'estoque_aba_ativa';
}

function getStoredStockTab() {
    const stored = localStorage.getItem(getStockTabStorageKey());
    const allowed = new Set(['products', 'movements', 'suppliers', 'orders', 'locations', 'reports']);
    return allowed.has(stored) ? stored : 'products';
}

function setStockActiveTab(tabId, options = {}) {
    if (!tabId) return;
    stockUiState.activeTab = tabId;
    localStorage.setItem(getStockTabStorageKey(), tabId);
    document.querySelectorAll('.stock-tab-btn').forEach((btn) => {
        const isActive = btn.dataset.stockTab === tabId;
        btn.classList.toggle('text-sky-600', isActive);
        btn.classList.toggle('border-sky-600', isActive);
        btn.classList.toggle('text-slate-500', !isActive);
        btn.classList.toggle('border-transparent', !isActive);
    });
    document.querySelectorAll('.stock-tab-panel').forEach((panel) => {
        panel.classList.toggle('hidden', panel.id !== `stock-tab-${tabId}`);
    });
    const select = document.getElementById('stock-tab-select');
    if (select) select.value = tabId;
    if (options.resetPage) {
        stockUiState.pages.products = 1;
        stockUiState.pages.movements = 1;
        stockUiState.pages.orders = 1;
    }
    renderStockActiveTab();
}

function initStockTabs() {
    if (stockUiReady) return;
    stockUiReady = true;
    document.querySelectorAll('.stock-tab-btn').forEach((btn) => {
        btn.addEventListener('click', () => setStockActiveTab(btn.dataset.stockTab));
    });
    const select = document.getElementById('stock-tab-select');
    if (select) {
        select.addEventListener('change', (event) => setStockActiveTab(event.target.value));
    }
    const bindInput = (id, handler, evt = 'input') => {
        const el = document.getElementById(id);
        if (!el) return;
        el.addEventListener(evt, handler);
    };
    bindInput('stock-products-search', () => {
        const el = document.getElementById('stock-products-search');
        stockUiState.filters.products.search = el?.value || '';
        stockUiState.pages.products = 1;
        renderStockProductsTab();
    });
    bindInput('stock-products-category', () => {
        const el = document.getElementById('stock-products-category');
        stockUiState.filters.products.category = el?.value || '';
        stockUiState.pages.products = 1;
        renderStockProductsTab();
    }, 'change');
    bindInput('stock-products-status', () => {
        const el = document.getElementById('stock-products-status');
        stockUiState.filters.products.status = el?.value || '';
        stockUiState.pages.products = 1;
        renderStockProductsTab();
    }, 'change');
    bindInput('stock-movements-search', () => {
        const el = document.getElementById('stock-movements-search');
        stockUiState.filters.movements.search = el?.value || '';
        stockUiState.pages.movements = 1;
        renderStockMovementsTab();
    });
    bindInput('stock-movements-type', () => {
        const el = document.getElementById('stock-movements-type');
        stockUiState.filters.movements.type = el?.value || '';
        stockUiState.pages.movements = 1;
        renderStockMovementsTab();
    }, 'change');
    bindInput('stock-movements-period', () => {
        const el = document.getElementById('stock-movements-period');
        stockUiState.filters.movements.period = el?.value || 'mes';
        stockUiState.pages.movements = 1;
        renderStockMovementsTab();
    }, 'change');
    bindInput('stock-suppliers-search', () => {
        const el = document.getElementById('stock-suppliers-search');
        stockUiState.filters.suppliers.search = el?.value || '';
        renderStockSuppliersTab();
    });
    bindInput('stock-po-search', () => {
        const el = document.getElementById('stock-po-search');
        stockUiState.filters.orders.search = el?.value || '';
        stockUiState.pages.orders = 1;
        renderStockOrdersTab();
    });
    bindInput('stock-po-status', () => {
        const el = document.getElementById('stock-po-status');
        stockUiState.filters.orders.status = el?.value || '';
        stockUiState.pages.orders = 1;
        renderStockOrdersTab();
    }, 'change');
    bindInput('stock-po-period', () => {
        const el = document.getElementById('stock-po-period');
        stockUiState.filters.orders.period = el?.value || 'mes';
        stockUiState.pages.orders = 1;
        renderStockOrdersTab();
    }, 'change');
    bindInput('stock-report-period', () => {
        const el = document.getElementById('stock-report-period');
        stockUiState.filters.reports.period = el?.value || '30d';
        renderStockReportsTab();
    }, 'change');
    bindInput('stock-report-product', () => {
        const el = document.getElementById('stock-report-product');
        stockUiState.filters.reports.productId = el?.value || '';
        renderStockReportsTab();
    }, 'change');

    const productsPrev = document.getElementById('stock-products-prev');
    const productsNext = document.getElementById('stock-products-next');
    if (productsPrev) productsPrev.addEventListener('click', () => changeStockPage('products', -1));
    if (productsNext) productsNext.addEventListener('click', () => changeStockPage('products', 1));
    const movementsPrev = document.getElementById('stock-movements-prev');
    const movementsNext = document.getElementById('stock-movements-next');
    if (movementsPrev) movementsPrev.addEventListener('click', () => changeStockPage('movements', -1));
    if (movementsNext) movementsNext.addEventListener('click', () => changeStockPage('movements', 1));
    const ordersPrev = document.getElementById('stock-po-prev');
    const ordersNext = document.getElementById('stock-po-next');
    if (ordersPrev) ordersPrev.addEventListener('click', () => changeStockPage('orders', -1));
    if (ordersNext) ordersNext.addEventListener('click', () => changeStockPage('orders', 1));

    const productsBody = document.getElementById('stock-products-body');
    if (productsBody && !productsBody.dataset.bound) {
        productsBody.addEventListener('click', handleStockProductRowClick);
        productsBody.dataset.bound = '1';
    }
    const ordersBody = document.getElementById('stock-po-body');
    if (ordersBody && !ordersBody.dataset.bound) {
        ordersBody.addEventListener('click', handleStockOrderRowClick);
        ordersBody.dataset.bound = '1';
    }

    const kpiProducts = document.getElementById('stock-kpi-products');
    if (kpiProducts) kpiProducts.addEventListener('click', () => setStockActiveTab('products', { resetPage: true }));
    const kpiBelow = document.getElementById('stock-kpi-below');
    if (kpiBelow) {
        kpiBelow.addEventListener('click', () => {
            stockUiState.filters.products.status = 'below';
            syncStockProductFiltersUI();
            setStockActiveTab('products', { resetPage: true });
        });
    }
    const kpiExpiry = document.getElementById('stock-kpi-expiry');
    if (kpiExpiry) {
        kpiExpiry.addEventListener('click', () => {
            stockUiState.filters.products.status = 'expiry';
            syncStockProductFiltersUI();
            setStockActiveTab('products', { resetPage: true });
        });
    }
    const kpiOrders = document.getElementById('stock-kpi-orders');
    if (kpiOrders) kpiOrders.addEventListener('click', () => setStockActiveTab('orders', { resetPage: true }));

    setStockActiveTab(getStoredStockTab());
}

function syncStockProductFiltersUI() {
    const statusEl = document.getElementById('stock-products-status');
    if (statusEl) statusEl.value = stockUiState.filters.products.status || '';
}

function updateStockFilterBadge(id, active) {
    const badge = document.getElementById(id);
    if (!badge) return;
    badge.textContent = '1';
    badge.classList.toggle('hidden', !active);
}

function updateStockFilterBadges() {
    updateStockFilterBadge('stock-products-category-badge', !!stockUiState.filters.products.category);
    updateStockFilterBadge('stock-products-status-badge', !!stockUiState.filters.products.status);
    updateStockFilterBadge('stock-movements-type-badge', !!stockUiState.filters.movements.type);
    updateStockFilterBadge('stock-movements-period-badge', stockUiState.filters.movements.period !== 'mes');
    updateStockFilterBadge('stock-po-status-badge', !!stockUiState.filters.orders.status);
    updateStockFilterBadge('stock-po-period-badge', stockUiState.filters.orders.period !== 'mes');
}

function changeStockPage(section, delta) {
    if (!stockUiState.pages[section]) return;
    stockUiState.pages[section] = Math.max(1, stockUiState.pages[section] + delta);
    renderStockActiveTab();
}

function renderStockActiveTab() {
    switch (stockUiState.activeTab) {
        case 'products':
            renderStockProductsTab();
            break;
        case 'movements':
            renderStockMovementsTab();
            break;
        case 'suppliers':
            renderStockSuppliersTab();
            break;
        case 'orders':
            renderStockOrdersTab();
            break;
        case 'locations':
            renderStockLocationsTab();
            break;
        case 'reports':
            renderStockReportsTab();
            break;
    }
}

function getStockPeriodStart(period) {
    const now = new Date();
    switch (period) {
        case 'hoje':
            return new Date(now.getFullYear(), now.getMonth(), now.getDate());
        case 'semana':
            return new Date(now.getTime() - 7 * 86400000);
        case '30d':
            return new Date(now.getTime() - 30 * 86400000);
        case '90d':
            return new Date(now.getTime() - 90 * 86400000);
        case 'mes':
        default:
            return new Date(now.getFullYear(), now.getMonth(), 1);
    }
}

function paginateRows(rows, page, perPage) {
    const total = rows.length;
    const pages = Math.max(1, Math.ceil(total / perPage));
    const safePage = Math.min(Math.max(page, 1), pages);
    const start = (safePage - 1) * perPage;
    return {
        page: safePage,
        pages,
        total,
        data: rows.slice(start, start + perPage)
    };
}

function normalizeStockSearch(value) {
    return String(value || '').trim().toLowerCase();
}

function getStockProductTotal(product) {
    if (!product) return 0;
    if (Number.isFinite(Number(product.total_qty))) return Number(product.total_qty);
    return Number(stockState.totalsByProduct[String(product.id)] || 0);
}

function getStockExpiryInfo(productId) {
    const product = stockState.products.find((row) => String(row.id) === String(productId));
    if (product && product.expiry_tracking === false) {
        return { status: 'none', label: 'Sem validade', badge: 'bg-slate-100 text-slate-500', dateLabel: '-' };
    }
    const lots = (stockState.lots || []).filter((lot) => String(lot.product_id) === String(productId) && lot.expiry_date);
    if (!lots.length) {
        return { status: 'none', label: 'Sem validade', badge: 'bg-slate-100 text-slate-500', dateLabel: '-' };
    }
    const earliest = lots.reduce((min, lot) => {
        const time = new Date(lot.expiry_date).getTime();
        if (!Number.isFinite(time)) return min;
        return time < min ? time : min;
    }, Number.POSITIVE_INFINITY);
    const dateLabel = Number.isFinite(earliest) ? formatStockDate(earliest) : '-';
    const now = Date.now();
    const soon = now + 30 * 86400000;
    if (Number.isFinite(earliest) && earliest < now) {
        return { status: 'expired', label: 'Vencido', badge: 'bg-rose-100 text-rose-700', dateLabel };
    }
    if (Number.isFinite(earliest) && earliest <= soon) {
        return { status: 'soon', label: '30 dias', badge: 'bg-amber-100 text-amber-700', dateLabel };
    }
    return { status: 'ok', label: 'OK', badge: 'bg-emerald-100 text-emerald-700', dateLabel };
}

function getStockLocationLabel(productId) {
    const lots = (stockState.lots || []).filter((lot) => String(lot.product_id) === String(productId) && Number(lot.quantity || 0) > 0);
    if (!lots.length) return '-';
    const locationMap = new Map(stockState.locations.map((loc) => [String(loc.id), loc]));
    const names = [...new Set(lots.map((lot) => locationMap.get(String(lot.location_id))?.name || 'Local'))];
    if (!names.length) return '-';
    if (names.length === 1) return names[0];
    return `${names[0]} +${names.length - 1}`;
}

function filterStockProducts() {
    const search = normalizeStockSearch(stockUiState.filters.products.search);
    const category = normalizeStockSearch(stockUiState.filters.products.category);
    const status = stockUiState.filters.products.status;
    const locationId = stockUiState.filters.products.location;
    return (stockState.products || []).filter((product) => {
        const total = getStockProductTotal(product);
        const matchesSearch = !search || normalizeStockSearch(product.name).includes(search) || normalizeStockSearch(product.sku).includes(search) || normalizeStockSearch(product.category).includes(search);
        if (!matchesSearch) return false;
        if (category && normalizeStockSearch(product.category) !== category) return false;
        if (locationId) {
            const hasLocation = (stockState.lots || []).some((lot) => String(lot.product_id) === String(product.id) && String(lot.location_id) === String(locationId) && Number(lot.quantity || 0) > 0);
            if (!hasLocation) return false;
        }
        if (status === 'below') {
            const reorder = Number(product.reorder_point || 0);
            if (!(reorder > 0 && total <= reorder)) return false;
        }
        if (status === 'out' && total !== 0) return false;
        if (status === 'expiry') {
            const expiry = getStockExpiryInfo(product.id);
            if (expiry.status !== 'expired' && expiry.status !== 'soon') return false;
        }
        return true;
    });
}

function filterStockMovements() {
    const search = normalizeStockSearch(stockUiState.filters.movements.search);
    const type = stockUiState.filters.movements.type;
    const periodStart = getStockPeriodStart(stockUiState.filters.movements.period);
    const productMap = new Map(stockState.products.map((p) => [String(p.id), p]));
    return (stockState.movements || []).filter((row) => {
        const created = new Date(row.created_at || row.createdAt || 0);
        if (Number.isFinite(periodStart.getTime()) && created < periodStart) return false;
        if (type && String(row.type || '').toLowerCase() !== type) return false;
        if (stockUiState.filters.movements.productId && String(row.product_id) !== String(stockUiState.filters.movements.productId)) return false;
        if (search) {
            const product = productMap.get(String(row.product_id));
            const label = normalizeStockSearch(product?.name || '');
            if (!label.includes(search)) return false;
        }
        return true;
    });
}

function filterStockOrders() {
    const search = normalizeStockSearch(stockUiState.filters.orders.search);
    const status = stockUiState.filters.orders.status;
    const periodStart = getStockPeriodStart(stockUiState.filters.orders.period);
    const supplierMap = new Map(stockState.suppliers.map((s) => [String(s.id), s]));
    const productMap = new Map(stockState.products.map((p) => [String(p.id), p]));
    return (stockState.purchaseOrders || []).filter((row) => {
        const created = new Date(row.created_at || row.createdAt || 0);
        if (Number.isFinite(periodStart.getTime()) && stockUiState.filters.orders.period !== 'all' && created < periodStart) return false;
        if (status && String(row.status || '').toLowerCase() !== status) return false;
        if (stockUiState.filters.orders.supplierId && String(row.supplier_id) !== String(stockUiState.filters.orders.supplierId)) return false;
        if (search) {
            const supplier = supplierMap.get(String(row.supplier_id));
            const supplierName = normalizeStockSearch(supplier?.name || '');
            const itemMatch = (row.items || []).some((item) => normalizeStockSearch(productMap.get(String(item.product_id))?.name || '').includes(search));
            if (!supplierName.includes(search) && !itemMatch) return false;
        }
        return true;
    });
}

function filterStockSuppliers() {
    const search = normalizeStockSearch(stockUiState.filters.suppliers.search);
    return (stockState.suppliers || []).filter((row) => {
        if (!search) return true;
        return normalizeStockSearch(row.name).includes(search) || normalizeStockSearch(row.email).includes(search) || normalizeStockSearch(row.phone).includes(search);
    });
}

function buildStockCategoryOptions() {
    const select = document.getElementById('stock-products-category');
    if (!select) return;
    const categories = [...new Set((stockState.products || []).map((row) => normalizeStockSearch(row.category || 'geral')).filter(Boolean))].sort();
    const options = ['<option value="">Categoria: Todas</option>'].concat(categories.map((cat) => `<option value="${escapeHtml(cat)}">${escapeHtml(cat)}</option>`));
    select.innerHTML = options.join('');
    select.value = stockUiState.filters.products.category || '';
}
function renderStockSummary({ productsCount, belowCount, expiryCount, ordersCount }) {
    const setValue = (id, value) => {
        const el = document.getElementById(id);
        if (el) el.textContent = String(value || 0);
    };
    setValue('stock-summary-products', productsCount);
    setValue('stock-summary-below', belowCount);
    setValue('stock-summary-expiry', expiryCount);
    setValue('stock-summary-orders', ordersCount);
}

function renderStockProductsTab() {
    updateStockFilterBadges();
    const rows = filterStockProducts();
    const result = paginateRows(rows, stockUiState.pages.products, STOCK_PAGE_SIZES.products);
    stockUiState.pages.products = result.page;
    const countEl = document.getElementById('stock-products-count');
    if (countEl) countEl.textContent = `${result.total} itens`;
    renderStockProductsTable(result.data);
    const info = document.getElementById('stock-products-pagination-info');
    if (info) info.textContent = `Mostrando ${result.data.length} de ${result.total}`;
    const prev = document.getElementById('stock-products-prev');
    const next = document.getElementById('stock-products-next');
    if (prev) prev.disabled = result.page <= 1;
    if (next) next.disabled = result.page >= result.pages;
}

function renderStockProductsTable(items) {
    const tbody = document.getElementById('stock-products-body');
    if (!tbody) return;
    const rows = Array.isArray(items) ? items : [];
    if (!rows.length) {
        tbody.innerHTML = '<tr><td colspan="8" class="px-6 py-10 text-center text-slate-500"><div class="flex flex-col items-center gap-3"><div class="h-12 w-12 rounded-full bg-slate-100 text-slate-400 flex items-center justify-center"><i class="fa-solid fa-box-open"></i></div><p>Nenhum produto cadastrado.</p><button onclick="openStockProductModal()" class="stock-manage-only h-9 px-4 rounded-xl bg-sky-600 text-white hover:bg-sky-700 text-sm font-semibold">Cadastrar primeiro produto</button></div></td></tr>';
        return;
    }
    tbody.innerHTML = rows.map((item) => {
        const category = item.category || 'geral';
        const total = getStockProductTotal(item);
        const reorder = Number(item.reorder_point || 0);
        const needsReorder = reorder > 0 && total <= reorder;
        const isOut = total === 0;
        const stockBadge = isOut ? 'bg-rose-100 text-rose-700' : needsReorder ? 'bg-amber-100 text-amber-700' : 'bg-emerald-100 text-emerald-700';
        const stockLabel = isOut ? 'Sem estoque' : needsReorder ? 'Repor' : 'OK';
        const expiry = getStockExpiryInfo(item.id);
        const locationLabel = getStockLocationLabel(item.id);
        const expanded = stockUiState.expandedProducts.has(String(item.id));
        const movements = (stockState.movements || []).filter((mv) => String(mv.product_id) === String(item.id)).slice(0, 5);
        const movementList = movements.map((mv) => `
            <li class="flex items-center justify-between text-xs text-slate-600">
                <span>${escapeHtml(getStockMovementLabel(mv.type))} ? ${formatStockDate(mv.created_at || mv.createdAt)}</span>
                <span class="font-semibold">${formatStockQuantity(mv.qty || 0)}</span>
            </li>
        `).join('');
        return `
            <tr class="hover:bg-slate-50 cursor-pointer" data-product-id="${escapeHtml(String(item.id))}">
                <td class="px-4 md:px-6 py-4">
                    <p class="font-semibold text-slate-800">${escapeHtml(item.name || 'Produto')}</p>
                    ${item.description ? `<p class="text-xs text-slate-500 mt-1">${escapeHtml(item.description)}</p>` : ''}
                </td>
                <td class="px-4 md:px-6 py-4 text-slate-600">${escapeHtml(item.sku || '-')}</td>
                <td class="px-4 md:px-6 py-4 text-slate-600">${escapeHtml(category)}</td>
                <td class="px-4 md:px-6 py-4 text-right">
                    <div class="flex items-center justify-end gap-2">
                        <span class="inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-semibold ${stockBadge}">${stockLabel}</span>
                        <span class="text-slate-700 font-semibold">${formatStockQuantity(total)}</span>
                    </div>
                </td>
                <td class="px-4 md:px-6 py-4 text-right text-slate-600">${formatStockQuantity(reorder)}</td>
                <td class="px-4 md:px-6 py-4">
                    <div class="flex flex-col gap-1">
                        <span class="text-slate-700 text-xs">${expiry.dateLabel}</span>
                        <span class="inline-flex items-center w-fit rounded-full px-2.5 py-1 text-[11px] font-semibold ${expiry.badge}">${expiry.label}</span>
                    </div>
                </td>
                <td class="px-4 md:px-6 py-4 text-slate-600">${escapeHtml(locationLabel)}</td>
                <td class="px-4 md:px-6 py-4 text-right">
                    <div class="flex items-center justify-end gap-2">
                        <button data-row-action="1" onclick="openStockProductModal('${escapeHtml(String(item.id))}')" class="stock-manage-only h-8 px-3 rounded-lg border border-slate-300 text-slate-600 hover:bg-slate-50 text-xs font-semibold">Editar</button>
                        <button data-row-action="1" onclick="openStockMovementFromProduct('${escapeHtml(String(item.id))}')" class="stock-manage-only h-8 px-3 rounded-lg bg-slate-900 text-white hover:bg-slate-700 text-xs font-semibold">Movimentar</button>
                    </div>
                </td>
            </tr>
            ${expanded ? `
            <tr class="bg-slate-50" data-product-expand="${escapeHtml(String(item.id))}">
                <td colspan="8" class="px-4 md:px-6 py-4">
                    <div class="grid grid-cols-1 lg:grid-cols-[1.2fr_auto] gap-4 items-start">
                        <div>
                            <p class="text-xs uppercase tracking-wide text-slate-400 font-semibold mb-2">Últimas movimentações</p>
                            ${movementList ? `<ul class="space-y-2">${movementList}</ul>` : '<p class="text-xs text-slate-400">Sem movimentações recentes.</p>'}
                        </div>
                        <div class="flex items-center gap-2">
                            <button data-row-action="1" onclick="openStockMovementsForProduct('${escapeHtml(String(item.id))}')" class="h-9 px-3 rounded-lg border border-slate-300 text-slate-600 hover:bg-slate-50 text-xs font-semibold">Ver todas as movimentações</button>
                        </div>
                    </div>
                </td>
            </tr>
            ` : ''}
        `;
    }).join('');
}

function handleStockProductRowClick(event) {
    const action = event.target.closest('[data-row-action="1"]');
    if (action) return;
    const row = event.target.closest('tr[data-product-id]');
    if (!row) return;
    const id = row.getAttribute('data-product-id');
    if (!id) return;
    if (stockUiState.expandedProducts.has(id)) {
        stockUiState.expandedProducts.delete(id);
    } else {
        stockUiState.expandedProducts.add(id);
    }
    renderStockProductsTab();
}

function getStockMovementLabel(type) {
    const map = {
        in: 'Entrada',
        out: 'Saída',
        adjust: 'Ajuste',
        return: 'Devolução',
        loss: 'Perda',
        receive: 'Recebimento',
        transfer: 'Transferência'
    };
    return map[String(type || '').toLowerCase()] || 'Movimento';
}

function getStockMovementBadge(type) {
    const key = String(type || '').toLowerCase();
    const config = {
        in: { label: 'Entrada', cls: 'bg-emerald-100 text-emerald-700' },
        receive: { label: 'Recebimento', cls: 'bg-emerald-100 text-emerald-700' },
        return: { label: 'Devolução', cls: 'bg-amber-100 text-amber-700' },
        out: { label: 'Saída', cls: 'bg-rose-100 text-rose-700' },
        loss: { label: 'Perda', cls: 'bg-rose-100 text-rose-700' },
        transfer: { label: 'Transferência', cls: 'bg-sky-100 text-sky-700' },
        adjust: { label: 'Ajuste', cls: 'bg-slate-100 text-slate-600' }
    };
    return config[key] || { label: 'Movimento', cls: 'bg-slate-100 text-slate-600' };
}

function renderStockMovementsTab() {
    updateStockFilterBadges();
    const rows = filterStockMovements();
    const result = paginateRows(rows, stockUiState.pages.movements, STOCK_PAGE_SIZES.movements);
    stockUiState.pages.movements = result.page;
    renderStockMovementsTable(result.data, rows);
    const info = document.getElementById('stock-movements-pagination-info');
    if (info) info.textContent = `Mostrando ${result.data.length} de ${result.total}`;
    const prev = document.getElementById('stock-movements-prev');
    const next = document.getElementById('stock-movements-next');
    if (prev) prev.disabled = result.page <= 1;
    if (next) next.disabled = result.page >= result.pages;
}

function renderStockMovementsTable(rows, allRows = []) {
    const tbody = document.getElementById('stock-movements-body');
    const countEl = document.getElementById('stock-movements-count');
    if (!tbody) return;
    const list = Array.isArray(rows) ? rows : [];
    if (countEl) countEl.textContent = `${Array.isArray(allRows) ? allRows.length : list.length} registros`;
    if (!list.length) {
        tbody.innerHTML = '<tr><td colspan="8" class="px-6 py-8 text-center text-slate-500">Nenhuma movimentação registrada.</td></tr>';
        return;
    }
    const productMap = new Map(stockState.products.map((p) => [String(p.id), p]));
    const locationMap = new Map(stockState.locations.map((l) => [String(l.id), l]));
    tbody.innerHTML = list.map((row) => {
        const product = productMap.get(String(row.product_id));
        const badge = getStockMovementBadge(row.type);
        const from = row.location_from ? locationMap.get(String(row.location_from)) : null;
        const to = row.location_to ? locationMap.get(String(row.location_to)) : null;
        const mainLocation = row.location_id ? locationMap.get(String(row.location_id)) : null;
        const originLabel = from?.name || mainLocation?.name || '-';
        const destLabel = to?.name || (row.type === 'transfer' ? '-' : mainLocation?.name || '-');
        const responsible = row.user_name || row.user_id || '-';
        const note = row.reason_code || row.reference || row.notes || '-';
        return `
            <tr>
                <td class="px-4 md:px-6 py-3 text-slate-600">${formatStockDate(row.created_at || row.createdAt)}</td>
                <td class="px-4 md:px-6 py-3 text-slate-800">${escapeHtml(product?.name || 'Produto')}</td>
                <td class="px-4 md:px-6 py-3">
                    <span class="inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-semibold ${badge.cls}">${badge.label}</span>
                </td>
                <td class="px-4 md:px-6 py-3 text-right text-slate-700 font-semibold">${formatStockQuantity(row.qty || 0)}</td>
                <td class="px-4 md:px-6 py-3 text-slate-600">${escapeHtml(originLabel)}</td>
                <td class="px-4 md:px-6 py-3 text-slate-600">${escapeHtml(destLabel)}</td>
                <td class="px-4 md:px-6 py-3 text-slate-600">${escapeHtml(String(responsible))}</td>
                <td class="px-4 md:px-6 py-3 text-slate-500">${escapeHtml(String(note))}</td>
            </tr>
        `;
    }).join('');
    const totals = Array.isArray(allRows) ? allRows : list;
    const sumBy = (types) => totals.filter((row) => types.includes(String(row.type || '').toLowerCase()))
        .reduce((sum, row) => sum + Number(row.qty || 0), 0);
    const inTotal = sumBy(['in', 'receive', 'return']);
    const outTotal = sumBy(['out', 'loss']);
    const transferTotal = sumBy(['transfer']);
    const balance = inTotal - outTotal;
    const setSummary = (id, value) => {
        const el = document.getElementById(id);
        if (el) el.textContent = formatStockQuantity(value);
    };
    setSummary('stock-movements-in', inTotal);
    setSummary('stock-movements-out', outTotal);
    setSummary('stock-movements-transfer', transferTotal);
    setSummary('stock-movements-balance', balance);
}
function renderStockSuppliersTab() {
    const container = document.getElementById('stock-suppliers-cards');
    if (!container) return;
    const suppliers = filterStockSuppliers();
    if (!suppliers.length) {
        container.innerHTML = `
            <div class="col-span-full bg-slate-50 border border-dashed border-slate-200 rounded-2xl p-6 text-center text-sm text-slate-500">
                Nenhum fornecedor cadastrado.
                <div class="mt-3">
                    <button onclick="openStockSupplierModal()" class="stock-manage-only h-9 px-4 rounded-xl bg-sky-600 text-white hover:bg-sky-700 text-sm font-semibold">Cadastrar fornecedor</button>
                </div>
            </div>
        `;
        return;
    }
    const orders = stockState.purchaseOrders || [];
    container.innerHTML = suppliers.map((supplier) => {
        const supplierOrders = orders.filter((po) => String(po.supplier_id) === String(supplier.id));
        const productIds = new Set();
        supplierOrders.forEach((po) => (po.items || []).forEach((item) => productIds.add(String(item.product_id))));
        const lastOrder = supplierOrders.sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0))[0];
        const status = String(lastOrder?.status || '').toLowerCase();
        const statusLabel = status === 'received' ? 'Recebido' : status === 'partial' ? 'Parcial' : status ? 'Em aberto' : 'Sem pedidos';
        return `
            <div class="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm">
                <div class="flex items-start justify-between">
                    <div>
                        <h5 class="font-semibold text-slate-800">${escapeHtml(supplier.name || 'Fornecedor')}</h5>
                        <p class="text-xs text-slate-500 mt-1">${escapeHtml(supplier.phone || supplier.email || supplier.contact || '-')}</p>
                    </div>
                    <span class="inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-semibold bg-slate-100 text-slate-600">${productIds.size} produtos</span>
                </div>
                <div class="mt-3 text-xs text-slate-600 space-y-1">
                    <div>Lead time: ${formatStockQuantity(supplier.lead_time_days || 0)} dias</div>
                    <div>Último pedido: ${lastOrder ? formatStockDate(lastOrder.created_at || lastOrder.createdAt) : '-'}</div>
                    <div>Status: ${statusLabel}</div>
                </div>
                <div class="mt-4 flex items-center gap-2">
                    <button onclick="openStockOrdersForSupplier('${escapeHtml(String(supplier.id))}')" class="h-8 px-3 rounded-lg border border-slate-300 text-slate-600 hover:bg-slate-50 text-xs font-semibold">Ver pedidos</button>
                    <button onclick="stockFeatureComingSoon('Edição de fornecedor em breve.')" class="h-8 px-3 rounded-lg border border-slate-300 text-slate-400 text-xs font-semibold">Editar</button>
                    <button onclick="stockFeatureComingSoon('Exclusão de fornecedor em breve.')" class="h-8 px-3 rounded-lg border border-slate-300 text-slate-400 text-xs font-semibold">Excluir</button>
                </div>
            </div>
        `;
    }).join('');
}

function renderStockOrdersTab() {
    updateStockFilterBadges();
    const rows = filterStockOrders();
    const result = paginateRows(rows, stockUiState.pages.orders, STOCK_PAGE_SIZES.orders);
    stockUiState.pages.orders = result.page;
    const countEl = document.getElementById('stock-po-count');
    if (countEl) countEl.textContent = `${result.total} pedidos`;
    renderStockPurchaseOrdersTable(result.data);
    const info = document.getElementById('stock-po-pagination-info');
    if (info) info.textContent = `Mostrando ${result.data.length} de ${result.total}`;
    const prev = document.getElementById('stock-po-prev');
    const next = document.getElementById('stock-po-next');
    if (prev) prev.disabled = result.page <= 1;
    if (next) next.disabled = result.page >= result.pages;
    updateStockReorderBanner();
}

function renderStockPurchaseOrdersTable(rows) {
    const tbody = document.getElementById('stock-po-body');
    if (!tbody) return;
    const list = Array.isArray(rows) ? rows : [];
    if (!list.length) {
        tbody.innerHTML = '<tr><td colspan="7" class="px-6 py-10 text-center text-slate-500"><div class="flex flex-col items-center gap-3"><div class="h-12 w-12 rounded-full bg-slate-100 text-slate-400 flex items-center justify-center"><i class="fa-solid fa-cart-shopping"></i></div><p>Nenhum pedido cadastrado.</p><button onclick="openStockPurchaseOrderModal()" class="stock-manage-only h-9 px-4 rounded-xl bg-sky-600 text-white hover:bg-sky-700 text-sm font-semibold">Criar pedido</button></div></td></tr>';
        return;
    }
    const supplierMap = new Map(stockState.suppliers.map((s) => [String(s.id), s]));
    const productMap = new Map(stockState.products.map((p) => [String(p.id), p]));
    tbody.innerHTML = list.map((row) => {
        const supplier = supplierMap.get(String(row.supplier_id));
        const items = Array.isArray(row.items) ? row.items : [];
        const statusRaw = String(row.status || 'issued').toLowerCase();
        const statusLabel = statusRaw === 'received' ? 'Recebido' : statusRaw === 'partial' ? 'Recebido parcial' : statusRaw === 'draft' ? 'Rascunho' : statusRaw === 'canceled' ? 'Cancelado' : 'Enviado';
        const statusCls = statusRaw === 'received' ?
            'bg-emerald-100 text-emerald-700'
            : statusRaw === 'partial' ?
                'bg-amber-100 text-amber-700'
                : statusRaw === 'canceled' ?
                    'bg-rose-100 text-rose-700'
                    : 'bg-slate-100 text-slate-600';
        const totalValue = items.reduce((sum, item) => sum + Number(item.qty || 0) * Number(item.price || 0), 0);
        const expanded = stockUiState.expandedOrders.has(String(row.id));
        const itemsList = items.map((item) => {
            const product = productMap.get(String(item.product_id));
            return `<li class="flex items-center justify-between text-xs text-slate-600"><span>${escapeHtml(product?.name || 'Produto')}</span><span>${formatStockQuantity(item.qty || 0)}</span></li>`;
        }).join('');
        return `
            <tr class="hover:bg-slate-50 cursor-pointer" data-order-id="${escapeHtml(String(row.id))}">
                <td class="px-4 md:px-6 py-4 text-slate-600">${formatStockDate(row.created_at || row.createdAt)}</td>
                <td class="px-4 md:px-6 py-4 text-slate-800">${escapeHtml(supplier?.name || 'Sem fornecedor')}</td>
                <td class="px-4 md:px-6 py-4 text-slate-600">${items.length} itens</td>
                <td class="px-4 md:px-6 py-4 text-right text-slate-700 font-semibold">R$ ${totalValue.toFixed(2).replace('.', ',')}</td>
                <td class="px-4 md:px-6 py-4"><span class="inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-semibold ${statusCls}">${statusLabel}</span></td>
                <td class="px-4 md:px-6 py-4 text-slate-600">${formatStockDate(row.expected_arrival)}</td>
                <td class="px-4 md:px-6 py-4 text-right">
                    <div class="flex items-center justify-end gap-2">
                        <button data-row-action="1" onclick="toggleStockOrderDetails('${escapeHtml(String(row.id))}')" class="h-8 px-3 rounded-lg border border-slate-300 text-slate-600 hover:bg-slate-50 text-xs font-semibold">Ver detalhes</button>
                        ${statusRaw !== 'received' ?
                            `<button data-row-action="1" onclick="openStockPurchaseOrderReceiveModal('${escapeHtml(String(row.id))}')" class="stock-manage-only h-8 px-3 rounded-lg bg-slate-900 text-white hover:bg-slate-700 text-xs font-semibold">Receber</button>`
                            : '<span class="text-xs text-slate-400">OK</span>'}
                    </div>
                </td>
            </tr>
            ${expanded ? `
            <tr class="bg-slate-50" data-order-expand="${escapeHtml(String(row.id))}">
                <td colspan="7" class="px-4 md:px-6 py-4">
                    <div class="grid grid-cols-1 lg:grid-cols-[1.4fr_auto] gap-4 items-start">
                        <div>
                            <p class="text-xs uppercase tracking-wide text-slate-400 font-semibold mb-2">Itens do pedido</p>
                            ${itemsList ? `<ul class="space-y-2">${itemsList}</ul>` : '<p class="text-xs text-slate-400">Nenhum item informado.</p>'}
                        </div>
                        <div class="text-xs text-slate-500">
                            <p>Observações: ${escapeHtml(row.notes || '-')}</p>
                        </div>
                    </div>
                </td>
            </tr>
            ` : ''}
        `;
    }).join('');
}

function toggleStockOrderDetails(orderId) {
    if (!orderId) return;
    if (stockUiState.expandedOrders.has(orderId)) {
        stockUiState.expandedOrders.delete(orderId);
    } else {
        stockUiState.expandedOrders.add(orderId);
    }
    renderStockOrdersTab();
}

function handleStockOrderRowClick(event) {
    const action = event.target.closest('[data-row-action="1"]');
    if (action) return;
    const row = event.target.closest('tr[data-order-id]');
    if (!row) return;
    const id = row.getAttribute('data-order-id');
    toggleStockOrderDetails(id);
}

function renderStockLocationsTab() {
    const container = document.getElementById('stock-locations-cards');
    if (!container) return;
    const locations = Array.isArray(stockState.locations) ? stockState.locations : [];
    if (!locations.length) {
        container.innerHTML = `
            <div class="col-span-full bg-slate-50 border border-dashed border-slate-200 rounded-2xl p-6 text-center text-sm text-slate-500">
                Nenhum local cadastrado.
                <div class="mt-3">
                    <button onclick="openStockLocationModal()" class="stock-manage-only h-9 px-4 rounded-xl bg-sky-600 text-white hover:bg-sky-700 text-sm font-semibold">Cadastrar local</button>
                </div>
            </div>
        `;
        return;
    }
    const lots = stockState.lots || [];
    container.innerHTML = locations.map((loc) => {
        const locLots = lots.filter((lot) => String(lot.location_id) === String(loc.id));
        const qty = locLots.reduce((sum, lot) => sum + Number(lot.quantity || 0), 0);
        const capacity = Number(loc.capacity || loc.max_capacity || 0);
        const pct = capacity > 0 ? Math.min(100, Math.round((qty / capacity) * 100)) : 0;
        const uniqueProducts = new Set(locLots.map((lot) => String(lot.product_id))).size;
        return `
            <div class="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm">
                <div class="flex items-start justify-between">
                    <div>
                        <h5 class="font-semibold text-slate-800">${escapeHtml(loc.name || 'Local')}</h5>
                        <p class="text-xs text-slate-500 mt-1">${escapeHtml(loc.type || 'Local')}</p>
                    </div>
                    <span class="inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-semibold bg-slate-100 text-slate-600">${uniqueProducts} produtos</span>
                </div>
                <div class="mt-3 text-xs text-slate-600 space-y-1">
                    <div>Quantidade total: ${formatStockQuantity(qty)}</div>
                    <div>Capacidade: ${capacity ? formatStockQuantity(capacity) : 'Não informada'}</div>
                </div>
                <div class="mt-3">
                    <div class="h-2 rounded-full bg-slate-100">
                        <div class="h-2 rounded-full bg-sky-500" style="width:${pct}%"></div>
                    </div>
                    <p class="text-[11px] text-slate-400 mt-1">${capacity ? `${pct}% ocupado` : 'Capacidade não definida'}</p>
                </div>
                <div class="mt-4 flex items-center gap-2">
                    <button onclick="openStockLocationModal('${escapeHtml(String(loc.id))}')" class="stock-manage-only h-8 px-3 rounded-lg border border-slate-300 text-slate-600 hover:bg-slate-50 text-xs font-semibold">Editar</button>
                    <button onclick="openStockLocationProducts('${escapeHtml(String(loc.id))}')" class="h-8 px-3 rounded-lg border border-slate-300 text-slate-600 hover:bg-slate-50 text-xs font-semibold">Ver produtos</button>
                </div>
            </div>
        `;
    }).join('');
}

function openStockLocationProducts(locationId) {
    stockUiState.filters.products.location = locationId;
    stockUiState.filters.products.search = '';
    stockUiState.filters.products.status = '';
    stockUiState.filters.products.category = '';
    const searchInput = document.getElementById('stock-products-search');
    if (searchInput) searchInput.value = '';
    syncStockProductFiltersUI();
    buildStockCategoryOptions();
    setStockActiveTab('products', { resetPage: true });
    stockUiState.filters.products.location = locationId;
    setStockActiveTab('products', { resetPage: true });
    const location = stockState.locations.find((row) => String(row.id) === String(locationId));
    const title = document.getElementById('stock-location-products-title');
    if (title) title.textContent = location ? `Local: ${location.name}` : 'Local selecionado';
    const tbody = document.getElementById('stock-location-products-body');
    if (!tbody) return;
    const lots = (stockState.lots || []).filter((lot) => String(lot.location_id) === String(locationId));
    const grouped = lots.reduce((acc, lot) => {
        const key = String(lot.product_id);
        if (!acc[key]) acc[key] = { qty: 0, expiry: [] };
        acc[key].qty += Number(lot.quantity || 0);
        if (lot.expiry_date) acc[key].expiry.push(lot.expiry_date);
        return acc;
    }, {});
    const productMap = new Map(stockState.products.map((p) => [String(p.id), p]));
    const rows = Object.entries(grouped);
    if (!rows.length) {
        tbody.innerHTML = '<tr><td colspan="3" class="px-4 py-6 text-center text-slate-500">Nenhum produto neste local.</td></tr>';
    } else {
        tbody.innerHTML = rows.map(([productId, info]) => {
            const product = productMap.get(productId);
            const expiryDate = info.expiry.length ? formatStockDate(info.expiry.sort()[0]) : '-';
            return `
                <tr>
                    <td class="px-4 py-3 text-slate-700">${escapeHtml(product?.name || 'Produto')}</td>
                    <td class="px-4 py-3 text-right text-slate-700 font-semibold">${formatStockQuantity(info.qty)}</td>
                    <td class="px-4 py-3 text-slate-500">${expiryDate}</td>
                </tr>
            `;
        }).join('');
    }
    openModal('stock-location-products-modal');
}

function updateStockReorderBanner() {
    const banner = document.getElementById('stock-po-reorder-banner');
    if (!banner) return;
    const suggestions = stockState.reorderSuggestions || [];
    if (!suggestions.length) {
        banner.classList.add('hidden');
        return;
    }
    const text = document.getElementById('stock-po-reorder-text');
    if (text) text.textContent = `${suggestions.length} produtos precisam de reposição.`;
    banner.classList.remove('hidden');
}

function openStockAutoReorderModal() {
    const suggestions = stockState.reorderSuggestions || [];
    if (!suggestions.length) {
        showToast('info', 'Nenhuma sugestão de reposição.');
        return;
    }
    openStockPurchaseOrderModal();
    const container = document.getElementById('stock-po-items');
    if (container) container.innerHTML = '';
    suggestions.forEach((row) => addStockPoItemRow({ product_id: row.product_id, qty: row.recommended_qty }));
}

function openStockBelowReorder() {
    stockUiState.filters.products.status = 'below';
    stockUiState.filters.products.location = '';
    stockUiState.filters.products.search = '';
    stockUiState.filters.products.category = '';
    const searchInput = document.getElementById('stock-products-search');
    if (searchInput) searchInput.value = '';
    syncStockProductFiltersUI();
    buildStockCategoryOptions();
    setStockActiveTab('products', { resetPage: true });
    stockUiState.filters.products.status = 'below';
    syncStockProductFiltersUI();
    setStockActiveTab('products', { resetPage: true });
}

function openStockMovementsForProduct(productId) {
    stockUiState.filters.movements.productId = productId;
    stockUiState.filters.movements.search = '';
    const searchInput = document.getElementById('stock-movements-search');
    if (searchInput) searchInput.value = '';
    setStockActiveTab('movements', { resetPage: true });
}

function openStockMovementFromProduct(productId) {
    openStockMovementsForProduct(productId);
    openStockMovementModal(productId);
}

function openStockOrdersForSupplier(supplierId) {
    stockUiState.filters.orders.supplierId = supplierId;
    const supplier = stockState.suppliers.find((row) => String(row.id) === String(supplierId));
    const supplierName = supplier?.name || '';
    stockUiState.filters.orders.search = supplierName;
    const searchInput = document.getElementById('stock-po-search');
    if (searchInput) searchInput.value = supplierName;
    setStockActiveTab('orders', { resetPage: true });
}

function stockFeatureComingSoon(message) {
    showToast('warning', message || 'Funcionalidade em breve.');
}
function renderStockReportsTab() {
    const productSelect = document.getElementById('stock-report-product');
    if (productSelect) {
        const options = ['<option value="">Todos os produtos</option>'].concat((stockState.products || []).map((p) => `<option value="${escapeHtml(String(p.id))}">${escapeHtml(p.name || 'Produto')}</option>`));
        productSelect.innerHTML = options.join('');
        productSelect.value = stockUiState.filters.reports.productId || '';
    }
    const reportPeriod = stockUiState.filters.reports.period || '30d';
    const periodStart = getStockPeriodStart(reportPeriod);
    const movements = (stockState.movements || []).filter((mv) => new Date(mv.created_at || mv.createdAt || 0) >= periodStart);
    const outMovements = movements.filter((mv) => ['out', 'loss'].includes(String(mv.type || '').toLowerCase()));
    const consumption = outMovements.reduce((acc, mv) => {
        const key = String(mv.product_id || '');
        acc[key] = (acc[key] || 0) + Number(mv.qty || 0);
        return acc;
    }, {});
    const topProducts = Object.entries(consumption).sort((a, b) => b[1] - a[1]).slice(0, 10);
    const productMap = new Map(stockState.products.map((p) => [String(p.id), p]));
    const labels = topProducts.map(([id]) => productMap.get(String(id))?.name || 'Produto');
    const values = topProducts.map(([, qty]) => qty);
    renderStockConsumptionChart(labels, values);
    renderStockEvolutionChart(movements);
    renderStockReportTable(movements);
}

async function renderStockConsumptionChart(labels, values) {
    const canvasId = 'stock-report-consumption-chart';
    await ensureChartJsLoaded();
    const canvas = document.getElementById(canvasId);
    if (!canvas) return;
    if (stockCharts.consumption) {
        try { stockCharts.consumption.destroy(); } catch (_) {}
    }
    if (isChartJsAvailable()) {
        const ctx = canvas.getContext('2d');
        const theme = getDashboardChartTheme();
        applyChartDefaults();
        stockCharts.consumption = new Chart(ctx, {
            type: 'bar',
            data: {
                labels,
                datasets: [{
                    label: 'Consumo',
                    data: values,
                    backgroundColor: theme.dark ? '#38bdf8' : '#0ea5e9',
                    borderRadius: 8,
                    borderSkipped: false
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                animation: getDashboardChartAnimation(120),
                plugins: { legend: { display: false }, tooltip: getDashboardTooltipOptions(theme) },
                scales: getDashboardChartScales(theme, { hideXGrid: true })
            }
        });
    } else {
        drawFallbackBarChart(canvasId, labels, values, '#38bdf8');
    }
}

async function renderStockEvolutionChart(movements) {
    const canvasId = 'stock-report-evolution-chart';
    const productId = stockUiState.filters.reports.productId;
    const now = new Date();
    const days = stockUiState.filters.reports.period === '7d' ? 7 : stockUiState.filters.reports.period === '90d' ? 90 : 30;
    const labels = Array.from({ length: days }, (_, idx) => {
        const date = new Date(now.getTime() - (days - 1 - idx) * 86400000);
        return date.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
    });
    const net = Array(days).fill(0);
    movements.forEach((mv) => {
        if (productId && String(mv.product_id) !== String(productId)) return;
        const date = new Date(mv.created_at || mv.createdAt || 0);
        const diffDays = Math.floor((now - date) / 86400000);
        const index = days - 1 - diffDays;
        if (index < 0 || index >= days) return;
        const type = String(mv.type || '').toLowerCase();
        const qty = Number(mv.qty || 0);
        if (['in', 'receive', 'return'].includes(type)) net[index] += qty;
        else if (['out', 'loss'].includes(type)) net[index] -= qty;
        else if (type === 'adjust') net[index] += qty;
    });
    const values = net.reduce((acc, value) => {
        const prev = acc.length ? acc[acc.length - 1] : 0;
        acc.push(prev + value);
        return acc;
    }, []);
    await ensureChartJsLoaded();
    const canvas = document.getElementById(canvasId);
    if (!canvas) return;
    if (stockCharts.evolution) {
        try { stockCharts.evolution.destroy(); } catch (_) {}
    }
    if (isChartJsAvailable()) {
        const ctx = canvas.getContext('2d');
        const theme = getDashboardChartTheme();
        applyChartDefaults();
        stockCharts.evolution = new Chart(ctx, {
            type: 'line',
            data: {
                labels,
                datasets: [{
                    label: 'Evolução',
                    data: values,
                    borderColor: theme.dark ? '#38bdf8' : '#0ea5e9',
                    backgroundColor: theme.dark ? 'rgba(56, 189, 248, 0.12)' : 'rgba(14, 165, 233, 0.12)',
                    tension: 0.35,
                    borderWidth: 3,
                    pointRadius: 0,
                    pointHoverRadius: 4,
                    fill: true
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                animation: getDashboardChartAnimation(120),
                plugins: { legend: { display: false }, tooltip: getDashboardTooltipOptions(theme) },
                scales: getDashboardChartScales(theme, { hideXGrid: true })
            }
        });
    } else {
        drawFallbackLineChart(canvasId, labels, values, '#0ea5e9');
    }
}

function renderStockReportTable(movements) {
    const tbody = document.getElementById('stock-report-table');
    if (!tbody) return;
    const entries = movements.filter((mv) => ['in', 'receive', 'return'].includes(String(mv.type || '').toLowerCase()));
    const exits = movements.filter((mv) => ['out', 'loss'].includes(String(mv.type || '').toLowerCase()));
    const entryTotals = entries.reduce((acc, mv) => {
        const key = String(mv.product_id);
        acc[key] = (acc[key] || 0) + Number(mv.qty || 0);
        return acc;
    }, {});
    const exitTotals = exits.reduce((acc, mv) => {
        const key = String(mv.product_id);
        acc[key] = (acc[key] || 0) + Number(mv.qty || 0);
        return acc;
    }, {});
    const rows = (stockState.products || []).map((product) => {
        const id = String(product.id);
        const finalQty = getStockProductTotal(product);
        const inQty = entryTotals[id] || 0;
        const outQty = exitTotals[id] || 0;
        const initialQty = Math.max(0, finalQty - (inQty - outQty));
        const value = finalQty * Number(product.cost || 0);
        return {
            id,
            name: product.name || 'Produto',
            initialQty,
            inQty,
            outQty,
            finalQty,
            value
        };
    });
    stockState.reportRows = rows;
    if (!rows.length) {
        tbody.innerHTML = '<tr><td colspan="6" class="px-6 py-8 text-center text-slate-500">Nenhum dado encontrado.</td></tr>';
        return;
    }
    tbody.innerHTML = rows.map((row) => `
        <tr>
            <td class="px-4 md:px-6 py-3 text-slate-700">${escapeHtml(row.name)}</td>
            <td class="px-4 md:px-6 py-3 text-right text-slate-600">${formatStockQuantity(row.initialQty)}</td>
            <td class="px-4 md:px-6 py-3 text-right text-emerald-600 font-semibold">${formatStockQuantity(row.inQty)}</td>
            <td class="px-4 md:px-6 py-3 text-right text-rose-600 font-semibold">${formatStockQuantity(row.outQty)}</td>
            <td class="px-4 md:px-6 py-3 text-right text-slate-700 font-semibold">${formatStockQuantity(row.finalQty)}</td>
            <td class="px-4 md:px-6 py-3 text-right text-slate-700">R$ ${row.value.toFixed(2).replace('.', ',')}</td>
        </tr>
    `).join('');
}

function exportStockReportCsv() {
    const rows = stockState.reportRows || [];
    if (!rows.length) {
        showToast('info', 'Nenhum dado para exportar.');
        return;
    }
    const header = ['Produto', 'Estoque inicial', 'Entradas', 'Saídas', 'Estoque final', 'Valor em estoque'];
    const lines = [header.join(';')];
    rows.forEach((row) => {
        lines.push([row.name, row.initialQty, row.inQty, row.outQty, row.finalQty, row.value.toFixed(2)].join(';'));
    });
    const csvContent = '\uFEFF' + lines.join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `estoque-relatorio-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
}

function exportStockReportPdf() {
    const rows = stockState.reportRows || [];
    if (!rows.length) {
        showToast('info', 'Nenhum dado para exportar.');
        return;
    }
    const win = window.open('', '_blank');
    if (!win) return;
    const html = `
        <html>
        <head><title>Relatório de Estoque</title></head>
        <body>
            <h2>Relatório de Estoque</h2>
            <table border="1" cellpadding="6" cellspacing="0">
                <thead>
                    <tr>
                        <th>Produto</th>
                        <th>Estoque inicial</th>
                        <th>Entradas</th>
                        <th>Saídas</th>
                        <th>Estoque final</th>
                        <th>Valor em estoque</th>
                    </tr>
                </thead>
                <tbody>
                    ${rows.map((row) => `<tr><td>${escapeHtml(row.name)}</td><td>${row.initialQty}</td><td>${row.inQty}</td><td>${row.outQty}</td><td>${row.finalQty}</td><td>${row.value.toFixed(2)}</td></tr>`).join('')}
                </tbody>
            </table>
        </body>
        </html>
    `;
    win.document.write(html);
    win.document.close();
    win.focus();
    win.print();
}

function setStockLoadingState() {
    const setHtml = (id, html) => {
        const el = document.getElementById(id);
        if (el) el.innerHTML = html;
    };
    setHtml('stock-products-body', '<tr><td colspan="8" class="px-6 py-8 text-center text-slate-500">Carregando produtos...</td></tr>');
    setHtml('stock-movements-body', '<tr><td colspan="8" class="px-6 py-8 text-center text-slate-500">Carregando movimentações...</td></tr>');
    const suppliers = document.getElementById('stock-suppliers-cards');
    if (suppliers) suppliers.innerHTML = '<div class="col-span-full text-sm text-slate-500">Carregando fornecedores...</div>';
    const locations = document.getElementById('stock-locations-cards');
    if (locations) locations.innerHTML = '<div class="col-span-full text-sm text-slate-500">Carregando locais...</div>';
    setHtml('stock-po-body', '<tr><td colspan="7" class="px-6 py-8 text-center text-slate-500">Carregando pedidos...</td></tr>');
    setHtml('stock-report-table', '<tr><td colspan="6" class="px-6 py-8 text-center text-slate-500">Carregando relatórios...</td></tr>');
    const countEl = document.getElementById('stock-products-count');
    if (countEl) countEl.textContent = '...';
    const moveCount = document.getElementById('stock-movements-count');
    if (moveCount) moveCount.textContent = '...';
}
async function loadStockSection(force = false) {
    if (!currentTenantId || currentSectionId !== 'stock') return;
    if (stockSectionLoaded && !force) return;
    stockSectionLoaded = true;
    initStockTabs();

    const errorEl = document.getElementById('stock-error');
    if (errorEl) errorEl.classList.add('hidden');
    setStockLoadingState();

    try {
        const [productsRes, locationsRes, suppliersRes, poRes, movementsRes, belowRes, expiryRes, lotsRes, reorderRes] = await Promise.all([
            fetch(getApiUrl('/api/stock/products?limit=200&include_totals=true'), { headers: getApiHeaders() }),
            fetch(getApiUrl('/api/stock/locations'), { headers: getApiHeaders() }),
            fetch(getApiUrl('/api/stock/suppliers'), { headers: getApiHeaders() }),
            fetch(getApiUrl('/api/stock/purchase-orders'), { headers: getApiHeaders() }),
            fetch(getApiUrl('/api/stock/movements'), { headers: getApiHeaders() }),
            fetch(getApiUrl('/api/stock/reports/below-threshold'), { headers: getApiHeaders() }),
            fetch(getApiUrl('/api/stock/reports/expiry?days=30'), { headers: getApiHeaders() }),
            fetch(getApiUrl('/api/stock/lots'), { headers: getApiHeaders() }),
            fetch(getApiUrl('/api/stock/reports/reorder-suggestions'), { headers: getApiHeaders() })
        ]);

        const authFail = [productsRes, locationsRes, suppliersRes, poRes, movementsRes, belowRes, expiryRes, lotsRes, reorderRes]
            .find((res) => res && (res.status === 401 || res.status === 403));
        if (authFail) {
            let authData = null;
            try { authData = await authFail.json(); } catch (_) { authData = null; }
            throw new Error(authData?.error || 'Sem acesso ao estoque.');
        }

        const productsData = await productsRes.json();
        if (!productsRes.ok) throw new Error(productsData.error || 'Falha ao carregar produtos');
        const products = Array.isArray(productsData.data) ? productsData.data : [];
        const locations = locationsRes.ok ? await locationsRes.json() : [];
        const suppliers = suppliersRes.ok ? await suppliersRes.json() : [];
        const purchaseOrders = poRes.ok ? await poRes.json() : [];
        const movements = movementsRes.ok ? await movementsRes.json() : [];
        const belowRows = belowRes.ok ? await belowRes.json() : [];
        const expiryLots = expiryRes.ok ? await expiryRes.json() : [];
        const lots = lotsRes.ok ? await lotsRes.json() : [];
        const reorderSuggestions = reorderRes.ok ? await reorderRes.json() : [];

        const totalsByProduct = {};
        const enrichedProducts = products.map((product) => {
            const total = Number(product.total_qty || 0);
            totalsByProduct[String(product.id)] = total;
            return { ...product, total_qty: total };
        });

        stockState = {
            products: enrichedProducts,
            locations: Array.isArray(locations) ? locations : [],
            suppliers: Array.isArray(suppliers) ? suppliers : [],
            purchaseOrders: Array.isArray(purchaseOrders) ? purchaseOrders : [],
            movements: Array.isArray(movements) ? movements : [],
            totalsByProduct,
            lots: Array.isArray(lots) ? lots : [],
            belowRows: Array.isArray(belowRows) ? belowRows : [],
            expiryLots: Array.isArray(expiryLots) ? expiryLots : [],
            reorderSuggestions: Array.isArray(reorderSuggestions) ? reorderSuggestions : []
        };

        const expiryCount = new Set((stockState.expiryLots || []).map((lot) => String(lot.product_id))).size;
        const ordersOpen = (stockState.purchaseOrders || []).filter((row) => !['received', 'canceled'].includes(String(row.status || '').toLowerCase())).length;

        renderStockSummary({
            productsCount: stockState.products.length,
            belowCount: stockState.belowRows.length,
            expiryCount,
            ordersCount: ordersOpen
        });

        buildStockCategoryOptions();
        refreshStockSelectOptions();
        renderStockProductsTab();
        renderStockMovementsTab();
        renderStockSuppliersTab();
        renderStockOrdersTab();
        renderStockLocationsTab();
        renderStockReportsTab();
        applyRoleVisibility();
    } catch (error) {
        console.error('Erro ao carregar estoque:', error);
        if (errorEl) {
            errorEl.textContent = error.message || 'Erro ao carregar estoque';
            errorEl.classList.remove('hidden');
        }
        stockState = { products: [], locations: [], suppliers: [], purchaseOrders: [], movements: [], totalsByProduct: {}, lots: [], belowRows: [], expiryLots: [], reorderSuggestions: [],
    reportRows: [] };
        renderStockSummary({ productsCount: 0, belowCount: 0, expiryCount: 0, ordersCount: 0 });
        renderStockProductsTab();
        renderStockMovementsTab();
        renderStockSuppliersTab();
        renderStockOrdersTab();
        renderStockLocationsTab();
        renderStockReportsTab();
        showToast('error', error.message || 'Erro ao carregar estoque');
    }
}
function openStockProductModal(productId) {
    const product = stockState.products.find((p) => String(p.id) === String(productId)) || null;
    const isEdit = !!product;
    const setValue = (id, value) => {
        const el = document.getElementById(id);
        if (el) el.value = value || '';
    };
    setValue('stock-product-id', product?.id || '');
    setValue('stock-product-sku', product?.sku || '');
    setValue('stock-product-name', product?.name || '');
    setValue('stock-product-category', product?.category || '');
    setValue('stock-product-unit', product?.unit || '');
    setValue('stock-product-brand', product?.brand || '');
    setValue('stock-product-description', product?.description || '');
    setValue('stock-product-cost', product?.cost || '');
    setValue('stock-product-price', product?.price || '');
    setValue('stock-product-reorder', product?.reorder_point || '');
    setValue('stock-product-safety', product?.safety_stock || '');
    const negativeEl = document.getElementById('stock-product-negative');
    if (negativeEl) negativeEl.checked = product?.allow_negative_stock === true;
    const valuationEl = document.getElementById('stock-product-valuation');
    if (valuationEl) valuationEl.value = product?.valuation_method || 'avg';
    const lotEl = document.getElementById('stock-product-lot');
    if (lotEl) lotEl.checked = product?.lot_tracking !== false;
    const expiryEl = document.getElementById('stock-product-expiry');
    if (expiryEl) expiryEl.checked = product?.expiry_tracking !== false;

    const skuEl = document.getElementById('stock-product-sku');
    if (skuEl) skuEl.disabled = isEdit;
    const initialGroup = document.getElementById('stock-product-initial-group');
    if (initialGroup) initialGroup.classList.toggle('hidden', isEdit);
    if (!isEdit) {
        setValue('stock-product-initial', '');
        setValue('stock-product-location', '');
        setValue('stock-product-lot-number', '');
        setValue('stock-product-expiry-date', '');
        setValue('stock-product-manufactured-date', '');
    }
    refreshStockSelectOptions();
    openModal('stock-product-modal');
}

function openStockMovementModal(productId) {
    const productEl = document.getElementById('stock-movement-product');
    if (productEl && productId) productEl.value = String(productId);
    const qtyEl = document.getElementById('stock-movement-qty');
    if (qtyEl) qtyEl.value = '';
    openModal('stock-movement-modal');
}

function openStockTransferModal() {
    openModal('stock-transfer-modal');
}

function openStockLocationModal(locationId) {
    const location = stockState.locations.find((row) => String(row.id) === String(locationId)) || null;
    const setValue = (id, value) => {
        const el = document.getElementById(id);
        if (el) el.value = value || '';
    };
    setValue('stock-location-id', location?.id || '');
    setValue('stock-location-name', location?.name || '');
    setValue('stock-location-address', location?.address || '');
    const typeEl = document.getElementById('stock-location-type');
    if (typeEl) typeEl.value = location?.type || 'clinic';
    const defaultEl = document.getElementById('stock-location-default');
    if (defaultEl) defaultEl.checked = location?.is_default === true;
    openModal('stock-location-modal');
}

function openStockSupplierModal() {
    const setValue = (id, value) => {
        const el = document.getElementById(id);
        if (el) el.value = value || '';
    };
    setValue('stock-supplier-name', '');
    setValue('stock-supplier-contact', '');
    setValue('stock-supplier-email', '');
    setValue('stock-supplier-phone', '');
    setValue('stock-supplier-lead', '');
    setValue('stock-supplier-notes', '');
    openModal('stock-supplier-modal');
}

function addStockPoItemRow(item = {}) {
    const container = document.getElementById('stock-po-items');
    if (!container) return;
    const rowId = `po-item-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const productOptions = buildStockSelectOptions(stockState.products, item.product_id || '', 'Selecione um produto', getStockProductLabel);
    container.insertAdjacentHTML('beforeend', `
        <div class="grid grid-cols-1 md:grid-cols-[minmax(0,2fr)_120px_120px_auto] gap-3 items-end" data-row-id="${rowId}">
            <div>
                <label class="block text-xs font-semibold text-slate-500 uppercase tracking-wide mb-1">Produto</label>
                <select class="w-full border border-slate-300 rounded-xl px-3 py-2.5 text-sm">${productOptions}</select>
            </div>
            <div>
                <label class="block text-xs font-semibold text-slate-500 uppercase tracking-wide mb-1">Qtd</label>
                <input type="number" min="0.01" step="0.01" value="${item.qty || ''}" class="w-full border border-slate-300 rounded-xl px-3 py-2.5 text-sm">
            </div>
            <div>
                <label class="block text-xs font-semibold text-slate-500 uppercase tracking-wide mb-1">Preço</label>
                <input type="number" min="0" step="0.01" value="${item.price || ''}" class="w-full border border-slate-300 rounded-xl px-3 py-2.5 text-sm">
            </div>
            <button type="button" onclick="removeStockPoItemRow('${rowId}')" class="h-10 px-3 rounded-xl border border-slate-300 text-slate-600 text-xs font-semibold hover:bg-slate-50">Remover</button>
        </div>
    `);
}

function removeStockPoItemRow(rowId) {
    const row = document.querySelector(`#stock-po-items [data-row-id="${rowId}"]`);
    if (row) row.remove();
}

function openStockPurchaseOrderModal() {
    const container = document.getElementById('stock-po-items');
    if (container) container.innerHTML = '';
    const expectedEl = document.getElementById('stock-po-expected');
    if (expectedEl) expectedEl.value = '';
    const notesEl = document.getElementById('stock-po-notes');
    if (notesEl) notesEl.value = '';
    refreshStockSelectOptions();
    addStockPoItemRow();
    openModal('stock-po-modal');
}

function openStockPurchaseOrderReceiveModal(poId) {
    refreshStockSelectOptions();
    const select = document.getElementById('stock-po-receive-id');
    if (select && poId) select.value = String(poId);
    openModal('stock-po-receive-modal');
}

function openStockImportModal() {
    const textEl = document.getElementById('stock-import-text');
    if (textEl) textEl.value = '';
    const fileEl = document.getElementById('stock-import-file');
    if (fileEl) fileEl.value = '';
    openModal('stock-import-modal');
}

async function submitStockProductForm(event) {
    event.preventDefault();
    if (!canManageStock()) {
        showToast('error', 'Apenas o chefe pode gerenciar estoque');
        return;
    }
    const id = document.getElementById('stock-product-id')?.value || '';
    const payload = {
        sku: document.getElementById('stock-product-sku')?.value || '',
        name: document.getElementById('stock-product-name')?.value || '',
        category: document.getElementById('stock-product-category')?.value || '',
        unit: document.getElementById('stock-product-unit')?.value || '',
        brand: document.getElementById('stock-product-brand')?.value || '',
        description: document.getElementById('stock-product-description')?.value || '',
        cost: document.getElementById('stock-product-cost')?.value || 0,
        price: document.getElementById('stock-product-price')?.value || 0,
        reorder_point: document.getElementById('stock-product-reorder')?.value || 0,
        safety_stock: document.getElementById('stock-product-safety')?.value || 0,
        allow_negative_stock: document.getElementById('stock-product-negative')?.checked === true,
        valuation_method: document.getElementById('stock-product-valuation')?.value || 'avg',
        lot_tracking: document.getElementById('stock-product-lot')?.checked === true,
        expiry_tracking: document.getElementById('stock-product-expiry')?.checked === true
    };
    if (!id) {
        payload.initial_stock = document.getElementById('stock-product-initial')?.value || 0;
        payload.location_id = document.getElementById('stock-product-location')?.value || '';
        payload.lot_number = document.getElementById('stock-product-lot-number')?.value || '';
        payload.expiry_date = document.getElementById('stock-product-expiry-date')?.value || '';
        payload.manufactured_at = document.getElementById('stock-product-manufactured-date')?.value || '';
    }
    try {
        const url = id ? getApiUrl(`/api/stock/products/${id}`) : getApiUrl('/api/stock/products');
        const method = id ? 'PUT' : 'POST';
        const response = await fetch(url, { method, headers: getApiHeaders(), body: JSON.stringify(payload) });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao salvar produto');
        showToast('success', id ? 'Produto atualizado' : 'Produto criado');
        closeModal('stock-product-modal');
        loadStockSection(true);
    } catch (error) {
        showToast('error', error.message || 'Erro ao salvar produto');
    }
}

async function submitStockMovement(event) {
    event.preventDefault();
    if (!canManageStock()) {
        showToast('error', 'Apenas o chefe pode gerenciar estoque');
        return;
    }
    const payload = {
        product_id: document.getElementById('stock-movement-product')?.value || '',
        type: document.getElementById('stock-movement-type')?.value || 'in',
        qty: document.getElementById('stock-movement-qty')?.value || 0,
        location_id: document.getElementById('stock-movement-location')?.value || '',
        reference: document.getElementById('stock-movement-reference')?.value || '',
        reason: document.getElementById('stock-movement-reason')?.value || '',
        lot_number: document.getElementById('stock-movement-lot')?.value || '',
        expiry_date: document.getElementById('stock-movement-expiry')?.value || '',
        manufactured_at: document.getElementById('stock-movement-manufactured')?.value || ''
    };
    try {
        const response = await fetch(getApiUrl('/api/stock/movements'), { method: 'POST', headers: getApiHeaders(), body: JSON.stringify(payload) });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao registrar movimentação');
        showToast('success', 'Movimentação registrada');
        closeModal('stock-movement-modal');
        loadStockSection(true);
    } catch (error) {
        showToast('error', error.message || 'Erro ao registrar movimentação');
    }
}

async function submitStockTransfer(event) {
    event.preventDefault();
    if (!canManageStock()) {
        showToast('error', 'Apenas o chefe pode gerenciar estoque');
        return;
    }
    const payload = {
        product_id: document.getElementById('stock-transfer-product')?.value || '',
        qty: document.getElementById('stock-transfer-qty')?.value || 0,
        location_from: document.getElementById('stock-transfer-from')?.value || '',
        location_to: document.getElementById('stock-transfer-to')?.value || '',
        reference: document.getElementById('stock-transfer-reference')?.value || '',
        reason: document.getElementById('stock-transfer-reason')?.value || ''
    };
    try {
        const response = await fetch(getApiUrl('/api/stock/transfer'), { method: 'POST', headers: getApiHeaders(), body: JSON.stringify(payload) });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao transferir estoque');
        showToast('success', 'Transferência registrada');
        closeModal('stock-transfer-modal');
        loadStockSection(true);
    } catch (error) {
        showToast('error', error.message || 'Erro ao transferir estoque');
    }
}

async function submitStockLocation(event) {
    event.preventDefault();
    if (!canManageStock()) {
        showToast('error', 'Apenas o chefe pode gerenciar estoque');
        return;
    }
    const id = document.getElementById('stock-location-id')?.value || '';
    const payload = {
        name: document.getElementById('stock-location-name')?.value || '',
        address: document.getElementById('stock-location-address')?.value || '',
        type: document.getElementById('stock-location-type')?.value || 'clinic',
        is_default: document.getElementById('stock-location-default')?.checked === true
    };
    try {
        const url = id ? getApiUrl(`/api/stock/locations/${id}`) : getApiUrl('/api/stock/locations');
        const method = id ? 'PUT' : 'POST';
        const response = await fetch(url, { method, headers: getApiHeaders(), body: JSON.stringify(payload) });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao salvar local');
        showToast('success', id ? 'Local atualizado' : 'Local criado');
        closeModal('stock-location-modal');
        loadStockSection(true);
    } catch (error) {
        showToast('error', error.message || 'Erro ao salvar local');
    }
}

async function submitStockSupplier(event) {
    event.preventDefault();
    if (!canManageStock()) {
        showToast('error', 'Apenas o chefe pode gerenciar estoque');
        return;
    }
    const payload = {
        name: document.getElementById('stock-supplier-name')?.value || '',
        contact: document.getElementById('stock-supplier-contact')?.value || '',
        email: document.getElementById('stock-supplier-email')?.value || '',
        phone: document.getElementById('stock-supplier-phone')?.value || '',
        lead_time_days: document.getElementById('stock-supplier-lead')?.value || 0,
        notes: document.getElementById('stock-supplier-notes')?.value || ''
    };
    try {
        const response = await fetch(getApiUrl('/api/stock/suppliers'), { method: 'POST', headers: getApiHeaders(), body: JSON.stringify(payload) });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao salvar fornecedor');
        showToast('success', 'Fornecedor criado');
        closeModal('stock-supplier-modal');
        loadStockSection(true);
    } catch (error) {
        showToast('error', error.message || 'Erro ao salvar fornecedor');
    }
}

async function submitStockPurchaseOrder(event) {
    event.preventDefault();
    if (!canManageStock()) {
        showToast('error', 'Apenas o chefe pode gerenciar estoque');
        return;
    }
    const rows = Array.from(document.querySelectorAll('#stock-po-items [data-row-id]'));
    const items = rows.map((row) => {
        const [productSelect, qtyInput, priceInput] = row.querySelectorAll('select, input');
        return {
            product_id: productSelect?.value || '',
            qty: qtyInput?.value || 0,
            price: priceInput?.value || 0
        };
    }).filter((item) => item.product_id && Number(item.qty || 0) > 0);
    const payload = {
        supplier_id: document.getElementById('stock-po-supplier')?.value || '',
        expected_arrival: document.getElementById('stock-po-expected')?.value || '',
        notes: document.getElementById('stock-po-notes')?.value || '',
        items
    };
    try {
        const response = await fetch(getApiUrl('/api/stock/purchase-orders'), { method: 'POST', headers: getApiHeaders(), body: JSON.stringify(payload) });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao salvar pedido');
        showToast('success', 'Pedido criado');
        closeModal('stock-po-modal');
        loadStockSection(true);
    } catch (error) {
        showToast('error', error.message || 'Erro ao salvar pedido');
    }
}

async function submitStockPurchaseOrderReceive(event) {
    event.preventDefault();
    if (!canManageStock()) {
        showToast('error', 'Apenas o chefe pode gerenciar estoque');
        return;
    }
    const poId = document.getElementById('stock-po-receive-id')?.value || '';
    const payload = {
        location_id: document.getElementById('stock-po-receive-location')?.value || '',
        lot_number: document.getElementById('stock-po-receive-lot')?.value || '',
        expiry_date: document.getElementById('stock-po-receive-expiry')?.value || '',
        manufactured_at: document.getElementById('stock-po-receive-manufactured')?.value || ''
    };
    try {
        const response = await fetch(getApiUrl(`/api/stock/receive-po/${encodeURIComponent(poId)}`), { method: 'POST', headers: getApiHeaders(), body: JSON.stringify(payload) });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao receber pedido');
        showToast('success', 'Pedido recebido');
        closeModal('stock-po-receive-modal');
        loadStockSection(true);
    } catch (error) {
        showToast('error', error.message || 'Erro ao receber pedido');
    }
}

function handleStockImportFile(event) {
    const file = event.target?.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
        const textEl = document.getElementById('stock-import-text');
        if (textEl) textEl.value = String(reader.result || '');
    };
    reader.readAsText(file);
}

async function submitStockImport(event) {
    event.preventDefault();
    if (!canManageStock()) {
        showToast('error', 'Apenas o chefe pode gerenciar estoque');
        return;
    }
    const csv = document.getElementById('stock-import-text')?.value || '';
    if (!csv.trim()) {
        showToast('error', 'Informe o CSV para importar');
        return;
    }
    try {
        const response = await fetch(getApiUrl('/api/stock/import-csv'), { method: 'POST', headers: getApiHeaders(), body: JSON.stringify({ csv }) });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao importar CSV');
        showToast('success', `Importação concluída (${(data.created || []).length} novos, ${(data.updated || []).length} atualizados)`);
        closeModal('stock-import-modal');
        loadStockSection(true);
    } catch (error) {
        showToast('error', error.message || 'Erro ao importar CSV');
    }
}

async function loadFinanceDashboard() {
    if (!currentTenantId || currentSectionId !== 'finance') return null;
    updateFinanceFilterButtons();
    renderFinanceDashboardSkeleton();
    try {
        const response = await fetch(getApiUrl(`/api/finance/dashboard?period=${encodeURIComponent(financeSelectedPeriod)}`), {
            headers: getApiHeaders()
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao carregar dashboard financeiro');
        renderFinanceDashboard(data);
        renderServicePricingSummary(financeSelectedPeriod);
        return data;
    } catch (error) {
        console.error('Erro ao carregar dashboard financeiro:', error);
        showToast('error', error.message || 'Erro ao carregar financeiro');
        renderFinanceDashboard({ cards: {}, vencimentosProximos: [], parcelasAtrasadas: [], ultimasTransacoes: [], receitaPorDentista: [] });
        renderServicePricingSummary(financeSelectedPeriod);
        return null;
    }
}

function setFinancePeriod(period) {
    financeSelectedPeriod = period;
    updateFinanceFilterButtons();
    renderServicePricingSummary(financeSelectedPeriod);
    if (currentSectionId === 'finance') {
        loadFinanceDashboard();
    }
}

function buildFinancePatientSearchResults(matches) {
    if (!Array.isArray(matches) || !matches.length) {
        return '<div class="rounded-xl border border-dashed border-slate-200 px-4 py-3 text-sm text-slate-400">Nenhum paciente encontrado na busca local.</div>';
    }
    return matches.map((patient) => `
        <button type="button" onclick="selectFinancePatient('${patient.id || patient.phone}')" class="w-full text-left rounded-xl border border-slate-200 px-4 py-3 hover:bg-slate-50 transition-colors">
            <span class="block text-sm font-semibold text-slate-800">${patient.name || 'Paciente'}</span>
            <span class="block text-xs text-slate-500 mt-1">${patient.phone || '-'} ${patient.email ? ` ${patient.email}` : ''}</span>
        </button>
    `).join('');
}

function handleFinancePaymentSearchInput() {
    const query = String(document.getElementById('finance-payment-search')?.value || '').trim().toLowerCase();
    const container = document.getElementById('finance-payment-search-results');
    if (!container) return;

    if (!query) {
        container.innerHTML = '';
        return;
    }

    const knownParcelas = [
        ...(financeDashboardCache?.vencimentosProximos || []),
        ...(financeDashboardCache?.parcelasAtrasadas || []),
        ...(financeCurrentPatientFinance?.tratamentosFinanceiros || []).flatMap((item) => item.parcelas || [])
    ];
    const exactParcela = knownParcelas.find((parcela) => String(parcela.id || '').toLowerCase() === query);
    if (exactParcela) {
        openFinancePaymentModal(exactParcela.id);
        return;
    }

    const matches = (patients || [])
        .filter((patient) => {
            const haystack = `${patient.name || ''} ${patient.phone || ''} ${patient.email || ''}`.toLowerCase();
            return haystack.includes(query);
        })
        .slice(0, 6);
    container.innerHTML = buildFinancePatientSearchResults(matches);
}

async function selectFinancePatient(patientId, preferredParcelaId = '') {
    try {
        const response = await fetch(getApiUrl(`/api/finance/paciente/${encodeURIComponent(patientId)}`), {
            headers: getApiHeaders()
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao carregar financeiro do paciente');
        financeCurrentPatientFinance = data;
        const select = document.getElementById('finance-payment-parcela-select');
        if (select) {
            const parcelas = (data.tratamentosFinanceiros || [])
                .flatMap((conta) => conta.parcelas || [])
                .filter((parcela) => ['pendente', 'parcial', 'atrasado'].includes(String(parcela.status)));
            select.innerHTML = '<option value="">Selecione uma parcela</option>' + parcelas.map((parcela) => `
                <option value="${parcela.id}" ${String(preferredParcelaId) === String(parcela.id) ? 'selected' : ''}>
                    ${(data.patient?.name || 'Paciente')} ? ${parcela.numero === 0 ? 'Entrada' : `Parcela ${parcela.numero}`}  ${formatFinanceMoney(getFinanceOutstandingValue(parcela))}
                </option>
            `).join('');
        }
        const results = document.getElementById('finance-payment-search-results');
        if (results) results.innerHTML = `
            <div class="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">
                ${data.patient?.name || 'Paciente'} selecionado${data.summary ? `  saldo ${formatFinanceMoney(data.summary.valor_em_aberto || 0)}` : ''}
            </div>
        `;
        handleFinanceParcelaSelectChange();
    } catch (error) {
        showToast('error', error.message || 'Erro ao selecionar paciente');
    }
}

function handleFinanceParcelaSelectChange() {
    const parcelaId = document.getElementById('finance-payment-parcela-select')?.value || '';
    const hidden = document.getElementById('finance-payment-parcela-id');
    if (hidden) hidden.value = parcelaId;
    const parcelas = (financeCurrentPatientFinance?.tratamentosFinanceiros || []).flatMap((conta) => conta.parcelas || []);
    const parcela = parcelas.find((item) => String(item.id) === String(parcelaId));
    const summary = document.getElementById('finance-payment-selected-summary');
    const valueInput = document.getElementById('finance-payment-valor');
    if (!parcela) {
        if (summary) summary.textContent = 'Selecione uma parcela para conferir o saldo e confirmar em poucos cliques.';
        return;
    }
    const saldo = getFinanceOutstandingValue(parcela);
    if (valueInput && !Number(valueInput.value)) valueInput.value = saldo.toFixed(2);
    if (summary) {
        summary.innerHTML = `
            <p class="font-semibold text-slate-800">${financeCurrentPatientFinance?.patient?.name || 'Paciente'} ? ${parcela.numero === 0 ? 'Entrada' : `Parcela ${parcela.numero}`}</p>
            <p class="text-slate-600 mt-1">Status: <strong>${parcela.status}</strong>  Vencimento: <strong>${new Date(parcela.vencimento).toLocaleDateString('pt-BR')}</strong></p>
            <p class="text-slate-600 mt-1">Saldo restante: <strong>${formatFinanceMoney(saldo)}</strong></p>
        `;
    }
}

async function readFinanceProofAsDataUrl(file) {
    if (!file) return null;
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Nao foi possivel ler o comprovante selecionado'));
        reader.readAsDataURL(file);
    });
}

async function openFinancePaymentModal(parcelaId = '') {
    if (getCurrentActorRole() === 'dentista') {
        showToast('error', 'Dentista possui acesso apenas de leitura no financeiro');
        return;
    }
    openModal('finance-payment-modal');
    const preferredParcela = [
        ...(financeDashboardCache?.vencimentosProximos || []),
        ...(financeDashboardCache?.parcelasAtrasadas || [])
    ].find((item) => String(item.id) === String(parcelaId));
    if (preferredParcela && preferredParcela.patientName) {
        const patient = (patients || []).find((item) => String(item.name || '') === String(preferredParcela.patientName || ''));
        if (patient) {
            await selectFinancePatient(patient.id || patient.phone, parcelaId);
        }
    }
}

async function submitFinancePayment(event) {
    event.preventDefault();
    const parcelaId = document.getElementById('finance-payment-parcela-id')?.value || document.getElementById('finance-payment-parcela-select')?.value || '';
    const valor = Number(document.getElementById('finance-payment-valor')?.value || 0);
    const forma_pagamento = document.getElementById('finance-payment-forma')?.value || 'pix';
    const file = document.getElementById('finance-payment-proof')?.files?.[0] || null;
    if (!parcelaId) {
        showToast('error', 'Selecione uma parcela antes de confirmar');
        return;
    }
    if (!valor || valor <= 0) {
        showToast('error', 'Informe um valor válido para o pagamento');
        return;
    }

    try {
        const comprovante_base64 = await readFinanceProofAsDataUrl(file);
        const data = await registrarPagamentoParcela(parcelaId, valor, forma_pagamento, comprovante_base64);
        closeModal('finance-payment-modal');
        if (data?.receiptUrl) window.open(data.receiptUrl, '_blank', 'noopener');
    } catch (error) {
        showToast('error', error.message || 'Erro ao registrar pagamento');
    }
}

function markParcelaAsPaid(parcelaId) {
    const parcelaEl = document.querySelector(`[data-parcela-id="${parcelaId}"]`);
    if (!parcelaEl) return;
    parcelaEl.classList.add('parcela--paga');
    const statusEl = parcelaEl.querySelector('.parcela-status');
    if (statusEl) {
        statusEl.textContent = 'Pago';
        statusEl.className = 'parcela-status text-[11px] uppercase tracking-wide text-emerald-600 mt-1';
    }
    const btn = parcelaEl.querySelector(`[data-parcela-pay="${parcelaId}"]`);
    if (btn) btn.remove();
}

async function registrarPagamentoParcela(parcelaId, valor, formaPagamento, comprovanteBase64) {
    const btn = document.querySelector(`[data-parcela-pay="${parcelaId}"]`);
    const restore = btn ? setButtonLoading(btn, 'Registrando...') : () => {};
    try {
        const response = await fetch(getApiUrl(`/api/finance/parcela/${encodeURIComponent(parcelaId)}/pagamento`), {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify({
                valor,
                forma_pagamento: formaPagamento,
                comprovante_base64: comprovanteBase64 || null
            })
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || data.message || 'Erro ao registrar pagamento');
        showToast('success', `Pagamento de R$ ${Number(valor).toFixed(2)} registrado!`);
        markParcelaAsPaid(parcelaId);
        await loadFinanceDashboard();
        if (window.patientProfileState?.activeTab === 'finance' && window.currentViewingPatientId && typeof switchPatientProfileTab === 'function') {
            switchPatientProfileTab('finance', true);
        }
        return data;
    } catch (err) {
        showToast('error', `Falha ao registrar: ${err.message || err}`);
        throw err;
    } finally {
        restore();
    }
}

async function loadPatientFinanceSummary(patientId) {
    const container = document.getElementById('profile-financial-summary') || document.getElementById('patient-finance-summary');
    if (!container) return;
    container.innerHTML = '<div class="skeleton-line"></div><div class="skeleton-line skeleton-line--short"></div>';
    try {
        const res = await fetch(getApiUrl(`/api/finance/paciente/${encodeURIComponent(patientId)}`), {
            headers: getApiHeaders()
        });
        if (!res.ok) throw new Error('Erro ao carregar financeiro');
        const data = await res.json();
        const parcelas = (data.parcelas || []).length ? data.parcelas : (data.tratamentosFinanceiros || []).flatMap((c) => c.parcelas || []);
        const pendentes = parcelas.filter((p) => String(p.status) !== 'pago');
        const totalPendente = pendentes.reduce((s, p) => s + (getFinanceOutstandingValue(p) || 0), 0);
        container.innerHTML = `
            <div class="finance-summary">
                <div class="finance-kpi">
                    <span class="finance-kpi__label">Total em aberto</span>
                    <span class="finance-kpi__value finance-kpi__value--danger">
                        R$ ${totalPendente.toFixed(2).replace('.', ',')}
                    </span>
                </div>
            </div>`;
    } catch (err) {
        container.innerHTML = `<p class="error-state">${err.message}</p>`;
    }
}

function abrirModalPagamento(parcelaId, valorSugerido) {
    if (typeof openFinancePaymentModal === 'function') {
        openFinancePaymentModal(parcelaId);
        const valueInput = document.getElementById('finance-payment-valor');
        if (valueInput && Number(valorSugerido)) valueInput.value = Number(valorSugerido).toFixed(2);
    }
}

function openFinanceExpenseModal() {
    if (getCurrentActorRole() === 'dentista') {
        showToast('error', 'Dentista nao pode criar despesas');
        return;
    }
    openModal('finance-expense-modal');
}

async function submitFinanceExpense(event) {
    event.preventDefault();
    try {
        const payload = {
            descricao: document.getElementById('finance-expense-description')?.value || '',
            categoria: document.getElementById('finance-expense-category')?.value || '',
            valor: Number(document.getElementById('finance-expense-value')?.value || 0),
            data_vencimento: document.getElementById('finance-expense-date')?.value || '',
            status: document.getElementById('finance-expense-status')?.value || 'pendente',
            recorrente: !!document.getElementById('finance-expense-recurring')?.checked,
            observacoes: document.getElementById('finance-expense-notes')?.value || ''
        };
        const response = await fetch(getApiUrl('/api/finance/despesa'), {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify(payload)
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao salvar despesa');
        closeModal('finance-expense-modal');
        showToast('success', 'Despesa registrada');
        await loadFinanceDashboard();
    } catch (error) {
        showToast('error', error.message || 'Erro ao salvar despesa');
    }
}

function openFinancePlanModal(patientId = '', treatmentId = '') {
    if (getCurrentActorRole() === 'dentista') {
        showToast('error', 'Dentista possui acesso apenas de leitura no financeiro');
        return;
    }
    const patient = (patients || []).find((item) => String(item.id || item.phone) === String(patientId))
        || (window.patientProfileState?.patient && String(window.patientProfileState.patient.id || window.patientProfileState.patient.phone) === String(patientId) ? window.patientProfileState.patient : null);
    const treatment = (treatments || []).find((item) => String(item.id || '') === String(treatmentId));
    const firstDate = new Date();
    firstDate.setDate(firstDate.getDate() + 7);

    document.getElementById('finance-plan-patient-id').value = patientId || window.currentViewingPatientId || '';
    document.getElementById('finance-plan-treatment-id').value = treatmentId || '';
    document.getElementById('finance-plan-patient-name').value = patient?.name || 'Paciente selecionado';
    document.getElementById('finance-plan-treatment-label').value = treatment?.plano_tratamento || treatment?.status || 'Sem tratamento vinculado';
    document.getElementById('finance-plan-first-date').value = firstDate.toISOString().slice(0, 10);
    openModal('finance-plan-modal');
}

async function submitFinancePlan(event) {
    event.preventDefault();
    const patientId = document.getElementById('finance-plan-patient-id')?.value || '';
    if (!patientId) {
        showToast('error', 'Paciente não encontrado para gerar parcelamento');
        return;
    }
    try {
        const payload = {
            paciente_id: patientId,
            tratamento_id: document.getElementById('finance-plan-treatment-id')?.value || null,
            descricao: document.getElementById('finance-plan-description')?.value || '',
            valor_total: Number(document.getElementById('finance-plan-total')?.value || 0),
            entrada: Number(document.getElementById('finance-plan-entry')?.value || 0),
            num_parcelas: Number(document.getElementById('finance-plan-installments')?.value || 1),
            data_primeira_parcela: document.getElementById('finance-plan-first-date')?.value || '',
            forma_pagamento: document.getElementById('finance-plan-forma')?.value || 'pix'
        };
        const response = await fetch(getApiUrl('/api/finance/tratamento'), {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify(payload)
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao criar parcelamento');
        showToast('success', 'Parcelamento criado com sucesso');
        await loadFinanceDashboard();
        const financePlanModal = document.getElementById('finance-plan-modal');
        if (financePlanModal && !financePlanModal.classList.contains('hidden') && typeof closePatientWorkflowModal === 'function') {
            closePatientWorkflowModal('finance-plan-modal', true);
            return;
        }
        closeModal('finance-plan-modal');
        if (window.patientProfileState?.activeTab === 'finance' && typeof switchPatientProfileTab === 'function') {
            switchPatientProfileTab('finance', true);
        }
    } catch (error) {
        showToast('error', error.message || 'Erro ao criar parcelamento');
    }
}

async function notifyFinanceParcela(parcelaId) {
    try {
        const response = await fetch(getApiUrl(`/api/finance/parcela/${encodeURIComponent(parcelaId)}/notify`), {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify({})
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao enviar cobrança');
        showToast('success', 'Cobrança enviada via WhatsApp');
    } catch (error) {
        showToast('error', error.message || 'Erro ao enviar cobrança');
    }
}

async function exportFinanceCsv() {
    if (getCurrentActorRole() !== 'chefe') {
        showToast('error', 'Apenas o Chefe pode exportar o financeiro');
        return;
    }
    try {
        const response = await fetch(getApiUrl(`/api/finance/export?period=${encodeURIComponent(financeSelectedPeriod)}`), {
            headers: getApiHeaders()
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao exportar financeiro');
        if (data.downloadUrl) window.open(data.downloadUrl, '_blank', 'noopener');
        showToast('success', 'Exportação financeira gerada');
    } catch (error) {
        showToast('error', error.message || 'Erro ao exportar financeiro');
    }
}

// === FLUXO DE CAIXA (NOVA ABA) ===
let financeFlowUiReady = false;

function formatFlowDate(value) {
    if (!value) return '-';
    const dt = new Date(value);
    if (Number.isNaN(dt.getTime())) return '-';
    return dt.toLocaleDateString('pt-BR');
}

function populateFinanceComissaoYears() {
    const select = document.getElementById('finance-comissao-ano');
    if (!select || select.dataset.ready === 'true') return;
    const now = new Date();
    const current = now.getFullYear();
    const years = [];
    for (let y = current - 3; y <= current + 1; y += 1) years.push(y);
    select.innerHTML = '<option value="">Ano</option>' + years.map((y) => `<option value="${y}">${y}</option>`).join('');
    select.dataset.ready = 'true';
}

function syncFinanceFlowPeriodFields() {
    const periodo = document.getElementById('finance-flow-periodo')?.value || 'mes';
    const custom = periodo === 'personalizado';
    const range = document.getElementById('finance-flow-custom-range');
    if (range) range.classList.toggle('hidden', !custom);
}

function ensureFinanceFlowUi() {
    if (financeFlowUiReady) return;
    financeFlowUiReady = true;
    populateFinanceComissaoYears();
    const periodSelect = document.getElementById('finance-flow-periodo');
    if (periodSelect) periodSelect.addEventListener('change', () => {
        syncFinanceFlowPeriodFields();
        applyFinanceFlowFilters();
    });
    syncFinanceFlowPeriodFields();
}

function switchFinanceFlowTab(tab) {
    ensureFinanceFlowUi();
    financeFlowState.tab = tab;
    const tabs = [
        { id: 'finance-flow-tab-fluxo', panel: 'finance-flow-panel-fluxo', key: 'fluxo' },
        { id: 'finance-flow-tab-comissoes', panel: 'finance-flow-panel-comissoes', key: 'comissoes' },
        { id: 'finance-flow-tab-boleto', panel: 'finance-flow-panel-boleto', key: 'boleto' }
    ];
    tabs.forEach((item) => {
        const btn = document.getElementById(item.id);
        const panel = document.getElementById(item.panel);
        const active = item.key === tab;
        if (btn) btn.classList.toggle('is-active', active);
        if (panel) panel.classList.toggle('hidden', !active);
    });
    if (tab === 'fluxo') loadFinanceFlow();
    if (tab === 'comissoes') loadFinanceComissoes();
}

function buildFinanceFlowFilters() {
    const periodo = document.getElementById('finance-flow-periodo')?.value || 'mes';
    const status = String(document.getElementById('finance-flow-status')?.value || '').trim();
    const dentista = String(document.getElementById('finance-flow-dentista')?.value || '').trim();
    const dataInicio = String(document.getElementById('finance-flow-start')?.value || '').trim();
    const dataFim = String(document.getElementById('finance-flow-end')?.value || '').trim();
    return { periodo, status, dentista, dataInicio, dataFim };
}

function applyFinanceFlowFilters() {
    financeFlowState = { ...financeFlowState, ...buildFinanceFlowFilters() };
    if (financeFlowState.tab === 'fluxo') loadFinanceFlow();
}

async function loadFinanceFlow() {
    if (!currentTenantId) return;
    ensureFinanceFlowUi();
    const body = document.getElementById('finance-flow-body');
    if (body) body.innerHTML = '<tr><td colspan="4" class="px-6 py-6 text-center text-slate-500">Carregando lançamentos...</td></tr>';
    try {
        const filters = buildFinanceFlowFilters();
        const params = new URLSearchParams();
        params.set('periodo', filters.periodo || 'mes');
        if (filters.status) params.set('status', filters.status);
        if (filters.dentista) params.set('dentista', filters.dentista);
        if (filters.periodo === 'personalizado') {
            if (filters.dataInicio) params.set('dataInicio', filters.dataInicio);
            if (filters.dataFim) params.set('dataFim', filters.dataFim);
        }
        const response = await fetch(getApiUrl(`/api/financeiro/fluxo-caixa?${params.toString()}`), {
            headers: getApiHeaders()
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || 'Falha ao carregar fluxo de caixa');
        renderFinanceFlow(data);
    } catch (error) {
        showToast('error', error.message || 'Erro ao carregar fluxo de caixa');
        renderFinanceFlow({ lancamentos: [], totalizadores: {} });
    }
}

function renderFinanceFlow(data) {
    const totals = data?.totalizadores || {};
    const receitas = totals.receitas || {};
    const despesas = totals.despesas || {};
    const setText = (id, value) => {
        const el = document.getElementById(id);
        if (el) el.textContent = formatFinanceMoney(value || 0);
    };
    setText('finance-flow-receitas-recebido', receitas.recebido);
    setText('finance-flow-receitas-receber', receitas.a_receber);
    setText('finance-flow-despesas-pago', despesas.pago);
    setText('finance-flow-despesas-pagar', despesas.a_pagar);
    setText('finance-flow-saldo', totals.saldo);
    setText('finance-flow-previsto', receitas.previsto);
    setText('finance-flow-total-previsto', totals.total_previsto);

    const body = document.getElementById('finance-flow-body');
    if (!body) return;
    const rows = Array.isArray(data?.lancamentos) ? data.lancamentos : [];
    if (!rows.length) {
        body.innerHTML = '<tr><td colspan="4" class="px-6 py-6 text-center text-slate-500">Nenhum lançamento encontrado.</td></tr>';
        return;
    }
    body.innerHTML = rows.map((row) => {
        const patient = (patients || []).find((p) => String(p.id || '') === String(row.paciente_id || ''));
        const patientName = patient?.name || patient?.nome || 'Paciente';
        const tipo = String(row.tipo || 'receita').toLowerCase();
        const status = String(row.status || '').toLowerCase();
        const action = (() => {
            if (tipo !== 'receita') return `<span class="text-xs text-slate-400">Despesa</span>`;
            if (status === 'recebido') return `<span class="text-xs font-semibold text-emerald-600">Recebido</span>`;
            if (getCurrentActorRole() === 'dentista') return `<span class="text-xs text-slate-400">Somente leitura</span>`;
            return `<button onclick="receiveFinanceLancamento('${String(row.id || '').replace(/'/g, "\\'")}')" class="h-8 px-3 rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 text-xs font-semibold">RECEBER</button>`;
        })();
        return `
            <tr class="border-b border-slate-100">
                <td class="px-4 py-3 text-slate-600">${formatFlowDate(row.vencimento || row.data)}</td>
                <td class="px-4 py-3 text-slate-700">
                    <p class="font-semibold">${escapeHtml(patientName)}</p>
                    <p class="text-xs text-slate-500">${escapeHtml(row.tratamento_nome || row.plano || 'Lancamento')}</p>
                </td>
                <td class="px-4 py-3 text-right font-semibold text-slate-800">${formatFinanceMoney(row.valor || 0)}</td>
                <td class="px-4 py-3 text-center">${action}</td>
            </tr>
        `;
    }).join('');
}

async function receiveFinanceLancamento(id) {
    if (getCurrentActorRole() === 'dentista') {
        showToast('error', 'Dentista não pode receber lançamentos');
        return;
    }
    try {
        const response = await fetch(getApiUrl(`/api/financeiro/lancamentos/${encodeURIComponent(id)}/receber`), {
            method: 'PUT',
            headers: getApiHeaders()
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || 'Falha ao receber lançamento');
        showToast('success', 'Lançamento recebido');
        await loadFinanceFlow();
        if (currentSectionId === 'finance') loadFinanceDashboard();
    } catch (error) {
        showToast('error', error.message || 'Erro ao receber lançamento');
    }
}

async function loadFinanceComissoes() {
    if (!currentTenantId) return;
    const body = document.getElementById('finance-comissoes-body');
    if (body) body.innerHTML = '<tr><td colspan="4" class="px-6 py-6 text-center text-slate-500">Carregando comissões...</td></tr>';
    try {
        const mes = document.getElementById('finance-comissao-mes')?.value || '';
        const ano = document.getElementById('finance-comissao-ano')?.value || '';
        const dentista = document.getElementById('finance-comissao-dentista')?.value || '';
        const params = new URLSearchParams();
        if (mes) params.set('mes', mes);
        if (ano) params.set('ano', ano);
        if (dentista) params.set('dentista', dentista);
        const response = await fetch(getApiUrl(`/api/financeiro/comissoes?${params.toString()}`), {
            headers: getApiHeaders()
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || 'Falha ao carregar comissões');
        const rows = Array.isArray(data.comissoes) ? data.comissoes : [];
        if (!rows.length) {
            if (body) body.innerHTML = '<tr><td colspan="4" class="px-6 py-6 text-center text-slate-500">Nenhuma comissão no período.</td></tr>';
            return;
        }
        if (body) {
            body.innerHTML = rows.map((row) => `
                <tr class="border-b border-slate-100">
                    <td class="px-4 py-3 text-slate-700">${escapeHtml(row.dentista || 'Dentista')}</td>
                    <td class="px-4 py-3 text-right text-slate-800">${formatFinanceMoney(row.total_recebido || 0)}</td>
                    <td class="px-4 py-3 text-center text-slate-600">${Number(row.percentual_comissao || 0)}%</td>
                    <td class="px-4 py-3 text-right font-semibold text-emerald-700">${formatFinanceMoney(row.valor_comissao || 0)}</td>
                </tr>
            `).join('');
        }
    } catch (error) {
        showToast('error', error.message || 'Erro ao carregar comissões');
        if (body) body.innerHTML = '<tr><td colspan="4" class="px-6 py-6 text-center text-slate-500">Falha ao carregar comissões.</td></tr>';
    }
}

function resolvePatientIdFromFlowInput(value) {
    const raw = String(value || '').trim().toLowerCase();
    if (!raw) return '';
    const exact = (patients || []).find((p) => String(p.name || p.nome || '').toLowerCase() === raw
        || normalizeChatPhone(p.phone || '') === normalizeChatPhone(raw));
    if (exact) return exact.id || exact.phone || '';
    const partial = (patients || []).find((p) => String(p.name || p.nome || '').toLowerCase().includes(raw));
    return partial?.id || partial?.phone || '';
}

function buildFinanceFlowItemRow(index) {
    return `
        <div class="finance-flow-item rounded-xl border border-slate-200 p-4 space-y-3" data-index="${index}">
            <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                    <label class="block text-xs font-semibold text-slate-500 mb-1">Data vencimento</label>
                    <input type="date" class="flow-item-vencimento w-full h-9 rounded-lg border border-slate-300 px-3 text-sm">
                </div>
                <div>
                    <label class="block text-xs font-semibold text-slate-500 mb-1">Plano</label>
                    <input type="text" class="flow-item-plano w-full h-9 rounded-lg border border-slate-300 px-3 text-sm" placeholder="Particular, Unimed...">
                </div>
                <div>
                    <label class="block text-xs font-semibold text-slate-500 mb-1">Tratamento</label>
                    <input type="text" class="flow-item-tratamento w-full h-9 rounded-lg border border-slate-300 px-3 text-sm" placeholder="Tratamento">
                </div>
            </div>
            <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                    <label class="block text-xs font-semibold text-slate-500 mb-1">Dente/Região</label>
                    <input type="text" class="flow-item-regiao w-full h-9 rounded-lg border border-slate-300 px-3 text-sm" placeholder="Dente 11 / HOF">
                </div>
                <div>
                    <label class="block text-xs font-semibold text-slate-500 mb-1">Dentista</label>
                    <input type="text" class="flow-item-dentista w-full h-9 rounded-lg border border-slate-300 px-3 text-sm">
                </div>
                <div>
                    <label class="block text-xs font-semibold text-slate-500 mb-1">Valor</label>
                    <input type="number" min="0" step="0.01" class="flow-item-valor w-full h-9 rounded-lg border border-slate-300 px-3 text-sm">
                </div>
            </div>
            <div>
                <label class="block text-xs font-semibold text-slate-500 mb-1">Observação</label>
                <input type="text" class="flow-item-observacao w-full h-9 rounded-lg border border-slate-300 px-3 text-sm" placeholder="Observações internas">
            </div>
            <div class="flex justify-end">
                <button type="button" onclick="removeFinanceFlowItem(this)" class="text-xs font-semibold text-rose-600 hover:text-rose-700">Remover</button>
            </div>
        </div>
    `;
}

function addFinanceFlowItem() {
    const container = document.getElementById('finance-flow-items');
    if (!container) return;
    const index = container.querySelectorAll('.finance-flow-item').length + 1;
    container.insertAdjacentHTML('beforeend', buildFinanceFlowItemRow(index));
}

function removeFinanceFlowItem(button) {
    const item = button?.closest('.finance-flow-item');
    if (item) item.remove();
}

async function openFinanceFlowAddModal() {
    if (getCurrentActorRole() === 'dentista') {
        showToast('error', 'Dentista não pode adicionar lançamentos');
        return;
    }
    await loadPatients();
    const list = document.getElementById('finance-flow-patients');
    if (list) {
        list.innerHTML = (patients || []).map((p) => `<option value="${escapeHtml(p.name || p.nome || '')}"></option>`).join('');
    }
    const input = document.getElementById('finance-flow-patient');
    if (input) input.value = '';
    const container = document.getElementById('finance-flow-items');
    if (container) {
        container.innerHTML = '';
        addFinanceFlowItem();
    }
    openModal('finance-flow-add-modal');
}

async function submitFinanceFlowAdd(event) {
    event.preventDefault();
    const patientInput = document.getElementById('finance-flow-patient')?.value || '';
    const patientId = resolvePatientIdFromFlowInput(patientInput);
    if (!patientId) {
        showToast('error', 'Selecione um paciente válido');
        return;
    }
    const items = Array.from(document.querySelectorAll('.finance-flow-item')).map((item) => ({
        vencimento: item.querySelector('.flow-item-vencimento')?.value || '',
        plano: item.querySelector('.flow-item-plano')?.value || '',
        tratamento_nome: item.querySelector('.flow-item-tratamento')?.value || '',
        dentes_regiao: item.querySelector('.flow-item-regiao')?.value || '',
        dentista: item.querySelector('.flow-item-dentista')?.value || '',
        valor: Number(item.querySelector('.flow-item-valor')?.value || 0) || 0,
        observacao: item.querySelector('.flow-item-observacao')?.value || ''
    }));
    const invalid = items.find((item) => !item.vencimento || !item.valor);
    if (invalid) {
        showToast('error', 'Preencha vencimento e valor em todos os lançamentos');
        return;
    }
    try {
        const results = [];
        for (const item of items) {
            const response = await fetch(getApiUrl('/api/financeiro/lancamentos'), {
                method: 'POST',
                headers: getApiHeaders(),
                body: JSON.stringify({
                    paciente_id: patientId,
                    valor: item.valor,
                    vencimento: item.vencimento,
                    plano: item.plano,
                    tratamento_nome: item.tratamento_nome,
                    dentes_regiao: item.dentes_regiao,
                    dentista: item.dentista,
                    observacao: item.observacao,
                    tipo: 'receita'
                })
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(data.error || 'Falha ao criar lançamento');
            results.push(data);
        }
        closeModal('finance-flow-add-modal');
        showToast('success', `Lançamentos criados (${results.length})`);
        await loadFinanceFlow();
        if (currentSectionId === 'finance') loadFinanceDashboard();
    } catch (error) {
        showToast('error', error.message || 'Erro ao criar lançamentos');
    }
}

async function exportFinanceFlow() {
    if (getCurrentActorRole() !== 'chefe') {
        showToast('error', 'Apenas o Chefe pode exportar');
        return;
    }
    try {
        const filters = buildFinanceFlowFilters();
        let start = filters.dataInicio;
        let end = filters.dataFim;
        if (filters.periodo !== 'personalizado') {
            const range = buildPeriodoRange(filters.periodo);
            start = range ? range.start.toISOString().slice(0, 10) : '';
            end = range ? range.end.toISOString().slice(0, 10) : '';
        }
        const params = new URLSearchParams();
        if (start) params.set('dataInicio', start);
        if (end) params.set('dataFim', end);
        const response = await fetch(getApiUrl(`/api/financeiro/exportar?${params.toString()}`), {
            headers: getApiHeaders()
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || 'Falha ao exportar lançamentos');
        if (data.downloadUrl) window.open(data.downloadUrl, '_blank', 'noopener');
        showToast('success', 'Exportação gerada');
    } catch (error) {
        showToast('error', error.message || 'Erro ao exportar');
    }
}

function renderReportBarList(rows, formatter = (value) => String(value), tone = 'sky') {
    if (!Array.isArray(rows) || !rows.length) {
        return '<div class="rounded-2xl border border-dashed border-slate-200 px-4 py-6 text-sm text-slate-400">Sem dados para o periodo selecionado.</div>';
    }
    const toneMap = {
        sky: '#0ea5e9',
        emerald: '#10b981',
        amber: '#f59e0b',
        indigo: '#6366f1'
    };
    const barColor = toneMap[tone] || toneMap.sky;
    const max = Math.max(1, ...rows.map((row) => Number(row?.value || 0)));
    return rows.map((row) => {
        const width = Math.max(4, Math.round((Number(row?.value || 0) / max) * 100));
        return `
            <div class="space-y-2">
                <div class="flex items-center justify-between gap-3 text-sm">
                    <span class="font-medium text-slate-700 truncate">${escapeHtml(row?.label || '-')}</span>
                    <span class="text-slate-500 shrink-0">${escapeHtml(formatter(row?.value || 0))}</span>
                </div>
                <div class="report-bar">
                    <span class="report-bar-fill" style="width:${width}%; background:${barColor};"></span>
                </div>
            </div>
        `;
    }).join('');
}

function renderReportsSection(data) {
    window.reportsSectionCache = data || null;
    const cards = document.getElementById('reports-cards');
    const panels = document.getElementById('reports-panels');
    if (!cards || !panels) return;
    const payload = data || { cards: {}, charts: {} };
    const rankingLimit = Number(document.getElementById('reports-ranking-limit')?.value || 10);
    const strategicCards = payload.cards || {};
    const chartsData = payload.charts || {};

    cards.innerHTML = `
        <article class="section-card p-5" style="--kpi-accent:#10b981;">
            <p class="text-xs uppercase tracking-wide text-slate-400 font-semibold">Faturamento</p>
            <p class="text-2xl font-bold text-slate-800 mt-2">${formatFinanceMoney(strategicCards.faturamentoPeriodo || 0)}</p>
        </article>
        <article class="section-card p-5" style="--kpi-accent:#0ea5e9;">
            <p class="text-xs uppercase tracking-wide text-slate-400 font-semibold">Dentistas faturando</p>
            <p class="text-2xl font-bold text-slate-800 mt-2">${Number(strategicCards.dentistasFaturando || 0)}</p>
        </article>
        <article class="section-card p-5" style="--kpi-accent:#f59e0b;">
            <p class="text-xs uppercase tracking-wide text-slate-400 font-semibold">Procedimentos realizados</p>
            <p class="text-2xl font-bold text-slate-800 mt-2">${Number(strategicCards.procedimentosRealizados || 0)}</p>
        </article>
        <article class="section-card p-5" style="--kpi-accent:#6366f1;">
            <p class="text-xs uppercase tracking-wide text-slate-400 font-semibold">Pacientes frequentes</p>
            <p class="text-2xl font-bold text-slate-800 mt-2">${Number(strategicCards.pacientesFrequentes || 0)}</p>
        </article>
        <article class="section-card p-5" style="--kpi-accent:#22c55e;">
            <p class="text-xs uppercase tracking-wide text-slate-400 font-semibold">Top paciente</p>
            <p class="text-2xl font-bold text-slate-800 mt-2">${formatFinanceMoney(strategicCards.topPacienteGasto || 0)}</p>
        </article>
    `;

    panels.innerHTML = `
        <article class="section-card p-5" style="--kpi-accent:#10b981;">
            <h4 class="text-base font-semibold text-slate-800 mb-4">Faturamento por Mes</h4>
            <div class="space-y-3">${renderReportBarList(chartsData.faturamentoPorMes || [], formatFinanceMoney, 'emerald')}</div>
        </article>
        <article class="section-card p-5" style="--kpi-accent:#0ea5e9;">
            <h4 class="text-base font-semibold text-slate-800 mb-4">Faturamento por Dentista</h4>
            <div class="space-y-3">${renderReportBarList(chartsData.faturamentoPorDentista || [], formatFinanceMoney, 'sky')}</div>
        </article>
        <article class="section-card p-5" style="--kpi-accent:#f59e0b;">
            <h4 class="text-base font-semibold text-slate-800 mb-4">Procedimentos Mais Realizados</h4>
            <div class="space-y-3">${renderReportBarList(chartsData.procedimentosMaisRealizados || [], (value) => `${Number(value || 0)}x`, 'amber')}</div>
        </article>
        <article class="section-card p-5" style="--kpi-accent:#6366f1;">
            <h4 class="text-base font-semibold text-slate-800 mb-4">Pacientes Mais Frequentes</h4>
            <div class="space-y-3">${renderReportBarList(chartsData.pacientesMaisFrequentes || [], (value) => `${Number(value || 0)} visitas`, 'indigo')}</div>
        </article>
        <article class="section-card p-5 xl:col-span-2" style="--kpi-accent:#22c55e;">
            <div class="flex items-center justify-between gap-3 mb-4">
                <h4 class="text-base font-semibold text-slate-800">Pacientes que Mais Gastaram</h4>
                <span class="text-xs text-slate-400">Top ${rankingLimit}</span>
            </div>
            <div class="space-y-3">
                ${(chartsData.rankingPacientesGasto || []).slice(0, rankingLimit).map((row, index) => `
                    <div class="report-rank-item flex items-center justify-between gap-3 px-4 py-3">
                        <div class="flex items-center gap-3 min-w-0">
                            <span class="inline-flex h-8 w-8 items-center justify-center rounded-full bg-emerald-600 text-white text-xs font-bold shrink-0">${index + 1}</span>
                            <span class="font-medium text-slate-800 truncate">${escapeHtml(row.label || 'Paciente')}</span>
                        </div>
                        <span class="font-semibold text-emerald-700 shrink-0">${formatFinanceMoney(row.value || 0)}</span>
                    </div>
                `).join('') || '<div class="rounded-2xl border border-dashed border-slate-200 px-4 py-6 text-sm text-slate-400">Nenhum ranking disponivel.</div>'}
            </div>
        </article>
    `;
}

// --- ASSINATURA -------------------------------------------
let subData = null;
let subPlans = [];
const SUB_FEATURE_LABELS = [
  { key: 'iaWhatsapp', label: 'IA no WhatsApp' },
  { key: 'agendamento', label: 'Agendamento inteligente' },
  { key: 'livechat', label: 'Atendimento humano' },
  { key: 'odontograma', label: 'Odontograma' },
  { key: 'tratamentos', label: 'Tratamentos' },
  { key: 'relatorioFinanceiro', label: 'Relatórios financeiros' },
  { key: 'campanhas', label: 'Campanhas' },
  { key: 'dashboardAvancado', label: 'Relatórios avançados' },
  { key: 'multiUsuarios', label: 'Multi-usuários' }
];
const FALLBACK_SUBSCRIPTION_PLANS = [
  {
    id: 'starter',
    name: 'Starter',
    price: 59,
    monthlyAttendances: 200,
    recommended: false,
    features: { iaWhatsapp: true, agendamento: true, livechat: true, odontograma: false, tratamentos: false, relatorioFinanceiro: false, exportacaoDados: false, campanhas: false, dashboardAvancado: false, multiUsuarios: false }
  },
  {
    id: 'basic',
    name: 'Basic',
    price: 149,
    monthlyAttendances: 600,
    recommended: false,
    features: { iaWhatsapp: true, agendamento: true, livechat: true, odontograma: true, tratamentos: true, relatorioFinanceiro: false, exportacaoDados: true, campanhas: false, dashboardAvancado: false, multiUsuarios: false }
  },
  {
    id: 'pro',
    name: 'Pro',
    price: 349,
    monthlyAttendances: 1500,
    recommended: true,
    features: { iaWhatsapp: true, agendamento: true, livechat: true, odontograma: true, tratamentos: true, relatorioFinanceiro: true, exportacaoDados: true, campanhas: true, dashboardAvancado: true, multiUsuarios: false }
  },
  {
    id: 'enterprise',
    name: 'Enterprise',
    price: 697,
    monthlyAttendances: 5000,
    recommended: false,
    features: { iaWhatsapp: true, agendamento: true, livechat: true, odontograma: true, tratamentos: true, relatorioFinanceiro: true, exportacaoDados: true, campanhas: true, dashboardAvancado: true, multiUsuarios: true }
  }
];

function showAssinaturaError(message) {
  const box = document.getElementById('sub-error');
  if (!box) return;
  box.textContent = message || 'Não foi possível carregar sua assinatura agora.';
  box.classList.remove('hidden');
}

function clearAssinaturaError() {
  const box = document.getElementById('sub-error');
  if (!box) return;
  box.textContent = '';
  box.classList.add('hidden');
}

function getCachedSubscription() {
  try {
    const raw = localStorage.getItem('zendoc_sub_cache');
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

async function loadAssinaturaSection() {
  const token = getAuthToken();
  if (!token) {
    showAssinaturaError('Sessão expirada. Faça login novamente para ver sua assinatura.');
    return;
  }
  try {
    const res = await fetch('/api/subscription/status', {
      headers: { 'Authorization': 'Bearer ' + token }
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      showAssinaturaError(payload?.message || payload?.error || 'Erro ao carregar assinatura.');
      subData = getCachedSubscription() || subData || { status: 'unknown', plan: 'basic', planName: '', planPrice: null, monthlyAttendances: 0, monthlyUsed: 0, monthlyLimit: 0, currentPeriodEnd: null, trialEndsAt: null, cancelAtPeriodEnd: false };
      renderAssinaturaSection(subData);
      await loadSubscriptionPlans(true);
      return;
    }
    clearAssinaturaError();
    subData = payload || {};
    try {
      localStorage.setItem('zendoc_sub_cache', JSON.stringify(subData));
    } catch (_) {}
    renderAssinaturaSection(subData);
    await loadSubscriptionPlans();
  } catch(e) {
    console.error('[ASSINATURA]', e);
    showAssinaturaError('Erro de conexão ao carregar assinatura.');
    const cached = getCachedSubscription();
    if (cached) {
      subData = cached;
      renderAssinaturaSection(subData);
    } else if (subData) {
      renderAssinaturaSection(subData);
    }
    await loadSubscriptionPlans(true);
  }
}

async function loadSubscriptionPlans(useFallback = false) {
  try {
    if (useFallback) throw new Error('fallback');
    const res = await fetch('/api/subscription/plans', {
      headers: { 'Authorization': 'Bearer ' + getAuthToken() }
    });
    if (!res.ok) throw new Error('Erro ao carregar planos');
    const data = await res.json().catch(() => ({}));
    subPlans = Array.isArray(data?.plans) && data.plans.length ? data.plans : FALLBACK_SUBSCRIPTION_PLANS;
    renderSubscriptionPlans();
  } catch (e) {
    console.error('[ASSINATURA][PLANS]', e);
    subPlans = FALLBACK_SUBSCRIPTION_PLANS;
    renderSubscriptionPlans();
  }
}

function renderSubscriptionPlans() {
  const grid = document.getElementById('sub-plans-grid');
  if (!grid) return;
  if (!subPlans.length) {
    grid.innerHTML = '<div class="col-span-full text-sm text-slate-400 border border-dashed border-slate-200 rounded-xl p-6">Planos indisponíveis no momento.</div>';
    return;
  }
  const current = subData?.plan || '';
  const status = subData?.status || 'active';
  grid.innerHTML = subPlans.map((plan) => {
    const isCurrent = String(plan.id) === String(current);
    const recommended = plan.recommended === true;
    const btnLabel = isCurrent ? 'Plano atual' : (status === 'trial' ? 'Assinar' : 'Selecionar');
    const btnClass = isCurrent ?
      'bg-slate-200 text-slate-500 cursor-not-allowed'
      : (recommended ? 'bg-sky-700 text-white hover:bg-sky-800' : 'bg-sky-600 text-white hover:bg-sky-700');
    const cardClass = recommended ? 'sub-plan-card sub-plan-card--recommended' : 'sub-plan-card';
    const badge = recommended ?
      '<span class="absolute -top-3 left-1/2 -translate-x-1/2 bg-sky-600 text-white text-[10px] font-bold uppercase px-3 py-1 rounded-full tracking-widest shadow">Recomendado</span>'
      : '';
    return `
      <div class="${cardClass} p-4 flex flex-col gap-3 relative">
        ${badge}
        <div class="flex items-center justify-between">
          <div>
            <p class="text-xs font-bold uppercase tracking-widest text-slate-400">${plan.name || plan.id}</p>
            <p class="text-2xl font-bold text-slate-800 mt-2">R$ ${plan.price || 0}<span class="text-sm font-semibold text-slate-400">/mês</span></p>
            <p class="text-xs text-slate-500 mt-1">${plan.monthlyAttendances || ''} atendimentos/mês</p>
          </div>
        </div>
        <ul class="space-y-2 text-xs text-slate-600 flex-1">
          ${SUB_FEATURE_LABELS.map((feat) => {
            const enabled = plan?.features?.[feat.key] !== false;
            return `<li class="flex items-center gap-2"><i class="fa-solid ${enabled ? 'fa-check text-emerald-500' : 'fa-xmark text-slate-300'}"></i>${feat.label}</li>`;
          }).join('')}
        </ul>
        <button ${isCurrent ? 'disabled' : ''} onclick="selectPlan('${plan.id}')" class="mt-auto px-3 py-2 text-sm font-semibold rounded-lg transition-colors ${btnClass}">
          ${btnLabel}
        </button>
      </div>
    `;
  }).join('');
}

function openPlanPicker() {
  const grid = document.getElementById('sub-plans-grid');
  if (grid) grid.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function selectPlan(planKey) {
  if (!planKey) return;
  const token = getAuthToken();
  if (!token) {
    showToast('error', 'Sessao expirada. Faça login novamente.');
    return;
  }
  if (!subData) {
    subData = getCachedSubscription() || null;
  }
  if (!subData) {
    showToast('error', 'Assinatura ainda carregando. Tente novamente.');
    loadAssinaturaSection();
    return;
  }
  if (String(planKey) === String(subData.plan)) return;
  const endpoint = (subData.status === 'trial') ?
    '/api/subscription/convert-trial'
    : '/api/subscription/upgrade';
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ plan: planKey })
    });
    const data = await res.json();
    if (data.checkoutUrl) {
      window.location.href = data.checkoutUrl;
      return;
    }
    if (data.success) {
      showToast('success', data.message || 'Plano atualizado com sucesso!');
      await loadAssinaturaSection();
      return;
    }
    showToast('error', data.error || 'Erro ao iniciar checkout.');
  } catch (e) {
    showToast('error', 'Erro de conexão.');
  }
}

function renderAssinaturaSection(d) {
  // Nome e preço do plano
  const isTrialLike = d.status === 'trial';
  document.getElementById('sub-plan-name').textContent = d.planName || d.plan || '';
  document.getElementById('sub-price').textContent = isTrialLike ? 'Grátis' : (d.planPrice ? 'R$ ' + d.planPrice : '');
  const monthlyUsed = Number(d.monthlyUsed || 0);
  const monthlyLimit = Number(d.monthlyLimit || d.monthlyAttendances || 0);
  document.getElementById('sub-attendances').textContent = monthlyLimit ? `${monthlyUsed}/${monthlyLimit}` : '';

  // Data
  const endDate = isTrialLike ? d.trialEndsAt : d.currentPeriodEnd;
  const endFormatted = endDate ? new Date(endDate).toLocaleDateString('pt-BR') : '';
  document.getElementById('sub-date-label').textContent = d.cancelAtPeriodEnd ? 'Acesso até' : (isTrialLike ? 'Trial até' : 'Próxima cobrança');
  document.getElementById('sub-date').textContent = endFormatted;

  // Badge de status
  const badge = document.getElementById('sub-status-badge');
  const statusMap = {
    active: { label: 'Ativo', cls: 'bg-green-100 text-green-700' },
    trial: { label: 'Trial gratuito', cls: 'bg-blue-100 text-blue-700' },
    grace: { label: 'Em atraso', cls: 'bg-amber-100 text-amber-700' },
    grace_period: { label: 'Em carência', cls: 'bg-amber-100 text-amber-700' },
    past_due: { label: 'Pagamento pendente', cls: 'bg-amber-100 text-amber-700' },
    cancelled: { label: 'Cancelado', cls: 'bg-red-100 text-red-700' },
    canceled: { label: 'Cancelado', cls: 'bg-red-100 text-red-700' },
    suspended: { label: 'Suspenso', cls: 'bg-red-100 text-red-700' },
    frozen: { label: 'Congelado', cls: 'bg-slate-100 text-slate-600' },
    restricted: { label: 'Acesso restrito', cls: 'bg-red-100 text-red-700' }
  };
  const s = statusMap[d.status] || { label: d.status, cls: 'bg-slate-100 text-slate-600' };
  badge.textContent = s.label;
  badge.className = 'text-xs font-bold px-3 py-1.5 rounded-full ' + s.cls;

  // Banners
  document.getElementById('sub-banner-trial').classList.toggle('hidden', d.status !== 'trial');
  if (d.status === 'trial' && d.trialEndsAt) {
    const dias = Math.max(0, Math.ceil((new Date(d.trialEndsAt) - Date.now()) / 86400000));
    document.getElementById('sub-banner-trial-text').textContent = `Seu trial vence em ${dias} dia(s)  ${endFormatted}. Assine para não perder seus dados.`;
  }

  const isGraceLike = d.status === 'grace' || d.status === 'grace_period' || d.status === 'past_due';
  document.getElementById('sub-banner-grace').classList.toggle('hidden', !isGraceLike);
  if (isGraceLike && d.gracePeriodUntil) {
    const dias = Math.max(0, Math.ceil((new Date(d.gracePeriodUntil) - Date.now()) / 86400000));
    document.getElementById('sub-banner-grace-text').textContent = `Você tem ${dias} dia(s) para regularizar antes do acesso ser bloqueado.`;
  }

  const usageBanner = document.getElementById('sub-banner-usage');
  if (usageBanner) {
    const pct = monthlyLimit ? Math.round((monthlyUsed / monthlyLimit) * 100) : 0;
    usageBanner.classList.toggle('hidden', !(pct >= 80));
    if (pct >= 80) {
      document.getElementById('sub-banner-usage-text').textContent = `Você já utilizou ${pct}% do limite mensal.`;
    }
  }

  document.getElementById('sub-banner-cancel').classList.toggle('hidden', !d.cancelAtPeriodEnd);
  if (d.cancelAtPeriodEnd) {
    document.getElementById('sub-banner-cancel-text').textContent = `Seu acesso continua até ${endFormatted}, quando será encerrado.`;
  }

  const usageText = document.getElementById('sub-usage-text');
  const usageBar = document.getElementById('sub-usage-bar');
  const usageNote = document.getElementById('sub-usage-note');
  if (usageText) usageText.textContent = monthlyLimit ? `${monthlyUsed} de ${monthlyLimit}` : '';
  if (usageBar) usageBar.style.width = monthlyLimit ? `${Math.min(100, Math.round((monthlyUsed / monthlyLimit) * 100))}%` : '0%';
  if (usageNote) usageNote.textContent = monthlyLimit ? 'Acompanhamento de uso mensal do plano.' : 'Limite mensal não definido.';

  // Botões
  document.getElementById('sub-btn-cancel').classList.toggle('hidden', d.status !== 'active' || d.cancelAtPeriodEnd);
  document.getElementById('sub-btn-reactivate').classList.toggle('hidden', !d.cancelAtPeriodEnd);
  document.getElementById('sub-btn-convert').classList.toggle('hidden', d.status !== 'trial');
}

function confirmarCancelamento() {
  if (!subData) return;
  const endDate = subData.currentPeriodEnd ? new Date(subData.currentPeriodEnd).toLocaleDateString('pt-BR') : '';
  document.getElementById('sub-modal-end-date').textContent = endDate;
  document.getElementById('sub-modal-cancel').classList.remove('hidden');
}

function fecharModalCancelamento() {
  document.getElementById('sub-modal-cancel').classList.add('hidden');
}

async function executarCancelamento() {
  fecharModalCancelamento();
  try {
    const res = await fetch('/api/subscription/cancel', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + getAuthToken(), 'Content-Type': 'application/json' }
    });
    const data = await res.json();
    if (data.success) {
      showToast(data.message || 'Assinatura cancelada.', 'success');
      await loadAssinaturaSection();
    } else {
      showToast(data.error || 'Erro ao cancelar.', 'error');
    }
  } catch(e) {
    showToast('Erro de conexão.', 'error');
  }
}

async function reativarAssinatura() {
  try {
    const res = await fetch('/api/subscription/reactivate', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + getAuthToken(), 'Content-Type': 'application/json' }
    });
    const data = await res.json();
    if (data.success) {
      showToast('Assinatura reativada com sucesso!', 'success');
      await loadAssinaturaSection();
    } else {
      showToast(data.error || 'Erro ao reativar.', 'error');
    }
  } catch(e) {
    showToast('Erro de conexão.', 'error');
  }
}

async function convertTrial() {
  showSection('assinatura');
}

function openSupport() {
  window.location.href = 'mailto:suporte@zendoc.com';
}

function renderSubscriptionPlans() {
  const grid = document.getElementById('sub-plans-grid');
  if (!grid) return;
  const formatMoney = (value) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(value || 0));
  if (!subPlans.length) {
    grid.innerHTML = '<div class="col-span-full text-sm text-slate-400 border border-dashed border-slate-200 rounded-xl p-6">Planos indisponíveis no momento.</div>';
    return;
  }
  const current = subData?.plan || '';
  const status = subData?.status || 'active';
  grid.innerHTML = subPlans.map((plan) => {
    const isCurrent = String(plan.id) === String(current);
    const recommended = plan.recommended === true;
    const btnLabel = isCurrent ? 'Plano atual' : (status === 'trial' ? 'Assinar' : 'Selecionar');
    const btnClass = isCurrent
      ? 'bg-slate-200 text-slate-500 cursor-not-allowed'
      : (recommended ? 'bg-sky-700 text-white hover:bg-sky-800' : 'bg-sky-600 text-white hover:bg-sky-700');
    const cardClass = recommended ? 'sub-plan-card sub-plan-card--recommended' : 'sub-plan-card';
    const badge = recommended ? '<span class="absolute -top-3 left-1/2 -translate-x-1/2 bg-sky-600 text-white text-[10px] font-bold uppercase px-3 py-1 rounded-full tracking-widest shadow">Mais escolhido</span>' : '';
    return `
      <div class="${cardClass} p-4 flex flex-col gap-3 relative">
        ${badge}
        <div class="flex items-start justify-between gap-3">
          <div>
            <p class="text-xs font-bold uppercase tracking-widest text-slate-400">${plan.name || plan.id}</p>
            <p class="text-2xl font-bold text-slate-800 mt-2">${formatMoney(plan.price)}<span class="text-sm font-semibold text-slate-400">/mês</span></p>
            <p class="text-xs text-slate-500 mt-1">${formatMoney(plan.annualMonthly || plan.price)}/mês no anual</p>
          </div>
          ${plan.badge ? `<span class="text-[10px] font-semibold px-2 py-1 rounded-full bg-slate-100 text-slate-600">${plan.badge}</span>` : ''}
        </div>
        <div class="rounded-xl bg-slate-50 border border-slate-200 p-3 text-xs text-slate-600 space-y-1">
          <p><strong>${plan.monthlyAttendances >= 99999 ? 'Ilimitado' : Number(plan.monthlyAttendances || 0).toLocaleString('pt-BR')}</strong> atendimentos/mês</p>
          <p><strong>${plan.monthlyAiConversations ? Number(plan.monthlyAiConversations).toLocaleString('pt-BR') : '—'}</strong> conversas IA/mês</p>
          <p>${plan.targetProfile || plan.description || ''}</p>
        </div>
        <ul class="space-y-2 text-xs text-slate-600 flex-1">
          ${SUB_FEATURE_LABELS.map((feat) => {
            const enabled = plan?.features?.[feat.key] !== false;
            return `<li class="flex items-center gap-2"><i class="fa-solid ${enabled ? 'fa-check text-emerald-500' : 'fa-xmark text-slate-300'}"></i>${feat.label}</li>`;
          }).join('')}
        </ul>
        <button ${isCurrent ? 'disabled' : ''} onclick="selectPlan('${plan.id}')" class="mt-auto px-3 py-2 text-sm font-semibold rounded-lg transition-colors ${btnClass}">
          ${btnLabel}
        </button>
      </div>
    `;
  }).join('');
}

function renderAssinaturaSection(d) {
  const formatMoney = (value) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(value || 0));
  const isTrialLike = d.status === 'trial';
  document.getElementById('sub-plan-name').textContent = d.planName || d.plan || '—';
  document.getElementById('sub-price').textContent = isTrialLike ? 'Grátis' : formatMoney(d.planPrice || 0);
  const monthlyUsed = Number(d.monthlyUsed || 0);
  const monthlyLimit = Number(d.monthlyLimit || d.monthlyAttendances || 0);
  document.getElementById('sub-attendances').textContent = monthlyLimit ? `${monthlyUsed}/${monthlyLimit}` : '—';
  const endDate = isTrialLike ? d.trialEndsAt : d.currentPeriodEnd;
  const endFormatted = endDate ? new Date(endDate).toLocaleDateString('pt-BR') : '—';
  document.getElementById('sub-date-label').textContent = d.cancelAtPeriodEnd ? 'Acesso até' : (isTrialLike ? 'Trial até' : 'Próxima cobrança');
  document.getElementById('sub-date').textContent = endFormatted;

  const badge = document.getElementById('sub-status-badge');
  const statusMap = {
    active: { label: 'Ativo', cls: 'bg-green-100 text-green-700' },
    trial: { label: 'Trial gratuito', cls: 'bg-blue-100 text-blue-700' },
    grace: { label: 'Em atraso', cls: 'bg-amber-100 text-amber-700' },
    grace_period: { label: 'Em carência', cls: 'bg-amber-100 text-amber-700' },
    past_due: { label: 'Pagamento pendente', cls: 'bg-amber-100 text-amber-700' },
    cancelled: { label: 'Cancelado', cls: 'bg-red-100 text-red-700' },
    canceled: { label: 'Cancelado', cls: 'bg-red-100 text-red-700' },
    suspended: { label: 'Suspenso', cls: 'bg-red-100 text-red-700' },
    frozen: { label: 'Congelado', cls: 'bg-slate-100 text-slate-600' },
    restricted: { label: 'Acesso restrito', cls: 'bg-red-100 text-red-700' }
  };
  const s = statusMap[d.status] || { label: d.statusLabel || d.status, cls: 'bg-slate-100 text-slate-600' };
  badge.textContent = s.label;
  badge.className = 'text-xs font-bold px-3 py-1.5 rounded-full ' + s.cls;

  document.getElementById('sub-banner-trial').classList.toggle('hidden', d.status !== 'trial');
  if (d.status === 'trial' && d.trialEndsAt) {
    const dias = Math.max(0, Math.ceil((new Date(d.trialEndsAt) - Date.now()) / 86400000));
    document.getElementById('sub-banner-trial-text').textContent = `Seu trial vence em ${dias} dia(s) — ${endFormatted}. Assine para não perder seus dados.`;
  }

  const isGraceLike = d.status === 'grace' || d.status === 'grace_period' || d.status === 'past_due';
  document.getElementById('sub-banner-grace').classList.toggle('hidden', !isGraceLike);
  if (isGraceLike && d.gracePeriodUntil) {
    const dias = Math.max(0, Math.ceil((new Date(d.gracePeriodUntil) - Date.now()) / 86400000));
    document.getElementById('sub-banner-grace-text').textContent = `Você tem ${dias} dia(s) para regularizar antes do acesso ser bloqueado.`;
  }

  const usageBanner = document.getElementById('sub-banner-usage');
  if (usageBanner) {
    const pct = monthlyLimit ? Math.round((monthlyUsed / monthlyLimit) * 100) : 0;
    usageBanner.classList.toggle('hidden', !(pct >= 80));
    if (pct >= 80) {
      document.getElementById('sub-banner-usage-text').textContent = `Você já utilizou ${pct}% do limite mensal.`;
    }
  }

  document.getElementById('sub-banner-cancel').classList.toggle('hidden', !d.cancelAtPeriodEnd);
  if (d.cancelAtPeriodEnd) {
    document.getElementById('sub-banner-cancel-text').textContent = `Seu acesso segue liberado até ${endFormatted}.`;
  }

  const expired = d.status === 'restricted' || d.status === 'suspended' || d.status === 'frozen' || d.status === 'canceled' || d.status === 'cancelled';
  document.getElementById('sub-banner-expired').classList.toggle('hidden', !expired);
  if (expired) {
    document.getElementById('sub-banner-expired-text').textContent = `Regularize o plano para recuperar WhatsApp, IA e a operação completa da clínica.`;
  }

  const usageText = document.getElementById('sub-usage-text');
  const usageBar = document.getElementById('sub-usage-bar');
  const usageNote = document.getElementById('sub-usage-note');
  if (usageText) usageText.textContent = monthlyLimit ? `${monthlyUsed} de ${monthlyLimit}` : '—';
  if (usageBar) usageBar.style.width = monthlyLimit ? `${Math.min(100, Math.round((monthlyUsed / monthlyLimit) * 100))}%` : '0%';
  if (usageNote) {
    const parts = [];
    if (d.monthlyAiConversations) parts.push(`${Number(d.monthlyAiConversations).toLocaleString('pt-BR')} conversas IA/mês`);
    if (d.supportLevel) parts.push(`Suporte ${d.supportLevel.toLowerCase()}`);
    usageNote.textContent = parts.length ? parts.join(' • ') : 'Acompanhamento de uso mensal do plano.';
  }

  document.getElementById('sub-btn-cancel').classList.toggle('hidden', d.status !== 'active' || d.cancelAtPeriodEnd);
  document.getElementById('sub-btn-reactivate').classList.toggle('hidden', !d.cancelAtPeriodEnd);
  document.getElementById('sub-btn-convert').classList.toggle('hidden', d.status !== 'trial');
}

async function loadReportsSection() {
    if (getCurrentActorRole() !== 'chefe') return;
    const cards = document.getElementById('reports-cards');
    const panels = document.getElementById('reports-panels');
    if (cards) cards.innerHTML = '<div class="section-card p-5 text-sm text-slate-400">Carregando relatórios...</div>';
    if (panels) panels.innerHTML = '<div class="section-card p-5 text-sm text-slate-400">Gerando analises...</div>';
    try {
        const period = document.getElementById('reports-period-filter')?.value || '30d';
        const response = await fetch(getApiUrl(`/api/reports/strategic?period=${encodeURIComponent(period)}`), {
            headers: getApiHeaders()
        });
        const data = await response.json().catch(() => ({}));
        // FIX: se 403 por feature bloqueada, não mostra erro  seção já está oculta pelo sistema
        if (response.status === 403 && data.locked) return;
        if (!response.ok) throw new Error(data.error || 'Falha ao carregar relatórios');
        renderReportsSection(data);
    } catch (error) {
        showToast('error', error.message || 'Erro ao carregar relatórios');
        renderReportsSection({ cards: {}, charts: {} });
    }
}

// === FUNIL DE VENDAS (KANBAN) ===
function formatVendasDate(value) {
    if (!value) return '-';
    const dt = new Date(value);
    if (Number.isNaN(dt.getTime())) return '-';
    return dt.toLocaleDateString('pt-BR');
}

function buildPeriodoRange(periodo, mesOverride, anoOverride) {
    const period = String(periodo || '').trim().toLowerCase();
    const now = new Date();
    if (!period) return null;
    if (period === 'hoje') {
        const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
        return { start, end };
    }
    if (period === 'semana') {
        const day = now.getDay();
        const diff = day === 0 ? -6 : 1 - day;
        const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() + diff);
        start.setHours(0, 0, 0, 0);
        const end = new Date(start);
        end.setDate(start.getDate() + 6);
        end.setHours(23, 59, 59, 999);
        return { start, end };
    }
    if (period === 'mes') {
        const start = new Date(now.getFullYear(), now.getMonth(), 1);
        const end = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
        return { start, end };
    }
    if (period === 'personalizado') {
        const year = Number(anoOverride || now.getFullYear()) || now.getFullYear();
        const month = Math.max(1, Math.min(12, Number(mesOverride || now.getMonth() + 1) || (now.getMonth() + 1)));
        const start = new Date(year, month - 1, 1);
        const end = new Date(year, month, 0, 23, 59, 59, 999);
        return { start, end };
    }
    return null;
}

function filterVendasOportunidades() {
    const period = document.getElementById('vendas-periodo')?.value || '';
    const dentistFilter = String(document.getElementById('vendas-dentista')?.value || '').trim().toLowerCase();
    const range = buildPeriodoRange(period);
    return (vendasState.oportunidades || []).filter((opp) => {
        if (range) {
            const date = new Date(opp.data_criacao || opp.data_atualizacao || opp.createdAt || opp.updatedAt || '');
            if (Number.isNaN(date.getTime()) || date < range.start || date > range.end) return false;
        }
        if (dentistFilter) {
            const name = String(opp.dentista || opp.orcamento?.responsavel || opp.orcamento?.dentista || opp.orcamento?.dentista_nome || '').toLowerCase();
            if (!name.includes(dentistFilter)) return false;
        }
        return true;
    });
}

function renderVendasBoard() {
    const board = document.getElementById('vendas-board');
    if (!board) return;
    const etapas = Array.isArray(vendasState.etapas) ? vendasState.etapas : [];
    if (!etapas.length) {
        board.innerHTML = '<div class="bg-white rounded-2xl border border-slate-200 p-6 text-sm text-slate-500">Nenhuma etapa cadastrada.</div>';
        return;
    }
    const oportunidades = filterVendasOportunidades();
    const columns = etapas.map((etapa) => {
        const items = oportunidades.filter((opp) => String(opp.etapa_id) === String(etapa.id));
        const total = items.reduce((sum, item) => sum + Number(item.valor || item.orcamento?.valor_total || 0), 0);
        const cards = items.length
            ? items.map((item) => `
                <div class="vendas-card border border-slate-200 rounded-xl p-3 bg-slate-50 hover:bg-white transition" draggable="true" data-opp-id="${item.id}">
                    <div class="flex items-center justify-between gap-2">
                        <h5 class="text-sm font-semibold text-slate-800 truncate">${escapeHtml(item.paciente?.name || item.paciente?.nome || 'Paciente')}</h5>
                        <span class="text-xs font-semibold text-emerald-700 shrink-0">${formatFinanceMoney(item.valor || item.orcamento?.valor_total || 0)}</span>
                    </div>
                    <p class="text-xs text-slate-500 mt-1">${formatVendasDate(item.data_criacao || item.data_atualizacao)}</p>
                </div> ?
            `).join('')
            : '<div class="text-xs text-slate-400 text-center border border-dashed border-slate-200 rounded-xl py-4">Sem oportunidades</div>';
        return `
            <div class="vendas-column bg-white rounded-2xl border border-slate-200 p-4 flex flex-col gap-4" data-etapa-id="${etapa.id}">
                <div class="flex items-start justify-between gap-3">
                    <div>
                        <div class="flex items-center gap-2">
                            <span class="h-2.5 w-2.5 rounded-full" style="background:${etapa.cor || '#cbd5f5'}"></span>
                            <h4 class="text-sm font-semibold text-slate-800">${escapeHtml(etapa.nome || 'Etapa')}</h4>
                        </div>
                        <p class="text-xs text-slate-500 mt-1">${items.length} oportunidades ? ${formatFinanceMoney(total)}</p>
                    </div>
                    <span class="text-[10px] uppercase tracking-wide font-semibold text-slate-400">${escapeHtml(etapa.tipo || 'normal')}</span>
                </div>
                <div class="vendas-dropzone space-y-3" data-etapa-dropzone="${etapa.id}">
                    ${cards}
                </div>
            </div>
        `;
    }).join('');
    board.innerHTML = columns;
    attachVendasDragHandlers();
}

function attachVendasDragHandlers() {
    const cards = document.querySelectorAll('.vendas-card');
    cards.forEach((card) => {
        card.addEventListener('dragstart', (event) => {
            event.dataTransfer?.setData('text/plain', card.dataset.oppId || '');
            event.dataTransfer?.setDragImage(card, 10, 10);
        });
    });
    const columns = document.querySelectorAll('.vendas-column');
    columns.forEach((col) => {
        col.addEventListener('dragover', (event) => {
            event.preventDefault();
        });
        col.addEventListener('drop', (event) => {
            event.preventDefault();
            const oppId = event.dataTransfer?.getData('text/plain');
            const etapaId = col.dataset.etapaId;
            if (!oppId || !etapaId) return;
            handleVendasDrop(oppId, etapaId);
        });
    });
}

async function handleVendasDrop(oppId, etapaId) {
    const oportunidade = (vendasState.oportunidades || []).find((opp) => String(opp.id) === String(oppId));
    if (!oportunidade) return;
    if (String(oportunidade.etapa_id) === String(etapaId)) return;
    const etapa = (vendasState.etapas || []).find((row) => String(row.id) === String(etapaId));
    if (!etapa) return;

    try {
        if (String(etapa.tipo || '').toLowerCase() === 'ganho' && oportunidade.orcamento_id) {
            const confirmacao = await openConfirmDialog({
                title: 'Aprovar orçamento',
                message: 'Confirmar aprovação do orçamento vinculado?',
                confirmText: 'Aprovar',
                tone: 'success'
            });
            if (!confirmacao) return;
            const response = await fetch(getApiUrl(`/api/orcamentos/${encodeURIComponent(oportunidade.orcamento_id)}/aprovar`), {
                method: 'POST',
                headers: getApiHeaders()
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(data.error || 'Falha ao aprovar orçamento');
            showToast('success', 'Orçamento aprovado e oportunidade atualizada');
        } else {
            let observacao = '';
            if (String(etapa.tipo || '').toLowerCase() === 'perdido') {
                const resposta = await openPromptDialog({
                    title: 'Motivo da perda',
                    message: 'Informe o motivo (opcional) para marcar como perdido.',
                    label: 'Motivo (opcional)',
                    confirmText: 'Salvar',
                    tone: 'warning'
                });
                observacao = resposta || '';
            }
            await updateVendasOportunidadeEtapa(oppId, etapaId, observacao);
        }
        await loadVendasBoard();
    } catch (error) {
        showToast('error', error.message || 'Erro ao mover oportunidade');
    }
}

async function updateVendasOportunidadeEtapa(oppId, etapaId, observacao = '') {
    const response = await fetch(getApiUrl(`/api/vendas/oportunidades/${encodeURIComponent(oppId)}/etapa`), {
        method: 'PUT',
        headers: getApiHeaders(),
        body: JSON.stringify({ etapa_id: etapaId, observacao })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Falha ao mover oportunidade');
    return data;
}

function ensureVendasUi() {
    if (vendasUiReady) return;
    vendasUiReady = true;
    const periodSelect = document.getElementById('vendas-periodo');
    if (periodSelect) periodSelect.addEventListener('change', renderVendasBoard);
    const dentistaInput = document.getElementById('vendas-dentista');
    if (dentistaInput) dentistaInput.addEventListener('input', () => {
        renderVendasBoard();
    });
}

async function loadVendasBoard() {
    if (!currentTenantId) return;
    ensureVendasUi();
    const board = document.getElementById('vendas-board');
    if (board) board.innerHTML = '<div class="bg-white rounded-2xl border border-slate-200 p-6 text-sm text-slate-500">Carregando funil...</div>';
    try {
        const [etapasRes, oppRes] = await Promise.all([
            fetch(getApiUrl('/api/vendas/etapas'), { headers: getApiHeaders() }),
            fetch(getApiUrl('/api/vendas/oportunidades'), { headers: getApiHeaders() })
        ]);
        const etapasData = await etapasRes.json().catch(() => ({}));
        const oppData = await oppRes.json().catch(() => ({}));
        if (!etapasRes.ok) throw new Error(etapasData.error || 'Falha ao carregar etapas');
        if (!oppRes.ok) throw new Error(oppData.error || 'Falha ao carregar oportunidades');
        vendasState.etapas = Array.isArray(etapasData.etapas) ? etapasData.etapas : [];
        vendasState.oportunidades = Array.isArray(oppData.oportunidades) ? oppData.oportunidades : [];
        renderVendasBoard();
    } catch (error) {
        showToast('error', error.message || 'Erro ao carregar funil');
        if (board) board.innerHTML = '<div class="bg-white rounded-2xl border border-slate-200 p-6 text-sm text-slate-500">Falha ao carregar funil.</div>';
    }
}

function populateVendasModalSelects() {
    const patientSelect = document.getElementById('vendas-oportunidade-paciente');
    if (patientSelect) {
        patientSelect.innerHTML = (patients || []).map((p) => `<option value="${p.id}">${escapeHtml(p.name || p.nome || 'Paciente')}</option>`).join('');
    }
    const etapaSelect = document.getElementById('vendas-oportunidade-etapa');
    if (etapaSelect) {
        etapaSelect.innerHTML = (vendasState.etapas || []).map((e) => `<option value="${e.id}">${escapeHtml(e.nome || 'Etapa')}</option>`).join('');
    }
}

async function openVendasOportunidadeModal() {
    await loadPatients();
    if (!vendasState.etapas.length) await loadVendasBoard();
    populateVendasModalSelects();
    const valorInput = document.getElementById('vendas-oportunidade-valor');
    const obsInput = document.getElementById('vendas-oportunidade-observacao');
    if (valorInput) valorInput.value = '';
    if (obsInput) obsInput.value = '';
    openModal('vendas-oportunidade-modal');
}

async function saveVendasOportunidade() {
    const pacienteId = document.getElementById('vendas-oportunidade-paciente')?.value;
    const etapaId = document.getElementById('vendas-oportunidade-etapa')?.value;
    const valor = Number(document.getElementById('vendas-oportunidade-valor')?.value || 0) || 0;
    const observacao = String(document.getElementById('vendas-oportunidade-observacao')?.value || '').trim();
    if (!pacienteId || !etapaId) {
        showToast('error', 'Selecione paciente e etapa');
        return;
    }
    try {
        const response = await fetch(getApiUrl('/api/vendas/oportunidades'), {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify({ paciente_id: pacienteId, etapa_id: etapaId, valor, observacao, origem: 'manual' })
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || 'Falha ao criar oportunidade');
        showToast('success', 'Oportunidade criada');
        closeModal('vendas-oportunidade-modal');
        await loadVendasBoard();
    } catch (error) {
        showToast('error', error.message || 'Erro ao criar oportunidade');
    }
}

function openVendasEtapaModal() {
    const nomeInput = document.getElementById('vendas-etapa-nome');
    const corInput = document.getElementById('vendas-etapa-cor');
    if (nomeInput) nomeInput.value = '';
    if (corInput) corInput.value = '#3B82F6';
    openModal('vendas-etapa-modal');
}

async function saveVendasEtapa() {
    const nome = String(document.getElementById('vendas-etapa-nome')?.value || '').trim();
    const cor = String(document.getElementById('vendas-etapa-cor')?.value || '#3B82F6').trim();
    if (!nome) {
        showToast('error', 'Informe o nome da etapa');
        return;
    }
    try {
        const response = await fetch(getApiUrl('/api/vendas/etapas'), {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify({ nome, cor })
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || 'Falha ao criar etapa');
        showToast('success', 'Etapa criada');
        closeModal('vendas-etapa-modal');
        await loadVendasBoard();
    } catch (error) {
        showToast('error', error.message || 'Erro ao criar etapa');
    }
}

// === INTELIGÊNCIA ===
function formatDateInput(value) {
    if (!(value instanceof Date)) return '';
    const year = value.getFullYear();
    const month = String(value.getMonth() + 1).padStart(2, '0');
    const day = String(value.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

function buildInteligenciaQueryParams() {
    const tipo = document.getElementById('intel-tipo')?.value || 'vendas';
    const periodo = document.getElementById('intel-periodo')?.value || 'mes';
    const mes = document.getElementById('intel-mes')?.value || '';
    const ano = document.getElementById('intel-ano')?.value || '';
    const range = buildPeriodoRange(periodo, mes, ano);
    const params = new URLSearchParams();
    if (tipo) params.set('tipo', tipo);
    if (range) {
        params.set('dataInicio', formatDateInput(range.start));
        params.set('dataFim', formatDateInput(range.end));
    }
    return params;
}

function syncIntelPeriodFields() {
    const periodo = document.getElementById('intel-periodo')?.value || 'mes';
    const custom = periodo === 'personalizado';
    const mesSelect = document.getElementById('intel-mes');
    const anoSelect = document.getElementById('intel-ano');
    if (mesSelect) mesSelect.disabled = !custom;
    if (anoSelect) anoSelect.disabled = !custom;
}

function populateIntelYearOptions() {
    const select = document.getElementById('intel-ano');
    if (!select || select.dataset.ready === 'true') return;
    const now = new Date();
    const current = now.getFullYear();
    const years = [];
    for (let y = current - 3; y <= current + 1; y += 1) years.push(y);
    select.innerHTML = '<option value="">Ano</option>' + years.map((y) => `<option value="${y}">${y}</option>`).join('');
    select.dataset.ready = 'true';
}

function ensureInteligenciaUi() {
    if (inteligenciaUiReady) return;
    inteligenciaUiReady = true;
    populateIntelYearOptions();
    syncIntelPeriodFields();
    const periodo = document.getElementById('intel-periodo');
    if (periodo) periodo.addEventListener('change', syncIntelPeriodFields);
    document.querySelectorAll('.intel-tab-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('.intel-tab-btn').forEach((other) => other.classList.remove('is-active'));
            btn.classList.add('is-active');
            inteligenciaState.tab = String(btn.dataset.tab || 'profissionais');
            inteligenciaState.page = 1;
            loadInteligencia();
        });
    });
}

async function loadInteligencia() {
    if (!currentTenantId) return;
    ensureInteligenciaUi();
    const tableBody = document.getElementById('intel-table-body');
    if (tableBody) tableBody.innerHTML = '<tr><td colspan="3" class="px-6 py-8 text-center text-slate-500">Carregando relatórios...</td></tr>';
    const tab = inteligenciaState.tab || 'profissionais';
    const endpointMap = {
        profissionais: '/api/relatorios/vendas/profissionais',
        planos: '/api/relatorios/vendas/planos',
        tratamentos: '/api/relatorios/vendas/tratamentos',
        especialidades: '/api/relatorios/vendas/especialidades'
    };
    const endpoint = endpointMap[tab] || endpointMap.profissionais;
    const params = buildInteligenciaQueryParams();
    if (tab === 'tratamentos') {
        params.set('page', String(inteligenciaState.page || 1));
        params.set('limit', String(inteligenciaState.limit || 10));
    }
    try {
        const response = await fetch(getApiUrl(`${endpoint}?${params.toString()}`), {
            headers: getApiHeaders()
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || 'Falha ao carregar relatórios');
        let rows = [];
        if (tab === 'tratamentos' && data && typeof data === 'object') {
            rows = Array.isArray(data.items) ? data.items : [];
            inteligenciaState.total = Number(data.total || rows.length || 0);
            inteligenciaState.page = Number(data.page || 1);
            inteligenciaState.limit = Number(data.limit || inteligenciaState.limit || 10);
        } else {
            rows = Array.isArray(data) ? data : [];
        }
        inteligenciaState.rows = rows;
        renderInteligenciaTable(tab, rows);
        await loadInteligenciaSidePanels();
    } catch (error) {
        showToast('error', error.message || 'Erro ao carregar inteligência');
        if (tableBody) tableBody.innerHTML = '<tr><td colspan="3" class="px-6 py-8 text-center text-slate-500">Falha ao carregar relatórios.</td></tr>';
    }
}

function renderInteligenciaTable(tab, rows) {
    const body = document.getElementById('intel-table-body');
    if (!body) return;
    if (!Array.isArray(rows) || rows.length === 0) {
        body.innerHTML = '<tr><td colspan="3" class="px-6 py-8 text-center text-slate-500">Sem dados para o período.</td></tr>';
        return;
    }
    const renderRow = (name, qtd, valor, clickable = false) => {
        const safeName = escapeHtml(name || '-');
        const nameCell = clickable ?
            `<button class="intel-link" onclick="openIntelTreatmentDetail('${String(name || '').replace(/\\/g, '\\\\').replace(/'/g, '\\\'')}')">${safeName}</button>`
            : `<span class="font-semibold text-slate-700">${safeName}</span>`;
        return `
            <tr class="intel-table-row">
                <td class="px-4 py-3">${nameCell}</td>
                <td class="px-4 py-3 text-slate-600">${Number(qtd || 0)}</td>
                <td class="px-4 py-3 text-right font-semibold text-emerald-700">${formatFinanceMoney(valor || 0)}</td>
            </tr>
        `;
    };
    const html = rows.map((row) => {
        if (tab === 'profissionais') return renderRow(row.dentista, row.qtd_tratamentos, row.valor_total);
        if (tab === 'planos') return renderRow(row.plano, row.qtd, row.valor_total);
        if (tab === 'tratamentos') return renderRow(row.tratamento_nome, row.qtd, row.valor_total, true);
        return renderRow(row.especialidade, row.qtd, row.valor_total);
    }).join('');
    body.innerHTML = html;
}

async function loadInteligenciaSidePanels() {
    const financeBox = document.getElementById('intel-finance-summary');
    const patientBox = document.getElementById('intel-patient-summary');
    const financeEnabled = currentFeatures.financeiro !== false;
    if (financeBox) {
        if (financeEnabled) {
            financeBox.classList.remove('hidden');
            financeBox.innerHTML = '<div class="text-xs text-slate-400">Carregando...</div>';
        } else {
            financeBox.classList.add('hidden');
        }
    }
    if (patientBox) patientBox.innerHTML = '<div class="text-xs text-slate-400">Carregando...</div>';
    const now = new Date();
    const periodo = document.getElementById('intel-periodo')?.value || 'mes';
    const mes = Number(document.getElementById('intel-mes')?.value || now.getMonth() + 1) || now.getMonth() + 1;
    const ano = Number(document.getElementById('intel-ano')?.value || now.getFullYear()) || now.getFullYear();
    const useCustomMonth = periodo === 'personalizado';
    const queryMonth = useCustomMonth ? mes : now.getMonth() + 1;
    const queryYear = useCustomMonth ? ano : now.getFullYear();
    try {
        const requests = [];
        if (financeEnabled) {
            requests.push(fetch(getApiUrl(`/api/relatorios/financeiro/resumo?mes=${encodeURIComponent(queryMonth)}&ano=${encodeURIComponent(queryYear)}`), { headers: getApiHeaders() }));
        }
        requests.push(fetch(getApiUrl('/api/relatorios/pacientes/resumo'), { headers: getApiHeaders() }));
        const responses = await Promise.all(requests);
        const financeRes = financeEnabled ? responses[0] : null;
        const patientRes = financeEnabled ? responses[1] : responses[0];
        const finance = financeRes ? await financeRes.json().catch(() => ({})) : {};
        const patientsSummary = await patientRes.json().catch(() => ({}));
        if (financeEnabled && financeRes && financeRes.ok && financeBox) {
            const row = (label, value) => `
                <div class="intel-summary-row flex items-center justify-between">
                    <div>
                        <p class="intel-summary-label">${label}</p>
                        <p class="intel-summary-value">${formatFinanceMoney(value || 0)}</p>
                    </div>
                    <button onclick="showSection('finance')" class="intel-summary-action">VER</button>
                </div>
            `;
            financeBox.innerHTML = `
                ${row('Recebido', finance.receitas_recebidas)}
                ${row('A receber', finance.receitas_a_receber)}
                ${row('Receitas previstas', finance.receitas_previstas)}
                ${row('Pago', finance.despesas_pagas)}
                ${row('A pagar', finance.despesas_a_pagar)}
                ${row('Despesas previstas', finance.despesas_previstas)}
                <div class="intel-summary-balance">
                    <span>Saldo</span>
                    <span>${formatFinanceMoney(finance.saldo || 0)}</span>
                </div>
            `;
        }
        if (patientRes.ok && patientBox) {
            const renderPatientItem = (label, value, onClick) => `
                <div class="intel-summary-row flex items-center justify-between">
                    <div>
                        <p class="intel-summary-label">${label}</p>
                        <p class="intel-summary-value">${Number(value || 0)}</p>
                    </div>
                    <button onclick="${onClick}" class="intel-summary-action">VER</button>
                </div>
            `;
            patientBox.innerHTML = `
                ${renderPatientItem('Total cadastrados', patientsSummary.total, "showSection('patients')")}
                ${renderPatientItem('Aniversariantes', patientsSummary.aniversariantes_mes, "showSection('patients')")}
                ${renderPatientItem('Atendidos 6 meses', patientsSummary.atendidos_6_meses, "showSection('patients')")}
                ${renderPatientItem('Débitos em atraso', patientsSummary.com_debito_atraso, "showSection('patients')")}
                ${renderPatientItem('Novos no mês', patientsSummary.novos_no_mes, "showSection('patients')")}
                ${renderPatientItem('Tratamento aberto', patientsSummary.tratamento_aberto_sem_consulta, "showSection('patients')")}
            `;
        }
    } catch (error) {
        if (financeEnabled && financeBox) financeBox.innerHTML = '<div class="text-xs text-slate-400">Falha ao carregar financeiro.</div>';
        if (patientBox) patientBox.innerHTML = '<div class="text-xs text-slate-400">Falha ao carregar pacientes.</div>';
    }
}

function exportInteligenciaCsv() {
    const rows = inteligenciaState.rows || [];
    if (!rows.length) {
        showToast('error', 'Sem dados para exportar');
        return;
    }
    const tab = inteligenciaState.tab || 'profissionais';
    const header = ['Nome', 'Qtd', 'Valor'];
    const csvLines = [header.join(';')];
    rows.forEach((row) => {
        let name = '';
        let qtd = 0;
        let valor = 0;
        if (tab === 'profissionais') {
            name = row.dentista || '';
            qtd = row.qtd_tratamentos || 0;
            valor = row.valor_total || 0;
        } else if (tab === 'planos') {
            name = row.plano || '';
            qtd = row.qtd || 0;
            valor = row.valor_total || 0;
        } else if (tab === 'tratamentos') {
            name = row.tratamento_nome || '';
            qtd = row.qtd || 0;
            valor = row.valor_total || 0;
        } else {
            name = row.especialidade || '';
            qtd = row.qtd || 0;
            valor = row.valor_total || 0;
        }
        const safe = (value) => `"${String(value || '').replace(/\"/g, '""')}"`;
        csvLines.push([safe(name), safe(qtd), safe(valor)].join(';'));
    });
    const csvContent = '\uFEFF' + csvLines.join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `relatorio-${tab}-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
}

async function openIntelTreatmentDetail(nome) {
    inteligenciaState.detail = {
        nome: String(nome || '').trim(),
        page: 1,
        limit: 10,
        total: 0
    };
    const title = document.getElementById('intel-detail-title');
    if (title) title.textContent = `Detalhe - ${inteligenciaState.detail.nome || 'Tratamento'}`;
    openModal('intel-treatment-detail-modal');
    await loadIntelTreatmentDetail();
}

async function loadIntelTreatmentDetail() {
    const body = document.getElementById('intel-detail-body');
    if (body) body.innerHTML = '<tr><td colspan="4" class="px-6 py-6 text-center text-slate-500">Carregando...</td></tr>';
    const detail = inteligenciaState.detail || {};
    if (!detail.nome) return;
    const params = buildInteligenciaQueryParams();
    params.set('page', String(detail.page || 1));
    params.set('limit', String(detail.limit || 10));
    try {
        const response = await fetch(getApiUrl(`/api/relatorios/vendas/tratamentos/${encodeURIComponent(detail.nome)}/detalhe?${params.toString()}`), {
            headers: getApiHeaders()
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || 'Falha ao carregar detalhe');
        const rows = Array.isArray(data.items) ? data.items : [];
        inteligenciaState.detail.total = Number(data.total || rows.length || 0);
        inteligenciaState.detail.page = Number(data.page || detail.page || 1);
        if (body) {
            body.innerHTML = rows.length
                ? rows.map((row) => `
                    <tr class="border-b border-slate-100">
                        <td class="px-4 py-3 text-slate-600">${escapeHtml(row.data || '-')}</td>
                        <td class="px-4 py-3 text-slate-700">${escapeHtml(row.paciente_nome || 'Paciente')}</td>
                        <td class="px-4 py-3 text-slate-600">${escapeHtml(row.plano || '-')}</td>
                        <td class="px-4 py-3 text-right font-semibold text-emerald-700">${formatFinanceMoney(row.valor || 0)}</td>
                    </tr> ?
                `).join('')
                : '<tr><td colspan="4" class="px-6 py-6 text-center text-slate-500">Sem detalhes.</td></tr>';
        }
    } catch (error) {
        if (body) body.innerHTML = '<tr><td colspan="4" class="px-6 py-6 text-center text-slate-500">Falha ao carregar detalhes.</td></tr>';
    }
}

async function changeIntelDetailPage(delta) {
    const detail = inteligenciaState.detail || {};
    const nextPage = Math.max(1, Number(detail.page || 1) + Number(delta || 0));
    const maxPage = Math.max(1, Math.ceil((detail.total || 0) / (detail.limit || 10)));
    if (nextPage > maxPage) return;
    inteligenciaState.detail.page = nextPage;
    await loadIntelTreatmentDetail();
}

window.setFinancePeriod = setFinancePeriod;
window.loadFinanceDashboard = loadFinanceDashboard;
window.openFinancePaymentModal = openFinancePaymentModal;
window.handleFinancePaymentSearchInput = handleFinancePaymentSearchInput;
window.selectFinancePatient = selectFinancePatient;
window.handleFinanceParcelaSelectChange = handleFinanceParcelaSelectChange;
window.submitFinancePayment = submitFinancePayment;
window.openFinanceExpenseModal = openFinanceExpenseModal;
window.submitFinanceExpense = submitFinanceExpense;
window.openFinancePlanModal = openFinancePlanModal;
window.submitFinancePlan = submitFinancePlan;
window.notifyFinanceParcela = notifyFinanceParcela;
window.exportFinanceCsv = exportFinanceCsv;
window.switchFinanceFlowTab = switchFinanceFlowTab;
window.applyFinanceFlowFilters = applyFinanceFlowFilters;
window.openFinanceFlowAddModal = openFinanceFlowAddModal;
window.addFinanceFlowItem = addFinanceFlowItem;
window.removeFinanceFlowItem = removeFinanceFlowItem;
window.submitFinanceFlowAdd = submitFinanceFlowAdd;
window.exportFinanceFlow = exportFinanceFlow;
window.loadFinanceComissoes = loadFinanceComissoes;
window.receiveFinanceLancamento = receiveFinanceLancamento;
window.loadReportsSection = loadReportsSection;
window.renderReportsSection = renderReportsSection;
window.loadVendasBoard = loadVendasBoard;
window.openVendasOportunidadeModal = openVendasOportunidadeModal;
window.saveVendasOportunidade = saveVendasOportunidade;
window.openVendasEtapaModal = openVendasEtapaModal;
window.saveVendasEtapa = saveVendasEtapa;
window.loadInteligencia = loadInteligencia;
window.exportInteligenciaCsv = exportInteligenciaCsv;
window.openIntelTreatmentDetail = openIntelTreatmentDetail;
window.changeIntelDetailPage = changeIntelDetailPage;
window.switchTreatmentRegionTab = switchTreatmentRegionTab;
window.setHofView = setHofView;
window.setHofTool = setHofTool;
window.adjustHofZoom = adjustHofZoom;
window.resetHofZoom = resetHofZoom;
window.clearHofSelection = clearHofSelection;
window.resetHofAll = resetHofAll;
window.removeHofRegion = removeHofRegion;


// === REVIEWS PAGE ===
function initReviewsPage() {
    if (currentFeatures.avaliacoes === false) return;
    if (reviewsPageState.initialized) return;
    reviewsPageState.initialized = true;

    const searchInput = document.getElementById('reviews-search');
    const applyBtn = document.getElementById('reviews-apply-filters');
    const resetBtn = document.getElementById('reviews-filters-reset');
    const exportBtn = document.getElementById('reviews-export-btn');
    const nextBtn = document.getElementById('reviews-next');
    const prevBtn = document.getElementById('reviews-prev');
    const toggleBtn = document.getElementById('reviews-filter-toggle');
    const panel = document.getElementById('reviews-filters-panel');
    const ratingsBox = document.getElementById('reviews-filter-ratings');
    const targetTypeSelect = document.getElementById('reviews-filter-target-type');
    const selectAll = document.getElementById('reviews-select-all');
    const tableBody = document.getElementById('reviews-table-body');

    if (toggleBtn && panel) {
        toggleBtn.addEventListener('click', () => {
            panel.classList.toggle('hidden');
        });
    }

    if (ratingsBox) {
        ratingsBox.querySelectorAll('button[data-value]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const value = String(btn.getAttribute('data-value') || '').trim();
                btn.classList.toggle('active');
                if (btn.classList.contains('active')) {
                    reviewsPageState.filters.ratings.add(value);
                } else {
                    reviewsPageState.filters.ratings.delete(value);
                }
            });
        });
    }

    if (searchInput) {
        let t = null;
        searchInput.addEventListener('input', () => {
            clearTimeout(t);
            t = setTimeout(() => {
                reviewsPageState.filters.text = String(searchInput.value || '').trim();
                loadReviewsPage(true);
            }, 350);
        });
    }

    if (applyBtn) applyBtn.addEventListener('click', () => loadReviewsPage(true));
    if (resetBtn) resetBtn.addEventListener('click', () => resetReviewsFilters());
    if (exportBtn) exportBtn.addEventListener('click', () => exportReviewsCsv());
    if (nextBtn) nextBtn.addEventListener('click', () => loadReviewsNextPage());
    if (prevBtn) prevBtn.addEventListener('click', () => loadReviewsPrevPage());
    if (targetTypeSelect) targetTypeSelect.addEventListener('change', () => renderReviewsTargetOptions());

    document.querySelectorAll('.reviews-bulk-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
            const action = btn.getAttribute('data-action');
            bulkModerateReviews(action);
        });
    });

    if (selectAll && tableBody) {
        selectAll.addEventListener('change', () => {
            const checked = selectAll.checked === true;
            reviewsPageState.selected.clear();
            tableBody.querySelectorAll('input[type="checkbox"][data-review-id]').forEach((cb) => {
                cb.checked = checked;
                if (checked) reviewsPageState.selected.add(cb.getAttribute('data-review-id'));
            });
        });
    }

    if (tableBody) {
        tableBody.addEventListener('change', (event) => {
            const target = event.target;
            if (!(target instanceof HTMLInputElement)) return;
            const id = target.getAttribute('data-review-id');
            if (!id) return;
            if (target.checked) reviewsPageState.selected.add(id);
            else reviewsPageState.selected.delete(id);
        });
        tableBody.addEventListener('click', (event) => {
            const btn = event.target.closest('button[data-review-action]');
            if (!btn) return;
            const id = btn.getAttribute('data-review-id');
            const action = btn.getAttribute('data-review-action');
            if (!id || !action) return;
            handleReviewAction(id, action);
        });
    }
}

function resetReviewsFilters() {
    reviewsPageState.filters = {
        ratings: new Set(),
        status: '',
        verified: '',
        targetType: '',
        targetId: '',
        from: '',
        to: '',
        sort: 'recent',
        text: ''
    };
    document.getElementById('reviews-filter-from').value = '';
    document.getElementById('reviews-filter-to').value = '';
    document.getElementById('reviews-filter-status').value = '';
    document.getElementById('reviews-filter-verified').value = '';
    document.getElementById('reviews-filter-target-type').value = '';
    document.getElementById('reviews-filter-target-id').value = '';
    document.getElementById('reviews-filter-sort').value = 'recent';
    const search = document.getElementById('reviews-search');
    if (search) search.value = '';
    const ratingsBox = document.getElementById('reviews-filter-ratings');
    if (ratingsBox) ratingsBox.querySelectorAll('button').forEach((btn) => btn.classList.remove('active'));
    loadReviewsPage(true);
}

function readReviewsFiltersFromUI() {
    reviewsPageState.filters.from = document.getElementById('reviews-filter-from')?.value || '';
    reviewsPageState.filters.to = document.getElementById('reviews-filter-to')?.value || '';
    reviewsPageState.filters.status = document.getElementById('reviews-filter-status')?.value || '';
    reviewsPageState.filters.verified = document.getElementById('reviews-filter-verified')?.value || '';
    reviewsPageState.filters.targetType = document.getElementById('reviews-filter-target-type')?.value || '';
    reviewsPageState.filters.targetId = document.getElementById('reviews-filter-target-id')?.value || '';
    reviewsPageState.filters.sort = document.getElementById('reviews-filter-sort')?.value || 'recent';
    reviewsPageState.filters.text = document.getElementById('reviews-search')?.value || '';
}

function buildReviewsQuery(extra = {}) {
    const filters = reviewsPageState.filters;
    const params = new URLSearchParams();
    if (filters.ratings.size) params.set('ratings', Array.from(filters.ratings).join(','));
    if (filters.status) params.set('status', filters.status);
    if (filters.verified !== '') params.set('verified', filters.verified);
    if (filters.targetType) params.set('target_type', filters.targetType);
    if (filters.targetId) params.set('target_id', filters.targetId);
    if (filters.from) params.set('from', filters.from);
    if (filters.to) params.set('to', filters.to);
    if (filters.sort) params.set('sort', filters.sort);
    if (filters.text) params.set('q', filters.text);
    Object.entries(extra).forEach(([key, value]) => {
        if (value !== null && value !== undefined && value !== '') params.set(key, value);
    });
    return params.toString();
}

async function loadReviewsPage(resetCursor = false) {
    if (currentFeatures.avaliacoes === false) return;
    if (!currentTenantId || isAdminSession()) return;
    if (!Array.isArray(employees) || !employees.length) {
        try { await loadEmployees(); } catch (_) {}
    }
    renderReviewsTargetOptions();
    readReviewsFiltersFromUI();
    if (resetCursor) reviewsPageState.cursor = null;
    const listUrl = getApiUrl(`/api/reviews?${buildReviewsQuery({ cursor: reviewsPageState.cursor || '' })}`);
    try {
        const response = await fetch(listUrl, { headers: getApiHeaders() });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao carregar avaliações');
        reviewsPageState.items = Array.isArray(data.items) ? data.items : [];
        reviewsPageState.cursor = data.next_cursor || null;
        reviewsPageState.hasNext = !!data.next_cursor;
        renderReviewsTable();
        renderReviewsPagination(data.total || reviewsPageState.items.length || 0);
    } catch (error) {
        console.error('Erro ao carregar avaliações:', error);
        showToast('error', error.message || 'Erro ao carregar avaliações');
    }

    try {
        const summaryUrl = getApiUrl(`/api/reviews/summary?${buildReviewsQuery()}`);
        const response = await fetch(summaryUrl, { headers: getApiHeaders() });
        const data = await response.json();
        if (response.ok) {
            reviewsPageState.summary = data.summary || null;
            renderReviewsSummary();
            updateReviewsBadge();
            await loadEmployeeReviewSummaries();
            renderEmployeesList();
            await loadCurrentActorReviewSummary();
        }
    } catch (_) {}
}

function renderReviewsSummary() {
    const box = document.getElementById('reviews-summary-cards');
    if (!box) return;
    const summary = reviewsPageState.summary || { total: 0, avg_rating: 0, distribution: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 }, by_status: {} };
    box.innerHTML = `
        <article class="section-card p-4" style="--kpi-accent:#f59e0b;">
            <p class="text-xs uppercase tracking-wide text-slate-400 font-semibold">Média</p>
            <p class="text-2xl font-bold text-slate-800 mt-2">${Number(summary.avg_rating || 0).toFixed(2)}</p>
        </article>
        <article class="section-card p-4" style="--kpi-accent:#0ea5e9;">
            <p class="text-xs uppercase tracking-wide text-slate-400 font-semibold">Total</p>
            <p class="text-2xl font-bold text-slate-800 mt-2">${Number(summary.total || 0)}</p>
        </article>
        <article class="section-card p-4" style="--kpi-accent:#f59e0b;">
            <p class="text-xs uppercase tracking-wide text-slate-400 font-semibold">Pendentes</p>
            <p class="text-2xl font-bold text-amber-600 mt-2">${Number(summary.by_status?.pending || 0)}</p>
        </article>
        <article class="section-card p-4" style="--kpi-accent:#ef4444;">
            <p class="text-xs uppercase tracking-wide text-slate-400 font-semibold">Sinalizadas</p>
            <p class="text-2xl font-bold text-red-600 mt-2">${Number(summary.by_status?.flagged || 0)}</p>
        </article>
    `;
}

function renderReviewStars(rating) {
    const total = Math.max(0, Math.min(5, Number(rating || 0)));
    return `
        <span class="reviews-stars" aria-label="${total} de 5 estrelas">
            ${Array.from({ length: 5 }, (_, idx) => `<i class="fa-solid fa-star ${idx < total ? 'reviews-stars__filled' : ''}"></i>`).join('')}
        </span>
    `;
}

function getReviewStatusLabel(status, fallbackLabel) {
    if (fallbackLabel) return fallbackLabel;
    const normalized = String(status || '').trim().toLowerCase();
    if (normalized === 'published') return 'Publicado';
    if (normalized === 'hidden') return 'Oculto';
    if (normalized === 'flagged') return 'Sinalizado';
    if (normalized === 'pending') return 'Pendente';
    if (normalized === 'deleted') return 'Excluido';
    return 'Em analise';
}

function getReviewStatusBadgeClass(status) {
    const normalized = String(status || '').trim().toLowerCase();
    if (normalized === 'published') return 'status-confirmed';
    if (normalized === 'pending') return 'status-pending';
    if (normalized === 'flagged' || normalized === 'deleted') return 'status-cancelled';
    return '';
}

function getReviewTypeLabel(row) {
    if (row?.target_type_label) return row.target_type_label;
    const normalized = String(row?.target_type || '').toLowerCase();
    if (normalized === 'dentista') return 'Dentista';
    if (normalized === 'clinica') return 'Clinica';
    return 'Equipe';
}

function getReviewTargetDisplay(row) {
    return row?.target_name || row?.target_id || 'Nao informado';
}

function getReviewLogActionLabel(action) {
    const normalized = String(action || '').trim().toLowerCase();
    if (normalized === 'publish' || normalized === 'unhide') return 'Avaliacao publicada';
    if (normalized === 'hide') return 'Avaliacao ocultada';
    if (normalized === 'flag') return 'Avaliacao sinalizada';
    if (normalized === 'delete') return 'Avaliacao excluida';
    if (normalized === 'respond') return 'Resposta registrada';
    if (normalized === 'reviewed') return 'Marcada como revisada';
    return 'Atualizacao registrada';
}

function renderReviewsTable() {
    const body = document.getElementById('reviews-table-body');
    if (!body) return;
    const rows = reviewsPageState.items || [];
    if (!rows.length) {
        body.innerHTML = '<tr><td colspan="9" class="px-6 py-8 text-center text-slate-500">Nenhuma avaliação encontrada.</td></tr>';
        return;
    }
    body.innerHTML = rows.map((row) => {
        const status = String(row.status || '').toLowerCase();
        return `
            <tr>
                <td class="px-4 py-3">
                    <input type="checkbox" data-review-id="${row.id}" />
                </td>
                <td class="px-4 py-3">${renderReviewStars(row.rating)}</td>
                <td class="px-4 py-3">${escapeHtml(row.author_name || 'Anônimo')}</td>
                <td class="px-4 py-3">${escapeHtml(getReviewTypeLabel(row))}</td>
                <td class="px-4 py-3">${escapeHtml(getReviewTargetDisplay(row))}</td>
                <td class="px-4 py-3">${row.created_at ? new Date(row.created_at).toLocaleDateString('pt-BR') : '-'}</td>
                <td class="px-4 py-3 text-slate-600 reviews-table-comment">${escapeHtml(row.comment_preview || 'Sem comentario')}</td>
                <td class="px-4 py-3"><span class="status-badge ${getReviewStatusBadgeClass(status)}">${escapeHtml(getReviewStatusLabel(status, row.status_label))}</span></td>
                <td class="px-4 py-3 text-center">
                    <button class="text-sky-600 text-xs" data-review-action="detail" data-review-id="${row.id}">Ver</button>
                    <button class="text-emerald-600 text-xs ml-2" data-review-action="publish" data-review-id="${row.id}">Publicar</button>
                    <button class="text-slate-600 text-xs ml-2" data-review-action="hide" data-review-id="${row.id}">Ocultar</button>
                    <button class="text-red-600 text-xs ml-2" data-review-action="delete" data-review-id="${row.id}">Excluir</button>
                </td>
            </tr>
        `;
    }).join('');
}

function renderReviewsPagination(total) {
    const info = document.getElementById('reviews-pagination-info');
    if (info) info.textContent = `Total: ${Number(total || 0)} | Mostrando: ${reviewsPageState.items.length}`;
    const nextBtn = document.getElementById('reviews-next');
    if (nextBtn) nextBtn.disabled = !reviewsPageState.hasNext;
}

function updateReviewsBadge() {
    const badge = document.getElementById('reviews-nav-badge');
    if (!badge) return;
    const pending = Number(reviewsPageState.summary?.by_status?.pending || 0) + Number(reviewsPageState.summary?.by_status?.flagged || 0);
    badge.textContent = String(pending || 0);
    badge.classList.toggle('hidden', pending <= 0);
}

function loadReviewsNextPage() {
    if (!reviewsPageState.hasNext) return;
    loadReviewsPage(false);
}

function loadReviewsPrevPage() {
    reviewsPageState.cursor = null;
    loadReviewsPage(true);
}

async function handleReviewAction(id, action) {
    if (action === 'detail') {
        return openReviewDetailModal(id);
    }
    if (action === 'delete') {
        const password = await openPromptDialog({
            title: 'Confirmar exclusão',
            message: 'Informe sua senha para confirmar a exclusão.',
            label: 'Senha',
            inputType: 'password',
            confirmText: 'Excluir',
            tone: 'danger'
        });
        if (!password) return;
        await deleteReview(id, password);
        return;
    }
    if (action === 'publish' || action === 'hide' || action === 'flag' || action === 'reviewed') {
        await moderateReview(id, action, action === 'flag' ? 'Sinalizado manualmente' : '');
        return;
    }
}

async function moderateReview(id, action, note, extra = {}) {
    try {
        const response = await fetch(getApiUrl(`/api/reviews/${encodeURIComponent(id)}/moderate`), {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify({ action, note, ...extra })
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha na moderação');
        if (!extra.silentToast) showToast('success', 'Acao aplicada');
        await loadReviewsPage(true);
        return data.review || data;
    } catch (error) {
        showToast('error', error.message || 'Erro na moderação');
        throw error;
    }
}

async function deleteReview(id, password) {
    try {
        const response = await fetch(getApiUrl(`/api/reviews/${encodeURIComponent(id)}`), {
            method: 'DELETE',
            headers: getApiHeaders(),
            body: JSON.stringify({ reauth_password: password })
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao excluir');
        showToast('success', 'Avaliação excluída');
        loadReviewsPage(true);
    } catch (error) {
        showToast('error', error.message || 'Erro ao excluir');
    }
}

async function bulkModerateReviews(action) {
    if (!reviewsPageState.selected.size) {
        showToast('info', 'Nenhuma avaliação selecionada');
        return;
    }
    const ids = Array.from(reviewsPageState.selected);
    const reason = action === 'flag'
        ? await openPromptDialog({
            title: 'Motivo da sinalização',
            message: 'Informe o motivo da sinalização.',
            label: 'Motivo',
            confirmText: 'Confirmar',
            tone: 'warning'
        })
        : '';
    try {
        const response = await fetch(getApiUrl('/api/reviews/bulk-moderate'), {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify({ ids, action, reason: reason || '' })
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha na moderação em massa');
        showToast('success', `Ações aplicadas: ${data.updated || 0}`);
        reviewsPageState.selected.clear();
        const selectAll = document.getElementById('reviews-select-all');
        if (selectAll) selectAll.checked = false;
        loadReviewsPage(true);
    } catch (error) {
        showToast('error', error.message || 'Erro na moderação');
    }
}

async function exportReviewsCsv() {
    if (getCurrentActorRole() !== 'chefe') {
        showToast('error', 'Apenas o Chefe pode exportar');
        return;
    }
    try {
        const url = getApiUrl(`/api/reviews/export?${buildReviewsQuery({ only_verified: false })}`);
        const response = await fetch(url, { headers: getApiHeaders() });
        if (!response.ok) {
            const data = await response.json().catch(() => ({}));
            throw new Error(data.error || 'Falha ao exportar');
        }
        const blob = await response.blob();
        const link = document.createElement('a');
        link.href = window.URL.createObjectURL(blob);
        link.download = `reviews-${new Date().toISOString().slice(0, 10)}.csv`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        showToast('success', 'Exportação gerada');
    } catch (error) {
        showToast('error', error.message || 'Erro ao exportar');
    }
}

async function openReviewDetailModal(reviewId) {
    try {
        const response = await fetch(getApiUrl(`/api/reviews/${encodeURIComponent(reviewId)}`), { headers: getApiHeaders() });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Erro ao carregar detalhe');
        const review = data.review || {};
        const modal = document.getElementById('review-detail-modal');
        if (!modal) return;
        document.getElementById('review-detail-title').textContent = `Avaliação ${review.id || ''}`;
        document.getElementById('review-detail-rating').textContent = `Nota: ${review.rating || '-'}`;
        document.getElementById('review-detail-comment').textContent = review.comment || 'Sem comentário';
        document.getElementById('review-detail-status').textContent = review.status || '-';
        document.getElementById('review-detail-author').textContent = review.author_name || 'Anônimo';
        document.getElementById('review-detail-meta').textContent = `Destino: ${review.target_type || '-'} ${review.target_id || ''}`;
        const author = review.author_name || 'Anonimo';
        const status = String(review.status || '').toLowerCase();
        const statusLabel = getReviewStatusLabel(status, review.status_label);
        const badges = document.getElementById('review-detail-badges');
        document.getElementById('review-detail-title').textContent = `Avaliacao de ${author}`;
        if (badges) {
            badges.innerHTML = `
                <span class="review-detail-chip"><i class="fa-solid fa-hashtag"></i>${escapeHtml(review.id || '-')}</span>
                <span class="review-detail-chip"><i class="fa-solid fa-circle-check"></i>${escapeHtml(statusLabel)}</span>
                <span class="review-detail-chip"><i class="fa-solid fa-bullhorn"></i>${review.response_note ? 'Resposta registrada' : 'Sem resposta'}</span>
            `;
        }
        document.getElementById('review-detail-rating').innerHTML = `
            <span class="review-detail-field__label">Nota</span>
            <span class="review-detail-field__value">${renderReviewStars(review.rating)} <span class="ml-2 font-semibold text-slate-700">${escapeHtml(String(review.rating || 0))}/5</span></span>
        `;
        document.getElementById('review-detail-status').innerHTML = `
            <span class="review-detail-field__label">Status</span>
            <span class="review-detail-field__value">${escapeHtml(statusLabel)}</span>
        `;
        document.getElementById('review-detail-author').innerHTML = `
            <span class="review-detail-field__label">Paciente</span>
            <span class="review-detail-field__value">${escapeHtml(author)}</span>
        `;
        document.getElementById('review-detail-meta').innerHTML = `
            <span class="review-detail-field__label">Profissional avaliado</span>
            <span class="review-detail-field__value">${escapeHtml(`${getReviewTypeLabel(review)}: ${getReviewTargetDisplay(review)}`)}</span>
        `;
        document.getElementById('review-detail-comment').innerHTML = `
            <span class="review-detail-field__label">Comentario enviado</span>
            <span class="review-detail-field__value">${escapeHtml(review.comment || 'Sem comentario')}</span>
        `;
        const responseField = document.getElementById('review-detail-response');
        if (responseField) responseField.value = review.response_note || '';
        const logBox = document.getElementById('review-detail-logs');
        const logs = Array.isArray(review.moderation_logs) ? review.moderation_logs : [];
        if (logBox) {
            logBox.innerHTML = logs.length ?
                logs.map((log) => `
                    <div class="review-log-item">
                        <div class="review-log-item__title">${escapeHtml(getReviewLogActionLabel(log.action))}</div>
                        <div class="review-log-item__meta">${log.created_at ? new Date(log.created_at).toLocaleString('pt-BR') : '-'}</div>
                        <div class="review-log-item__reason">${escapeHtml(log.reason || 'Sem observacao adicional.')}</div>
                    </div>
                `).join('')
                : '<div class="text-xs text-slate-400">Sem ações registradas.</div>';
        }
        const respondBtn = document.getElementById('review-detail-respond-btn');
        if (respondBtn) {
            respondBtn.onclick = async () => {
                const note = document.getElementById('review-detail-response')?.value || '';
                await moderateReview(reviewId, 'respond', note, { response_public: true, silentToast: true });
                showToast('success', 'Resposta salva');
                await openReviewDetailModal(reviewId);
            };
        }
        openModal('review-detail-modal');
    } catch (error) {
        showToast('error', error.message || 'Erro ao abrir avaliação');
    }
}

function renderReviewsTable() {
    const body = document.getElementById('reviews-table-body');
    if (!body) return;
    const rows = reviewsPageState.items || [];
    if (!rows.length) {
        body.innerHTML = '<tr><td colspan="9" class="px-6 py-8 text-center text-slate-500">Nenhuma avaliacao encontrada.</td></tr>';
        return;
    }
    body.innerHTML = rows.map((row) => {
        const status = String(row.status || '').toLowerCase();
        return `
            <tr>
                <td class="px-4 py-3">
                    <input type="checkbox" data-review-id="${row.id}" />
                </td>
                <td class="px-4 py-3">${renderReviewStars(row.rating)}</td>
                <td class="px-4 py-3">${escapeHtml(row.author_name || 'Anonimo')}</td>
                <td class="px-4 py-3">${escapeHtml(getReviewTypeLabel(row))}</td>
                <td class="px-4 py-3 break-words">${escapeHtml(getReviewTargetDisplay(row))}</td>
                <td class="px-4 py-3">${row.created_at ? new Date(row.created_at).toLocaleDateString('pt-BR') : '-'}</td>
                <td class="px-4 py-3 text-slate-600 reviews-table-comment">${escapeHtml(row.comment_preview || 'Sem comentario')}</td>
                <td class="px-4 py-3"><span class="status-badge ${getReviewStatusBadgeClass(status)}">${escapeHtml(getReviewStatusLabel(status, row.status_label))}</span></td>
                <td class="px-4 py-3 text-center">
                    <button class="text-sky-600 text-xs" data-review-action="detail" data-review-id="${row.id}">Ver</button>
                    <button class="text-emerald-600 text-xs ml-2" data-review-action="publish" data-review-id="${row.id}">Publicar</button>
                    <button class="text-slate-600 text-xs ml-2" data-review-action="hide" data-review-id="${row.id}">Ocultar</button>
                    <button class="text-red-600 text-xs ml-2" data-review-action="delete" data-review-id="${row.id}">Excluir</button>
                </td>
            </tr>
        `;
    }).join('');
}

async function handleReviewAction(id, action) {
    if (action === 'detail') {
        return openReviewDetailModal(id);
    }
    if (action === 'delete') {
        const password = await openPromptDialog({
            title: 'Confirmar exclusao',
            message: 'Informe sua senha para confirmar a exclusao.',
            label: 'Senha',
            inputType: 'password',
            confirmText: 'Excluir',
            tone: 'danger'
        });
        if (!password) return;
        await deleteReview(id, password);
        return;
    }
    if (action === 'publish' || action === 'hide' || action === 'flag' || action === 'reviewed') {
        await moderateReview(id, action, action === 'flag' ? 'Sinalizado manualmente' : '');
    }
}

async function moderateReview(id, action, note, extra = {}) {
    try {
        const response = await fetch(getApiUrl(`/api/reviews/${encodeURIComponent(id)}/moderate`), {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify({ action, note, ...extra })
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha na moderacao');
        if (!extra.silentToast) showToast('success', 'Acao aplicada');
        await loadReviewsPage(true);
        return data.review || data;
    } catch (error) {
        showToast('error', error.message || 'Erro na moderacao');
        throw error;
    }
}

async function deleteReview(id, password) {
    try {
        const response = await fetch(getApiUrl(`/api/reviews/${encodeURIComponent(id)}`), {
            method: 'DELETE',
            headers: getApiHeaders(),
            body: JSON.stringify({ reauth_password: password })
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha ao excluir');
        showToast('success', 'Avaliacao excluida');
        loadReviewsPage(true);
    } catch (error) {
        showToast('error', error.message || 'Erro ao excluir');
    }
}

async function bulkModerateReviews(action) {
    if (!reviewsPageState.selected.size) {
        showToast('info', 'Nenhuma avaliacao selecionada');
        return;
    }
    const ids = Array.from(reviewsPageState.selected);
    const reason = action === 'flag'
        ? await openPromptDialog({
            title: 'Motivo da sinalizacao',
            message: 'Informe o motivo da sinalizacao.',
            label: 'Motivo',
            confirmText: 'Confirmar',
            tone: 'warning'
        })
        : '';
    try {
        const response = await fetch(getApiUrl('/api/reviews/bulk-moderate'), {
            method: 'POST',
            headers: getApiHeaders(),
            body: JSON.stringify({ ids, action, reason: reason || '' })
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Falha na moderacao em massa');
        showToast('success', `Acoes aplicadas: ${data.updated || 0}`);
        reviewsPageState.selected.clear();
        const selectAll = document.getElementById('reviews-select-all');
        if (selectAll) selectAll.checked = false;
        loadReviewsPage(true);
    } catch (error) {
        showToast('error', error.message || 'Erro na moderacao');
    }
}

async function exportReviewsCsv() {
    if (getCurrentActorRole() !== 'chefe') {
        showToast('error', 'Apenas o Chefe pode exportar');
        return;
    }
    try {
        const url = getApiUrl(`/api/reviews/export?${buildReviewsQuery({ only_verified: false })}`);
        const response = await fetch(url, { headers: getApiHeaders() });
        if (!response.ok) {
            const data = await response.json().catch(() => ({}));
            throw new Error(data.error || 'Falha ao exportar');
        }
        const blob = await response.blob();
        const link = document.createElement('a');
        link.href = window.URL.createObjectURL(blob);
        link.download = `reviews-${new Date().toISOString().slice(0, 10)}.csv`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        showToast('success', 'Exportacao gerada');
    } catch (error) {
        showToast('error', error.message || 'Erro ao exportar');
    }
}

async function openReviewDetailModal(reviewId) {
    try {
        const response = await fetch(getApiUrl(`/api/reviews/${encodeURIComponent(reviewId)}`), { headers: getApiHeaders() });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Erro ao carregar detalhe');
        const review = data.review || {};
        const modal = document.getElementById('review-detail-modal');
        if (!modal) return;

        const author = review.author_name || 'Anonimo';
        const status = String(review.status || '').toLowerCase();
        const statusLabel = getReviewStatusLabel(status, review.status_label);
        const targetLabel = getReviewTypeLabel(review);
        const targetName = getReviewTargetDisplay(review);
        const badges = document.getElementById('review-detail-badges');

        document.getElementById('review-detail-title').textContent = `Detalhes da avaliacao de ${author}`;
        if (badges) {
            badges.innerHTML = `
                <span class="review-detail-chip"><i class="fa-solid fa-hashtag"></i>${escapeHtml(review.id || '-')}</span>
                <span class="review-detail-chip"><i class="fa-solid fa-circle-check"></i>${escapeHtml(statusLabel)}</span>
                <span class="review-detail-chip"><i class="fa-solid fa-bullhorn"></i>${review.response_note ? 'Resposta registrada' : 'Sem resposta'}</span>
            `;
        }
        document.getElementById('review-detail-rating').innerHTML = `
            <span class="review-detail-field__label">Nota</span>
            <span class="review-detail-field__value">${renderReviewStars(review.rating)} <span class="ml-2 font-semibold text-slate-700">${escapeHtml(String(review.rating || 0))}/5</span></span>
        `;
        document.getElementById('review-detail-status').innerHTML = `
            <span class="review-detail-field__label">Status</span>
            <span class="review-detail-field__value">${escapeHtml(statusLabel)}</span>
        `;
        document.getElementById('review-detail-author').innerHTML = `
            <span class="review-detail-field__label">Paciente</span>
            <span class="review-detail-field__value">${escapeHtml(author)}</span>
        `;
        document.getElementById('review-detail-meta').innerHTML = `
            <span class="review-detail-field__label">Profissional avaliado</span>
            <span class="review-detail-field__value">${escapeHtml(`${targetLabel}: ${targetName}`)}</span>
        `;
        document.getElementById('review-detail-comment').innerHTML = `
            <span class="review-detail-field__label">Comentario enviado</span>
            <span class="review-detail-field__value">${escapeHtml(review.comment || 'Sem comentario')}</span>
        `;

        const responseField = document.getElementById('review-detail-response');
        if (responseField) responseField.value = review.response_note || '';

        const logBox = document.getElementById('review-detail-logs');
        const logs = Array.isArray(review.moderation_logs) ? review.moderation_logs : [];
        if (logBox) {
            logBox.innerHTML = logs.length
                ? logs.map((log) => `
                    <div class="review-log-item">
                        <div class="review-log-item__title">${escapeHtml(getReviewLogActionLabel(log.action))}</div>
                        <div class="review-log-item__meta">${log.created_at ? new Date(log.created_at).toLocaleString('pt-BR') : '-'}</div>
                        <div class="review-log-item__reason">${escapeHtml(log.reason || 'Sem observacao adicional.')}</div>
                    </div>
                `).join('')
                : '<div class="text-xs text-slate-400">Sem acoes registradas.</div>';
        }

        const respondBtn = document.getElementById('review-detail-respond-btn');
        if (respondBtn) {
            respondBtn.onclick = async () => {
                const note = document.getElementById('review-detail-response')?.value || '';
                await moderateReview(reviewId, 'respond', note, { response_public: true, silentToast: true });
                showToast('success', 'Resposta salva');
                await openReviewDetailModal(reviewId);
            };
        }

        openModal('review-detail-modal');
    } catch (error) {
        showToast('error', error.message || 'Erro ao abrir avaliacao');
    }
}

function renderReviewsTargetOptions() {
    const select = document.getElementById('reviews-filter-target-id');
    if (!select) return;
    const typeFilter = document.getElementById('reviews-filter-target-type')?.value || '';
    const list = Array.isArray(employees) ? employees.filter((e) => {
        if (e.active === false) return false;
        if (!typeFilter) return true;
        const role = String(e.role || '').toLowerCase();
        if (typeFilter === 'dentista') return role === 'dentista';
        if (typeFilter === 'funcionario') return role !== 'dentista';
        return true;
    }) : [];
    const options = ['<option value="">Selecione o profissional</option>'].concat(list.map((emp) => {
        const id = String(emp.id || emp.dentista_id || emp.dentist_id || '').trim();
        const name = String(emp.name || emp.nome || id).trim();
        return `<option value="${escapeHtml(id)}">${escapeHtml(name)}</option>`;
    }));
    select.innerHTML = options.join('');
    if (reviewsPageState.filters.targetId) {
        select.value = reviewsPageState.filters.targetId;
    }
}

ensurePageTutorialButtons = function ensurePageTutorialButtonsPatched() {
    document.querySelectorAll('.ztutorial-page-actions').forEach((element) => element.remove());
};

loadHomeKpiPrefs = async function loadHomeKpiPrefsPatched() {
    return { order: [], hidden: [] };
};

saveHomeKpiPrefs = async function saveHomeKpiPrefsPatched(nextPrefs) {
    return nextPrefs || { order: [], hidden: [] };
};

renderHomeQuickBoard = function renderHomeQuickBoardPatched() {
    const host = document.getElementById('home-quick-start');
    if (host) host.innerHTML = '';
};

renderHomeQuickSettings = function renderHomeQuickSettingsPatched() {
    const card = document.getElementById('settings-home-quick-card');
    if (card) card.remove();
};

rerenderHomeKpiGrid = function rerenderHomeKpiGridPatched() {
    return;
};

buildDefaultAiConfigFrontend = function buildDefaultAiConfigFrontendPatched() {
    return {
        assistantName: 'Clara',
        primaryGoal: 'schedule',
        tone: 'friendly',
        detail: 'medium',
        maxSuggestions: 3,
        afterHoursMode: 'assist',
        useEmojis: true,
        confirmBeforeSchedule: true,
        collectPatientNameFirst: true,
        offerHumanHandoff: true,
        mentionPriceWhenAsked: true,
        closeWithSignature: true
    };
};

applyAIConfigToForm = function applyAIConfigToFormPatched(rawConfig) {
    const aiConfig = {
        ...buildDefaultAiConfigFrontend(),
        ...(rawConfig && typeof rawConfig === 'object' ? rawConfig : {})
    };
    const setValue = (id, value) => {
        const el = document.getElementById(id);
        if (el) el.value = value ?? '';
    };
    const setChecked = (id, value) => {
        const el = document.getElementById(id);
        if (el) el.checked = value === true;
    };
    setValue('ai-assistant-name', aiConfig.assistantName || 'Clara');
    setValue('ai-primary-goal', aiConfig.primaryGoal || 'schedule');
    setValue('ai-tone', aiConfig.tone || 'friendly');
    setValue('ai-detail', aiConfig.detail || 'medium');
    setValue('ai-max-suggestions', aiConfig.maxSuggestions || 3);
    setValue('ai-after-hours-mode', aiConfig.afterHoursMode || 'assist');
    setChecked('ai-emojis', aiConfig.useEmojis !== false);
    setChecked('ai-confirm', aiConfig.confirmBeforeSchedule !== false);
    setChecked('ai-collect-name', aiConfig.collectPatientNameFirst !== false);
    setChecked('ai-human-handoff', aiConfig.offerHumanHandoff !== false);
    setChecked('ai-mention-price', aiConfig.mentionPriceWhenAsked !== false);
    setChecked('ai-signature', aiConfig.closeWithSignature !== false);
};

collectAIConfigFromForm = function collectAIConfigFromFormPatched() {
    const defaults = buildDefaultAiConfigFrontend();
    return {
        assistantName: (document.getElementById('ai-assistant-name')?.value || defaults.assistantName).trim() || defaults.assistantName,
        primaryGoal: document.getElementById('ai-primary-goal')?.value || defaults.primaryGoal,
        tone: document.getElementById('ai-tone')?.value || defaults.tone,
        detail: document.getElementById('ai-detail')?.value || defaults.detail,
        maxSuggestions: Number(document.getElementById('ai-max-suggestions')?.value || defaults.maxSuggestions),
        afterHoursMode: document.getElementById('ai-after-hours-mode')?.value || defaults.afterHoursMode,
        useEmojis: document.getElementById('ai-emojis')?.checked !== false,
        confirmBeforeSchedule: document.getElementById('ai-confirm')?.checked !== false,
        collectPatientNameFirst: document.getElementById('ai-collect-name')?.checked !== false,
        offerHumanHandoff: document.getElementById('ai-human-handoff')?.checked !== false,
        mentionPriceWhenAsked: document.getElementById('ai-mention-price')?.checked !== false,
        closeWithSignature: document.getElementById('ai-signature')?.checked !== false
    };
};

const __zendocOriginalShowSection = showSection;
showSection = function showSectionPatched(sectionId) {
    const result = __zendocOriginalShowSection.apply(this, arguments);
    document.querySelectorAll('#main-content > section[id]').forEach((section) => {
        const isActive = section.id === currentSectionId;
        section.hidden = !isActive;
        if (isActive) {
            section.classList.remove('hidden');
            section.style.removeProperty('display');
        } else {
            section.classList.add('hidden');
            section.style.display = 'none';
        }
    });
    return result;
};






















