'use strict';

// Fallback visual para evitar spinner infinito no painel.
// Exposto como window.ZendocPanelFallback e exportado para testes.

(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
        return;
    }
    root.ZendocPanelFallback = factory();
})(typeof window !== 'undefined' ? window : globalThis, function () {
    function ensureContainer() {
        const home = document.getElementById('home');
        if (!home) return null;
        let box = document.getElementById('home-load-error');
        if (box) return box;
        box = document.createElement('div');
        box.id = 'home-load-error';
        box.className = 'hidden';
        const anchor = document.getElementById('home-usage-banner') || home.firstElementChild;
        if (anchor && anchor.parentNode) {
            anchor.parentNode.insertBefore(box, anchor.nextSibling);
        } else {
            home.insertBefore(box, home.firstChild);
        }
        return box;
    }

    function showPanelLoadError(message, options = {}) {
        const box = ensureContainer();
        if (!box) return null;
        const safeMessage = message || 'Erro ao carregar o painel.';
        box.className = 'mb-4 bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 flex flex-col md:flex-row md:items-center gap-3';
        box.innerHTML = '';
        const text = document.createElement('div');
        text.className = 'text-sm text-amber-900 font-medium flex-1';
        text.textContent = safeMessage;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'text-xs font-semibold text-amber-900 bg-amber-200 hover:bg-amber-300 px-3 py-2 rounded-lg transition-colors';
        button.textContent = options.buttonText || 'Recarregar';
        button.addEventListener('click', () => {
            if (typeof options.onRetry === 'function') return options.onRetry();
            window.location.reload();
        });
        box.appendChild(text);
        box.appendChild(button);
        box.classList.remove('hidden');
        return box;
    }

    function clearPanelLoadError() {
        const box = document.getElementById('home-load-error');
        if (!box) return;
        box.classList.add('hidden');
        box.innerHTML = '';
    }

    return {
        ensureContainer,
        showPanelLoadError,
        clearPanelLoadError
    };
});
