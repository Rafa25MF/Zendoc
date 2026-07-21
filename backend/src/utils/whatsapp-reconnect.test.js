'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    computeBackoffDelay,
    isWhatsAppConfigured,
    shouldSkipReconnect,
    registerReconnectFailure,
    registerReconnectSuccess,
    getReconnectConfig
} = require('./whatsapp-reconnect');

test('isWhatsAppConfigured detects configured clinics', () => {
    assert.equal(isWhatsAppConfigured({}, null), false);
    assert.equal(isWhatsAppConfigured({ whatsappConfigured: true }, null), false);
    assert.equal(isWhatsAppConfigured({ whatsappConfigured: false, waActivationDate: '2026-01-01' }, null), false);
    assert.equal(isWhatsAppConfigured({ waActivationDate: '2026-01-01' }, null), true);
    assert.equal(isWhatsAppConfigured({ whatsappConfigured: true, waActivationDate: '2026-01-01' }, null), true);
    assert.equal(isWhatsAppConfigured({}, { numero: '5511999999999' }), true);
});

test('computeBackoffDelay grows and caps', () => {
    const base = 1000;
    const max = 5000;
    assert.equal(computeBackoffDelay(1, base, max), 1000);
    assert.equal(computeBackoffDelay(2, base, max), 2000);
    assert.equal(computeBackoffDelay(5, base, max), 5000);
});

test('registerReconnectFailure opens circuit after max attempts', () => {
    const state = {};
    const config = { maxAttempts: 2, baseDelayMs: 1000, maxDelayMs: 4000, circuitOpenMs: 60000 };
    const now = Date.now();
    const first = registerReconnectFailure(state, now, config);
    assert.equal(first.attempt, 1);
    assert.equal(first.circuitOpen, false);
    const second = registerReconnectFailure(state, now + 1000, config);
    assert.equal(second.attempt, 2);
    assert.equal(second.circuitOpen, true);
    assert.ok(state.circuitOpenUntil > now);
});

test('shouldSkipReconnect blocks when not configured or auto disabled', () => {
    const config = getReconnectConfig({});
    const state = {};
    const res1 = shouldSkipReconnect({ tenantData: { waAutoConnect: false }, sessionEntry: null, state, now: Date.now(), config });
    assert.equal(res1.skip, true);
    assert.equal(res1.reason, 'auto_disabled');
    const res2 = shouldSkipReconnect({ tenantData: { waAutoConnect: true }, sessionEntry: null, state, now: Date.now(), config });
    assert.equal(res2.skip, true);
    assert.equal(res2.reason, 'not_configured');
});

test('registerReconnectSuccess resets circuit state', () => {
    const state = { reconnectAttempts: 3, nextReconnectAt: 999, circuitOpenUntil: 999 };
    registerReconnectSuccess(state);
    assert.equal(state.reconnectAttempts, 0);
    assert.equal(state.nextReconnectAt, 0);
    assert.equal(state.circuitOpenUntil, 0);
});
