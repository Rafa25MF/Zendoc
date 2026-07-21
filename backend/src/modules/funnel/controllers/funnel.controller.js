function createFunnelController(options) {
    const funnelService = options.funnelService;
    const schedulerService = options.schedulerService;
    const fileSearchService = options.fileSearchService;
    const promptService = options.promptService;
    const aiService = options.aiService;

    async function searchFiles(req, res) {
        try {
            funnelService.ensureCollections(req.tenantData);
            const query = String(req.body.query || req.query.q || '').trim();
            if (!query) return res.status(400).json({ error: 'Query obrigatoria' });
            const result = await fileSearchService.searchFiles(req.clinic_id || req.tenantId, query, {
                tenantData: req.tenantData,
                limit: req.body.limit || 5,
                forAI: req.body.for_ai === true || req.query.for_ai === 'true',
                clinicAllowAI: req.tenantData.funnelSettings.allowAiFileRead === true,
                actorRole: req.actor.role || req.user.role || '',
                actorName: req.actor.userName || req.authPayload.loginUser || 'system',
                actorId: req.actor.userId || null,
                ip: req.ip
            });
            res.json(result);
        } catch (error) {
            res.status(400).json({ error: error.message || 'Falha na busca' });
        }
    }

    async function scheduleSend(req, res) {
        try {
            funnelService.ensureCollections(req.tenantData);
            const row = schedulerService.scheduleSend(req, {
                clinic_id: req.tenantData.clinicId,
                file_id: req.body.file_id,
                patient_id: req.body.patient_id,
                scheduled_at: req.body.scheduled_at,
                message_template: req.body.message_template,
                message: req.body.message_template.message || req.body.message,
                generate_by_ai: req.body.generate_by_ai === true,
                created_by: req.actor.userId || null
            });
            if (req.body.send_now === true) {
                await schedulerService.sendScheduledItem(req.tenantId, req.tenantData, row, { actorId: req.actor.userId });
            }
            res.json({ success: true, scheduled: row });
        } catch (error) {
            res.status(error.status || 400).json({ error: error.message || 'Falha ao agendar' });
        }
    }

    function listScheduled(req, res) {
        try {
            const rows = schedulerService.listScheduled(req, req.query.patient_id || null);
            const patients = req.tenantData.patients || [];
            const files = req.tenantData.fileDocuments || [];
            const enriched = rows.map((row) => {
                const patient = patients.find((p) => String(p.id) === String(row.patient_id));
                const file = files.find((f) => String(f.id) === String(row.file_id));
                return {
                    ...row,
                    patient_name: patient.name || null,
                    file_name: file.originalName || null
                };
            });
            res.json({ scheduled: enriched });
        } catch (error) {
            res.status(400).json({ error: error.message || 'Falha ao listar' });
        }
    }

    function cancelScheduled(req, res) {
        try {
            const row = schedulerService.cancelScheduled(req, req.params.id);
            res.json({ success: true, scheduled: row });
        } catch (error) {
            res.status(error.status || 400).json({ error: error.message || 'Falha ao cancelar' });
        }
    }

    function recordConsent(req, res) {
        try {
            const row = funnelService.recordConsent(req, {
                patient_id: req.body.patient_id,
                file_id: req.body.file_id,
                consent_type: req.body.consent_type,
                granted_by: req.actor.userId || null,
                ip: req.ip
            });
            res.json({ success: true, consent: row });
        } catch (error) {
            res.status(error.status || 400).json({ error: error.message || 'Falha ao registrar consentimento' });
        }
    }

    function anonymizePatient(req, res) {
        try {
            funnelService.anonymizePatientData(req, req.params.patientId);
            res.json({ success: true });
        } catch (error) {
            res.status(error.status || 400).json({ error: error.message || 'Falha ao anonimizar' });
        }
    }

    function getPrompt(req, res) {
        try {
            const data = promptService.getClinicPrompt(req.tenantData);
            res.json(data);
        } catch (error) {
            res.status(400).json({ error: error.message || 'Falha ao carregar prompt' });
        }
    }

    function updatePrompt(req, res) {
        try {
            const data = promptService.updateClinicPrompt(req.tenantData, {
                prompt: req.body.prompt,
                useUniversal: req.body.useUniversal !== false
            });
            res.json(data);
        } catch (error) {
            res.status(error.status || 400).json({ error: error.message || 'Falha ao salvar prompt' });
        }
    }

    async function previewPrompt(req, res) {
        try {
            const prompt = promptService.composePrompt(req.tenantData, req.body.context || '');
            const generated = await aiService.generateMessage({
                prompt,
                allowEmojis: req.tenantData.funnelSettings.allowEmojis !== false,
                fallback: 'Simulacao desativada por falta de IA.'
            });
            res.json({ preview: generated.text, source: generated.source });
        } catch (error) {
            res.status(400).json({ error: error.message || 'Falha ao simular prompt' });
        }
    }

    function getSettings(req, res) {
        funnelService.ensureCollections(req.tenantData);
        res.json({ settings: req.tenantData.funnelSettings || {} });
    }

    function updateAiFileAccess(req, res) {
        try {
            const allow = funnelService.setAiFileAccess(req.tenantData, req.body.allow === true);
            res.json({ success: true, allowAiFileRead: allow });
        } catch (error) {
            res.status(400).json({ error: error.message || 'Falha ao atualizar configuracao' });
        }
    }

    async function generateMessage(req, res) {
        try {
            const generated = await aiService.generateMessage({
                prompt: req.body.prompt || '',
                allowEmojis: req.tenantData.funnelSettings.allowEmojis !== false,
                fallback: req.body.fallback || 'Mensagem indisponivel.'
            });
            res.json({ message: generated.text, source: generated.source });
        } catch (error) {
            res.status(400).json({ error: error.message || 'Falha ao gerar mensagem' });
        }
    }

    return {
        searchFiles,
        scheduleSend,
        listScheduled,
        cancelScheduled,
        recordConsent,
        anonymizePatient,
        getPrompt,
        updatePrompt,
        previewPrompt,
        getSettings,
        updateAiFileAccess,
        generateMessage
    };
}

module.exports = {
    createFunnelController
};
