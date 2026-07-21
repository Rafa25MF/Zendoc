# Backup Automático Zendoc (Local/VPS)

## Objetivo

Implementar backup seguro, rápido e auditável para MongoDB + arquivos locais, sem UI para clínica.

## Caminhos

- Scripts: `backend/tools/backup`
- Wrappers backend: `backend/backup`
- Modelo de dados: `backend/src/modules/backup/models/Backup.model.js`
- Exemplos operacionais:
  - `docs/examples/zendoc-backup.service`
  - `docs/examples/zendoc-backup.logrotate`

## Variáveis de ambiente obrigatórias

- `BACKUP_BASE_PATH` (ex.: `/backups`)
- `BACKUP_TMP_PATH` (ex.: `/tmp/backup_work`)
- `BACKUP_ENCRYPTION_KEY` (32 bytes base64/hex)
- `BACKUP_HMAC_KEY` (32 bytes base64/hex)
- `MONGO_URI`
- `MAX_CONCURRENT_BACKUPS` (default `1`)
- `RETENTION_DAILY` (default `7`)
- `RETENTION_WEEKLY` (default `4`)
- `RETENTION_MONTHLY` (default `12`)

Adicionais:
- `BACKUP_INCLUDE_PATHS` (default: `storage,uploads`)
- `BACKUP_LOG_PATH` (default: `/var/log/zendoc_backup.log`)
- `BACKUP_HISTORY_PATH` (default: `/var/log/backup_history.json`)
- `BACKUP_MIN_DISK_FREE_PERCENT` (default: `15`)
- `BACKUP_ARCHIVE_GRACE_HOURS` (default: `24`)
- `BACKUP_PENDING_DELETE_DAYS` (default: `90`)
- `FORCE_CLINIC_BACKUP_DELETION` (default: `false`)
- `OFFSITE_SSH_TARGET` (opcional)

## Gerar chaves AES/HMAC

```bash
openssl rand -base64 32
openssl rand -base64 32
```

Ou:

```bash
bash backend/tools/backup/generate_keys.sh
```

## Scripts principais

- `backup.sh [daily|weekly|monthly] [--dry-run] [--verbose]`
- `verify_backup.sh <backup.enc>`
- `restore.sh --backup <backup.enc> --target <dir> [--preview] [--restore-db] [--force]`
- `prune_backups.sh`
- `rotate_keys.sh --dry-run | --yes`
- `test_restore.sh`
- `offsite.sh <backup.enc> [user@host:/dest]`
- `backup_status.sh [N]`
- `prune_pending_deletions.sh`

## Fluxo do backup diário

1. Lock com `flock` (evita concorrência).
2. Export DB via `mongodump --archive --gzip` (fallback JSON se indisponível).
3. Snapshot de arquivos com `rsync --link-dest` (incremental por hardlink).
4. Gera `metadata.json` com checksums SHA256.
5. Compacta (`tar.gz`).
6. Criptografa com AES-256-GCM (`.enc`).
7. Calcula HMAC-SHA256 e salva digest diário.
8. Registra histórico + auditoria local.
9. Executa prune de retenção.

Estrutura de armazenamento:

```text
/backups
  /daily
  /weekly
  /monthly
  /<clinica_id>/daily
  /pending_deletion/<clinica_id>
  /archive_pruned
  /digests
```

## Verificação e integridade

`verify_backup.sh` valida:
- HMAC do arquivo
- decrypt AES-GCM
- `metadata.json`
- checksums internos

Falhas críticas retornam exit code != 0.

## Restore seguro

### Preview

```bash
bash backend/tools/backup/restore.sh --backup /backups/daily/backup-20260309-020000.enc --preview
```

### Restore em pasta alvo

```bash
bash backend/tools/backup/restore.sh --backup /backups/daily/backup-20260309-020000.enc --target /tmp/restore-test
```

### Restore DB (perigoso)

```bash
bash backend/tools/backup/restore.sh --backup /backups/daily/backup-20260309-020000.enc --restore-db --force
```

## Exclusão de clínica e backups

Handler: `backend/tools/backup/clinic_delete_handler.js`

Fluxo:
- Remove backups da clínica (move para `trash`) exceto o mais recente.
- Último backup vira `pending_deletion` por 90 dias (`deletion_at`).
- `prune_pending_deletions.sh` remove definitivamente quando vencido.
- Em `development`, não apaga fisicamente por padrão (só com `FORCE_CLINIC_BACKUP_DELETION=true`).
- Ação auditada em `audit_logs` com `clinic_delete_backups`.

Auditoria:
- `clinic_delete_backups`
- `backup_delete`
- `backup_keep_pending_deletion`
- `backup_pruned`

## Cron (VPS)

```cron
0 2 * * * /opt/zendoc/backend/tools/backup/backup.sh daily >> /var/log/zendoc_backup.log 2>&1
0 3 * * 0 /opt/zendoc/backend/tools/backup/backup.sh weekly >> /var/log/zendoc_backup.log 2>&1
0 4 1 * * /opt/zendoc/backend/tools/backup/backup.sh monthly >> /var/log/zendoc_backup.log 2>&1
30 3 * * * /opt/zendoc/backend/tools/backup/prune_pending_deletions.sh >> /var/log/zendoc_backup.log 2>&1
```

## PM2/systemd

PM2:

```bash
pm2 start backend/tools/backup/ecosystem.backup.config.js
```

systemd:
- usar `docs/examples/zendoc-backup.service`

logrotate:
- usar `docs/examples/zendoc-backup.logrotate`

## Offsite opcional (desabilitado por padrão)

Configure `OFFSITE_SSH_TARGET=user@host:/path` e rode:

```bash
bash backend/tools/backup/offsite.sh /backups/daily/backup-xxxx.enc
```

Transfere apenas `.enc` e tenta validar digest remoto.

## Disaster recovery (resumo)

1. Selecionar backup válido (`verify_backup.sh`).
2. Fazer `restore.sh --preview`.
3. Restaurar para pasta temporária.
4. Validar conteúdo.
5. Se necessário, restaurar banco com `--restore-db --force` em janela de manutenção.

## Segurança

- Nunca salvar chaves em disco no repositório.
- Backups fora da pasta pública.
- Sem endpoint público para download de backup.
- Falha criptográfica sempre retorna erro não-zero.




