'use strict';

// Conector de WhatsApp com backoff/circuit-breaker leve no frontend.
// Evita tentativas quando a clinica nao configurou o WhatsApp.

(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
        return;
    }
    root.ZendocWhatsAppConnector = factory();
})(typeof window !== 'undefined' ? window : globalThis, function () {
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    function computeBackoffDelay(attempt, baseDelayMs, maxDelayMs) {
        const safeAttempt = Math.max(1, Number(attempt) || 1);
        const delay = baseDelayMs * Math.pow(2, safeAttempt - 1);
        return Math.min(maxDelayMs, delay);
    }

    async function connectWithBackoff(attemptConnect, options = {}) {
        const maxAttempts = Number.isFinite(options.maxAttempts) ? options.maxAttempts : 5;
        const baseDelayMs = Number.isFinite(options.baseDelayMs) ? options.baseDelayMs : 1000;
        const maxDelayMs = Number.isFinite(options.maxDelayMs) ? options.maxDelayMs : 15000;
        const logger = options.logger || console;
        const telemetry = typeof options.telemetry === 'function' ? options.telemetry : () => {};

        let attempt = 0;
        while (attempt < maxAttempts) {
            attempt += 1;
            try {
                if (typeof options.onAttempt === 'function') {
                    options.onAttempt(attempt);
                }
                await attemptConnect();
                return { status: 'connected', attempts: attempt };
            } catch (err) {
                logger.warn('whatsapp connect failed', { attempt, error: err?.message || String(err) });
                if (attempt >= maxAttempts) {
                    telemetry('whatsapp_connect_failed', { attempts: attempt, error: err?.message || String(err) });
                    throw err;
                }
                const delay = computeBackoffDelay(attempt, baseDelayMs, maxDelayMs);
                await sleep(delay);
            }
        }
        return { status: 'failed', attempts: maxAttempts };
    }

    async function initWhatsAppConnector(clinic, options = {}) {
        const logger = options.logger || console;
        const telemetry = typeof options.telemetry === 'function' ? options.telemetry : () => {};
        const isConfigured = !!(clinic?.whatsapp_configured ?? clinic?.whatsappConfigured);

        if (!isConfigured) {
            logger.info(`whatsapp: skip init for clinic ${clinic?.id || 'unknown'} - not configured`);
            telemetry('whatsapp_reconnect_skipped', { clinicId: clinic?.id || null });
            if (typeof options.onSkip === 'function') options.onSkip();
            return { status: 'skipped' };
        }

        if (typeof options.attemptConnect !== 'function') {
            return { status: 'noop' };
        }

        return connectWithBackoff(() => options.attemptConnect(clinic), options);
    }

    return {
        sleep,
        computeBackoffDelay,
        connectWithBackoff,
        initWhatsAppConnector
    };
});
