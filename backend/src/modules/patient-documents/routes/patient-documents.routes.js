const express = require('express');

function createPatientDocumentsRouter(options) {
    const router = express.Router();
    const controller = options.controller;

    router.use(options.validateTenant);
    router.post('/patients/:id/documents', options.requireRoles(['chefe', 'secretaria', 'dentista']), controller.uploadMiddleware, controller.upload);
    router.get('/patients/:id/documents', options.requireRoles(['chefe', 'secretaria', 'dentista']), controller.list);
    router.get('/documents/:id/download', options.requireRoles(['chefe', 'secretaria', 'dentista']), controller.download);
    router.delete('/documents/:id', options.requireRoles(['chefe']), controller.remove);

    return router;
}

module.exports = {
    createPatientDocumentsRouter
};

