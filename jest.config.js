module.exports = {
    testEnvironment: 'node',
    testMatch: ['**/backend/tests/**/*.jest.js'],
    collectCoverageFrom: [
        'backend/src/utils/tenantQuery.js',
        'backend/src/modules/funnel/fileSearch/service.js',
        'backend/src/modules/funnel/scheduler/resumeConversations.js'
    ],
    coverageThreshold: {
        // Baseline ratchet: raise these values as new tests are added.
        global: {
            branches: 40,
            functions: 55,
            lines: 60,
            statements: 55
        }
    }
};
