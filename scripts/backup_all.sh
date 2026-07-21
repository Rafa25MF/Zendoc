#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(pwd)"
DATE=$(date +%Y%m%d_%H%M%S)
BACKUP_DIR="${BACKUP_DIR:-./backups/full}"
STORAGE_DIR="${STORAGE_DIR:-./storage}"
UPLOADS_DIR="${UPLOADS_DIR:-./uploads}"
S3_BUCKET="${S3_BUCKET:-}"

mkdir -p "$BACKUP_DIR"

./scripts/backup_mongo.sh

ARCHIVE="$BACKUP_DIR/full_${DATE}.tar.gz"
tar -czf "$ARCHIVE" "$STORAGE_DIR" "$UPLOADS_DIR" "./database-multi.json" 2>/dev/null || true

if [ -n "$S3_BUCKET" ]; then
  if command -v aws >/dev/null 2>&1; then
    aws s3 cp "$ARCHIVE" "s3://$S3_BUCKET/$(basename "$ARCHIVE")"
  else
    echo "AWS CLI nao encontrado; backup S3 ignorado."
  fi
fi

echo "Backup completo: $ARCHIVE"
