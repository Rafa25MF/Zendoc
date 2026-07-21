function createAuditController(options) {
    const service = options.service;

    return {
        listAudit(req, res) {
            try {
                const logs = service.list(req, req.query || {});
                return res.json({ ok: true, logs });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao listar auditoria' });
            }
        },

        listDigests(req, res) {
            try {
                const digests = service.listDigests(req.query || {});
                return res.json({ ok: true, digests });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao listar digests' });
            }
        },

        createDigest(req, res) {
            try {
                const row = service.digestForDay(req.body.day || null, req.body.clinic_id || null);
                return res.json({ ok: true, digest: row });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao gerar digest' });
            }
        }
    };
}

module.exports = { createAuditController };
