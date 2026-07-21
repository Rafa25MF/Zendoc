const { initWhatsAppConnector, connectWithBackoff } = require('../clinic-app/assets/js/modules/whatsapp-connector');

describe('whatsapp-connector', () => {
    test('initWhatsAppConnector skips when not configured', async () => {
        const logger = { info: jest.fn(), warn: jest.fn() };
        const telemetry = jest.fn();
        const clinic = { id: 'c1', whatsapp_configured: false };
        const res = await initWhatsAppConnector(clinic, { logger, telemetry });
        expect(res.status).toBe('skipped');
        expect(telemetry).toHaveBeenCalledWith('whatsapp_reconnect_skipped', { clinicId: 'c1' });
    });

    test('connectWithBackoff retries until success', async () => {
        let attempts = 0;
        const attemptConnect = jest.fn(async () => {
            attempts += 1;
            if (attempts < 2) throw new Error('fail');
        });
        const res = await connectWithBackoff(attemptConnect, { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 5 });
        expect(res.status).toBe('connected');
        expect(attemptConnect).toHaveBeenCalledTimes(2);
    });
});
