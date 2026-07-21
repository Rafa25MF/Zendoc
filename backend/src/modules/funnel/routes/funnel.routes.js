const express = require('express');

function createFunnelRouter(options) {
    const router = express.Router();
    const controller = options.controller;
    const requireRoles = options.requireRoles;

    router.use(options.validateTenant);

    router.get('/funnel/settings', requireRoles(['chefe', 'dentista', 'secretaria']), controller.getSettings);
    router.put('/funnel/settings/ai-file-access', requireRoles(['chefe']), controller.updateAiFileAccess);

    router.post('/funnel/files/search', requireRoles(['chefe', 'dentista', 'secretaria']), controller.searchFiles);
    router.post('/funnel/schedule-send', requireRoles(['chefe', 'dentista', 'secretaria']), controller.scheduleSend);
    router.get('/funnel/scheduled', requireRoles(['chefe', 'dentista', 'secretaria']), controller.listScheduled);
    router.delete('/funnel/scheduled/:id', requireRoles(['chefe', 'dentista', 'secretaria']), controller.cancelScheduled);

    router.post('/funnel/consent', requireRoles(['chefe', 'dentista', 'secretaria']), controller.recordConsent);
    router.post('/funnel/anonymize/:patientId', requireRoles(['chefe']), controller.anonymizePatient);

    router.get('/funnel/prompts/clinic', requireRoles(['chefe']), controller.getPrompt);
    router.put('/funnel/prompts/clinic', requireRoles(['chefe']), controller.updatePrompt);
    router.post('/funnel/prompts/preview', requireRoles(['chefe']), controller.previewPrompt);
    router.post('/funnel/generate-message', requireRoles(['chefe', 'dentista', 'secretaria']), controller.generateMessage);

    return router;
}

module.exports = {
    createFunnelRouter
};
