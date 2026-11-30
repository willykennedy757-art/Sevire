# MiraFriends Server API 3.0.0 — revisão 4.3

Este é o servidor existente 3.0.0 com complementos. A versão HTTP permanece `3.0.0`; não crie outro serviço nem outro banco.

## Implementação incluída nesta revisão

- Backup API autenticada, limite de dados, associação por backup_ref, idempotência e snapshot de seguidores recebidos. O cliente ainda precisa cifrar/desfazer cifra do arquivo `.mirafriends`.
- Denúncias com limite, deduplicação por reporter/alvo e lock transacional; revisão de validade e contagem de pessoas diferentes em denúncias contra a conta e publicações dela; quatro ou mais suspende temporariamente por 24h, reversível ao revisar e retirar validade.
- Contas oficiais com criação, edição, soft-delete/desativação, reativação segura e sessão delegada de 8h; ações sociais via sessão delegada são auditadas.
- Stories com expiração lógica a 24h e limpeza periódica; Stories vencidos não aparecem nas rotas de listagem.
- Rotas de editar/excluir posts/comentários com validação de propriedade e cargo.
- Mídia com validação de assinatura, allowlist e limites; avatar/banner aceitam imagem/GIF/vídeo. Vídeo de perfil/banner é transcodificado para MP4 sem áudio, limitado a 15s, com FFmpeg.
- MiraDM: imagem/GIF/vídeo/áudio privado, edição/exclusão por API, histórico, Socket.IO e eventos de digitação independentes de presença.
- Chamadas: sinalização WebRTC, respostas serializadas por transação, chamadas perdidas, sala Socket.IO validada, STUN e configuração TURN externa.
- Presença online por Socket.IO e heartbeat, sem confundir com estado “digitando”.
- Web Push por VAPID, armazenamento de subscriptions, teste, limpeza de endpoint 404/410, envio para mensagens, seguir/pedido, curtida, comentário, Stories, eventos, chamadas e punições administrativas.
- Rate limits específicos para autenticação, backup, denúncias e operações Push.
- Notificação persistida/enviada em modo best-effort para não converter uma ação social já realizada em resposta de erro quando o gateway de Push falhar.

## Segurança e banco

- Não há migração destrutiva: sem `DROP`, `TRUNCATE` ou recriação do banco.
- `DATABASE_URL` e `JWT_SECRET` são lidos do ambiente e não aparecem nos pacotes de clientes.
- Migração aditiva em `MIGRATION_3_0_0_FULL_FEATURES.sql` e `schema.sql`.
- Verifique CORS para os domínios finais do AppMint/PWA e configure VAPID, TURN e FFmpeg conforme o recurso usado.

## FFmpeg

`ffmpeg-static` é dependência opcional. Se não puder ser instalado pelo Render, configure `FFMPEG_PATH` com o caminho do binário. Sem FFmpeg, o endpoint responde 503 ao tentar subir vídeo de avatar/banner em vez de armazenar vídeo com áudio.

## Testes

- `npm run check` valida sintaxe Node.
- `npm test` inclui verificações estáticas e um teste local com FFmpeg/ffprobe que gera um vídeo com áudio e confirma que a saída de perfil contém vídeo e **não** contém faixa de áudio.
- Estes testes não conectam ao PostgreSQL de produção nem simulam entrega Push/ICE entre aparelhos.
