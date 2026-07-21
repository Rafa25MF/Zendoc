#!/usr/bin/env bash
set -euo pipefail

OUT_DIR="${1:-.}"
mkdir -p "$OUT_DIR"

openssl genrsa -out "$OUT_DIR/jwt_private.pem" 2048
openssl rsa -in "$OUT_DIR/jwt_private.pem" -pubout -out "$OUT_DIR/jwt_public.pem"

echo "Chaves geradas:"
echo " - $OUT_DIR/jwt_private.pem"
echo " - $OUT_DIR/jwt_public.pem"
