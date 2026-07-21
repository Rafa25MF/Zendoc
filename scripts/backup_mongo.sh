#!/usr/bin/env bash
set -euo pipefail

DATE=$(date +%Y%m%d_%H%M%S)
BACKUP_DIR="${BACKUP_DIR:-./backups/mongo}"
MONGO_URI="${MONGO_URI:-mongodb://localhost:27017}"
DB_NAME="${DB_NAME:-zendoc}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"

mkdir -p "$BACKUP_DIR"

OUT="$BACKUP_DIR/${DB_NAME}_${DATE}"
mongodump --uri="$MONGO_URI" --db="$DB_NAME" --out="$OUT"
tar -czf "${OUT}.tar.gz" -C "$BACKUP_DIR" "$(basename "$OUT")"
rm -rf "$OUT"

find "$BACKUP_DIR" -name "${DB_NAME}_*.tar.gz" -mtime +"$RETENTION_DAYS" -delete

echo "Backup concluído: ${OUT}.tar.gz"
