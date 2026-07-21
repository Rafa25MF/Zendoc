#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LOG_PATH="${BACKUP_LOG_PATH:-/var/log/zendoc_backup.log}"
BACKUP_FILE="${1:-}"
TARGET="${2:-${OFFSITE_SSH_TARGET:-}}"
if [[ -z "$BACKUP_FILE" ]]; then
  echo "Uso: offsite.sh <backup.enc> [user@host:/dest]" >&2
  exit 1
fi
node "$SCRIPT_DIR/offsite.js" "$BACKUP_FILE" "$TARGET" >> "$LOG_PATH" 2>&1


