# Política de segurança

## Relato responsável

Não abra uma issue pública com vulnerabilidades, credenciais, dados de pacientes ou
detalhes que facilitem exploração. Use um canal privado definido pelo mantenedor do
repositório antes da publicação.

## Dados que nunca devem ser versionados

- arquivos `.env`;
- chaves privadas, tokens e senhas;
- bancos JSON ou dumps MongoDB;
- sessões do WhatsApp;
- uploads, documentos, imagens clínicas e backups;
- logs de produção.

Execute antes de cada push:

```bash
npm run check:secrets
npm run security:scan
```

## Credencial exposta

1. Revogue imediatamente no provedor.
2. Gere uma nova credencial com o menor privilégio necessário.
3. Atualize o cofre de segredos do ambiente.
4. Limpe o histórico Git quando aplicável.
5. Audite acessos ocorridos durante o período de exposição.

## Escopo regulatório

O software manipula potencialmente dados pessoais e de saúde. A configuração técnica
não substitui avaliação jurídica, política de retenção, contratos com operadores,
controle de acesso, resposta a incidentes e demais obrigações aplicáveis.

