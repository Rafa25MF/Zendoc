'use strict';

// Helpers centralizados para backoff/circuit-breaker do WhatsApp.
// Mantem a logica testavel e evita loops infinitos em reconexao.

const DEFAULTS = {
    maxAttempts: 5,
    baseDelayMs: 15000,
    maxDelayMs: 5 * 60 * 1000,
    circuitOpenMs: 5 * 60 * 1000
};

function getReconnectConfig(env = process.env) {
    const toNum = (val, fallback) => {
        const num = Number(val);
        return Number.isFinite(num) && num > 0 ? num : fallback;
    };
    return {
        maxAttempts: toNum(env.WA_RECONNECT_MAX_ATTEMPTS, DEFAULTS.maxAttempts),
        baseDelayMs: toNum(env.WA_RECONNECT_BASE_DELAY_MS, DEFAULTS.baseDelayMs),
        maxDelayMs: toNum(env.WA_RECONNECT_MAX_DELAY_MS, DEFAULTS.maxDelayMs),
        circuitOpenMs: toNum(env.WA_RECONNECT_CIRCUIT_MS, DEFAULTS.circuitOpenMs)
    };
}

function computeBackoffDelay(attempt, baseDelayMs, maxDelayMs) {
    const safeAttempt = Math.max(1, Number(attempt) || 1);
    const delay = baseDelayMs * Math.pow(2, safeAttempt - 1);
    return Math.min(maxDelayMs, delay);
}

function isWhatsAppConfigured(tenantData, sessionEntry) {
    if (!tenantData || typeof tenantData !== 'object') return false;
    if (tenantData.whatsappConfigured === false) return false;
    if (tenantData.waActivationDate) return true;
    if (sessionEntry && sessionEntry.numero) return true;
    return false;
}

function shouldSkipReconnect({ tenantData, sessionEntry, state, now, config }) {
    if (!tenantData || tenantData.active === false) {
        return { skip: true, reason: 'inactive' };
    }
    if (!tenantData.waAutoConnect) {
        return { skip: true, reason: 'auto_disabled' };
    }
    if (!isWhatsAppConfigured(tenantData, sessionEntry)) {
        return { skip: true, reason: 'not_configured' };
    }
    if (state?.circuitOpenUntil && now < state.circuitOpenUntil) {
        return { skip: true, reason: 'circuit_open', nextAllowedAt: state.circuitOpenUntil };
    }
    if (state?.nextReconnectAt && now < state.nextReconnectAt) {
        return { skip: true, reason: 'backoff', nextAllowedAt: state.nextReconnectAt };
    }
    return { skip: false };
}

function registerReconnectFailure(state, now, config) {
    if (!state) return { attempt: 1, delayMs: config.baseDelayMs, circuitOpen: false };
    const attempt = (state.reconnectAttempts || 0) + 1;
    state.reconnectAttempts = attempt;
    const delayMs = computeBackoffDelay(attempt, config.baseDelayMs, config.maxDelayMs);
    state.nextReconnectAt = now + delayMs;
    let circuitOpen = false;
    if (attempt >= config.maxAttempts) {
        state.circuitOpenUntil = now + config.circuitOpenMs;
        circuitOpen = true;
    }
    return { attempt, delayMs, circuitOpen };
}

function registerReconnectSuccess(state) {
    if (!state) return;
    state.reconnectAttempts = 0;
    state.nextReconnectAt = 0;
    state.circuitOpenUntil = 0;
}

module.exports = {
    DEFAULTS,
    getReconnectConfig,
    computeBackoffDelay,
    isWhatsAppConfigured,
    shouldSkipReconnect,
    registerReconnectFailure,
    registerReconnectSuccess
};
