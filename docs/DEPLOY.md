# Deploy

## Checklist mínimo

```bash
npm ci
npm run check
npm test
npm run build:css
```

O deploy deve ser interrompido se qualquer comando falhar.

## Infraestrutura recomendada

- Node.js 20 LTS;
- MongoDB gerenciado;
- Redis para cache e Socket.IO em múltiplas instâncias;
- armazenamento S3 para documentos;
- proxy reverso com HTTPS;
- processo web gerenciado por PM2 ou pela plataforma;
- worker separado para jobs pesados quando necessário.

## Inicialização com PM2

Depois de fornecer as variáveis por um cofre de segredos:

```bash
npm ci --omit=dev
npm run build:css
npm run start:prod
```

## Verificações após o deploy

1. `GET /healthz` retorna `200`.
2. Landing page, login e assets carregam sem erros 404/CSP.
3. Login respeita tenant e perfil.
4. Upload e download de um arquivo de teste funcionam.
5. Checkout de sandbox é criado e o webhook atualiza o cadastro.
6. Uma sessão de WhatsApp de teste gera QR e muda para `ready`.
7. Logs não contêm tokens, senhas, CPF/CNPJ ou conteúdo clínico.
8. O backup é criado e restaurado em ambiente isolado.

## Rollback

- Preserve o artefato ou commit anterior.
- Faça backup antes de qualquer migração.
- Migrações destrutivas precisam de procedimento próprio de rollback testado.
- Nunca restaure produção sobre produção sem validar o backup em ambiente isolado.

