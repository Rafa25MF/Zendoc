# LGPD, Consentimento e Isolamento por Clinica

## Escopo implementado

- Consentimento explicito para reviews com PII (`author_name`) no backend.
- Fluxo de solicitacao de remocao/anonimizacao de review.
- Soft-delete com retencao e job de purge.
- Auditoria central (`audit_logs`) e digest diario HMAC (`audit_digests`).
- Isolamento forte por `clinic_id` em rotas e consultas alteradas.

## Consentimento

### Regras

- Se `author_name` for enviado em `POST /api/reviews/submit`, `consent=true` e obrigatorio.
- Review anonima sem PII pode ser enviada com `consent=false`.
- Campos persistidos na review:
  - `consent`
  - `consent_at`
  - `consent_ip`
  - `consent_user_agent`

### Coleta no frontend

- `frontend/src/modules/reviews/pages/ReviewSubmitPage.jsx` possui checkbox LGPD.
- Sem consentimento, envio com nome e bloqueado pela UI e pelo backend.

## Direito de exclusao e anonimização

### Endpoints

- `POST /api/reviews/:id/request-removal`
  - Publico com prova (`token`) ou autenticado.
  - Cria ticket interno em `tenant.reviewRemovalRequests`.
- `DELETE /api/reviews/:id`
  - Somente chefe.
  - Soft-delete (`status=deleted`, `deleted_at`, `deleted_by`).
- `POST /api/reviews/:id/anonymize`
  - Somente chefe.
  - Remove PII (`author_name=''`, `anonymous=true`, `anonymized_at`, `anonymized_by`).
- `POST /api/reviews/:id/auto-anonymize`
  - Somente chefe (fluxo automatico suportado pelo backend).

### Retencao e purge

- Variavel: `REVIEW_SOFT_DELETE_RETENTION_DAYS` (padrao 30).
- Job: `backend/src/modules/reviews/jobs/pruneDeletedReviews.js`.

## Auditoria

### Modelo

- `backend/src/modules/audit/models/AuditLog.model.js`
- `backend/src/modules/audit/models/AuditDigest.model.js`

### Acoes auditadas

- `review_submitted`
- `review_deleted`
- `review_anonymized`
- `review_auto_anonymized`
- `review_removal_requested`
- `qrcode_generated`
- `qrcode_regenerated`
- `qrcode_used`
- `stars_display_toggled`

### Tamper-evidence minimo

- Digest HMAC-SHA256 diario com `AUDIT_HMAC_KEY`.
- Job helper: `backend/src/tools/audit/digestJob.js`.
- Endpoints admin:
  - `GET /api/admin/audit/digests`
  - `POST /api/admin/audit/digest`

## Isolamento por clinic_id

### Middleware

- `backend/src/middlewares/validateClinicAccess.js`
- `validateClinicAndRole` combinado para autorizacao por papel.

### Helper de query

- `backend/src/utils/tenantQuery.js`
  - `ensureClinicFilter`
  - `tenantQuery`
- Tentativas cross-clinic retornam `403`.

## Fluxo de solicitacao do paciente

1. Paciente envia review (token publico ou contexto da clinica).
2. Se quiser remover, chama `request-removal` com token.
3. Chefe analisa no painel e executa `anonymize` ou `delete`.
4. Acoes ficam auditadas em `audit_logs`.

## Hardening MongoDB (guia)

Mesmo com runtime atual em JSON multi-tenant, para deploy com MongoDB:

- Habilitar auth (`authorization: enabled`).
- Usuario dedicado com `readWrite` no DB da aplicacao.
- TLS obrigatorio no `MONGO_URI`.
- Indices recomendados:
  - `reviews(clinic_id, target_id, created_at)`
  - `reviewtokens(token_hash, expires_at)` com TTL
  - `auditlogs(clinic_id, created_at)`
- Ativar encryption at rest no provedor quando disponivel.

## Arquitetura opcional: DB por clinica

- Pros: isolamento maximo.
- Contras: custo operacional alto (pooling, migrao e observabilidade).
- Recomendacao atual: manter tenant por `clinic_id` e evoluir para connection factory apenas se necessario.

## Exclusao de clinica

Quando uma clinica for removida por fluxo administrativo, recomenda-se anonimizar/remover reviews de dados pessoais conforme politica interna, preservando udit_logs e udit_digests para rastreabilidade.




