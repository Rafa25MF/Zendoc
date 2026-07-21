const fs = require('fs');
const path = require('path');
const multer = require('multer');

function createPatientDocumentsController(options) {
    const service = options.service;
    const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

    return {
        uploadMiddleware: upload.single('file'),

        async upload(req, res) {
            try {
                const document = await service.upload(req, req.params.id, req.file, req.body || {});
                return res.json({ success: true, document });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro no upload do documento' });
            }
        },

        async list(req, res) {
            try {
                const documents = await service.list(req, req.params.id);
                return res.json({ documents });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao listar documentos' });
            }
        },

        async download(req, res) {
            try {
                const row = await service.getById(req, req.params.id);
                if (!row) return res.status(404).json({ error: 'Documento nao encontrado' });
                if (row.storage_key) {
                    if (row.file_url) return res.redirect(row.file_url);
                    return res.status(404).json({ error: 'Arquivo nao encontrado no storage' });
                }
                const fullPath = path.join(process.cwd(), row.file_url.replace(/^\//, ''));
                if (!fs.existsSync(fullPath)) return res.status(404).json({ error: 'Arquivo nao encontrado no storage' });
                return res.download(fullPath, row.name || path.basename(fullPath));
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro no download' });
            }
        },

        async remove(req, res) {
            try {
                const row = await service.softDelete(req, req.params.id);
                return res.json({ success: true, document: row });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao excluir documento' });
            }
        }
    };
}

module.exports = {
    createPatientDocumentsController
};

