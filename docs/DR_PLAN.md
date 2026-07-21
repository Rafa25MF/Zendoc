# Plano de Recuperação de Desastres

## Objetivos
- RTO: 4 horas
- RPO: 24 horas

## Procedimento
1. Acionar backup mais recente.
2. Restaurar banco via `restore_mongo.sh`.
3. Validar `/healthz` e `/readyz`.



