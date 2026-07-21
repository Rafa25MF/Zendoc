const path = require('path');

const { createFunnelService } = require('./services/funnel.service');
const { createFunnelConversationService } = require('./services/funnelConversation.service');
const { createFunnelSchedulerService } = require('./services/funnelScheduler.service');
const { createFileSearchService } = require('./fileSearch/service');
const { createFunnelPromptService } = require('./services/funnelPrompt.service');
const { createFunnelAiService, isGeminiEnabled } = require('./services/funnelAi.service');
const { WhatsAppProvider } = require('./services/whatsappProvider');
const { createFunnelController } = require('./controllers/funnel.controller');
const { createFunnelRouter } = require('./routes/funnel.routes');
const { createResumeConversationsJob } = require('./scheduler/resumeConversations');

function initFunnelModule(options) {
    const funnelService = createFunnelService(options);
    const conversationService = createFunnelConversationService(options);
    const promptService = createFunnelPromptService(options);
    const aiService = createFunnelAiService({ promptService });
    const storageRoot = path.join(process.cwd(), 'uploads', 'file-manager');
    const fileSearchService = createFileSearchService({
        storageRoot,
        saveDB: options.saveDB,
        auditService: options.auditService,
        getTenantById: options.getTenantData
    });
    const whatsappProvider = new WhatsAppProvider({
        getClient: options.getWhatsAppClient,
        enqueueText: options.enqueueWASend,
        provider: process.env.FUNNEL_WHATSAPP_PROVIDER || 'whatsapp-webjs'
    });
    const schedulerService = createFunnelSchedulerService({
        uuidv4: options.uuidv4,
        saveDB: options.saveDB,
        aiService,
        conversationService,
        auditService: options.auditService,
        whatsappProvider,
        fileSearchService,
        storageRoot
    });

    const controller = createFunnelController({
        funnelService,
        schedulerService,
        fileSearchService,
        promptService,
        aiService
    });

    const router = createFunnelRouter({
        controller,
        validateTenant: options.validateTenant,
        requireRoles: options.requireRoles
    });

    if (options.app) options.app.use('/api', router);

    if (isGeminiEnabled() && !process.env.GEMINI_API_KEY) {
        console.warn('[funnel] FUNNEL_ENABLE_GEMINI=true mas GEMINI_API_KEY nao informado');
    }

    const resumeJob = createResumeConversationsJob({
        conversationService,
        whatsappProvider,
        notify: options.notify
    });

    return {
        router,
        service: funnelService,
        scheduler: schedulerService,
        conversationService,
        promptService,
        fileSearchService,
        aiService,
        whatsappProvider,
        resumeJob,
        bootstrapTenant(tenantData) {
            funnelService.ensureCollections(tenantData);
            conversationService.ensureCollections(tenantData);
        }
    };
}

module.exports = {
    initFunnelModule
};
