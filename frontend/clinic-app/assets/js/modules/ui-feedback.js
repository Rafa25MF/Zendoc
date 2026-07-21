'use strict';
/**
 * Sistema centralizado de feedback visual.
 * Exporta: setButtonLoading, showToast, showConfirmDialog, showInlineError, clearInlineError
 */

function setButtonLoading(btn, loadingText = 'Salvando...') {
    if (!btn || btn.dataset.loading === 'true') return () => {};
    const originalText = btn.innerHTML;
    const originalDisabled = btn.disabled;
    btn.dataset.loading = 'true';
    btn.disabled = true;
    btn.innerHTML = `<span class="btn-spinner" aria-hidden="true"></span>${loadingText}`;
    return function restore() {
        btn.innerHTML = originalText;
        btn.disabled = originalDisabled;
        delete btn.dataset.loading;
    };
}

let _toastContainer = null;
function getToastContainer() {
    if (_toastContainer) return _toastContainer;
    const existing = document.getElementById('toast-container');
    if (existing) {
        _toastContainer = existing;
        _toastContainer.classList.add('toast-container');
        return _toastContainer;
    }
    _toastContainer = document.createElement('div');
    _toastContainer.id = 'toast-container';
    _toastContainer.className = 'toast-container';
    _toastContainer.setAttribute('role', 'status');
    _toastContainer.setAttribute('aria-live', 'polite');
    document.body.appendChild(_toastContainer);
    return _toastContainer;
}

function showToast(type, message, arg) {
    const container = getToastContainer();
    if (!container) return () => {};

    const durationMs = typeof arg === 'number' ? arg : 4000;
    const toast = document.createElement('div');
    toast.className = `toast toast--${type || 'info'}`;
    toast.setAttribute('role', type === 'error' ? 'alert' : 'status');

    const icons = { success: '?', error: '?', warning: '!', info: 'i' };
    toast.innerHTML = `
        <span class="toast__icon" aria-hidden="true">${icons[type] || icons.info}</span>
        <span class="toast__message"></span>
        <button class="toast__close" aria-label="Fechar">×</button>`;

    const messageEl = toast.querySelector('.toast__message');
    messageEl.textContent = String(message || '');

    const closeBtn = toast.querySelector('.toast__close');
    const dismiss = () => {
        toast.classList.remove('toast--visible');
        toast.classList.add('toast--hiding');
        setTimeout(() => toast.remove(), 300);
    };

    closeBtn.addEventListener('click', () => dismiss());
    container.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add('toast--visible'));

    const timer = setTimeout(dismiss, durationMs);
    closeBtn.addEventListener('click', () => clearTimeout(timer));

    return dismiss;
}

function showInlineError(fieldEl, message) {
    if (!fieldEl) return;
    clearInlineError(fieldEl);
    fieldEl.classList.add('field--error');
    fieldEl.setAttribute('aria-invalid', 'true');
    const error = document.createElement('span');
    error.className = 'field-error';
    error.setAttribute('role', 'alert');
    error.textContent = String(message || '');
    fieldEl.parentNode.insertBefore(error, fieldEl.nextSibling);
}

function clearInlineError(fieldEl) {
    if (!fieldEl) return;
    fieldEl.classList.remove('field--error');
    fieldEl.removeAttribute('aria-invalid');
    const existing = fieldEl.parentNode && fieldEl.parentNode.querySelector('.field-error');
    if (existing) existing.remove();
}

function showConfirmDialog(message, options = {}) {
    return new Promise((resolve) => {
        const confirmText = options.confirmText || 'Confirmar';
        const cancelText = options.cancelText || 'Cancelar';
        const danger = options.danger === true;

        const overlay = document.createElement('div');
        overlay.className = 'confirm-overlay';
        overlay.innerHTML = `
            <div class="confirm-dialog" role="dialog" aria-modal="true">
                <p class="confirm-dialog__message"></p>
                <div class="confirm-dialog__actions">
                    <button class="btn btn--secondary" type="button" data-confirm="cancel"></button>
                    <button class="btn ${danger ? 'btn--danger' : 'btn--primary'}" type="button" data-confirm="ok"></button>
                </div>
            </div>`;

        overlay.querySelector('.confirm-dialog__message').textContent = String(message || '');
        overlay.querySelector('[data-confirm="cancel"]').textContent = cancelText;
        overlay.querySelector('[data-confirm="ok"]').textContent = confirmText;

        document.body.appendChild(overlay);
        requestAnimationFrame(() => overlay.classList.add('confirm-overlay--visible'));

        const cleanup = (result) => {
            overlay.classList.remove('confirm-overlay--visible');
            setTimeout(() => overlay.remove(), 200);
            resolve(result);
        };

        overlay.querySelector('[data-confirm="ok"]').addEventListener('click', () => cleanup(true));
        overlay.querySelector('[data-confirm="cancel"]').addEventListener('click', () => cleanup(false));
        overlay.addEventListener('click', (e) => { if (e.target === overlay) cleanup(false); });
    });
}

function applyUiFeedbackGlobals() {
    if (typeof window.showToast === 'function') {
        window.__legacyShowToast = window.showToast;
    }
    window.setButtonLoading = setButtonLoading;
    window.showToast = showToast;
    window.showInlineError = showInlineError;
    window.clearInlineError = clearInlineError;
    window.showConfirmDialog = showConfirmDialog;
}

window.__applyUiFeedback = applyUiFeedbackGlobals;
applyUiFeedbackGlobals();
