#!/usr/bin/env bash
set -euo pipefail

ARCHIVE="${1:-}"
if [ -z "$ARCHIVE" ]; then
  echo "Uso: scripts/restore_mongo.sh <backup.tar.gz>"
  exit 1
fi

MONGO_URI="${MONGO_URI:-mongodb://localhost:27017}"
DB_NAME="${DB_NAME:-zendoc}"

TMP_DIR=$(mktemp -d)
tar -xzf "$ARCHIVE" -C "$TMP_DIR"

RESTORE_DIR=$(find "$TMP_DIR" -maxdepth 1 -type d -name "${DB_NAME}_*" | head -n 1)
if [ -z "$RESTORE_DIR" ]; then
  echo "Backup inválido."
  exit 1
fi

mongorestore --uri="$MONGO_URI" --db="$DB_NAME" --drop "$RESTORE_DIR/$DB_NAME"
rm -rf "$TMP_DIR"

echo "Restore concluído."
