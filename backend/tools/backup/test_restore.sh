#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LOG_PATH="${BACKUP_LOG_PATH:-/var/log/zendoc_backup.log}"
node "$SCRIPT_DIR/test_restore.js" "$@" >> "$LOG_PATH" 2>&1


