#!/usr/bin/env bash
set -euo pipefail

node --check server.js
node --check backend/src/modules/funnel/fileSearch/service.js
node --check backend/src/modules/funnel/services/funnelScheduler.service.js
echo "Lint OK"
