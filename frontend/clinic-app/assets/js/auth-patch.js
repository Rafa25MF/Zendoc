(function () {
    'use strict';

    const _origFetch = window.fetch.bind(window);
    let refreshPromise = null;

    function getSession() {
        try {
            return JSON.parse(sessionStorage.getItem('zendoc_session') || 'null');
        } catch (_) {
            return null;
        }
    }

    function saveSession(session) {
        if (!session) {
            sessionStorage.removeItem('zendoc_session');
            localStorage.removeItem('zendoc_session');
            return;
        }
        sessionStorage.setItem('zendoc_session', JSON.stringify(session));
        localStorage.setItem('zendoc_session', JSON.stringify(session));
        window._session = session;
    }

    function getToken() {
        return getSession()?.token || null;
    }

    function getDeviceFingerprint() {
        const storageKey = 'zendoc_device_fingerprint';
        let fingerprint = localStorage.getItem(storageKey) || '';
        if (!fingerprint) {
            fingerprint = globalThis.crypto?.randomUUID?.()
                || `device_${Date.now()}_${Math.random().toString(36).slice(2)}`;
            localStorage.setItem(storageKey, fingerprint);
        }
        return fingerprint;
    }

    function isApiRequest(url) {
        return String(url || '').startsWith('/api') || String(url || '').startsWith('/admin/api');
    }

    function isAuthRefreshRoute(url) {
        const raw = String(url || '');
        return raw.includes('/api/auth/login') || raw.includes('/api/auth/refresh') || raw.includes('/api/auth/admin');
    }

    function shouldRefresh(session) {
        if (!session?.refreshToken || !session.accessTokenExpiresAt) return false;
        const exp = new Date(session.accessTokenExpiresAt).getTime();
        if (!exp) return false;
        return (exp - Date.now()) < 60 * 1000;
    }

    async function refreshAccessToken() {
        if (refreshPromise) return refreshPromise;
        const session = getSession();
        if (!session?.refreshToken) return null;

        refreshPromise = _origFetch('/api/auth/refresh', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                refreshToken: session.refreshToken,
                fingerprint: getDeviceFingerprint()
            })
        })
            .then(async (response) => {
                const data = await response.json().catch(() => ({}));
                if (!response.ok || !data.success) throw new Error(data.error || 'Falha ao renovar sessao');
                const nextSession = {
                    ...session,
                    token: data.accessToken || data.token || session.token,
                    refreshToken: data.refreshToken || session.refreshToken,
                    accessTokenExpiresAt: data.accessTokenExpiresAt || session.accessTokenExpiresAt,
                    refreshTokenExpiresAt: data.refreshTokenExpiresAt || session.refreshTokenExpiresAt,
                    sessionId: data.sessionId || session.sessionId
                };
                saveSession(nextSession);
                window.dispatchEvent(new CustomEvent('zendoc:session-refreshed', { detail: { accessTokenExpiresAt: nextSession.accessTokenExpiresAt } }));
                return nextSession;
            })
            .catch((error) => {
                const currentSession = getSession();
                const expTs = currentSession?.accessTokenExpiresAt ?
                     new Date(currentSession.accessTokenExpiresAt).getTime()
                    : 0;
                const tokenStillValid = currentSession?.token &&
                    (!currentSession.accessTokenExpiresAt ||
                     Number.isNaN(expTs) ||
                     expTs > Date.now() + 5000);
                if (!tokenStillValid) {
                    saveSession(null);
                    if (!/login\.html$/i.test(window.location.pathname || '')) {
                        window.location.replace('/acesso/entrar-zendoc-zd8c1t');
                    }
                }
                throw error;
            })
            .finally(() => {
                refreshPromise = null;
            });

        return refreshPromise;
    }

    window.fetch = async function (url, options) {
        const urlStr = typeof url === 'string' ? url : (url.url || '');
        const requestOptions = { ...(options || {}) };

        if (isApiRequest(urlStr) && !isAuthRefreshRoute(urlStr)) {
            const session = getSession();
            if (shouldRefresh(session)) {
                try {
                    await refreshAccessToken();
                } catch (_) {}
            }
            const token = getToken();
            if (token) {
                requestOptions.headers = Object.assign({}, requestOptions.headers || {}, {
                    Authorization: `Bearer ${token}`
                });
            }
        }

        const response = await _origFetch(url, requestOptions);
        if (response.status !== 401 || !isApiRequest(urlStr) || isAuthRefreshRoute(urlStr) || requestOptions._retried === true || !getSession()?.refreshToken) {
            return response;
        }

        try {
            await refreshAccessToken();
            const retryOptions = { ...requestOptions, _retried: true };
            delete retryOptions._retried;
            const token = getToken();
            if (token) {
                retryOptions.headers = Object.assign({}, retryOptions.headers || {}, {
                    Authorization: `Bearer ${token}`
                });
            }
            return _origFetch(url, retryOptions);
        } catch (_) {
            return response;
        }
    };

    window.zendocRefreshSession = refreshAccessToken;

    function patchAdminHeaders() {
        if (typeof window.getAdminHeaders === 'function') {
            window.getAdminHeaders = function () {
                const token = getToken();
                const headers = { 'Content-Type': 'application/json' };
                if (token) headers.Authorization = `Bearer ${token}`;
                return headers;
            };
        }
    }

    patchAdminHeaders();
    document.addEventListener('DOMContentLoaded', patchAdminHeaders);
})();
