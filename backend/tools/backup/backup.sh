#!/usr/bin/env bash
set -euo pipefail

TYPE="${1:-daily}"
shift || true
EXTRA_ARGS="$*"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LOG_PATH="${BACKUP_LOG_PATH:-/var/log/zendoc_backup.log}"
LOCK_FILE="${BACKUP_LOCK_FILE:-/tmp/zendoc_backup.lock}"
MAX_CONCURRENT="${MAX_CONCURRENT_BACKUPS:-1}"

mkdir -p "$(dirname "$LOG_PATH")"

exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  echo "$(date -Iseconds) [ERROR] backup lock ocupado" >> "$LOG_PATH"
  exit 1
fi

echo "$(date -Iseconds) [INFO] backup.sh start type=$TYPE" >> "$LOG_PATH"
set +e
node "$SCRIPT_DIR/runBackup.js" "$TYPE" $EXTRA_ARGS >> "$LOG_PATH" 2>&1
EXIT_CODE=$?
set -e
echo "$(date -Iseconds) [INFO] backup.sh finish code=$EXIT_CODE" >> "$LOG_PATH"
exit $EXIT_CODE


