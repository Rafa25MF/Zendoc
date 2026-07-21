# MongoDB Hardening

## autenticação
```
security:
  authorization: enabled
```

## Usuário da aplicação
```
use admin
db.createUser({ user: "app_user", pwd: "senha_forte", roles: [{ role: "readWrite", db: "zendoc" }] })
```

## TLS
Habilitar TLS e restringir o firewall apenas para servidores da aplicação.

## Índices recomendados
```
db.reviews.createIndex({ clinic_id: 1, created_at: -1 })
db.patients.createIndex({ clinic_id: 1, created_at: -1 })
db.files.createIndex({ clinic_id: 1, created_at: -1 })
db.appointments.createIndex({ clinic_id: 1, created_at: -1 })
db.tokens.createIndex({ expires_at: 1 }, { expireAfterSeconds: 0 })
```



