# Matriz de recursos do backend 3.0.0

| Área | Suporte no backend | Observações |
|---|---|---|
| Cadastro/login | Sim | Username + password; apelido no cadastro; não autentica por e-mail |
| Backup | API sim | Cliente ainda precisa AES-GCM, arquivo `.mirafriends` e tela de restauração |
| Follow privado | Sim | Pedido e resposta autenticados |
| Denúncias | Sim | Quatro denunciantes distintos com denúncias validadas podem gerar suspensão de 24h; sempre reversível por revisão |
| Contas oficiais | API sim | CRUD/soft disable, reativação e sessão delegada auditada; painel de seleção ainda pendente |
| Stories | Sim | Expiração de 24h; cleanup periódico posterior |
| Posts/comentários | Sim | Edição/exclusão com verificação de autoria/cargo |
| Avatar/banner | Sim, com FFmpeg | Imagem/GIF/vídeo; vídeo transcodificado sem áudio; 15s máximo |
| Mensagens | Sim | Texto, imagem, GIF, vídeo e áudio; edição/exclusão e Socket.IO backend |
| Chamadas | Sinalização sim | WebRTC mídia é client-to-client; voz e vídeo dependem de cliente e TURN externo |
| Presença | Sim | Socket online/offline + heartbeat; typing é evento separado |
| Push | Sim, VAPID | Requer chaves e permissão explícita do usuário; sem OnePush |
| Etiquetas | Sim | ADM do app, Influencer, Famoso e Criador do app; auditadas |

“Suporte no backend” não significa que a interface do cliente esteja pronta nem que o recurso foi testado em produção.
