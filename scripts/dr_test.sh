#!/usr/bin/env bash
set -euo pipefail

echo "Executando teste de DR em staging (simulado)."
echo "1) Backup atual"
./scripts/backup_mongo.sh
echo "2) Restaurar backup mais recente"
LATEST=$(ls -t backups/mongo/*.tar.gz 2>/dev/null | head -n 1 || true)
if [ -z "$LATEST" ]; then
  echo "Nenhum backup encontrado."
  exit 1
fi
./scripts/restore_mongo.sh "$LATEST"
echo "Teste DR concluído."
