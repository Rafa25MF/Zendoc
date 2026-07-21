const { fetchWithTimeout, fetchJsonWithRetry } = require('../clinic-app/assets/js/modules/net-utils');

describe('net-utils', () => {
    beforeEach(() => {
        jest.useFakeTimers();
    });

    afterEach(() => {
        jest.useRealTimers();
        delete global.fetch;
    });

    test('fetchWithTimeout aborts and sets timeout code', async () => {
        global.fetch = jest.fn((url, options = {}) => new Promise((resolve, reject) => {
            if (options.signal) {
                options.signal.addEventListener('abort', () => {
                    const err = new Error('AbortError');
                    err.name = 'AbortError';
                    reject(err);
                });
            }
        }));

        const promise = fetchWithTimeout('/test', {}, 10);
        jest.advanceTimersByTime(20);

        await expect(promise).rejects.toMatchObject({ code: 'timeout' });
    });

    test('fetchWithTimeout does not mutate a read-only DOMException code', async () => {
        global.fetch = jest.fn((url, options = {}) => new Promise((resolve, reject) => {
            options.signal.addEventListener('abort', () => {
                reject(new DOMException('The operation was aborted.', 'AbortError'));
            });
        }));

        const promise = fetchWithTimeout('/test', {}, 10);
        jest.advanceTimersByTime(20);

        await expect(promise).rejects.toMatchObject({
            name: 'TimeoutError',
            code: 'timeout'
        });
    });

    test('fetchJsonWithRetry retries once on 500', async () => {
        const responses = [
            { ok: false, status: 500, json: async () => ({ error: 'boom' }) },
            { ok: true, status: 200, json: async () => ({ ok: true }) }
        ];
        global.fetch = jest.fn().mockImplementation(() => Promise.resolve(responses.shift()));

        const pending = fetchJsonWithRetry('/test', {}, { timeoutMs: 1000, retries: 1, retryDelayMs: 1 });
        await jest.advanceTimersByTimeAsync(2);
        const result = await pending;
        expect(result.data).toEqual({ ok: true });
        expect(global.fetch).toHaveBeenCalledTimes(2);
    });

    test('fetchJsonWithRetry does not retry on 401', async () => {
        global.fetch = jest.fn().mockResolvedValue({
            ok: false,
            status: 401,
            json: async () => ({ error: 'unauthorized' })
        });
        await expect(fetchJsonWithRetry('/test', {}, { timeoutMs: 1000, retries: 2, retryDelayMs: 1 }))
            .rejects.toThrow('unauthorized');
        expect(global.fetch).toHaveBeenCalledTimes(1);
    });
});
