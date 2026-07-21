# Gestor de Arquivos Inteligente

## Estrutura de pastas

```text
modules/
  file-manager/
    index.js
    models/
      fileDocumentModel.js
    repositories/
      fileMetadataRepository.js
    storage/
      localEncryptedStorage.js
    services/
      fileProcessingService.js
      fileAiIntegrationService.js
    middleware/
      fileSecurityMiddleware.js
    controllers/
      fileDocumentsController.js
docs/
  GESTOR_ARQUIVOS_INTELIGENTE.md
```

## Estrutura de banco (metadados)

Os arquivos não são salvos no banco. Apenas metadados em `tenantData.fileDocuments`:

- `id`
- `patientId`
- `tenantId`
- `fileType`
- `mimeType`
- `originalName`
- `hash`
- `size`
- `secureUrl`
- `uploadedAt`
- `categoria`
- `status` (`ativo | arquivado | excluido_logico`)
- `version`
- `versionGroupId`
- `storageKey`
- `thumbnailStorageKey`
- `permitir_acesso_ia` (espelho: `ia_autorizada`)
- `permitir_exibir_para_cliente` (espelho: `visivel_para_cliente`)
- `createdAt`
- `updatedAt`
- `archivedAt`
- `deletedAt`

Índices mantidos em `tenantData.fileDocumentIndexes`:

- `byPatient`
- `byCategory`
- `byDate`

Logs de acesso:

- `tenantData.fileAccessLogs[]`

## Camadas

- `storage`: criptografia AES-256 em repouso e persistência física.
- `repository`: leitura/escrita de metadados + indexação + paginação.
- `middleware`: HTTPS, autenticação, autorização por papel, signed URL.
- `services`: validação de MIME real, scanner básico, compressão/thumbnail, resumo para IA.
- `controller`: rotas REST, upload, listagem, permissões, soft delete, download assinado.

## segurança implementada

- Criptografia em repouso: AES-256-GCM (`localEncryptedStorage`).
- Trânsito: middleware `requireHttpsForFileRoutes`.
- URL temporária assinada: HMAC SHA-256 (`signDownloadToken`).
- Validação de MIME real por assinatura do arquivo (magic bytes).
- Limite de tamanho por upload (`FILE_MAX_SIZE_MB`, default 15MB).
- Scanner básico de conteúdo malicioso.
- Controle de acesso por papel: `admin`, `dentista`, `atendente`, `ia`.
- Log de acesso por ação (upload, download, toggle, archive, delete).

## Rotas principais

- `POST /api/patients/:patientId/documents/upload`
- `GET /api/patients/:patientId/documents`
- `PATCH /api/patients/:patientId/documents/:fileId/permissions`
- `PATCH /api/patients/:patientId/documents/:fileId/archive`
- `DELETE /api/patients/:patientId/documents/:fileId` (soft delete)
- `GET /api/patients/:patientId/documents/:fileId/signed-url`
- `GET /api/file-manager/download/:fileId`
- `GET /api/file-manager/thumbnail/:fileId`
- `GET /api/patients/:patientId/documents/access-logs`

## Integração com IA

Funções:

- `consultar_arquivos_para_ia(patientId)`:
  - retorna somente metadados com `permitir_acesso_ia = true`.
  - nunca expõe URL permanente.
  - nunca expõe hash.
- `resumir_documento_para_ia(fileId)`:
  - bloqueia se `permitir_acesso_ia = false`.
  - resumo textual para `text/plain`, `application/json`, `text/csv`.

Rotas protegidas:

- `GET /api/ai/files/query/:patientId`
- `GET /api/ai/files/summary/:fileId`

## Expansão futura

- OCR: adicionar serviço em `services/ocrService.js`.
- Análise de raio-x: adicionar pipeline em `services/radiologyService.js`.
- Geração de laudo por IA: adicionar orquestrador em `services/reportAiService.js`.



