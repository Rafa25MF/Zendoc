function createOdontogramaController(options) {
    const service = options.service;

    return {
        getPatientMap(req, res) {
            try {
                const data = service.listPatientMap(req, req.params.patientId);
                return res.json(data);
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao carregar odontograma' });
            }
        },

        createToothEntry(req, res) {
            try {
                const entry = service.createToothEntry(req, req.params.patientId, req.body || {});
                return res.json({ success: true, entry });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao registrar procedimento' });
            }
        },

        getToothHistory(req, res) {
            try {
                const entries = service.getToothHistory(req, req.params.patientId, req.params.toothNumber);
                return res.json({ patient_id: String(req.params.patientId), tooth_number: Number(req.params.toothNumber), entries });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao carregar historico do dente' });
            }
        }
    };
}

module.exports = {
    createOdontogramaController
};

