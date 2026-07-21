const { tenantQuery } = require('../src/utils/tenantQuery');

describe('tenantQuery', () => {
    test('injects clinic_id into filter', () => {
        const req = { clinic_id: 'c1' };
        const scoped = tenantQuery(null, { active: true }, req);
        expect(scoped).toEqual({ active: true, clinic_id: 'c1' });
    });

    test('throws when clinic_id missing', () => {
        expect(() => tenantQuery(null, {}, {})).toThrow('CLINIC_CONTEXT_MISSING');
    });
});
