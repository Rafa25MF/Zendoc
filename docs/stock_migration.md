# Migração do Estoque

## Objetivo
Preparar as clínicas existentes para o módulo de estoque, criando coleções locais e o estoque padrão.

## Script
`node backend/scripts/migrations/initStockCollections.js`

## O que o script faz
- Garante arrays de estoque no `database-multi.json`.
- Cria local padrão de estoque se não existir.
- Não remove dados existentes.

## Dry run
`DRY_RUN=true node backend/scripts/migrations/initStockCollections.js`

## Reversão
O script não é destrutivo. Para reverter:
- Remova manualmente as chaves `stock*` do tenant no JSON.
