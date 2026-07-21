const { encryptField, decryptField } = require('../../backend/src/utils/cryptoField');

module.exports = {
    id: '001_encrypt_sensitive_fields',
    async up({ db, saveDb }) {
        const tenants = db.tenants || {};
        Object.values(tenants).forEach((tenant) => {
            (tenant.patients || []).forEach((patient) => {
                if (patient.name && !String(patient.name).startsWith('enc:v1:')) {
                    patient.name = encryptField(patient.name, 'patient:name');
                }
                if (patient.cpf && !String(patient.cpf).startsWith('enc:v1:')) {
                    patient.cpf = encryptField(patient.cpf, 'patient:cpf');
                }
            });
        });
        saveDb();
    },
    async down({ db, saveDb }) {
        const tenants = db.tenants || {};
        Object.values(tenants).forEach((tenant) => {
            (tenant.patients || []).forEach((patient) => {
                if (patient.name && String(patient.name).startsWith('enc:v1:')) {
                    patient.name = decryptField(patient.name, 'patient:name');
                }
                if (patient.cpf && String(patient.cpf).startsWith('enc:v1:')) {
                    patient.cpf = decryptField(patient.cpf, 'patient:cpf');
                }
            });
        });
        saveDb();
    }
};
