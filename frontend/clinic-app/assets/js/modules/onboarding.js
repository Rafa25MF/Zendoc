'use strict';

const ONBOARDING_STEP_ORDER = ['clinic-info', 'hours', 'services', 'team', 'wa-connect'];
const ONBOARDING_PLAN_LABELS = {
    starter: 'Starter',
    basic: 'Basic',
    pro: 'Pro',
    enterprise: 'Enterprise'
};

const ONBOARDING_STEP_LIBRARY = {
    'clinic-info': {
        title: 'Dados da clinica',
        meta: 'Preencha nome, telefone e e-mail para deixar a conta pronta para operacao.',
        guideTitle: 'Preencha os dados principais da clinica',
        guideDescription: 'Este bloco precisa ter pelo menos nome, telefone e e-mail. Quando salvar, esta pendencia some do guia automaticamente.',
        async prepare() {
            if (typeof window.showSection === 'function') window.showSection('clinic-config');
            await waitMs(220);
        },
        async resolveTarget() {
            return waitForElement('#clinic-name');
        }
    },
    hours: {
        title: 'Horario de funcionamento',
        meta: 'Defina os dias e horarios ativos para evitar agenda vazia ou fora do expediente.',
        guideTitle: 'Ajuste os horarios da clinica',
        guideDescription: 'Ative os dias de atendimento e salve. Se a clinica funciona 24h, esse passo tambem pode ser concluido pelo modo 24h.',
        async prepare() {
            if (typeof window.showSection === 'function') window.showSection('clinic-config');
            await waitMs(220);
        },
        async resolveTarget() {
            return waitForElement('#hours-container');
        }
    },
    services: {
        title: 'Servicos e precificacao',
        meta: 'Cadastre pelo menos um servico para agenda, tratamentos e financeiro funcionarem bem.',
        guideTitle: 'Cadastre os servicos principais',
        guideDescription: 'Comece pelo servico mais vendido da clinica. Assim a equipe ja consegue agendar sem abrir ajustes extras.',
        async prepare() {
            if (typeof window.showSection === 'function') window.showSection('clinic-config');
            await waitMs(220);
        },
        async resolveTarget() {
            return waitForElement('#service-name-input');
        }
    },
    team: {
        title: 'Equipe e acessos',
        meta: 'Cadastre dentistas e secretaria para liberar o fluxo rapido por perfil.',
        guideTitle: 'Adicione a equipe da clinica',
        guideDescription: 'Cadastre pelo menos um usuario com perfil de Dentista ou Secretaria. O modal ja abre no campo certo para agilizar.',
        async prepare() {
            if (typeof window.showSection === 'function') window.showSection('clinic-config');
            await waitMs(220);
            if (typeof window.openAddEmployeeModal === 'function') {
                window.openAddEmployeeModal();
                await waitMs(220);
            }
        },
        async resolveTarget() {
            const modalField = document.getElementById('add-employee-name');
            if (modalField) return modalField;
            return waitForElement('#employees-add-btn');
        },
        cleanup() {
            if (typeof window.closeModal === 'function') {
                window.closeModal('employee-add-modal');
            }
        }
    },
    'wa-connect': {
        title: 'Conexao com WhatsApp',
        meta: 'Conecte o numero principal para liberar QR Code, IA e atendimento rapido.',
        guideTitle: 'Conecte o WhatsApp da clinica',
        guideDescription: 'O painel lateral ja abre no fluxo correto. Clique em Conectar e escaneie o QR Code no celular da clinica.',
        async prepare() {
            if (typeof window.showSection === 'function') window.showSection('home');
            await waitMs(180);
            if (typeof window.openQrPanel === 'function') {
                window.openQrPanel();
                await waitMs(260);
            }
        },
        async resolveTarget() {
            const panelButton = document.querySelector('#qr-panel button[onclick="connectWhatsApp()"]');
            if (panelButton) return panelButton;
            return waitForElement('#topbar-whatsapp-button');
        },
        cleanup() {
            if (typeof window.closeQrPanel === 'function') {
                window.closeQrPanel(true);
            }
        }
    }
};

const onboardingState = {
    initialized: false,
    loaded: false,
    paused: false,
    complete: false,
    plan: 'basic',
    features: {},
    steps: {},
    orderedSteps: [],
    pendingSteps: [],
    pendingCount: 0,
    doneCount: 0,
    totalCount: 0,
    collapsed: false,
    role: '',
    completionNotified: false
};

const guideState = {
    active: false,
    pendingIds: [],
    index: 0,
    currentTarget: null,
    currentStepId: null,
    overlayEl: null,
    spotlightEl: null,
    panelEl: null,
    rafId: 0
};

function getSessionSnapshot() {
    try {
        return JSON.parse(sessionStorage.getItem('zendoc_session') || 'null') || {};
    } catch (_) {
        return {};
    }
}

function getStorageKey(kind) {
    const session = getSessionSnapshot();
    const tenantId = session.tenantId || window.currentTenantId || 'default';
    return `zendoc_onboarding_${kind}_${tenantId}`;
}

function readLocalFlag(kind) {
    try {
        return localStorage.getItem(getStorageKey(kind)) === '1';
    } catch (_) {
        return false;
    }
}

function writeLocalFlag(kind, enabled) {
    try {
        if (enabled) localStorage.setItem(getStorageKey(kind), '1');
        else localStorage.removeItem(getStorageKey(kind));
    } catch (_) {}
}

function readSessionFlag(kind) {
    try {
        return sessionStorage.getItem(getStorageKey(kind)) === '1';
    } catch (_) {
        return false;
    }
}

function writeSessionFlag(kind, enabled) {
    try {
        if (enabled) sessionStorage.setItem(getStorageKey(kind), '1');
        else sessionStorage.removeItem(getStorageKey(kind));
    } catch (_) {}
}

function getActorRole() {
    if (typeof window.getCurrentActorRole === 'function') {
        return String(window.getCurrentActorRole() || '').trim().toLowerCase();
    }
    const session = getSessionSnapshot();
    return String(session.actorRole || '').trim().toLowerCase();
}

function isChiefRole() {
    return getActorRole() === 'chefe';
}

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function waitMs(time) {
    return new Promise((resolve) => setTimeout(resolve, time));
}

async function waitForElement(selector, timeoutMs = 4000) {
    const start = Date.now();
    while ((Date.now() - start) < timeoutMs) {
        const element = document.querySelector(selector);
        if (element && isElementVisible(element)) {
            return element;
        }
        await waitMs(80);
    }
    return document.querySelector(selector);
}

function isElementVisible(element) {
    if (!element) return false;
    const rect = element.getBoundingClientRect();
    const style = window.getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
}

function getApiHeaders(extra = {}) {
    if (typeof window.getApiHeaders === 'function') {
        return { ...window.getApiHeaders(), ...extra };
    }
    const session = getSessionSnapshot();
    const headers = { ...extra };
    if (session.token) headers.Authorization = `Bearer ${session.token}`;
    return headers;
}

function getNotificationIds() {
    const prefix = getStorageKey('notification');
    return {
        pending: `${prefix}_pending`,
        paused: `${prefix}_paused`,
        complete: `${prefix}_complete`
    };
}

function deleteNotificationIfPossible(notificationId) {
    if (!notificationId || typeof window.deleteNotification !== 'function') return;
    try {
        window.deleteNotification(notificationId);
    } catch (_) {}
}

function pushNotificationIfPossible(entry) {
    if (typeof window.pushNotification !== 'function') return;
    try {
        window.pushNotification(entry);
    } catch (_) {}
}

function notifyStateChange() {
    window.dispatchEvent(new CustomEvent('onboarding:state-changed', {
        detail: getState()
    }));
}

function buildOrderedSteps(payload) {
    const rawSteps = payload && payload.steps && typeof payload.steps === 'object' ? payload.steps : {};
    return ONBOARDING_STEP_ORDER
        .filter((stepId) => Object.prototype.hasOwnProperty.call(rawSteps, stepId) && ONBOARDING_STEP_LIBRARY[stepId])
        .map((stepId) => ({
            id: stepId,
            done: rawSteps[stepId] === true,
            ...ONBOARDING_STEP_LIBRARY[stepId]
        }));
}

function getPlanLabel(plan) {
    const normalized = String(plan || '').trim().toLowerCase();
    return ONBOARDING_PLAN_LABELS[normalized] || 'Atual';
}

function getState() {
    return {
        loaded: onboardingState.loaded,
        paused: onboardingState.paused,
        complete: onboardingState.complete,
        plan: onboardingState.plan,
        planLabel: getPlanLabel(onboardingState.plan),
        features: { ...onboardingState.features },
        steps: { ...onboardingState.steps },
        orderedSteps: onboardingState.orderedSteps.map((step) => ({ ...step })),
        pendingSteps: onboardingState.pendingSteps.map((step) => ({ ...step })),
        pendingCount: onboardingState.pendingCount,
        doneCount: onboardingState.doneCount,
        totalCount: onboardingState.totalCount,
        role: onboardingState.role
    };
}

function syncNotifications() {
    if (!isChiefRole()) return;
    const ids = getNotificationIds();

    if (onboardingState.complete) {
        deleteNotificationIfPossible(ids.pending);
        deleteNotificationIfPossible(ids.paused);
        const seenComplete = readSessionFlag('complete_seen');
        if (!seenComplete) {
            pushNotificationIfPossible({
                id: ids.complete,
                type: 'system',
                priority: 'low',
                title: 'Configuracao inicial concluida',
                body: 'Tudo foi configurado e a clinica esta pronta para uso.'
            });
            writeSessionFlag('complete_seen', true);
            window.setTimeout(() => deleteNotificationIfPossible(ids.complete), 9000);
        }
        return;
    }

    writeSessionFlag('complete_seen', false);
    deleteNotificationIfPossible(ids.complete);

    if (onboardingState.pendingCount <= 0) {
        deleteNotificationIfPossible(ids.pending);
        deleteNotificationIfPossible(ids.paused);
        return;
    }

    if (onboardingState.paused) {
        deleteNotificationIfPossible(ids.pending);
        pushNotificationIfPossible({
            id: ids.paused,
            type: 'system',
            priority: 'medium',
            title: 'Configuracao pausada',
            body: `Ainda faltam ${onboardingState.pendingCount} etapa(s). Quando quiser, retome o guia para concluir.`
        });
        return;
    }

    deleteNotificationIfPossible(ids.paused);
    pushNotificationIfPossible({
        id: ids.pending,
        type: 'system',
        priority: 'high',
        title: 'Finalize a configuracao da clinica',
        body: `${onboardingState.pendingCount} etapa(s) ainda precisam de atencao para deixar o painel pronto.`
    });
}

function renderCard() {
    const host = document.getElementById('onboarding-sidecar-host');
    if (!host) return;

    if (!isChiefRole() || !onboardingState.loaded || onboardingState.complete || onboardingState.totalCount === 0) {
        host.innerHTML = '';
        return;
    }

    const nextStep = onboardingState.pendingSteps[0] || null;
    const progress = onboardingState.totalCount
        ? Math.round((onboardingState.doneCount / onboardingState.totalCount) * 100)
        : 0;
    const panelClass = onboardingState.collapsed ? 'onboarding-sidecar' : 'onboarding-sidecar is-open';

    host.innerHTML = `
        <aside class="${panelClass}">
            <button type="button" class="onboarding-sidecar__toggle" data-onboarding-action="toggle" aria-label="${escapeHtml(onboardingState.collapsed ? 'Abrir guia de configuracao' : 'Fechar guia de configuracao')}">${onboardingState.collapsed ? '<' : '>'}</button>
            <section class="onboarding-sidecar__panel">
                <div class="onboarding-sidecar__body">
                    <div class="onboarding-sidecar__eyebrow">Configuracao guiada</div>
                    <div class="onboarding-sidecar__title">${escapeHtml(onboardingState.paused ? 'Configuracao pausada' : 'Clinica em preparacao')}</div>
                    <div class="onboarding-sidecar__subtitle">
                        ${escapeHtml(onboardingState.paused
                            ? 'O guia parou de insistir, mas continua disponivel para retomar quando voce quiser.'
                            : `Etapas do plano ${getPlanLabel(onboardingState.plan)} para deixar a operacao pronta sem esquecer nada importante.`)}
                    </div>

                    <div class="onboarding-sidecar__progress">
                        <div class="onboarding-sidecar__progress-track"><span style="width:${progress}%"></span></div>
                        <div class="onboarding-sidecar__progress-meta">
                            <span>${onboardingState.doneCount} de ${onboardingState.totalCount} concluida(s)</span>
                            <strong>${progress}%</strong>
                        </div>
                    </div>

                    <div class="onboarding-sidecar__list">
                        ${onboardingState.pendingSteps.map((step) => `
                            <article class="onboarding-sidecar__step">
                                <span class="onboarding-sidecar__step-status"><i class="fa-solid fa-circle-notch"></i>Pendente</span>
                                <div class="onboarding-sidecar__step-title">${escapeHtml(step.title)}</div>
                                <div class="onboarding-sidecar__step-meta">${escapeHtml(step.meta)}</div>
                            </article>
                        `).join('')}
                    </div>

                    <div class="onboarding-sidecar__actions">
                        <button type="button" class="onboarding-sidecar__button onboarding-sidecar__button--primary" data-onboarding-action="configure">
                            <i class="fa-solid fa-list-check"></i>${escapeHtml(onboardingState.paused ? 'Retomar configuracao' : 'Configurar')}
                        </button>
                        <button type="button" class="onboarding-sidecar__button onboarding-sidecar__button--secondary" data-onboarding-action="open-settings">
                            <i class="fa-solid fa-gear"></i>${escapeHtml(nextStep ? `Abrir ${nextStep.title}` : 'Abrir configuracoes')}
                        </button>
                        <button type="button" class="onboarding-sidecar__button onboarding-sidecar__button--secondary" data-onboarding-action="pause">
                            <i class="fa-solid ${onboardingState.paused ? 'fa-bell' : 'fa-pause'}"></i>${escapeHtml(onboardingState.paused ? 'Lembrar depois' : 'Pausar')}
                        </button>
                    </div>
                </div>
            </section>
        </aside>
    `;

    host.querySelectorAll('[data-onboarding-action]').forEach((button) => {
        button.addEventListener('click', async (event) => {
            const action = event.currentTarget.getAttribute('data-onboarding-action');
            if (action === 'toggle') {
                onboardingState.collapsed = !onboardingState.collapsed;
                writeLocalFlag('collapsed', onboardingState.collapsed);
                renderCard();
                return;
            }
            if (action === 'open-settings') {
                const preferred = nextStep?.id === 'wa-connect' ? 'home' : 'clinic-config';
                if (typeof window.showSection === 'function') window.showSection(preferred);
                return;
            }
            if (action === 'pause') {
                await pause();
                return;
            }
            if (action === 'resume-inline' || action === 'configure') {
                await openGuide();
            }
        });
    });
}

function ensureGuideElements() {
    if (!guideState.overlayEl) {
        guideState.overlayEl = document.createElement('div');
        guideState.overlayEl.className = 'onboarding-guide-overlay';
        guideState.overlayEl.addEventListener('click', closeGuide);
    }
    if (!guideState.spotlightEl) {
        guideState.spotlightEl = document.createElement('div');
        guideState.spotlightEl.className = 'onboarding-guide-spotlight';
        guideState.spotlightEl.style.display = 'none';
    }
    if (!guideState.panelEl) {
        guideState.panelEl = document.createElement('div');
        guideState.panelEl.className = 'onboarding-guide-panel';
    }
    if (!guideState.overlayEl.isConnected) document.body.appendChild(guideState.overlayEl);
    if (!guideState.spotlightEl.isConnected) document.body.appendChild(guideState.spotlightEl);
    if (!guideState.panelEl.isConnected) document.body.appendChild(guideState.panelEl);
}

function clearGuideTarget() {
    if (guideState.currentTarget) {
        guideState.currentTarget.classList.remove('onboarding-guide-target');
        guideState.currentTarget = null;
    }
    if (guideState.spotlightEl) {
        guideState.spotlightEl.style.display = 'none';
    }
}

function stopGuideTracking() {
    if (guideState.rafId) {
        cancelAnimationFrame(guideState.rafId);
        guideState.rafId = 0;
    }
}

function updateGuideSpotlight() {
    if (!guideState.active || !guideState.spotlightEl || !guideState.currentTarget) return;
    const rect = guideState.currentTarget.getBoundingClientRect();
    const padding = 8;
    guideState.spotlightEl.style.top = `${Math.max(8, rect.top - padding)}px`;
    guideState.spotlightEl.style.left = `${Math.max(8, rect.left - padding)}px`;
    guideState.spotlightEl.style.width = `${Math.max(44, rect.width + (padding * 2))}px`;
    guideState.spotlightEl.style.height = `${Math.max(44, rect.height + (padding * 2))}px`;
}

function startGuideTracking() {
    stopGuideTracking();
    const tick = () => {
        updateGuideSpotlight();
        if (guideState.active) {
            guideState.rafId = requestAnimationFrame(tick);
        }
    };
    guideState.rafId = requestAnimationFrame(tick);
}

function getCurrentGuideStep() {
    const stepId = guideState.pendingIds[guideState.index];
    if (!stepId) return null;
    return ONBOARDING_STEP_LIBRARY[stepId] ? { id: stepId, ...ONBOARDING_STEP_LIBRARY[stepId] } : null;
}

async function focusGuideStep(stepId) {
    const step = ONBOARDING_STEP_LIBRARY[stepId];
    if (!step) return;

    if (guideState.currentStepId && guideState.currentStepId !== stepId) {
        const previous = ONBOARDING_STEP_LIBRARY[guideState.currentStepId];
        if (previous && typeof previous.cleanup === 'function') {
            try { previous.cleanup(); } catch (_) {}
        }
    }

    guideState.currentStepId = stepId;
    clearGuideTarget();

    if (typeof step.prepare === 'function') {
        await step.prepare();
    }

    let target = null;
    if (typeof step.resolveTarget === 'function') {
        target = await step.resolveTarget();
    }

    if (target) {
        target.classList.add('onboarding-guide-target');
        guideState.currentTarget = target;
        if (guideState.spotlightEl) {
            guideState.spotlightEl.style.display = 'block';
        }
        if (typeof target.scrollIntoView === 'function') {
            target.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
            await waitMs(220);
        }
        if (typeof target.focus === 'function' && ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(target.tagName)) {
            try { target.focus({ preventScroll: true }); } catch (_) {}
        }
    }

    updateGuideSpotlight();
    startGuideTracking();
}

function renderGuidePanel() {
    if (!guideState.panelEl || !guideState.active) return;
    const step = getCurrentGuideStep();
    if (!step) return;

    guideState.panelEl.innerHTML = `
        <div class="onboarding-guide-panel__eyebrow">Configuracao guiada</div>
        <div class="onboarding-guide-panel__title">${escapeHtml(step.guideTitle || step.title)}</div>
        <div class="onboarding-guide-panel__desc">${escapeHtml(step.guideDescription || step.meta || '')}</div>
        <div class="onboarding-guide-panel__counter">
            <i class="fa-solid fa-list-check"></i>
            Etapa ${guideState.index + 1} de ${guideState.pendingIds.length}
        </div>
        <div class="onboarding-guide-panel__actions">
            ${guideState.index > 0 ? '<button type="button" data-guide-action="back">Voltar</button>' : ''}
            <button type="button" data-guide-action="pause">Pausar</button>
            <button type="button" data-guide-action="close">Fechar guia</button>
            <button type="button" class="primary" data-guide-action="next">${guideState.index === (guideState.pendingIds.length - 1) ? 'Finalizar visita' : 'Proxima area'}</button>
        </div>
    `;

    guideState.panelEl.querySelectorAll('[data-guide-action]').forEach((button) => {
        button.addEventListener('click', async (event) => {
            const action = event.currentTarget.getAttribute('data-guide-action');
            if (action === 'close') {
                closeGuide();
                return;
            }
            if (action === 'pause') {
                await pause();
                return;
            }
            if (action === 'back') {
                guideState.index = Math.max(0, guideState.index - 1);
                renderGuidePanel();
                await focusGuideStep(guideState.pendingIds[guideState.index]);
                return;
            }
            if (action === 'next') {
                if (guideState.index >= guideState.pendingIds.length - 1) {
                    closeGuide();
                    return;
                }
                guideState.index += 1;
                renderGuidePanel();
                await focusGuideStep(guideState.pendingIds[guideState.index]);
            }
        });
    });
}

function closeGuide() {
    if (!guideState.active) return;
    const current = guideState.currentStepId ? ONBOARDING_STEP_LIBRARY[guideState.currentStepId] : null;
    if (current && typeof current.cleanup === 'function') {
        try { current.cleanup(); } catch (_) {}
    }
    guideState.active = false;
    guideState.pendingIds = [];
    guideState.index = 0;
    guideState.currentStepId = null;
    clearGuideTarget();
    stopGuideTracking();
    [guideState.overlayEl, guideState.spotlightEl, guideState.panelEl].forEach((element) => {
        if (element && element.parentNode) element.parentNode.removeChild(element);
    });
}

function reconcileGuideWithState() {
    if (!guideState.active) return;
    if (onboardingState.paused) {
        closeGuide();
        return;
    }

    const nextPendingIds = onboardingState.pendingSteps.map((step) => step.id);
    if (!nextPendingIds.length) {
        closeGuide();
        return;
    }

    const currentId = guideState.pendingIds[guideState.index];
    const oldStepId = guideState.currentStepId;
    guideState.pendingIds = nextPendingIds;

    if (currentId && nextPendingIds.includes(currentId)) {
        guideState.index = nextPendingIds.indexOf(currentId);
        renderGuidePanel();
        if (oldStepId !== currentId) {
            focusGuideStep(currentId);
        }
        return;
    }

    guideState.index = Math.min(guideState.index, nextPendingIds.length - 1);
    renderGuidePanel();
    focusGuideStep(nextPendingIds[guideState.index]);
    if (typeof window.showToast === 'function') {
        window.showToast('success', 'Etapa concluida. Vamos para a proxima.');
    }
}

async function openGuide(preferredStepId) {
    if (!isChiefRole()) return;
    if (onboardingState.complete || onboardingState.pendingCount <= 0) return;

    if (onboardingState.paused) {
        await resume({ openGuideAfter: false });
    }

    ensureGuideElements();
    guideState.active = true;
    guideState.pendingIds = onboardingState.pendingSteps.map((step) => step.id);
    guideState.index = 0;

    if (preferredStepId) {
        const preferredIndex = guideState.pendingIds.indexOf(preferredStepId);
        if (preferredIndex >= 0) guideState.index = preferredIndex;
    }

    renderGuidePanel();
    await focusGuideStep(guideState.pendingIds[guideState.index]);
}

async function postOnboardingState(path, body) {
    const response = await fetch(path, {
        method: 'POST',
        headers: getApiHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(body || {})
    });
    if (!response.ok) {
        throw new Error(`Falha ao atualizar onboarding: ${response.status}`);
    }
    return response.json().catch(() => ({}));
}

async function refreshStatus(options = {}) {
    onboardingState.role = getActorRole();
    onboardingState.collapsed = readLocalFlag('collapsed');

    if (!isChiefRole()) {
        onboardingState.loaded = true;
        onboardingState.complete = true;
        onboardingState.pendingCount = 0;
        onboardingState.pendingSteps = [];
        renderCard();
        notifyStateChange();
        return getState();
    }

    try {
        const response = await fetch('/api/onboarding/status', {
            headers: getApiHeaders()
        });
        if (!response.ok) throw new Error(`status ${response.status}`);
        const payload = await response.json();

        onboardingState.loaded = true;
        onboardingState.plan = payload.plan || 'basic';
        onboardingState.features = payload.features || {};
        onboardingState.steps = payload.steps || {};
        onboardingState.orderedSteps = buildOrderedSteps(payload);
        onboardingState.pendingSteps = onboardingState.orderedSteps.filter((step) => !step.done);
        onboardingState.pendingCount = onboardingState.pendingSteps.length;
        onboardingState.doneCount = onboardingState.orderedSteps.length - onboardingState.pendingCount;
        onboardingState.totalCount = onboardingState.orderedSteps.length;
        onboardingState.complete = payload.complete === true || (onboardingState.totalCount > 0 && onboardingState.pendingCount === 0);
        onboardingState.paused = onboardingState.complete ? false : payload.paused === true;

        renderCard();
        syncNotifications();
        notifyStateChange();
        reconcileGuideWithState();
        return getState();
    } catch (error) {
        console.error('Erro ao carregar onboarding:', error);
        if (!options.silent && typeof window.showToast === 'function') {
            window.showToast('error', 'Nao foi possivel atualizar a configuracao inicial.');
        }
        return null;
    }
}

async function pause() {
    if (!isChiefRole()) return;
    try {
        await postOnboardingState('/api/onboarding/pause');
        closeGuide();
        await refreshStatus({ silent: true });
        if (typeof window.showToast === 'function') {
            window.showToast('success', 'Configuracao pausada. Vamos lembrar voce depois.');
        }
    } catch (error) {
        console.error('Erro ao pausar onboarding:', error);
        if (typeof window.showToast === 'function') {
            window.showToast('error', 'Nao foi possivel pausar a configuracao.');
        }
    }
}

async function resume(options = {}) {
    if (!isChiefRole()) return;
    try {
        await postOnboardingState('/api/onboarding/resume');
        await refreshStatus({ silent: true });
        if (options.openGuideAfter !== false) {
            await openGuide();
        }
        if (typeof window.showToast === 'function') {
            window.showToast('success', 'Configuracao retomada.');
        }
    } catch (error) {
        console.error('Erro ao retomar onboarding:', error);
        if (typeof window.showToast === 'function') {
            window.showToast('error', 'Nao foi possivel retomar a configuracao.');
        }
    }
}

async function markStepComplete(stepId) {
    if (!stepId) return false;
    try {
        await postOnboardingState('/api/onboarding/complete-step', { stepId });
        await refreshStatus({ silent: true });
        return true;
    } catch (error) {
        console.error('Erro ao concluir etapa do onboarding:', error);
        return false;
    }
}

async function init() {
    if (onboardingState.initialized) return refreshStatus({ silent: true });
    onboardingState.initialized = true;
    await refreshStatus({ silent: true });
    return getState();
}

window.addEventListener('resize', updateGuideSpotlight);
window.addEventListener('scroll', updateGuideSpotlight, true);

window.dismissOnboarding = pause;
window.markOnboardingStep = markStepComplete;
window.Onboarding = {
    init,
    openGuide,
    pause,
    resume,
    refreshStatus,
    getState,
    markStepComplete
};
