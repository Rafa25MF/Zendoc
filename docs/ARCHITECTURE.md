# Arquitetura do Zendoc

## Objetivo

Este documento explica como as partes do Zendoc permanecem separadas sem perder a
integração. A regra central é: frontend não acessa persistência diretamente e toda
operação clínica passa pela API autenticada e pelo contexto do tenant.

## Camadas

### Site público

Local: `frontend/marketing`

Responsável por apresentação comercial, planos, trial, cadastro, páginas legais,
checkout, acompanhamento de pagamento e onboarding. Essa camada chama apenas rotas
públicas específicas da API.

### Aplicação clínica

Local: `frontend/clinic-app`

Contém o painel autenticado e seus assets. O arquivo `assets/js/app.js` ainda é o
bundle legado principal; módulos menores ficam em `assets/js/modules`. A divisão
permite uma migração gradual sem interromper o produto existente.

### Componentes frontend modulares

Local: `frontend/src`

Componentes React organizados por domínio. Eles coexistem com o painel atual e devem
ser incorporados gradualmente, sempre acompanhados por testes em `frontend/tests`.

### Backend

Locais principais: `server.js`, `backend/src`, `modules`, `services` e `workers`.

`server.js` compõe o runtime atual. Novas regras de domínio devem preferencialmente
ficar em `backend/src/modules/<dominio>`, com controller, service, routes, models e
tests separados.

## Fluxo de uma requisição autenticada

1. O navegador envia o JWT no cabeçalho `Authorization`.
2. A camada de segurança valida sessão, expiração e identidade.
3. O tenant é resolvido no servidor; IDs enviados pelo cliente não substituem esse contexto.
4. A rota aplica a permissão do perfil.
5. O serviço executa a regra de negócio somente sobre os dados do tenant.
6. Operações sensíveis geram auditoria sem incluir segredos ou dados pessoais em logs.

## Persistência

- MongoDB é o destino recomendado para produção.
- O JSON multi-tenant é um fallback de desenvolvimento e migração.
- Uploads podem usar disco local ou S3.
- Redis é opcional; sem ele, o cache em memória atende uma única instância.

Arquivos de runtime nunca são versionados.

## Publicação de arquivos estáticos

O Express publica somente:

- `/assets/shared` → `frontend/shared`;
- `/assets/marketing` → `frontend/marketing/assets`;
- `/assets/clinic` → `frontend/clinic-app/assets`.

URLs antigas de assets recebem redirecionamento temporário. A raiz do repositório não
é um diretório estático, impedindo acesso HTTP a bancos, fontes do backend e configs.

## Integrações

- WhatsApp: uma sessão isolada por tenant, com fila e controle de reconexão.
- Pagamentos: o servidor cria o checkout e recebe confirmação por webhook.
- IA: chamadas acontecem no backend; chaves nunca são entregues ao navegador.
- Storage: serviços retornam URLs controladas ou assinadas.

## Evolução recomendada

1. Extrair gradualmente blocos de `server.js` para módulos de domínio.
2. Substituir o bundle legado do painel por entradas modulares testadas.
3. Tornar MongoDB obrigatório em produção.
4. Executar jobs e WhatsApp em workers dedicados quando houver múltiplas instâncias.
5. Aumentar o gate de cobertura a cada conjunto de testes adicionado.

