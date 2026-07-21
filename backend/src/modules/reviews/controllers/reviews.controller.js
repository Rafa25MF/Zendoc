const multer = require('multer');

function createReviewsController(options) {
    const service = options.service;
    const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 4 * 1024 * 1024 } });

    return {
        uploadLogoMiddleware: upload.single('logo'),

        async tokenGenerate(req, res) {
            try {
                const data = await service.generateToken(req, req.body || {});
                return res.json({ ok: true, ...data });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao gerar token' });
            }
        },

        async tokenRegenerate(req, res) {
            try {
                const data = await service.regenerateToken(req, req.body || {});
                return res.json({ ok: true, ...data });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao regenerar token' });
            }
        },

        panelData(req, res) {
            try {
                return res.json(service.getPanelData(req));
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao carregar painel' });
            }
        },

        saveSettings(req, res) {
            try {
                const settings = service.saveSettings(req, req.body || {});
                return res.json({ ok: true, settings });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao salvar configuracoes' });
            }
        },

        async uploadLogo(req, res) {
            try {
                const settings = await service.saveLogo(req, req.file);
                return res.json({ ok: true, settings });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro no upload da logo' });
            }
        },

        async publicTokenInfo(req, res) {
            try {
                const token = req.query.token || req.params.token || '';
                const clinicId = req.query.clinic_id || req.query.clinic || req.query.clinica_id || '';
                const data = await service.publicTokenInfo(token, req.query.sig, clinicId);
                return res.json({ ok: true, ...data });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao validar token' });
            }
        },

        submit(req, res) {
            try {
                const data = service.submitReview(req, req.body || {}, {
                    ip: req.ip || req.headers['x-forwarded-for'] || req.socket.remoteAddress || null,
                    userAgent: req.get('User-Agent') || req.headers['user-agent'] || ''
                });
                return res.json(data);
            } catch (error) {
                console.error('[reviews] Erro no submit', error);
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao enviar avaliacao' });
            }
        },

        submitPublic(req, res) {
            try {
                const raw = req.body || {};
                const profissional = String(raw.profissional_id || raw.profissionalId || '').trim();
                let targetType = String(raw.target_type || raw.profissional_tipo || '').trim().toLowerCase();
                let targetId = String(raw.target_id || '').trim();

                if (!targetId && profissional) {
                    if (profissional.includes(':')) {
                        const [tt, tid] = profissional.split(':');
                        targetType = targetType || String(tt || '').trim().toLowerCase();
                        targetId = String(tid || '').trim();
                    } else {
                        targetId = profissional;
                    }
                }

                if (!['dentista', 'funcionario'].includes(targetType)) targetType = 'funcionario';

                const comment = String(raw.comentario || raw.comment || '').trim();
                const authorName = String(raw.nome || raw.author_name || '').trim();
                const patientName = String(raw.paciente_nome || raw.patient_name || '').trim();
                const anonymous = raw.anonimo === true;
                const consent = raw.consentimento === true;

                if (!comment) return res.status(400).json({ error: 'Comentário obrigatório.' });
                if (!targetId) return res.status(400).json({ error: 'Profissional obrigatório.' });
                if (!consent) return res.status(400).json({ error: 'Consentimento LGPD obrigatório.' });
                if (!anonymous && !authorName) return res.status(400).json({ error: 'Nome obrigatório para avaliação não anônima.' });

                const ratingRaw = Number(raw.rating || raw.nota || 0);
                const rating = ratingRaw >= 1 && ratingRaw <= 5 ? ratingRaw : 5;

                const payload = {
                    token: String(req.query.token || raw.token || '').trim(),
                    clinic_id: raw.clinic_id || null,
                    target_type: targetType,
                    target_id: targetId,
                    rating,
                    comment,
                    author_name: authorName,
                    patient_name: patientName,
                    anonymous,
                    consent,
                    website: raw.website || raw.hp || ''
                };

                const data = service.submitReview(req, payload, {
                    ip: req.ip || req.headers['x-forwarded-for'] || req.socket.remoteAddress || null,
                    userAgent: req.get('User-Agent') || req.headers['user-agent'] || ''
                });
                return res.json(data);
            } catch (error) {
                console.error('[reviews] Erro no submitPublic', error);
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao enviar avaliação' });
            }
        },

        target(req, res) {
            try {
                const data = service.getTargetReviews(req, req.params.targetType, req.params.targetId, req.query || {});
                return res.json(data);
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao listar avaliacoes' });
            }
        },

        list(req, res) {
            try {
                const data = service.listReviews(req, req.query || {});
                return res.json(data);
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao listar avaliacoes' });
            }
        },

        detail(req, res) {
            try {
                const data = service.getReviewDetails(req, req.params.id, req.query || {});
                return res.json({ ok: true, review: data });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao carregar avaliacao' });
            }
        },

        listSummary(req, res) {
            try {
                const data = service.getReviewsSummary(req, req.query || {});
                return res.json(data);
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao carregar resumo' });
            }
        },

        export(req, res) {
            try {
                const csv = service.exportReviewsCsv(req, req.query || {});
                res.setHeader('Content-Type', 'text/csv; charset=utf-8');
                res.setHeader('Content-Disposition', 'attachment; filename="reviews-export.csv"');
                return res.end(csv);
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao exportar' });
            }
        },

        bulkModerate(req, res) {
            try {
                const data = service.bulkModerate(req, req.body || {});
                return res.json(data);
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro na moderacao em massa' });
            }
        },

        moderate(req, res) {
            try {
                const review = service.moderate(req, req.params.id, req.body || {});
                return res.json({ ok: true, review });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro na moderacao' });
            }
        },

        pending(req, res) {
            try {
                const rows = service.pending(req, req.params.clinicId);
                return res.json({ ok: true, reviews: rows });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao listar pendencias' });
            }
        },

        summary(req, res) {
            try {
                const row = service.summary(req, req.params.targetType, req.params.targetId);
                return res.json({ ok: true, summary: row });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao carregar resumo' });
            }
        },

        requestRemoval(req, res) {
            try {
                const data = service.requestRemoval(req, req.params.id, req.body || {});
                return res.json({ ok: true, ...data });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao solicitar remocao' });
            }
        },

        remove(req, res) {
            try {
                const review = service.deleteReview(req, req.params.id, req.body || {});
                return res.json({ ok: true, review });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao excluir avaliacao' });
            }
        },

        removePermanent(req, res) {
            try {
                const data = service.deleteReviewPermanent(req, req.params.id);
                return res.json(data);
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao excluir avaliacao definitivamente' });
            }
        },

        anonymize(req, res) {
            try {
                const review = service.anonymizeReview(req, req.params.id, req.body || {});
                return res.json({ ok: true, review });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao anonimizar avaliacao' });
            }
        },

        autoAnonymize(req, res) {
            try {
                const review = service.autoAnonymizeReview(req, req.params.id, req.body || {});
                return res.json({ ok: true, review });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao anonimizar automaticamente' });
            }
        },

        audit(req, res) {
            try {
                const rows = service.getAuditLogs(req, req.query || {});
                return res.json({ ok: true, logs: rows });
            } catch (error) {
                return res.status(error.status || 500).json({ error: error.message || 'Erro ao listar auditoria' });
            }
        }
    };
}

module.exports = { createReviewsController };


