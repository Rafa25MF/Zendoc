'use strict';
/**
 * Camada de cache com Redis (producao) ou Map em memoria (dev/fallback).
 */

let _redis = null;
let _memCache = new Map();

async function initCache(redisUrl) {
    if (!redisUrl) {
        console.log('[Cache] Usando cache em memoria (Map)');
        return;
    }
    try {
        const Redis = require('ioredis');
        _redis = new Redis(redisUrl, { lazyConnect: false });
        _redis.on('error', (e) => console.error('[Cache Redis]', e.message));
        await _redis.connect();
        console.log('[Cache] Redis conectado');
    } catch (e) {
        console.error('[Cache] Falha Redis — fallback para memoria:', e.message);
        _redis = null;
    }
}

async function cacheGet(key) {
    if (_redis) {
        const val = await _redis.get(key);
        return val ? JSON.parse(val) : null;
    }
    const entry = _memCache.get(key);
    if (!entry) return null;
    if (entry.exp < Date.now()) { _memCache.delete(key); return null; }
    return entry.val;
}

async function cacheSet(key, value, ttlSeconds = 30) {
    const serialized = JSON.stringify(value);
    if (_redis) {
        await _redis.set(key, serialized, 'EX', ttlSeconds);
        return;
    }
    _memCache.set(key, { val: value, exp: Date.now() + ttlSeconds * 1000 });
}

async function cacheDel(key) {
    if (_redis) { await _redis.del(key); return; }
    _memCache.delete(key);
}

async function cacheDelPattern(pattern) {
    if (_redis) {
        const keys = await _redis.keys(pattern);
        if (keys.length) await _redis.del(...keys);
        return;
    }
    const regex = new RegExp('^' + pattern.replace('*', '.*') + '$');
    for (const key of _memCache.keys()) {
        if (regex.test(key)) _memCache.delete(key);
    }
}

module.exports = { initCache, cacheGet, cacheSet, cacheDel, cacheDelPattern };
