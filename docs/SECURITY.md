# segurança

## Resumo
- Middleware de autenticação e escopo de clínica centralizado.
- Rate limiting em login e middleware global.
- MFA opcional e logs de auditoria.
- Chaves JWT obrigatórias em produção.

## variáveis de ambiente
- `SECURITY_REQUIRE_RSA_KEYS=true`
- `JWT_PRIVATE_KEY` / `JWT_PUBLIC_KEY`
- `SECURITY_LOGIN_RATE_LIMIT=30`
- `CORS_ALLOWED_ORIGINS`

## Boas práticas
- Rotacionar segredos e revisar acessos trimestralmente.
- Habilitar MFA para roles críticas.
- Auditar alertas de segurança semanalmente.



