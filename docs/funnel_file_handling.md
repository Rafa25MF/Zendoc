# Funil: Arquivos, IA e Agendamentos

Este documento descreve as rotas e o fluxo do módulo de funil para envio de arquivos, controle de IA e consentimento.

## variáveis de ambiente
- `FUNNEL_ENABLE_GEMINI=true|false`
- `GEMINI_API_KEY`
- `FUNNEL_WHATSAPP_PROVIDER=whatsapp-webjs|twilio`
- `FUNNEL_RESUME_HOURS=24`
- `FUNNEL_MAX_RESUME_ATTEMPTS=3`
- `FUNNEL_ENABLE_FILE_TEXT_EXTRACT=true|false`

## Endpoints principais
- `POST /api/funnel/schedule-send`
  - Payload: `{ patient_id, file_id, scheduled_at, generate_by_ai, message_template, send_now }`
- `GET /api/funnel/scheduledpatient_id=...`
- `DELETE /api/funnel/scheduled/:id`
- `POST /api/funnel/files/search`
  - Payload: `{ query, for_ai: true }`
- `POST /api/funnel/consent`
  - Payload: `{ patient_id, file_id, consent_type }`
- `POST /api/funnel/anonymize/:patientId`
- `GET /api/funnel/prompts/clinic`
- `PUT /api/funnel/prompts/clinic`
- `POST /api/funnel/prompts/preview`
- `PUT /api/funnel/settings/ai-file-access`

## Fluxo de consentimento
1. Antes de enviar arquivos com dados sensiveis, o painel deve coletar consentimento.
2. Registrar consentimento em `POST /api/funnel/consent`.
3. O envio agendado valida o consentimento e bloqueia caso ausente.

## IA e arquivos
1. A clinica habilita IA globalmente em `PUT /api/funnel/settings/ai-file-access`.
2. Cada arquivo precisa de `permitir_acesso_ia=true` para ser lido pela IA.
3. A busca por arquivo usa nome/metadata e, opcionalmente, leitura de conteudo quando `FUNNEL_ENABLE_FILE_TEXT_EXTRACT=true`.

## Agendamento e envio
- Agendamentos ficam em `tenantData.funnelScheduledSends`.
- O processamento roda via `runOperationalJobs` no servidor.
- O worker `workers/funnel_worker.js` pode ser usado separadamente em ambiente de job.

## Observability
- Acessos a arquivos por IA sao registrados em `fileAccessLogs`.
- Auditoria adicional via modulo `audit`.




