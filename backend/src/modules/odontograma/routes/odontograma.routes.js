const express = require('express');

function createOdontogramaRouter(options) {
    const router = express.Router();
    const controller = options.controller;

    router.use(options.validateTenant);

    router.get('/:patientId', options.requireRoles(['chefe', 'secretaria', 'dentista']), controller.getPatientMap);
    router.post('/:patientId/tooth', options.requireRoles(['chefe', 'dentista']), controller.createToothEntry);
    router.get('/:patientId/tooth/:toothNumber/history', options.requireRoles(['chefe', 'secretaria', 'dentista']), controller.getToothHistory);

    return router;
}

module.exports = {
    createOdontogramaRouter
};

