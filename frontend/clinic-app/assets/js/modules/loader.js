'use strict';
/**
 * Loader principal - carrega modulos de secao sob demanda.
 * Substitui o carregamento monolitico do script.js.
 */

const SECTION_MODULES = {
    dashboard: () => import('./sections/dashboard.js'),
    pacientes: () => import('./sections/pacientes.js'),
    agenda: () => import('./sections/agenda.js'),
    financeiro: () => import('./sections/financeiro.js'),
    estoque: () => import('./sections/estoque.js'),
    vendas: () => import('./sections/vendas.js'),
    relatorios: () => import('./sections/relatorios.js'),
    reviews: () => import('./sections/reviews.js'),
    configuracoes: () => import('./sections/configuracoes.js'),
    chat: () => import('./sections/chat.js')
};

const MIGRATED_SECTIONS = new Set([]);
const LEGACY_ONLY_SECTIONS = new Set([
    'reviews',
    'ai',
    'assinatura',
    'clinic-config',
    'inteligencia',
    'treatments',
    'modules'
]);
const _loadedSections = new Set();
let _legacyLoaded = false;

const LEGACY_BASE = (() => {
    try {
        const base = new URL('.', import.meta.url).pathname.replace(/\/$/, '');
        return base || '/assets/clinic/js/modules';
    } catch (e) {
        return '/assets/clinic/js/modules';
    }
})();

function legacyUrl(fileName) {
    return `${LEGACY_BASE}/${fileName}`.replace(/\/{2,}/g, '/');
}

function normalizeSectionName(sectionName) {
    const map = {
        home: 'dashboard',
        appointments: 'agenda',
        patients: 'pacientes',
        finance: 'financeiro',
        stock: 'estoque',
        reports: 'relatorios',
        settings: 'configuracoes',
        livechat: 'chat'
    };
    return map[sectionName] || sectionName;
}

function getSectionElementId(sectionName) {
    const map = {
        dashboard: 'home',
        agenda: 'appointments',
        pacientes: 'patients',
        financeiro: 'finance',
        estoque: 'stock',
        relatorios: 'reports',
        configuracoes: 'settings',
        chat: 'livechat',
        vendas: 'vendas'
    };
    return map[sectionName] || sectionName;
}

async function loadSection(sectionName) {
    const normalized = normalizeSectionName(sectionName);
    if (_loadedSections.has(normalized)) {
        window.dispatchEvent(new CustomEvent('section:activate', { detail: { section: normalized } }));
        return;
    }

    const loader = SECTION_MODULES[normalized];
    if (!loader) {
        if (LEGACY_ONLY_SECTIONS.has(normalized)) {
            _loadedSections.add(normalized);
            window.dispatchEvent(new CustomEvent('section:activate', { detail: { section: normalized } }));
            return;
        }
        console.warn(`[Loader] Secao desconhecida: ${normalized}`);
        return;
    }

    if (MIGRATED_SECTIONS.has(normalized)) {
        showSectionSkeleton(normalized);
    }

    try {
        const module = await loader();
        _loadedSections.add(normalized);
        if (typeof module.init === 'function') {
            await module.init();
        }
        if (MIGRATED_SECTIONS.has(normalized)) {
            hideSectionSkeleton(normalized);
        }
        window.dispatchEvent(new CustomEvent('section:loaded', { detail: { section: normalized } }));
    } catch (e) {
        console.error(`[Loader] Falha ao carregar secao ${normalized}:`, e);
        if (MIGRATED_SECTIONS.has(normalized)) {
            hideSectionSkeleton(normalized);
            showSectionError(normalized);
        }
    }
}

function showSectionSkeleton(section) {
    const el = document.getElementById(getSectionElementId(section));
    if (!el) return;
    el.innerHTML = `
        <div class="skeleton-loader" aria-busy="true" aria-label="Carregando...">
            <div class="skeleton-line skeleton-line--title"></div>
            <div class="skeleton-line"></div>
            <div class="skeleton-line skeleton-line--short"></div>
        </div>`;
}

function hideSectionSkeleton(section) {
    const loader = document.querySelector(`#${getSectionElementId(section)} .skeleton-loader`);
    if (loader) loader.remove();
}

function showSectionError(section) {
    const el = document.getElementById(getSectionElementId(section));
    if (!el) return;
    el.innerHTML = '';
    const wrapper = document.createElement('div');
    wrapper.className = 'error-state';
    const text = document.createElement('p');
    text.textContent = 'Erro ao carregar.';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = 'Tentar novamente';
    btn.addEventListener('click', () => loadSection(section));
    wrapper.appendChild(text);
    wrapper.appendChild(btn);
    el.appendChild(wrapper);
}

function loadScriptOnce(src) {
    return new Promise((resolve, reject) => {
        const existing = document.querySelector(`script[src="${src}"]`);
        if (existing) return resolve();
        const script = document.createElement('script');
        script.src = src;
        script.onload = () => resolve();
        script.onerror = () => reject(new Error(`Falha ao carregar ${src}`));
        document.body.appendChild(script);
    });
}

async function loadLegacyBundle() {
    if (_legacyLoaded) return;
    const afterLegacyLoad = () => {
        if (typeof window.__applyUiFeedback === 'function') {
            window.__applyUiFeedback();
        }
        if (typeof window.showSection === 'function') {
            const original = window.showSection;
            window.showSection = function (sectionId) {
                loadSection(sectionId);
                return original.apply(this, arguments);
            };
        }
    };

    if (document.readyState === 'loading') {
        document.write(`<script src="${legacyUrl('net-utils.js')}"><\\/script>`);
        document.write(`<script src="${legacyUrl('whatsapp-connector.js')}"><\\/script>`);
        document.write(`<script src="${legacyUrl('panel-fallback.js')}"><\\/script>`);
        document.write('<script src=\"/assets/clinic/js/app.js\"><\\/script>');
        document.write('<script src=\"/assets/clinic/js/tutorial.js\"><\\/script>');
        document.write('<script src=\"/assets/clinic/js/patient-profile.js\"><\\/script>');
        _legacyLoaded = true;
        const maxChecks = 60;
        let checks = 0;
        const timer = setInterval(() => {
            checks += 1;
            if (typeof window.showSection === 'function' || checks >= maxChecks) {
                clearInterval(timer);
                afterLegacyLoad();
            }
        }, 50);
        return;
    }

    await loadScriptOnce(legacyUrl('net-utils.js'));
    await loadScriptOnce(legacyUrl('whatsapp-connector.js'));
    await loadScriptOnce(legacyUrl('panel-fallback.js'));
    await loadScriptOnce('/assets/clinic/js/app.js');
    await loadScriptOnce('/assets/clinic/js/tutorial.js');
    await loadScriptOnce('/assets/clinic/js/patient-profile.js');
    _legacyLoaded = true;
    afterLegacyLoad();
}

window.loadSection = loadSection;

loadLegacyBundle().catch((e) => {
    console.error('[Loader] Falha ao carregar bundle legado:', e);
});

document.addEventListener('DOMContentLoaded', () => {
    loadSection('dashboard');
});
