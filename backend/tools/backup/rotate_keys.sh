#!/usr/bin/env bash
set -euo pipefail
if [[ "${1:-}" != "--yes" && "${1:-}" != "--dry-run" ]]; then
  echo "Esta acao pode recriptografar todos os backups. Rode com --yes para confirmar ou --dry-run." >&2
  exit 1
fi
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LOG_PATH="${BACKUP_LOG_PATH:-/var/log/zendoc_backup.log}"
node "$SCRIPT_DIR/rotate.js" "$@" >> "$LOG_PATH" 2>&1


