#!/usr/bin/env bash
set -euo pipefail
ENC=$(openssl rand -base64 32)
HMAC=$(openssl rand -base64 32)
cat <<EOF
BACKUP_ENCRYPTION_KEY=$ENC
BACKUP_HMAC_KEY=$HMAC

Guarde as chaves offline (cofre/senha). Nao versionar em git.
EOF


