# Configuração de ambiente

## Preparação

Copie `.env.example` para `.env`. O `.env` local é ignorado pelo Git e não deve ser
compartilhado em issues, commits, capturas de tela ou mensagens.

```bash
cp .env.example .env
```

## Geração de segredos

Gere um valor diferente para cada variável sensível. Exemplo com Node.js:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

Para chaves RSA usadas em JWT:

```bash
npm run security:generate-rsa
```

## Ambientes

### Desenvolvimento

- `NODE_ENV=development`
- `APP_BASE_URL=http://localhost:3000`
- `REQUIRE_HTTPS=false`
- MongoDB e Redis podem ficar vazios para usar os fallbacks.
- Use apenas credenciais de sandbox nas integrações.

### Produção

- `NODE_ENV=production`
- `APP_BASE_URL` deve usar HTTPS e domínio estável.
- Configure `CORS_ALLOWED_ORIGINS` explicitamente.
- Use MongoDB persistente, backup externo e Redis quando houver mais de uma instância.
- Mantenha todos os switches `DISABLE_*` como `false`.
- Use um gerenciador de segredos da plataforma, não um `.env` dentro da imagem.

## Pagamentos

Configure token, webhook secret e IDs de produtos do mesmo ambiente. A URL pública do
webhook deve terminar em `/api/webhook/abacatepay`. Após trocar qualquer chave, reinicie
o processo e valide a integração em sandbox.

## Rotação

Se uma credencial já apareceu em um commit ou log público, removê-la do arquivo não é
suficiente. Revogue-a no provedor, gere outra e, se necessário, limpe o histórico Git.

