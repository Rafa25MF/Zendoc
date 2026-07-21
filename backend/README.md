# Backend

Novas funcionalidades devem preferir `backend/src/modules/<dominio>` com a seguinte
estrutura quando aplicável:

```text
controllers/  # adapta HTTP para casos de uso
models/       # schemas e persistência
routes/       # definição de endpoints e middlewares
services/     # regras de negócio
tests/        # testes unitários e de integração
index.js      # composição pública do módulo
```

Regras obrigatórias:

- tenant sempre derivado da sessão validada;
- autorização aplicada no backend;
- dados sensíveis ausentes de logs;
- validação de entrada antes do service;
- testes para fluxos críticos e falhas esperadas.

