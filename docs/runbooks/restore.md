# Runbook de Restore

1. Pausar aplicação.
2. Executar `scripts/restore_mongo.sh <arquivo.tar.gz>`.
3. Validar `/healthz` e `/readyz`.
4. Reativar aplicação.



