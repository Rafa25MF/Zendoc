const multer = require('multer');

function createPatientPhotosController(options) {
    const service = options.service;
    const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 12 * 1024 * 1024 } });

    return {
        uploadMiddleware: upload.single('file'),

        async upload(req, res) {
            try {
                const photo = await service.upload(req, req.params.id, req.file, req.body || {});
                return res.json({ success: true, photo });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro no upload da foto' });
            }
        },

        async list(req, res) {
            try {
                const photos = await service.list(req, req.params.id);
                return res.json({ photos });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao listar fotos' });
            }
        },

        remove(req, res) {
            try {
                const row = service.softDelete(req, req.params.id, req.params.photoId);
                return res.json({ success: true, photo: row });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao excluir foto' });
            }
        }
    };
}

module.exports = {
    createPatientPhotosController
};

