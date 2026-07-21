#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${BASE_URL:-${1:-}}"
TENANT_ID="${TENANT_ID:-${2:-}}"
TOKEN="${TOKEN:-${3:-}}"

if [[ -z "${BASE_URL}" || -z "${TENANT_ID}" ]]; then
  echo "Uso: BASE_URL=https://api.example.com TENANT_ID=123 TOKEN=... ./scripts/diagnose_clinic.sh"
  echo "Ou:  ./scripts/diagnose_clinic.sh https://api.example.com 123 TOKEN"
  exit 1
fi

TS="$(date +%Y%m%d_%H%M%S)"
OUT_DIR="diagnostics_${TENANT_ID}_${TS}"
mkdir -p "${OUT_DIR}"

AUTH_HEADER=()
if [[ -n "${TOKEN}" ]]; then
  AUTH_HEADER=(-H "Authorization: Bearer ${TOKEN}")
fi

echo "[diagnose] Coletando health checks..."
curl -sS "${BASE_URL}/healthz" > "${OUT_DIR}/healthz.json" || true
curl -sS "${BASE_URL}/api/health" > "${OUT_DIR}/api_health.json" || true

echo "[diagnose] Coletando tenant info..."
curl -sS -w "\nTIME_TOTAL:%{time_total}\n" \
  "${AUTH_HEADER[@]}" \
  -H "X-Tenant-ID: ${TENANT_ID}" \
  "${BASE_URL}/api/tenant/info?tenantId=${TENANT_ID}" > "${OUT_DIR}/tenant_info.txt" || true

echo "[diagnose] Coletando dashboard..."
curl -sS -w "\nTIME_TOTAL:%{time_total}\n" \
  "${AUTH_HEADER[@]}" \
  -H "X-Tenant-ID: ${TENANT_ID}" \
  "${BASE_URL}/api/dashboard?tenantId=${TENANT_ID}" > "${OUT_DIR}/dashboard.txt" || true

echo "[diagnose] Coletando subscription status..."
curl -sS -w "\nTIME_TOTAL:%{time_total}\n" \
  "${AUTH_HEADER[@]}" \
  "${BASE_URL}/api/subscription/status" > "${OUT_DIR}/subscription_status.txt" || true

echo "[diagnose] Coletando WhatsApp status..."
curl -sS -w "\nTIME_TOTAL:%{time_total}\n" \
  "${AUTH_HEADER[@]}" \
  -H "X-Tenant-ID: ${TENANT_ID}" \
  "${BASE_URL}/api/whatsapp/status" > "${OUT_DIR}/whatsapp_status.txt" || true

echo "[diagnose] Coletando logs locais (se existirem)..."
if [[ -f "server-run.out" ]]; then
  tail -n 200 server-run.out > "${OUT_DIR}/server-run.out.tail" || true
fi
if [[ -f "server-run.err" ]]; then
  tail -n 200 server-run.err > "${OUT_DIR}/server-run.err.tail" || true
fi
if [[ -d "logs" ]]; then
  cp -R logs "${OUT_DIR}/logs" || true
fi

echo "[diagnose] Gerando pacote zip..."
if command -v zip >/dev/null 2>&1; then
  zip -r "${OUT_DIR}.zip" "${OUT_DIR}" >/dev/null
  echo "[diagnose] Pacote pronto: ${OUT_DIR}.zip"
else
  tar -czf "${OUT_DIR}.tar.gz" "${OUT_DIR}"
  echo "[diagnose] zip nao encontrado, gerado: ${OUT_DIR}.tar.gz"
fi
