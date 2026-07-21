#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LOG_PATH="${BACKUP_LOG_PATH:-/var/log/zendoc_backup.log}"
BACKUP_FILE="${1:-}"
if [[ -z "$BACKUP_FILE" ]]; then
  echo "Uso: verify_backup.sh <backup.enc> [--verbose]" >&2
  exit 1
fi
node "$SCRIPT_DIR/verify.js" "$BACKUP_FILE" "${2:-}" >> "$LOG_PATH" 2>&1


