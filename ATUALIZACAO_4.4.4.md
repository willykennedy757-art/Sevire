# Complemento 4.4.4 — abertura direta da Central MiraDM

- A abertura do MiraDM é iniciada silenciosamente pelo MiraFriends usando a sessão já autenticada do usuário.
- Eliminados o endpoint de ticket, os códigos temporários de uso único, a tabela e a limpeza de tickets.
- O servidor revalida usuário ativo e cargo da equipe antes de emitir uma sessão administrativa temporária de 8 horas.
- O JWT do MiraDM é exclusivo para rotas `/api/admin/*` e consultas mínimas de sessão/perfil; não acessa feed, mensagens, chamadas ou realtime.
- As rotas de administração continuam protegidas por cargo e auditoria. Contas comuns não recebem acesso.
- A versão pública da API continua `3.0.0`; não há nova migração de banco para esta alteração.
