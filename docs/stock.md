# Módulo de Estoque

## Visão geral
O módulo de estoque adiciona controle de produtos, lotes, movimentações e pedidos de compra com suporte a multi-tenant (clinic_id). Ele foi pensado para funcionar em ambiente local (fallback em JSON) e pode ser evoluído para persistência em MongoDB sem quebrar a operação atual.

## Recursos principais
- Cadastro de produtos com SKU, custo, preço e ponto de reposição.
- Multi-localização (estoques/filiais).
- Lotes com validade e regras FIFO/FEFO.
- Movimentos: entrada, saída, ajustes, transferência e recebimento de PO.
- Alertas: estoque baixo e validade próxima.
- Importação CSV para carga inicial.

## Endpoints principais
- `GET /api/stock/products`
- `POST /api/stock/products`
- `PUT /api/stock/products/:id`
- `GET /api/stock/products/:id/stock-levels`
- `GET /api/stock/locations`
- `POST /api/stock/locations`
- `PUT /api/stock/locations/:id`
- `GET /api/stock/lots`
- `GET /api/stock/movements`
- `POST /api/stock/movements`
- `POST /api/stock/transfer`
- `GET /api/stock/suppliers`
- `POST /api/stock/suppliers`
- `GET /api/stock/purchase-orders`
- `POST /api/stock/purchase-orders`
- `GET /api/stock/purchase-orders/:id`
- `POST /api/stock/receive-po/:poId`
- `POST /api/stock/audit/start`
- `POST /api/stock/audit/:id/close`
- `POST /api/stock/import-csv`
- `GET /api/stock/reports/value`
- `GET /api/stock/reports/below-threshold`
- `GET /api/stock/reports/expiry`
- `GET /api/stock/reports/turnover`
- `GET /api/stock/reports/reorder-suggestions`

## Permissões
- **Chefe/Admin/Estoquista**: CRUD completo e ajustes.
- **Dentista/Secretária**: leitura e relatórios.

## Import CSV
Campos suportados (linha 1 = cabeçalho):
`sku,name,category,unit,cost,price,reorder_point,safety_stock,barcode,initial_stock,location_id`

## Workers e alertas
- `node workers/stock_worker.js`
- Executa alertas diários de estoque baixo e validade próxima.

## Feature flags / ENV
- `STOCK_DEFAULT_VALUATION=avg|fifo|fefo`
- `STOCK_ALERT_DAYS=30`
- `STOCK_LOT_TRACKING=true`
- `STOCK_DEFAULT_LOCATION=Estoque Principal`
- `MULTI_TENANT_DB_PATH=database-multi.json`

## Notas de segurança
- Todas as rotas exigem tenant e roles válidos.
- Logs de auditoria são gerados via `auditService`.
