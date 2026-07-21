<p align="center">
  <img src="./frontend/shared/assets/zendoc-logo.svg" width="92" alt="Logo do Zendoc">
</p>

<h1 align="center">Zendoc</h1>

<p align="center">
  Plataforma multi-tenant para gestão de clínicas odontológicas, com agenda,
  prontuário, financeiro, estoque, avaliações e atendimento integrado ao WhatsApp.
</p>

<p align="center">
  <img alt="Node.js 20+" src="https://img.shields.io/badge/Node.js-20%2B-339933?logo=node.js&logoColor=white">
  <img alt="Express" src="https://img.shields.io/badge/Express-4.x-111111?logo=express">
  <img alt="MongoDB" src="https://img.shields.io/badge/MongoDB-opcional-47A248?logo=mongodb&logoColor=white">
  <img alt="Testes automatizados" src="https://img.shields.io/badge/testes-automatizados-2563EB">
</p>

> Projeto de portfólio em desenvolvimento ativo. Antes de usar com dados reais,
> faça uma revisão jurídica, operacional e de segurança adequada ao seu ambiente.

## Sobre o projeto

O Zendoc centraliza a operação de clínicas odontológicas em uma experiência única.
Cada clínica trabalha em um tenant isolado, com usuários, permissões, dados e
configurações próprios.

O repositório reúne três áreas conectadas e claramente separadas:

- `frontend/marketing`: landing page, aquisição, cadastro, páginas legais e onboarding;
- `frontend/clinic-app`: painel autenticado usado pela equipe da clínica;
- `backend`: módulos de domínio, segurança, persistência, jobs e integrações.

## Funcionalidades

- Gestão multi-tenant de clínicas e usuários.
- Perfis de acesso para chefe, dentista e secretaria.
- Agenda, pacientes, tratamentos, odontograma e prontuário.
- Financeiro com contas, parcelas, pagamentos, recibos e relatórios.
- Estoque, fornecedores, movimentações e alertas.
- Funil comercial e automações de atendimento.
- Conexão com WhatsApp por clínica e acompanhamento de status.
- Avaliações por QR Code e moderação.
- Checkout de planos e ativação por webhook.
- Uploads protegidos, auditoria, backups e suporte a armazenamento S3.
- Persistência MongoDB com fallback JSON para desenvolvimento.

## Arquitetura

```mermaid
flowchart LR
    M[Site público] -->|cadastro e checkout| API[API Express]
    C[Painel clínico] -->|JWT + tenant| API
    API --> D[(MongoDB)]
    API --> J[(Fallback JSON)]
    API --> W[WhatsApp Web]
    API --> P[Gateway de pagamento]
    API --> A[Serviço de IA]
    API --> S[Storage local ou S3]
    P -->|webhook| API
```

O servidor publica somente diretórios frontend explicitamente autorizados. Bancos,
credenciais, sessões do WhatsApp, uploads, logs e backups não são expostos como
arquivos estáticos e estão bloqueados pelo `.gitignore`.

Consulte [Arquitetura](./docs/ARCHITECTURE.md) para conhecer os fluxos e limites de
cada camada.

## Estrutura do repositório

```text
Zendoc/
├── backend/                    # Módulos, serviços, testes e ferramentas do servidor
├── database/                   # Migrações e seeds versionáveis
├── docs/                       # Arquitetura, deploy, segurança e operação
├── frontend/
│   ├── clinic-app/             # Painel clínico e assets do sistema
│   ├── marketing/              # Landing page, aquisição e páginas públicas
│   ├── shared/                 # Logo, Tailwind compilado e assets compartilhados
│   ├── src/                    # Componentes React modulares em evolução
│   └── tests/                  # Testes de interface
├── modules/                    # Módulos auxiliares legados integrados ao runtime
├── scripts/                    # Validação, segurança, migração e operação
├── services/                   # Cache e storage compartilhados
├── workers/                    # Processos e jobs de domínio
├── .env.example                # Contrato de configuração sem credenciais
├── package.json                # Scripts e dependências
└── server.js                   # Composição e inicialização da aplicação
```

Dados locais como `database-multi.json`, `uploads/`, `storage/`, `backups/` e
`wa-sessions/` são criados ou mantidos fora do versionamento.

## Requisitos

- Node.js 20 ou superior.
- npm 10 ou superior.
- Chrome/Chromium para a integração local com WhatsApp.
- MongoDB e Redis são opcionais no desenvolvimento; existem fallbacks locais.
- Conta e credenciais próprias para integrações externas que você habilitar.

## Instalação

```bash
git clone URL_DO_SEU_REPOSITORIO zendoc
cd zendoc
npm ci
cp .env.example .env
```

No Windows PowerShell, use:

```powershell
Copy-Item .env.example .env
```

Preencha o `.env` local, valide a estrutura e inicie:

```bash
npm run check
npm test
npm run dev
```

A aplicação ficará disponível em `http://localhost:3000` por padrão.

## Configuração

As variáveis estão documentadas e agrupadas no arquivo
[`.env.example`](./.env.example). Os grupos principais são:

- aplicação e CORS;
- banco de dados;
- autenticação e criptografia;
- WhatsApp;
- IA;
- pagamentos;
- cache e armazenamento;
- backups e políticas de assinatura.

Nunca reutilize o mesmo valor em segredos diferentes. Consulte
[Configuração de ambiente](./docs/ENVIRONMENT.md) para gerar chaves seguras e
preparar desenvolvimento ou produção.

## Scripts úteis

| Comando | Finalidade |
|---|---|
| `npm run dev` | Inicia o servidor com recarga automática |
| `npm start` | Inicia o servidor Node |
| `npm run check` | Valida estrutura, sintaxe, assets e segredos |
| `npm test` | Executa todas as suítes automatizadas |
| `npm run test:frontend` | Executa testes da interface |
| `npm run test:backend` | Executa suítes do backend |
| `npm run test:coverage` | Gera o relatório de cobertura |
| `npm run build:css` | Recompila o Tailwind compartilhado |
| `npm run security:scan` | Executa verificações de segurança |
| `npm run check:secrets` | Procura padrões conhecidos de credenciais |
| `npm run migrate:mongo:dry` | Simula a migração JSON → MongoDB |

## Segurança e privacidade

- O repositório não deve conter `.env`, chaves privadas ou tokens.
- Dados de pacientes e clínicas nunca devem ser usados como fixtures públicas.
- Arquivos enviados são servidos por rotas controladas, não pela raiz do projeto.
- Logs devem usar identificadores técnicos e evitar dados pessoais.
- Segredos encontrados em histórico Git precisam ser rotacionados, mesmo após a remoção.

Leia [SECURITY.md](./SECURITY.md) antes de publicar ou implantar.

## Deploy

O fluxo recomendado usa Node.js 20, proxy HTTPS, processo gerenciado e serviços
externos configurados por variáveis de ambiente. O passo a passo está em
[Deploy](./docs/DEPLOY.md).

Antes de uma publicação:

```bash
npm ci
npm run check
npm test
npm run build:css
```

## Documentação

- [Arquitetura](./docs/ARCHITECTURE.md)
- [Variáveis de ambiente](./docs/ENVIRONMENT.md)
- [Deploy](./docs/DEPLOY.md)
- [Segurança](./SECURITY.md)
- [Backup e restauração](./docs/BACKUP_RESTORE.md)
- [LGPD](./docs/lgpd.md)
- [Texto para apresentação no GitHub](./docs/GITHUB_DESCRIPTION.md)
- [Modelo de publicação no LinkedIn](./docs/LINKEDIN_POST.md)
- [Como contribuir](./CONTRIBUTING.md)

## Licença

Este repositório está marcado como `UNLICENSED`. A publicação no GitHub não concede
automaticamente direito de uso, cópia ou distribuição. Adicione uma licença explícita
antes de aceitar contribuições externas ou liberar o uso do código.
