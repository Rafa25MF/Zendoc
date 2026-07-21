const express = require('express');

function createPatientPhotosRouter(options) {
    const router = express.Router();
    const controller = options.controller;

    router.use(options.validateTenant);
    router.post('/patients/:id/photos', options.requireRoles(['chefe', 'secretaria', 'dentista']), controller.uploadMiddleware, controller.upload);
    router.get('/patients/:id/photos', options.requireRoles(['chefe', 'secretaria', 'dentista']), controller.list);
    router.delete('/patients/:id/photos/:photoId', options.requireRoles(['chefe', 'secretaria', 'dentista']), controller.remove);

    return router;
}

module.exports = {
    createPatientPhotosRouter
};

