# Página de Avaliações

Este documento descreve a nova página de **Avaliações**, endpoints, filtros e regras de acesso.

## Rotas principais

Base: `http://localhost:3000`

- `GET /api/reviews` lista avaliações (cursor-based)
- `GET /api/reviews/:id` detalhes
- `GET /api/reviews/summary` resumo agregado
- `GET /api/reviews/summary/:targetType/:targetId` resumo por destinatário (legado)
- `POST /api/reviews/:id/moderate` moderar item
- `POST /api/reviews/bulk-moderate` moderar em massa
- `DELETE /api/reviews/:id` soft delete
- `DELETE /api/reviews/:id/permanent` exclusão definitiva (chefe)
- `GET /api/reviews/export` export CSV

## Filtros (GET /api/reviews)

Parâmetros:

- `ratings=1,2,3` (multi)
- `status=published|hidden|flagged|pending|deleted`
- `verified=true|false`
- `target_type=dentista|funcionario`
- `target_id=<id>`
- `from=YYYY-MM-DD`
- `to=YYYY-MM-DD`
- `q=texto livre`
- `sort=recent|best|worst`
- `cursor=<base64url>`
- `limit=30`

Exemplo complexo:

```
GET /api/reviewsratings=1,2,3&status=flagged&from=2026-02-01&to=2026-03-01&target_type=dentista&target_id=den-1&sort=recent
```

## Moderação

`POST /api/reviews/:id/moderate`

Payload:

```
{ "action": "publish|hide|flag|delete|respond|reviewed", "note": "motivo" }
```

## Exportação CSV

`GET /api/reviews/exportratings=4,5&mask_names=true`

Parâmetros:

- `mask_names=true` mascara nomes
- `only_verified=true` exporta somente verificadas

## Acesso e permissões

- Chefe: acesso completo (list, export, moderação, exclusão).
- Secretaria: leitura e listagem; moderação não permitida.
- Dentista: leitura limitada aos dados filtrados (sem IP).

## Segurança e LGPD

- IP e device info só retornam para `super_admin`.
- Endpoints registram logs de auditoria e moderação.
- `anonymize` remove PII mantendo rating e histórico.

## Migração

Para adicionar campos de moderação no JSON:

```
node backend/scripts/migrations/addReviewModerationFields.js --dry-run
node backend/scripts/migrations/addReviewModerationFields.js
```

## Integração da página

A página de avaliações foi adicionada na SPA atual. Botão na sidebar: **Avaliações**.

### Requisitos

- Sessão com `Authorization: Bearer <token>`
- `tenantId` válido no querystring (o frontend já injeta)

