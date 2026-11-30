# MiraFriends Server 3.0.0 — atualização funcional aditiva

Mantém a API anunciada em `3.0.0` e a estrutura Node.js/PostgreSQL do servidor recebido.

## APIs e capacidades incluídas
- Autenticação por nome de usuário e senha; cadastro com usuário, senha e apelido. O e-mail não é usado como identificador de login.
- Feed, posts, reações, comentários, Stories com prazo fixo de 24 horas e vídeos.
- Edição/exclusão de posts e comentários com verificação de autoria/cargo.
- Solicitações para seguir perfis privados e aprovação/recusa.
- Mensagens, anexos privados de imagem/GIF/vídeo/áudio e edição/exclusão de mensagens.
- Backup JSON de conta via endpoints autenticados, importação transacional idempotente, com validação de titular. A criptografia AES-GCM do arquivo `.mirafriends` fica para o cliente/app.
- Presence heartbeat e sinalização WebRTC para voz/vídeo; a mídia WebRTC é ponto a ponto e depende de STUN/TURN.
- Web Push VAPID, subscriptions por aparelho, endpoint de teste e limpeza de endpoints inválidos.
- Denúncias sem duplicação por denunciador/alvo, revisão, suspensão temporária, banimento/desbanimento e histórico/auditoria.
- CRUD de contas oficiais, sessão delegada curta e auditoria das ações delegadas.
- Estatísticas de painel, jogos multiplayer, eventos, Kwamis, Miraculous e etiquetas oficiais.

## Migrações

`schema.sql` é idempotente para criação/adição. A migration manual `MIGRATION_3_0_0_FULL_FEATURES.sql` está sincronizada com as colunas de atualização dos comentários, Stories com expiração de 24 horas e etiquetas. Não contém `DROP`, `TRUNCATE` nem cria banco.

## Limites

Os testes automáticos incluídos verificam sintaxe e estrutura/rotas; não comprovam execução em PostgreSQL real, entrega Push em todos os aparelhos, áudio/vídeo WebRTC entre redes ou transcoding de mídia. O cliente ainda precisa das telas listadas em `APP_BACKLOG_4.2.md`.
