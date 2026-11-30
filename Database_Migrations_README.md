# Migrações 3.0.0

`MIGRATION_3_0_0_FULL_FEATURES.sql` é aditiva/idempotente e acrescenta colunas, índices e tabelas necessárias às funcionalidades sociais e administrativas. Não contém `DROP` nem `TRUNCATE`.

O `server.js` executa `schema.sql` na inicialização. Antes de publicar alterações em produção, faça backup/snapshot do PostgreSQL e mantenha `DATABASE_URL` e `JWT_SECRET` atuais.

A abertura direta da Central MiraDM não exige nova tabela nem migração: o MiraFriends envia sua sessão autenticada ao endpoint protegido `/api/auth/miradm/session`; o servidor emite uma sessão administrativa temporária e limitada. O fluxo não usa tickets/códigos de uso único.
