(function () {
    'use strict';

        const TUTORIAL_STEPS = {
        chefe: [
            { targetId: null, title: 'Bem-vindo ao Zendoc!', body: 'Este e o painel completo da sua clinica. Em poucos minutos voce entende o fluxo principal e onde ficam os recursos mais importantes.', position: 'center' },
            { targetId: 'nav-home', title: 'Dashboard', body: 'Indicadores do dia, alertas e um resumo do desempenho da clinica.', position: 'right' },
            { targetId: 'nav-appointments', title: 'Agenda', body: 'Gerencie consultas, retornos e status em tempo real.', position: 'right' },
            { targetId: 'nav-patients', title: 'Pacientes', body: 'Cadastro completo, historico clinico, documentos e odontograma.', position: 'right' },
            { targetId: 'nav-treatments', title: 'Tratamentos', body: 'Controle planos, etapas e valores por paciente.', position: 'right' },
            { targetId: 'nav-finance', title: 'Financeiro', body: 'Receitas, despesas, inadimplencia e fluxo de caixa em um so lugar.', position: 'right' },
            { targetId: 'nav-stock', title: 'Estoque', body: 'Materiais, alertas de reposicao e movimentacoes.', position: 'right' },
            { targetId: 'nav-reports', title: 'Relatorios', body: 'Relatorios estrategicos com exportacao e comparativos.', position: 'right' },
            { targetId: 'nav-inteligencia', title: 'Inteligencia', body: 'Painel avancado com performance por profissional e tendencias.', position: 'right' },
            { targetId: 'nav-reviews', title: 'Avaliacoes', body: 'Feedbacks por QR Code, notas e comentarios dos pacientes.', position: 'right' },
            { targetId: 'nav-ai', title: 'Assistente IA', body: 'Configure automacoes e o comportamento da IA no WhatsApp.', position: 'right' },
            { targetId: 'nav-settings', title: 'Configuracoes', body: 'Profissionais, horarios, permissoes e integracoes.', position: 'right' },
            { targetId: 'nav-assinatura', title: 'Plano e Assinatura', body: 'Consumo do plano, upgrades e status da assinatura.', position: 'right' },
            { targetId: null, title: 'Tudo pronto!', body: 'Voce ja conhece os principais recursos. Se quiser rever, acesse Configuracoes > Ajuda. Bom trabalho!', position: 'center' }
        ],
        dentista: [
            { targetId: null, title: 'Ola, Doutor(a)!', body: 'Bem-vindo ao seu painel no Zendoc. Aqui voce acompanha pacientes e agenda. Vamos fazer um tour rapido!', position: 'center' },
            { targetId: 'nav-home', title: 'Dashboard', body: 'Atendimentos do dia, pacientes aguardando e suas metricas de performance.', position: 'right' },
            { targetId: 'nav-appointments', title: 'Agenda', body: 'Gerencie as consultas atribuidas a voce. Confirme e atualize o status.', position: 'right' },
            { targetId: 'nav-patients', title: 'Pacientes', body: 'Prontuario completo com historico, odontograma e documentos.', position: 'right' },
            { targetId: 'nav-treatments', title: 'Tratamentos', body: 'Acompanhe planos e registre a evolucao dos procedimentos.', position: 'right' },
            { targetId: 'nav-stock', title: 'Estoque', body: 'Consulte a disponibilidade de materiais e insumos.', position: 'right' },
            { targetId: 'nav-inteligencia', title: 'Minha Performance', body: 'Indicadores pessoais: procedimentos, retornos e satisfacao.', position: 'right' },
            { targetId: 'topbar-profile-button', title: 'Seu perfil', body: 'Acesse suas configuracoes de conta ou faca logout.', position: 'bottom' },
            { targetId: null, title: 'Tudo pronto!', body: 'Seu painel esta configurado e pronto para uso. Qualquer duvida, fale com o responsavel da clinica.', position: 'center' }
        ],
        secretaria: [
            { targetId: null, title: 'Seja bem-vinda!', body: 'Este e o seu painel no Zendoc. Voce cuida do dia a dia da clinica com agilidade e organizacao.', position: 'center' },
            { targetId: 'nav-home', title: 'Dashboard', body: 'Resumo do dia: consultas agendadas, confirmacoes pendentes e indicadores gerais.', position: 'right' },
            { targetId: 'nav-appointments', title: 'Agenda', body: 'Agende, confirme, cancele e gerencie os atendimentos da clinica.', position: 'right' },
            { targetId: 'nav-patients', title: 'Pacientes', body: 'Cadastre e atualize dados, visualize historico e documentos.', position: 'right' },
            { targetId: 'nav-finance', title: 'Financeiro', body: 'Registre pagamentos e acompanhe o caixa do dia.', position: 'right' },
            { targetId: 'nav-stock', title: 'Estoque', body: 'Controle entradas e saidas de materiais e receba alertas.', position: 'right' },
            { targetId: 'nav-reviews', title: 'Avaliacoes', body: 'Gerencie o QR Code e acompanhe os feedbacks.', position: 'right' },
            { targetId: 'nav-livechat', title: 'Live Chat', body: 'Atenda mensagens dos pacientes pelo WhatsApp.', position: 'right' },
            { targetId: 'topbar-reviews-button', title: 'QR de Avaliacoes', body: 'Acesse rapidamente o QR Code para mostrar aos pacientes.', position: 'bottom' },
            { targetId: 'topbar-profile-button', title: 'Seu perfil', body: 'Configuracoes de conta e opcao de logout.', position: 'bottom' },
            { targetId: null, title: 'Tudo pronto!', body: 'Voce conheceu seu painel completo. Qualquer duvida, o responsavel pode ajudar.', position: 'center' }
        ]
    };

const PAGE_TUTORIALS = {
        home: [
            { targetId: null, title: 'Visao geral do painel', body: 'Tudo o que importa para hoje, em um resumo rapido.', position: 'center' },
            { targetId: 'home-kpi-grid', title: 'Indicadores do dia', body: 'Consultas, faturamento, pacientes em tratamento e retornos pendentes.', position: 'bottom' },
            { targetId: 'upcoming-appointments', title: 'Agenda rapida', body: 'Lista dinamica com horarios e status do dia.', position: 'left' },
            { targetId: 'home-reports-grid', title: 'Resumo do periodo', body: 'Tendencias de volume, cancelamentos e tempo medio.', position: 'top' },
            { targetId: 'home-ai-panel', title: 'Performance da IA', body: 'Acompanhe respostas, conversao e satisfacao.', position: 'right' },
            { targetId: 'qr-container-home', title: 'WhatsApp e QR Code', body: 'Conecte e acompanhe o atendimento automatico.', position: 'bottom' },
            { targetId: 'home-usage-banner', title: 'Avisos importantes', body: 'Notificacoes e recados da clinica aparecem aqui.', position: 'bottom' },
            { targetId: 'home-analytics-section', title: 'Analises detalhadas', body: 'Insights estrategicos para decisoes rapidas.', position: 'top' },
            { targetId: null, title: 'Dica rapida', body: 'Revise pendencias e reative pacientes antes do fim do dia.', position: 'center' }
        ],
        appointments: [
            { targetId: null, title: 'Visao geral da agenda', body: 'Crie, confirme e acompanhe cada atendimento em um so lugar.', position: 'center' },
            { targetId: 'appointment-search', title: 'Busca rapida', body: 'Filtre consultas por paciente, telefone ou procedimento.', position: 'bottom' },
            { targetId: 'appointment-status-filter', title: 'Filtros de status', body: 'Veja pendentes, confirmadas, realizadas ou canceladas.', position: 'bottom' },
            { targetId: 'appointment-date-filter', title: 'Filtro por data', body: 'Selecione um dia especifico para ver a agenda completa.', position: 'bottom' },
            { targetId: 'btn-appointment-new', title: 'Nova consulta', body: 'Cadastre um atendimento em poucos cliques.', position: 'left' },
            { targetId: 'appointments-table-body', title: 'Lista de consultas', body: 'Status, profissional e acoes rapidas em uma unica tabela.', position: 'top' },
            { targetId: 'btn-appointment-export', title: 'Exportar', body: 'Gere relatorios da agenda quando precisar.', position: 'left' },
            { targetId: null, title: 'Boas praticas', body: 'Atualize o status das consultas assim que o paciente chegar.', position: 'center' }
        ],
        treatments: [
            { targetId: null, title: 'Visao geral dos tratamentos', body: 'Acompanhe planos, etapas e valores por paciente.', position: 'center' },
            { targetId: 'treatment-search', title: 'Buscar tratamentos', body: 'Localize planos de tratamento pelo paciente.', position: 'bottom' },
            { targetId: 'treatment-status-filter', title: 'Status do tratamento', body: 'Filtre por avaliacao, em andamento ou finalizado.', position: 'bottom' },
            { targetId: 'btn-treatment-new', title: 'Novo tratamento', body: 'Crie um plano completo com etapas e valores.', position: 'left' },
            { targetId: 'treatments-table-body', title: 'Lista de tratamentos', body: 'Veja progresso, responsavel e proxima etapa.', position: 'top' },
            { targetId: null, title: 'Etapas e valores', body: 'Registre custos e prazos para evitar divergencias no financeiro.', position: 'center' },
            { targetId: null, title: 'Boas praticas', body: 'Mantenha o plano atualizado sempre que houver mudancas.', position: 'center' },
            { targetId: null, title: 'Dica rapida', body: 'Use retornos planejados para melhorar a conversao.', position: 'center' }
        ],
        patients: [
            { targetId: null, title: 'Visao geral de pacientes', body: 'Centralize cadastro, documentos e historico clinico.', position: 'center' },
            { targetId: 'patient-search', title: 'Buscar pacientes', body: 'Pesquise por nome, telefone ou e-mail.', position: 'bottom' },
            { targetId: 'btn-patient-import', title: 'Importar planilha', body: 'Traga sua base em CSV ou Excel.', position: 'left' },
            { targetId: 'btn-patient-export', title: 'Exportar', body: 'Exporte a lista de pacientes em segundos.', position: 'left' },
            { targetId: 'patients-table-body', title: 'Lista de pacientes', body: 'Status, ultimo atendimento e acoes rapidas.', position: 'top' },
            { targetId: null, title: 'Perfil completo', body: 'Abra o prontuario para ver documentos, odontograma e evolucoes.', position: 'center' },
            { targetId: null, title: 'Prontuario e documentos', body: 'Mantenha anexos e observacoes sempre atualizados.', position: 'center' },
            { targetId: null, title: 'Boas praticas', body: 'Padronize cadastros para facilitar buscas futuras.', position: 'center' }
        ],
        finance: [
            { targetId: null, title: 'Visao geral do financeiro', body: 'Controle receitas, despesas e inadimplencia da clinica.', position: 'center' },
            { targetId: 'finance-filter-group', title: 'Periodo rapido', body: 'Ajuste o periodo do financeiro com um clique.', position: 'bottom' },
            { targetId: 'finance-register-payment-btn', title: 'Registrar pagamento', body: 'Baixas rapidas de recebimentos.', position: 'left' },
            { targetId: 'finance-add-expense-btn', title: 'Nova despesa', body: 'Registre despesas e custos operacionais.', position: 'left' },
            { targetId: 'finance-flow-periodo', title: 'Periodo detalhado', body: 'Defina o intervalo do fluxo de caixa.', position: 'bottom' },
            { targetId: 'finance-flow-status', title: 'Status financeiro', body: 'Filtre por pagos, pendentes ou atrasados.', position: 'bottom' },
            { targetId: 'finance-flow-panel-fluxo', title: 'Fluxo de caixa', body: 'Resumo de receitas, despesas e saldo.', position: 'top' },
            { targetId: 'finance-flow-body', title: 'Lancamentos', body: 'Itens detalhados do fluxo financeiro.', position: 'top' },
            { targetId: 'finance-export-btn', title: 'Exportar', body: 'Gere CSV do financeiro quando precisar.', position: 'left' },
            { targetId: null, title: 'Dica rapida', body: 'Registre pagamentos no mesmo dia para manter o caixa correto.', position: 'center' }
        ],
        stock: [
            { targetId: null, title: 'Visao geral do estoque', body: 'Controle entradas, saidas e alertas de reposicao.', position: 'center' },
            { targetId: 'stock-summary', title: 'Resumo do estoque', body: 'Visao geral de produtos, alertas e pedidos.', position: 'bottom' },
            { targetId: 'stock-tabs', title: 'Abas do estoque', body: 'Alterne entre produtos, movimentacoes e fornecedores.', position: 'bottom' },
            { targetId: 'stock-products-search', title: 'Buscar produto', body: 'Procure por nome, SKU ou categoria.', position: 'bottom' },
            { targetId: 'stock-products-category', title: 'Filtro de categoria', body: 'Refine o estoque por categorias.', position: 'bottom' },
            { targetId: 'stock-products-status', title: 'Status do produto', body: 'Veja itens ativos, baixos ou vencidos.', position: 'bottom' },
            { targetId: 'stock-products-body', title: 'Tabela de produtos', body: 'Confira estoque, validade e acoes rapidas.', position: 'top' },
            { targetId: null, title: 'Boas praticas', body: 'Cadastre validade e lote para facilitar rastreio.', position: 'center' }
        ],
        reports: [
            { targetId: null, title: 'Visao geral dos relatorios', body: 'Comparativos e indicadores para decisoes estrategicas.', position: 'center' },
            { targetId: 'reports-period-filter', title: 'Periodo do relatorio', body: 'Escolha o intervalo que deseja analisar.', position: 'bottom' },
            { targetId: 'reports-ranking-limit', title: 'Ranking', body: 'Defina quantos resultados quer ver.', position: 'bottom' },
            { targetId: 'reports-cards', title: 'KPIs principais', body: 'Resumo rapido do desempenho da clinica.', position: 'top' },
            { targetId: 'reports-panels', title: 'Paineis detalhados', body: 'Graficos e listas com analises.', position: 'top' },
            { targetId: null, title: 'Comparativos', body: 'Compare meses e identifique sazonalidades.', position: 'center' },
            { targetId: null, title: 'Boas praticas', body: 'Exporte dados ao final de cada mes.', position: 'center' },
            { targetId: null, title: 'Dica rapida', body: 'Use filtros para descobrir gargalos rapidamente.', position: 'center' }
        ],
        vendas: [
            { targetId: null, title: 'Visao geral do funil', body: 'Acompanhe oportunidades e conversoes em tempo real.', position: 'center' },
            { targetId: 'vendas-periodo', title: 'Filtros do funil', body: 'Filtre oportunidades por periodo e dentista.', position: 'bottom' },
            { targetId: 'vendas-dentista', title: 'Filtro por dentista', body: 'Restrinja o funil por profissional.', position: 'bottom' },
            { targetId: 'btn-vendas-new', title: 'Criar oportunidade', body: 'Cadastre novas oportunidades de venda.', position: 'left' },
            { targetId: 'btn-vendas-etapa', title: 'Nova etapa', body: 'Personalize etapas do funil de vendas.', position: 'left' },
            { targetId: 'vendas-board', title: 'Quadro de vendas', body: 'Arraste oportunidades entre etapas.', position: 'top' },
            { targetId: null, title: 'Boas praticas', body: 'Atualize o status apos cada contato.', position: 'center' },
            { targetId: null, title: 'Dica rapida', body: 'Use prioridades para focar nos tickets maiores.', position: 'center' }
        ],
        inteligencia: [
            { targetId: null, title: 'Visao geral da inteligencia', body: 'Analise performance e resultados por periodo.', position: 'center' },
            { targetId: 'intel-tipo', title: 'Tipo de analise', body: 'Alterne entre vendas e receitas.', position: 'bottom' },
            { targetId: 'intel-periodo', title: 'Periodo', body: 'Escolha o recorte para os indicadores.', position: 'bottom' },
            { targetId: 'intel-mes', title: 'Mes', body: 'Refine os dados por mes.', position: 'bottom' },
            { targetId: 'intel-ano', title: 'Ano', body: 'Defina o ano para comparacoes.', position: 'bottom' },
            { targetId: 'intel-table-body', title: 'Ranking e detalhes', body: 'Resultados detalhados por categoria.', position: 'top' },
            { targetId: 'intel-finance-summary', title: 'Resumo financeiro', body: 'Indicadores financeiros consolidados.', position: 'left' },
            { targetId: 'intel-patient-summary', title: 'Resumo de pacientes', body: 'Visao rapida dos pacientes e retornos.', position: 'left' },
            { targetId: null, title: 'Dica rapida', body: 'Use o ranking para identificar gargalos.', position: 'center' }
        ],
        reviews: [
            { targetId: null, title: 'Visao geral das avaliacoes', body: 'Acompanhe reputacao e volume de feedbacks.', position: 'center' },
            { targetId: 'reviews-search', title: 'Buscar avaliacoes', body: 'Filtre comentarios rapidamente.', position: 'bottom' },
            { targetId: 'reviews-filter-toggle', title: 'Filtros avancados', body: 'Abra filtros para notas, periodo e status.', position: 'bottom', action: 'click' },
            { targetId: 'reviews-summary-cards', title: 'Resumo das avaliacoes', body: 'Indicadores de satisfacao e volume.', position: 'top' },
            { targetId: 'reviews-filters-panel', title: 'Painel de filtros', body: 'Refine os resultados com mais detalhes.', position: 'right' },
            { targetId: 'reviews-table-body', title: 'Lista de avaliacoes', body: 'Todas as avaliacoes aparecem aqui com status e nota.', position: 'top' },
            { targetId: 'reviews-pagination-info', title: 'Paginacao', body: 'Veja o total e avance entre paginas.', position: 'top' },
            { targetId: 'reviews-export-btn', title: 'Exportar avaliacoes', body: 'Gere um CSV com os feedbacks.', position: 'left' },
            { targetId: null, title: 'Boas praticas', body: 'Responda feedbacks criticos rapidamente.', position: 'center' }
        ],
        livechat: [
            { targetId: null, title: 'Visao geral do atendimento', body: 'Centralize as conversas do WhatsApp em um so lugar.', position: 'center' },
            { targetId: 'livechat-search', title: 'Buscar conversas', body: 'Encontre rapidamente uma conversa.', position: 'bottom' },
            { targetId: 'chat-list', title: 'Lista de conversas', body: 'Visualize todos os contatos ativos.', position: 'right' },
            { targetId: 'chat-user-name', title: 'Janela de atendimento', body: 'Aqui voce conversa com o paciente.', position: 'bottom' },
            { targetId: 'chat-messages', title: 'Historico da conversa', body: 'Mensagens trocadas ficam registradas aqui.', position: 'left' },
            { targetId: 'chat-input-area', title: 'Enviar mensagem', body: 'Digite e envie respostas rapidamente.', position: 'top' },
            { targetId: 'chat-retention-hours', title: 'Retencao', body: 'Defina por quanto tempo guardar o historico.', position: 'bottom' },
            { targetId: null, title: 'Boas praticas', body: 'Use respostas salvas para ganhar velocidade.', position: 'center' }
        ],
        ai: [
            { targetId: null, title: 'Visao geral da IA', body: 'Ajuste o comportamento do atendimento automatico.', position: 'center' },
            { targetId: 'ai-prompt', title: 'Prompt do sistema', body: 'Defina o comportamento e tom da IA.', position: 'bottom' },
            { targetId: 'ai-save-prompt', title: 'Salvar prompt', body: 'Salve alteracoes do prompt.', position: 'left' },
            { targetId: 'ai-tone', title: 'Configuracoes da IA', body: 'Ajuste tom, detalhe e confirmacoes.', position: 'right' },
            { targetId: 'ai-detail', title: 'Nivel de detalhe', body: 'Defina respostas mais curtas ou completas.', position: 'right' },
            { targetId: 'ai-emojis', title: 'Uso de emojis', body: 'Ative ou desative emojis nas respostas.', position: 'right' },
            { targetId: 'ai-confirm', title: 'Confirmacao de agendamento', body: 'Peca confirmacao antes de marcar consultas.', position: 'right' },
            { targetId: 'ai-save-config', title: 'Salvar configuracao', body: 'Aplique as novas configuracoes.', position: 'left' },
            { targetId: null, title: 'Dica rapida', body: 'Teste o prompt antes de liberar para pacientes.', position: 'center' }
        ],
        assinatura: [
            { targetId: null, title: 'Visao geral da assinatura', body: 'Controle consumo e status do plano.', position: 'center' },
            { targetId: 'sub-status-badge', title: 'Status da assinatura', body: 'Veja se esta ativo, trial ou suspenso.', position: 'left' },
            { targetId: 'sub-usage-bar', title: 'Uso mensal', body: 'Acompanhe o consumo do seu plano.', position: 'top' },
            { targetId: 'sub-usage-text', title: 'Resumo de uso', body: 'Detalhes do volume consumido no periodo.', position: 'top' },
            { targetId: 'sub-plan-name', title: 'Plano atual', body: 'Veja nome e beneficios principais.', position: 'left' },
            { targetId: 'sub-plans-grid', title: 'Comparativo de planos', body: 'Compare recursos e faca upgrade.', position: 'top' },
            { targetId: null, title: 'Boas praticas', body: 'Planeje upgrades antes de atingir o limite mensal.', position: 'center' },
            { targetId: null, title: 'Dica rapida', body: 'Revise o uso semanal para evitar surpresas.', position: 'center' }
        ],
        settings: [
            { targetId: 'clinic-name', title: 'Dados da conta', body: 'Atualize nome, telefone e e-mail da clinica.', position: 'bottom' },
            { targetId: 'clinic-address', title: 'Endereco', body: 'Mantenha o endereco atualizado para pacientes.', position: 'bottom' },
            { targetId: 'clinic-phone', title: 'Telefone', body: 'Numero principal para contato da clinica.', position: 'bottom' },
            { targetId: 'clinic-email', title: 'E-mail', body: 'E-mail usado para comunicacoes importantes.', position: 'bottom' },
            { targetId: 'hours-container', title: 'Horario de funcionamento', body: 'Configure dias e horarios de atendimento.', position: 'right' },
            { targetId: 'employees-add-btn', title: 'Equipe', body: 'Adicione profissionais e permissoes.', position: 'left' },
            { targetId: 'employees-list', title: 'Lista da equipe', body: 'Gerencie acesso e perfis dos colaboradores.', position: 'top' },
            { targetId: 'security-mfa-toggle-btn', title: 'Seguranca', body: 'Ative MFA e proteja sua conta.', position: 'left' }
        ]
    };

const STORAGE_PREFIX = 'zendoc_tutorial_v1_';
    const MOBILE_BREAKPOINT = 768;
    const SPOTLIGHT_PADDING = 6;
    const CARD_MARGIN = 16;

    let storageKey = '';
    let currentState = null;
    let currentSteps = [];
    let currentIndex = 0;
    let currentRole = 'chefe';
    let currentTenantId = '';
    let currentUserName = '';
    let isActive = false;
    let lastInitArgs = null;
    let currentScope = 'global';
    let currentPageKey = '';

    let overlayEl;
    let spotlightEl;
    let cardEl;
    let arrowEl;
    let progressEl;
    let progressFillEl;
    let titleEl;
    let bodyEl;
    let skipBtn;
    let nextBtn;
    let prevBtn;
    let modalEl;
    let modalIconEl;
    let modalMetaEl;
    let modalTitleEl;
    let modalBodyEl;
    let modalSkipBtn;
    let modalNextBtn;
    let modalPrevBtn;
    let styleEl;

    let resizeHandler;
    let keydownHandler;

    function nowIso() {
        return new Date().toISOString();
    }

    function buildStorageKey(tenantId, role) {
        const safeTenant = tenantId ? String(tenantId) : 'default';
        const safeRole = role ? String(role) : 'chefe';
        return `${STORAGE_PREFIX}${safeTenant}_${safeRole}`;
    }

    function buildPageStorageKey(tenantId, role, pageKey) {
        const safeTenant = tenantId ? String(tenantId) : 'default';
        const safeRole = role ? String(role) : 'chefe';
        const safePage = pageKey ? String(pageKey) : 'page';
        return `${STORAGE_PREFIX}${safeTenant}_${safeRole}_page_${safePage}`;
    }

    function getDefaultState() {
        return {
            completed: false,
            skipped: false,
            currentStep: 0,
            startedAt: nowIso(),
            lastSeenAt: nowIso()
        };
    }

    function safeParse(json) {
        try {
            return JSON.parse(json);
        } catch (_) {
            return null;
        }
    }

    function loadStateByKey(key) {
        if (!key) return null;
        try {
            const raw = localStorage.getItem(key);
            if (!raw) return null;
            const parsed = safeParse(raw);
            if (!parsed || typeof parsed !== 'object') return null;
            return parsed;
        } catch (_) {
            return null;
        }
    }

    function saveState(state) {
        if (!storageKey || !state) return;
        try {
            localStorage.setItem(storageKey, JSON.stringify(state));
        } catch (_) {}
    }

    function loadStateWithFallback(primaryKey, fallbackKeys) {
        let state = loadStateByKey(primaryKey);
        if (state) return state;
        for (let i = 0; i < fallbackKeys.length; i += 1) {
            const key = fallbackKeys[i];
            const fallback = loadStateByKey(key);
            if (fallback) {
                return fallback;
            }
        }
        return null;
    }

    function normalizeRole(role) {
        const r = String(role || '').toLowerCase();
        if (TUTORIAL_STEPS[r]) return r;
        return 'chefe';
    }

    function getVisibleSteps(role) {
        const steps = TUTORIAL_STEPS[role] || TUTORIAL_STEPS.chefe;
        return filterVisibleSteps(steps);
    }

    function filterVisibleSteps(steps) {
        return (steps || []).filter(step => {
            if (!step || !step.targetId) return true;
            const el = document.getElementById(step.targetId);
            if (!el) return false;
            return !el.classList.contains('hidden') && el.offsetParent !== null;
        });
    }

    function ensureDom() {
        if (overlayEl) return;

        styleEl = document.createElement('style');
        styleEl.id = 'ztutorial-style';
        styleEl.textContent = `
            #ztutorial-overlay {
                position: fixed;
                inset: 0;
                background: rgba(15, 23, 42, 0.65);
                z-index: 9000;
                pointer-events: none;
                opacity: 0;
                transition: opacity 0.3s ease;
            }
            #ztutorial-overlay.zshow {
                opacity: 1;
            }
            #ztutorial-spotlight {
                position: fixed;
                z-index: 9001;
                pointer-events: none;
                box-shadow: 0 0 0 9999px rgba(15, 23, 42, 0.65);
                border-radius: 12px;
                opacity: 0;
                transition: all 0.35s cubic-bezier(0.4, 0, 0.2, 1), opacity 0.2s ease;
            }
            #ztutorial-spotlight.zshow {
                opacity: 1;
            }
            #ztutorial-card {
                position: fixed;
                z-index: 9002;
                max-width: 320px;
                min-width: 260px;
                background: #ffffff;
                border-radius: 16px;
                border: 1px solid #e2e8f0;
                box-shadow: 0 20px 60px rgba(0, 0, 0, 0.25), 0 4px 16px rgba(0, 0, 0, 0.12);
                padding: 20px 24px;
                opacity: 0;
                transform: translateY(8px);
                transition: opacity 0.2s ease, transform 0.25s ease;
            }
            #ztutorial-card.zshow {
                opacity: 1;
                transform: translateY(0);
            }
            #ztutorial-arrow {
                position: absolute;
                width: 12px;
                height: 12px;
                z-index: 1;
            }
            #ztutorial-progress {
                font-size: 12px;
                color: #64748b;
                font-weight: 600;
                margin-bottom: 8px;
            }
            #ztutorial-progress-bar {
                width: 100%;
                height: 4px;
                border-radius: 2px;
                background: #e2e8f0;
                overflow: hidden;
                margin-bottom: 12px;
            }
            #ztutorial-progress-fill {
                height: 100%;
                width: 0%;
                border-radius: 2px;
                background: linear-gradient(to right, #0284c7, #38bdf8);
                transition: width 0.25s ease;
            }
            #ztutorial-title {
                font-size: 16px;
                font-weight: 700;
                color: #0f172a;
                margin: 0 0 8px 0;
            }
            #ztutorial-body {
                font-size: 14px;
                color: #475569;
                margin: 0 0 16px 0;
                line-height: 1.5;
            }
            #ztutorial-actions {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 12px;
            }
            #ztutorial-nav,
            #ztutorial-modal-nav {
                display: flex;
                align-items: center;
                gap: 8px;
            }
            #ztutorial-skip,
            #ztutorial-modal-skip {
                background: transparent;
                border: none;
                color: #94a3b8;
                font-size: 13px;
                font-weight: 600;
                cursor: pointer;
                transition: color 0.2s ease;
            }
            #ztutorial-prev,
            #ztutorial-next,
            #ztutorial-modal-prev,
            #ztutorial-modal-next {
                width: 36px;
                height: 36px;
                border-radius: 999px;
                border: 1px solid #e2e8f0;
                background: #ffffff;
                color: #0f172a;
                font-weight: 700;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                cursor: pointer;
                transition: background 0.2s ease, border-color 0.2s ease, color 0.2s ease;
            }
            #ztutorial-prev:hover,
            #ztutorial-modal-prev:hover {
                border-color: #cbd5e1;
                color: #0f172a;
            }
            #ztutorial-prev:disabled,
            #ztutorial-modal-prev:disabled {
                opacity: 0.5;
                cursor: not-allowed;
            }
            #ztutorial-next,
            #ztutorial-modal-next {
                background: #0284c7;
                border-color: #0284c7;
                color: #ffffff;
            }
            #ztutorial-next:hover,
            #ztutorial-modal-next:hover {
                background: #0369a1;
                border-color: #0369a1;
            }
            #ztutorial-skip:hover,
            #ztutorial-modal-skip:hover {
                color: #64748b;
            }
            #ztutorial-modal {
                position: fixed;
                inset: 0;
                z-index: 9003;
                display: flex;
                align-items: center;
                justify-content: center;
                opacity: 0;
                pointer-events: none;
                transition: opacity 0.25s ease;
                backdrop-filter: blur(4px);
            }
            #ztutorial-modal.zshow {
                opacity: 1;
                pointer-events: auto;
            }
            #ztutorial-modal-card {
                background: #ffffff;
                border-radius: 20px;
                border: 1px solid #e2e8f0;
                max-width: 440px;
                width: calc(100% - 40px);
                padding: 28px 28px 24px;
                box-shadow: 0 20px 60px rgba(0, 0, 0, 0.25);
                text-align: center;
                transform: scale(0.95);
                opacity: 0;
                transition: transform 0.3s ease, opacity 0.3s ease;
            }
            #ztutorial-modal.zshow #ztutorial-modal-card {
                transform: scale(1);
                opacity: 1;
            }
            #ztutorial-modal-badge {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                padding: 4px 10px;
                border-radius: 999px;
                background: #e0f2fe;
                color: #0369a1;
                font-size: 11px;
                font-weight: 700;
                letter-spacing: 0.02em;
                text-transform: uppercase;
                margin-bottom: 14px;
            }
            #ztutorial-modal-icon-wrap {
                width: 64px;
                height: 64px;
                border-radius: 18px;
                background: #f1f5f9;
                display: flex;
                align-items: center;
                justify-content: center;
                margin: 0 auto 12px;
            }
            #ztutorial-modal-icon {
                font-size: 34px;
            }
            #ztutorial-modal-title {
                font-size: 20px;
                font-weight: 700;
                color: #0f172a;
                margin: 0 0 10px 0;
            }
            #ztutorial-modal-body {
                font-size: 15px;
                color: #475569;
                margin: 0 0 18px 0;
                line-height: 1.5;
            }
            #ztutorial-modal-meta {
                font-size: 12px;
                color: #64748b;
                font-weight: 600;
                margin-bottom: 16px;
            }
            #ztutorial-modal-tips {
                display: flex;
                align-items: center;
                justify-content: center;
                gap: 8px;
                flex-wrap: wrap;
                margin-bottom: 18px;
            }
            #ztutorial-modal-tips span {
                background: #f8fafc;
                border: 1px solid #e2e8f0;
                color: #64748b;
                font-size: 11px;
                font-weight: 600;
                padding: 4px 10px;
                border-radius: 999px;
            }
            #ztutorial-modal-actions {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 12px;
                flex-wrap: wrap;
            }
            @media (max-width: 360px) {
                #ztutorial-modal-actions {
                    flex-direction: column;
                    align-items: stretch;
                }
                #ztutorial-modal-nav {
                    justify-content: center;
                }
            }
            @media (max-width: 360px) {
                #ztutorial-actions {
                    flex-direction: column;
                    align-items: stretch;
                }
                #ztutorial-nav {
                    justify-content: center;
                }
            }
            body.dark #ztutorial-card {
                background: #1f2b3d;
                border-color: #334155;
            }
            body.dark #ztutorial-title {
                color: #f8fafc;
            }
            body.dark #ztutorial-body {
                color: #cbd5e1;
            }
            body.dark #ztutorial-progress {
                color: #94a3b8;
            }
            body.dark #ztutorial-progress-bar {
                background: #334155;
            }
            body.dark #ztutorial-progress-fill {
                background: linear-gradient(to right, #38bdf8, #60a5fa);
            }
            body.dark #ztutorial-prev,
            body.dark #ztutorial-modal-prev {
                background: #1f2b3d;
                border-color: #334155;
                color: #e2e8f0;
            }
            body.dark #ztutorial-skip,
            body.dark #ztutorial-modal-skip {
                color: #94a3b8;
            }
            body.dark #ztutorial-next,
            body.dark #ztutorial-modal-next {
                background: #0ea5e9;
                border-color: #0ea5e9;
            }
            body.dark #ztutorial-modal-card {
                background: #1f2b3d;
                border-color: #334155;
            }
            body.dark #ztutorial-modal-title {
                color: #f8fafc;
            }
            body.dark #ztutorial-modal-body {
                color: #cbd5e1;
            }
            body.dark #ztutorial-modal-badge {
                background: rgba(56, 189, 248, 0.12);
                color: #7dd3fc;
            }
            body.dark #ztutorial-modal-icon-wrap {
                background: rgba(148, 163, 184, 0.15);
            }
            body.dark #ztutorial-modal-meta {
                color: #94a3b8;
            }
            body.dark #ztutorial-modal-tips span {
                background: rgba(15, 23, 42, 0.45);
                border-color: #334155;
                color: #94a3b8;
            }
            body.dark #ztutorial-arrow svg polygon {
                fill: #1f2b3d;
            }
        `;
        document.head.appendChild(styleEl);

        overlayEl = document.createElement('div');
        overlayEl.id = 'ztutorial-overlay';

        spotlightEl = document.createElement('div');
        spotlightEl.id = 'ztutorial-spotlight';

        cardEl = document.createElement('div');
        cardEl.id = 'ztutorial-card';
        cardEl.innerHTML = `
            <div id="ztutorial-arrow"></div>
            <div id="ztutorial-progress"></div>
            <div id="ztutorial-progress-bar"><div id="ztutorial-progress-fill"></div></div>
            <h3 id="ztutorial-title"></h3>
            <p id="ztutorial-body"></p>
            <div id="ztutorial-actions">
                <button id="ztutorial-skip">Pular</button>
                <div id="ztutorial-nav">
                    <button id="ztutorial-prev" type="button" aria-label="Voltar">&lt;</button>
                    <button id="ztutorial-next" type="button" aria-label="Avancar">&gt;</button>
                </div>
            </div>
        `;

        modalEl = document.createElement('div');
        modalEl.id = 'ztutorial-modal';
        modalEl.innerHTML = `
            <div id="ztutorial-modal-card">
                <div id="ztutorial-modal-badge">Tutorial guiado</div>
                <div id="ztutorial-modal-icon-wrap"><div id="ztutorial-modal-icon"></div></div>
                <h2 id="ztutorial-modal-title"></h2>
                <p id="ztutorial-modal-body"></p>
                <div id="ztutorial-modal-meta"></div>
                <div id="ztutorial-modal-tips">
                    <span>Use as setas para navegar</span>
                    <span>Esc para sair</span>
                </div>
                <div id="ztutorial-modal-actions">
                    <button id="ztutorial-modal-skip">Pular</button>
                    <div id="ztutorial-modal-nav">
                        <button id="ztutorial-modal-prev" type="button" aria-label="Voltar">&lt;</button>
                        <button id="ztutorial-modal-next" type="button" aria-label="Avancar">&gt;</button>
                    </div>
                </div>
            </div>
        `;

        document.body.appendChild(overlayEl);
        document.body.appendChild(spotlightEl);
        document.body.appendChild(cardEl);
        document.body.appendChild(modalEl);

        arrowEl = document.getElementById('ztutorial-arrow');
        progressEl = document.getElementById('ztutorial-progress');
        progressFillEl = document.getElementById('ztutorial-progress-fill');
        titleEl = document.getElementById('ztutorial-title');
        bodyEl = document.getElementById('ztutorial-body');
        skipBtn = document.getElementById('ztutorial-skip');
        nextBtn = document.getElementById('ztutorial-next');
        prevBtn = document.getElementById('ztutorial-prev');
        modalIconEl = document.getElementById('ztutorial-modal-icon');
        modalMetaEl = document.getElementById('ztutorial-modal-meta');
        modalTitleEl = document.getElementById('ztutorial-modal-title');
        modalBodyEl = document.getElementById('ztutorial-modal-body');
        modalSkipBtn = document.getElementById('ztutorial-modal-skip');
        modalNextBtn = document.getElementById('ztutorial-modal-next');
        modalPrevBtn = document.getElementById('ztutorial-modal-prev');

        skipBtn.addEventListener('click', skip);
        nextBtn.addEventListener('click', next);
        prevBtn.addEventListener('click', previous);
        modalSkipBtn.addEventListener('click', skip);
        modalNextBtn.addEventListener('click', next);
        modalPrevBtn.addEventListener('click', previous);

        resizeHandler = () => {
            if (!isActive) return;
            repositionCurrentStep();
        };
        window.addEventListener('resize', resizeHandler, { passive: true });

        keydownHandler = (event) => {
            if (!isActive) return;
            if (event.key === 'Escape') {
                skip();
                return;
            }
            if (event.key === 'ArrowRight') {
                const activeTag = document.activeElement.tagName;
                if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') return;
                next();
            }
            if (event.key === 'ArrowLeft') {
                const activeTag = document.activeElement.tagName;
                if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') return;
                previous();
            }
        };
        document.addEventListener('keydown', keydownHandler);
    }

    function destroyDom() {
        if (skipBtn) skipBtn.removeEventListener('click', skip);
        if (nextBtn) nextBtn.removeEventListener('click', next);
        if (prevBtn) prevBtn.removeEventListener('click', previous);
        if (modalSkipBtn) modalSkipBtn.removeEventListener('click', skip);
        if (modalNextBtn) modalNextBtn.removeEventListener('click', next);
        if (modalPrevBtn) modalPrevBtn.removeEventListener('click', previous);
        if (resizeHandler) window.removeEventListener('resize', resizeHandler);
        if (keydownHandler) document.removeEventListener('keydown', keydownHandler);

        if (overlayEl) overlayEl.remove();
        if (spotlightEl) spotlightEl.remove();
        if (cardEl) cardEl.remove();
        if (modalEl) modalEl.remove();
        if (styleEl) styleEl.remove();

        overlayEl = null;
        spotlightEl = null;
        cardEl = null;
        arrowEl = null;
        progressEl = null;
        progressFillEl = null;
        titleEl = null;
        bodyEl = null;
        skipBtn = null;
        nextBtn = null;
        prevBtn = null;
        modalEl = null;
        modalIconEl = null;
        modalTitleEl = null;
        modalBodyEl = null;
        modalMetaEl = null;
        modalSkipBtn = null;
        modalNextBtn = null;
        modalPrevBtn = null;
        styleEl = null;
        resizeHandler = null;
        keydownHandler = null;
    }

    function updateProgress(index) {
        const total = currentSteps.length || 1;
        const current = Math.min(index + 1, total);
        if (progressEl) progressEl.textContent = `${current} / ${total}`;
        if (progressFillEl) progressFillEl.style.width = `${(current / total) * 100}%`;
    }

    function setCardContent(step) {
        if (titleEl) titleEl.textContent = step.title || '';
        if (bodyEl) bodyEl.textContent = step.body || '';
    }

    function setModalContent(step) {
        const emojiMatch = String(step.title || '').match(/[\u{1F300}-\u{1FAFF}]/u);
        if (modalIconEl) modalIconEl.textContent = emojiMatch ? emojiMatch[0] : '?';
        if (modalTitleEl) modalTitleEl.textContent = step.title || '';
        if (modalBodyEl) modalBodyEl.textContent = step.body || '';
        if (modalMetaEl) {
            const total = currentSteps.length || 0;
            modalMetaEl.textContent = total ? `Passos: ${total}` : 'Passos: -';
        }
    }

    function setOverlayVisible(visible) {
        if (!overlayEl) return;
        overlayEl.classList.toggle('zshow', !!visible);
    }

    function setSpotlightVisible(visible) {
        if (!spotlightEl) return;
        spotlightEl.classList.toggle('zshow', !!visible);
    }

    function setCardVisible(visible) {
        if (!cardEl) return;
        cardEl.classList.toggle('zshow', !!visible);
    }

    function setModalVisible(visible) {
        if (!modalEl) return;
        modalEl.classList.toggle('zshow', !!visible);
    }

    function isElementVisible(el) {
        return !!el && !el.classList.contains('hidden') && el.offsetParent !== null;
    }

    function clamp(value, min, max) {
        return Math.min(Math.max(value, min), max);
    }

    function positionArrow(position) {
        if (!arrowEl) return;
        arrowEl.innerHTML = `
            <svg viewBox="0 0 10 10" width="12" height="12" aria-hidden="true">
                <polygon points="0,0 10,5 0,10" fill="#ffffff"></polygon>
            </svg>
        `;

        const arrowOffset = 10;
        if (position === 'left') {
            arrowEl.style.top = '50%';
            arrowEl.style.right = `-${arrowOffset}px`;
            arrowEl.style.left = 'auto';
            arrowEl.style.bottom = 'auto';
            arrowEl.style.transform = 'translateY(-50%) rotate(180deg)';
        } else if (position === 'top') {
            arrowEl.style.left = '50%';
            arrowEl.style.bottom = `-${arrowOffset}px`;
            arrowEl.style.top = 'auto';
            arrowEl.style.right = 'auto';
            arrowEl.style.transform = 'translateX(-50%) rotate(90deg)';
        } else if (position === 'bottom') {
            arrowEl.style.left = '50%';
            arrowEl.style.top = `-${arrowOffset}px`;
            arrowEl.style.right = 'auto';
            arrowEl.style.bottom = 'auto';
            arrowEl.style.transform = 'translateX(-50%) rotate(-90deg)';
        } else {
            arrowEl.style.top = '50%';
            arrowEl.style.left = `-${arrowOffset}px`;
            arrowEl.style.right = 'auto';
            arrowEl.style.bottom = 'auto';
            arrowEl.style.transform = 'translateY(-50%) rotate(0deg)';
        }
    }

    function positionCard(targetEl, position) {
        if (!targetEl || !cardEl || !spotlightEl) return;
        const rect = targetEl.getBoundingClientRect();
        const cardRect = cardEl.getBoundingClientRect();

        spotlightEl.style.top = `${Math.max(0, rect.top - SPOTLIGHT_PADDING)}px`;
        spotlightEl.style.left = `${Math.max(0, rect.left - SPOTLIGHT_PADDING)}px`;
        spotlightEl.style.width = `${rect.width + SPOTLIGHT_PADDING * 2}px`;
        spotlightEl.style.height = `${rect.height + SPOTLIGHT_PADDING * 2}px`;

        const isMobile = window.innerWidth < MOBILE_BREAKPOINT;
        if (isMobile) {
            const left = clamp((window.innerWidth - cardRect.width) / 2, 12, window.innerWidth - cardRect.width - 12);
            const top = clamp(window.innerHeight - cardRect.height - 20, 12, window.innerHeight - cardRect.height - 12);
            cardEl.style.left = `${left}px`;
            cardEl.style.top = `${top}px`;
            arrowEl.style.display = 'none';
            return;
        }

        arrowEl.style.display = 'block';
        positionArrow(position);

        let top = 0;
        let left = 0;

        if (position === 'left') {
            top = rect.top + rect.height / 2 - cardRect.height / 2;
            left = rect.left - cardRect.width - CARD_MARGIN;
        } else if (position === 'top') {
            top = rect.top - cardRect.height - CARD_MARGIN;
            left = rect.left + rect.width / 2 - cardRect.width / 2;
        } else if (position === 'bottom') {
            top = rect.bottom + CARD_MARGIN;
            left = rect.left + rect.width / 2 - cardRect.width / 2;
        } else {
            top = rect.top + rect.height / 2 - cardRect.height / 2;
            left = rect.right + CARD_MARGIN;
        }

        top = clamp(top, 12, window.innerHeight - cardRect.height - 12);
        left = clamp(left, 12, window.innerWidth - cardRect.width - 12);

        cardEl.style.top = `${top}px`;
        cardEl.style.left = `${left}px`;
    }

    function repositionCurrentStep() {
        const step = currentSteps[currentIndex];
        if (!step || !step.targetId) return;
        const targetEl = document.getElementById(step.targetId);
        if (!isElementVisible(targetEl)) return;
        positionCard(targetEl, step.position);
    }

    function showModalStep(step) {
        setOverlayVisible(true);
        setSpotlightVisible(false);
        setCardVisible(false);
        setModalContent(step);
        setModalVisible(true);
        if (modalNextBtn) {
            const isLast = currentIndex === currentSteps.length - 1;
            modalNextBtn.textContent = '>';
            modalNextBtn.setAttribute('aria-label', isLast ? 'Concluir' : 'Avancar');
            modalNextBtn.title = isLast ? 'Concluir' : 'Avancar';
        }
        if (modalPrevBtn) {
            modalPrevBtn.textContent = '<';
            modalPrevBtn.setAttribute('aria-label', 'Voltar');
            modalPrevBtn.title = 'Voltar';
            modalPrevBtn.disabled = currentIndex === 0;
        }
    }

    function showCardStep(step) {
        const targetEl = document.getElementById(step.targetId);
        if (!isElementVisible(targetEl)) {
            advanceToNextAvailable(currentIndex + 1);
            return;
        }

        if (step.action === 'click' && !String(step.targetId || '').startsWith('nav-')) {
            if (!step._clicked) {
                step._clicked = true;
                targetEl.click();
            }
        }

        setOverlayVisible(false);
        setModalVisible(false);
        setCardVisible(false);
        setSpotlightVisible(true);
        setCardContent(step);

        if (nextBtn) {
            const isLast = currentIndex === currentSteps.length - 1;
            nextBtn.textContent = '>';
            nextBtn.setAttribute('aria-label', isLast ? 'Concluir' : 'Avancar');
            nextBtn.title = isLast ? 'Concluir' : 'Avancar';
        }
        if (prevBtn) {
            prevBtn.textContent = '<';
            prevBtn.setAttribute('aria-label', 'Voltar');
            prevBtn.title = 'Voltar';
            prevBtn.disabled = currentIndex === 0;
        }

        targetEl.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });

        requestAnimationFrame(() => {
            positionCard(targetEl, step.position);
            setCardVisible(true);
        });

        setTimeout(() => {
            positionCard(targetEl, step.position);
        }, 350);
    }

    function showStep(index) {
        if (!currentSteps.length) {
            complete();
            return;
        }
        if (index < 0) index = 0;
        if (index >= currentSteps.length) {
            complete();
            return;
        }
        currentIndex = index;
        if (currentState) {
            currentState.currentStep = currentIndex;
            currentState.lastSeenAt = nowIso();
            saveState(currentState);
        }
        const step = currentSteps[currentIndex];
        updateProgress(currentIndex);
        if (!step.targetId) {
            showModalStep(step);
        } else {
            showCardStep(step);
        }
    }

    function advanceToNextAvailable(fromIndex) {
        for (let i = fromIndex; i < currentSteps.length; i += 1) {
            const step = currentSteps[i];
            if (!step.targetId) {
                showStep(i);
                return;
            }
            const el = document.getElementById(step.targetId);
            if (isElementVisible(el)) {
                showStep(i);
                return;
            }
        }
        complete();
    }

    function advanceToPreviousAvailable(fromIndex) {
        for (let i = fromIndex; i >= 0; i -= 1) {
            const step = currentSteps[i];
            if (!step.targetId) {
                showStep(i);
                return;
            }
            const el = document.getElementById(step.targetId);
            if (isElementVisible(el)) {
                showStep(i);
                return;
            }
        }
        showStep(0);
    }

    function start() {
        if (!storageKey) return;
        currentState = getDefaultState();
        saveState(currentState);
        ensureDom();
        isActive = true;
        showStep(0);
    }

    function resume() {
        if (!storageKey) return;
        if (!currentState) {
            start();
            return;
        }
        ensureDom();
        isActive = true;
        const index = Number(currentState.currentStep) || 0;
        if (index >= currentSteps.length) {
            complete();
            return;
        }
        showStep(index);
    }

    function next() {
        if (!isActive) return;
        if (currentIndex >= currentSteps.length - 1) {
            complete();
        } else {
            showStep(currentIndex + 1);
        }
    }

    function previous() {
        if (!isActive) return;
        if (currentIndex <= 0) {
            showStep(0);
        } else {
            advanceToPreviousAvailable(currentIndex - 1);
        }
    }

    function skip() {
        if (!storageKey) return;
        currentState = currentState || getDefaultState();
        currentState.skipped = true;
        currentState.completed = false;
        currentState.lastSeenAt = nowIso();
        saveState(currentState);
        destroy();
    }

    function complete() {
        if (!storageKey) return;
        currentState = currentState || getDefaultState();
        currentState.completed = true;
        currentState.skipped = false;
        currentState.currentStep = currentSteps.length - 1;
        currentState.lastSeenAt = nowIso();
        saveState(currentState);
        destroy();
    }

    function destroy() {
        destroyDom();
        isActive = false;
    }

    function restart() {
        if (!lastInitArgs) return;
        destroy();
        init(lastInitArgs.tenantId, lastInitArgs.actorRole, lastInitArgs.userName, true);
    }

    function init(tenantId, actorRole, userName, forceRestart) {
        currentTenantId = tenantId || '';
        currentRole = normalizeRole(actorRole);
        currentUserName = userName || '';
        lastInitArgs = { tenantId: currentTenantId, actorRole: currentRole, userName: currentUserName };
        currentScope = 'global';
        currentPageKey = '';

        storageKey = buildStorageKey(currentTenantId, currentRole);
        currentSteps = getVisibleSteps(currentRole);

        if (!currentSteps.length) {
            currentState = getDefaultState();
            currentState.completed = true;
            saveState(currentState);
            return;
        }

        const fallbackKeys = currentTenantId ?
             [buildStorageKey('', currentRole), `${STORAGE_PREFIX}global_${currentRole}`]
            : [];
        currentState = loadStateWithFallback(storageKey, fallbackKeys);

        if (forceRestart) {
            start();
            return;
        }

        if (currentState && (currentState.completed || currentState.skipped)) {
            saveState(currentState);
            return;
        }

        if (currentState) {
            resume();
        } else {
            start();
        }
    }

    function startPageTutorial(pageKey, forceRestart) {
        if (!pageKey) return;
        if (!lastInitArgs) {
            lastInitArgs = { tenantId: currentTenantId, actorRole: currentRole, userName: currentUserName };
        }
        const steps = PAGE_TUTORIALS[pageKey];
        if (!steps || !steps.length) return;
        currentScope = 'page';
        currentPageKey = pageKey;
        storageKey = buildPageStorageKey(currentTenantId, currentRole, pageKey);
        currentSteps = filterVisibleSteps(steps);
        if (!currentSteps.length) return;
        if (forceRestart) {
            currentState = getDefaultState();
            saveState(currentState);
            ensureDom();
            isActive = true;
            showStep(0);
            return;
        }
        currentState = getDefaultState();
        saveState(currentState);
        ensureDom();
        isActive = true;
        showStep(0);
    }

    window.ZendocTutorial = {
        init,
        start,
        resume,
        next,
        previous,
        skip,
        complete,
        destroy,
        restart,
        startPageTutorial
    };
})();





