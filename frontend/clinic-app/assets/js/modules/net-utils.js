'use strict';

// Utilitarios de rede reutilizaveis (timeout/retry) para evitar promessas pendentes.
// Exposto como window.ZendocNet e tambem exportado para testes.

(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
        return;
    }
    root.ZendocNet = factory();
})(typeof window !== 'undefined' ? window : globalThis, function () {
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    function isAbortError(error) {
        return error && (error.name === 'AbortError' || error.code === 'ABORT_ERR');
    }

    async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
        const controller = new AbortController();
        const id = setTimeout(() => controller.abort(), timeoutMs);
        try {
            return await fetch(url, { ...options, signal: controller.signal });
        } catch (err) {
            if (isAbortError(err)) {
                // DOMException.code is read-only in browsers. Mutating the native
                // AbortError hides the real timeout behind a TypeError.
                const timeoutError = new Error('Tempo limite da requisição excedido');
                timeoutError.name = 'TimeoutError';
                timeoutError.code = 'timeout';
                timeoutError.cause = err;
                throw timeoutError;
            }
            throw err;
        } finally {
            clearTimeout(id);
        }
    }

    async function fetchJsonWithRetry(url, options = {}, config = {}) {
        const timeoutMs = Number.isFinite(config.timeoutMs) ? config.timeoutMs : 8000;
        const retries = Number.isFinite(config.retries) ? config.retries : 1;
        const retryDelayMs = Number.isFinite(config.retryDelayMs) ? config.retryDelayMs : 600;
        const shouldRetry = typeof config.shouldRetry === 'function'
            ? config.shouldRetry
            : (err) => {
                const status = err?.status || err?.response?.status;
                if (status && [401, 403, 404].includes(status)) return false;
                return true;
            };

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
                    httpError.response = response;
                    throw httpError;
                }
                return { response, data };
            } catch (err) {
                lastError = err;
                if (!shouldRetry(err) || attempt >= retries) break;
                const backoff = retryDelayMs * Math.pow(2, attempt);
                await sleep(backoff);
            }
            attempt += 1;
        }

        throw lastError;
    }

    return {
        sleep,
        isAbortError,
        fetchWithTimeout,
        fetchJsonWithRetry
    };
});
