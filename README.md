# MiraFriends Server — API 3.0.0

Backend compartilhado para MiraFriends Revolution e MiraDM. Projeto Node.js/Express/PostgreSQL com Socket.IO. Todos os arquivos do servidor ficam na raiz do pacote, sem subpastas.

## Requisitos

- Node.js 20 ou superior.
- PostgreSQL acessível pela variável `DATABASE_URL`.
- Segredo JWT já utilizado pelo serviço atual em `JWT_SECRET`.

## Variáveis necessárias no Render

O serviço precisa destas duas variáveis:

- `DATABASE_URL`: mantenha exatamente a conexão PostgreSQL já usada pelo serviço MiraFriends atual.
- `JWT_SECRET`: mantenha exatamente o segredo JWT que já está configurado no serviço atual. Não gere outro para esta atualização, pois isso invalidaria os tokens/sessões existentes.

O Render injeta `PORT` automaticamente. `NODE_ENV=production` é recomendado, mas não é necessário criar uma nova variável se já estiver configurada.

As demais variáveis do `.env.example` são opcionais (CORS, pool, push/VAPID, TURN e URL pública). Não adicione valores vazios como se fossem obrigatórios.

## Configuração de execução

- Build command: `npm install`
- Start command: `npm start`
- Root directory: raiz do repositório/serviço (vazio, se os arquivos estiverem na raiz).
- A versão publicada continua `3.0.0`.

## Banco de dados e migração

`schema.sql` usa criação idempotente de tabelas, índices e colunas adicionais (`CREATE ... IF NOT EXISTS` / `ADD COLUMN IF NOT EXISTS`). Não contém `DROP`, `TRUNCATE` nem recriação do banco. Também associa mensagens diretas antigas a registros de conversa sem remover o conteúdo das mensagens.

**Mesmo sendo aditivo, o script altera o esquema e cria associações novas. Antes de atualizar o serviço de produção, faça um backup/snapshot do PostgreSQL e confira se o esquema real corresponde ao backend 3.0.0 atualmente publicado.** O banco de produção não foi acessado nem modificado durante a preparação deste pacote; portanto, a compatibilidade final com cada tabela existente ainda precisa ser validada no ambiente do Render.

O servidor executa `schema.sql` na inicialização e semeia os 19 Miraculous oficiais com `ON CONFLICT DO NOTHING`. O schema acrescenta suporte opcional a respostas de comentários (`parent_id`) e identifica o Miraculous que falou nos encontros de Kwamis, sem remover os registros antigos. Ele não cria um novo serviço Render e não precisa de outro banco.

## Integração

- Autenticação usa o mesmo formato scrypt/JWT adotado pelo backend 3.0.0 existente; mantenha o valor atual de `JWT_SECRET`.
- MiraFriends e MiraDM compartilham `/api/auth/login`, `/api/me`, `/api/users/search`, `/api/messages/conversations` e o mesmo modelo de mensagens.
- As rotas `/api/portadores` e `PATCH /api/me/miraculous` atendem o seletor atual do MiraFriends.
- O mapeamento converte os 19 slugs em português usados no app para os identificadores internos em inglês do catálogo.
- As rotas de administração usadas pelo painel MiraDM verificam o cargo da conta e registram ações administrativas.

## Recursos do backend

Autenticação, perfis, seguidores, feed/publicações, reações/comentários, vídeos, MiraStorys, mídia, conversas privadas, anexos de mensagens, notificações, push opt-in, presença, sinalização WebRTC para chamadas, Kwami com respostas determinísticas salvas, Miraculous personalizados, eventos, catálogo e salas do MiraGames, com regras no servidor para as seis modalidades multiplayer que o cliente atual chama por slug: MiraMangos, Quiz dos Kwamis, Memória Miraculous, Portal dos Enigmas, Corrida dos Kwamis e Caça aos Fragmentos; inclui convites, placar e rotas administrativas.

A versão atual do cliente contém três jogos offline e seis modalidades multiplayer reconhecidas pelo código do hub online. Este backend implementa estado e validação de ações para essas seis modalidades. A exigência de pelo menos 20 jogos distintos ainda depende de uma ampliação real do cliente e não pode ser satisfeita apenas com endpoints de servidor. A sinalização de chamada usa WebRTC: o backend não transporta o áudio/vídeo diretamente.

## Verificações

- `npm run check`: sintaxe JavaScript.
- `npm test`: verificações estáticas de versão, rotas, 19 slugs e caráter não destrutivo do SQL.

Esses testes não substituem um teste de integração com um PostgreSQL de homologação e contas de teste. Nenhuma chamada mutável foi feita contra o banco de produção.


## Patch multiportadores (API continua 3.0.0)

O painel administrativo agora adiciona um portador à joia sem desativar os portadores que já pertencem a ela. Cada usuário continua associado a uma única joia ativa por vez. A opção `user_id: null` limpa todas as associações ativas daquele Miraculous. A tabela já comportava vários usuários por joia (`UNIQUE(miraculous_id,user_id)`), então esta correção não precisa de migration nem alteração no schema.

Consulte `DEPLOY_EXISTING_RENDER.md` para aplicar o patch ao serviço Render já existente, sem criar outro serviço e sem migrations. O patch não foi implantado automaticamente.

## Atualização 4.1 — etiquetas oficiais de perfil (API continua 3.0.0)

Esta revisão acrescenta `mf_user_labels` e os endpoints protegidos:

- `GET /api/admin/profile-labels` — catálogo de etiquetas para a equipe.
- `PATCH /api/admin/users/:id/labels` — atribui/remover etiquetas a um perfil (owner/admin).

Chaves permitidas: `app_admin` (ADM do app), `influencer` (Influencer), `famous` (Famoso) e `app_creator` (Criador do app). Uma conta pode ter várias etiquetas. As ações são registradas em `mf_admin_audit`. Os distintivos não concedem cargos, permissões ou acesso por si mesmos. A etiqueta ADM do app exige que o perfil-alvo tenha cargo administrativo; Criador do app exige owner/creator ou `creator_badge`.

Os endpoints de perfil, busca, sugestões, feed e login incluem metadados das etiquetas atribuídas. O servidor preserva `API_VERSION = 3.0.0`, `package.json` version `3.0.0`, autenticação e contrato já publicado.

O servidor executa `schema.sql` na inicialização; a nova tabela é criada com `IF NOT EXISTS`. A migration independente está em `Database_Migrations/004_profile_labels.sql`. Faça snapshot do PostgreSQL antes de publicar a atualização. Preserve exatamente `DATABASE_URL` e `JWT_SECRET` já configurados no Render.


## Atualização 3.0.0 completa

Consulte `ATUALIZACAO_3.0.0.md` para a lista de rotas/serviços e `MIGRATION_3_0_0_FULL_FEATURES.sql` para a migration aditiva do banco existente. Preserve `DATABASE_URL` e `JWT_SECRET`. Configure VAPID para Web Push e TURN para conectividade WebRTC em redes restritivas.

## Abertura direta do MiraDM (API 3.0.0)

O usuário entra apenas no MiraFriends. Ao tocar em **Central MiraDM**, o app chama `POST /api/auth/miradm/session` usando a sessão já autenticada no cabeçalho `Authorization`. O servidor revalida a conta ativa e o cargo da equipe e retorna um JWT temporário de 8 horas com escopo exclusivo `miradm-admin`.

Não existe ticket, código de uso único, campo de código ou tela de login no MiraDM. O token de sessão é transmitido silenciosamente no fragmento da URL e removido da barra de endereço imediatamente pelo painel. O JWT administrativo é guardado apenas em `sessionStorage` na aba do MiraDM; o token completo do MiraFriends não é copiado nem reutilizado diretamente.

A sessão administrativa só aceita `/api/admin/*` e consultas mínimas de sessão/perfil; não pode acessar feed, mensagens, chamadas ou realtime. Cada rota administrativa continua verificando `owner`, `admin`, `moderator`, `analyst` ou `creator`, conforme a permissão da operação. A criação de contas oficiais exige `owner`/`admin` e confirmação da senha do MiraFriends naquela operação; as outras seções não solicitam login adicional. Não há nova migração de banco.


## Proprietário configurável do MiraDM

Opcionalmente, configure `MIRADM_ADMIN_USERNAME` nas variáveis de ambiente da hospedagem com o nome de usuário exato de uma conta MiraFriends existente. Essa conta continua fazendo login normalmente no MiraFriends; a senha é validada pelo mecanismo de autenticação já existente e **não** deve ser duplicada em variável de ambiente. Ao solicitar uma sessão MiraDM, o servidor concede `owner` somente ao token temporário e restrito do MiraDM (8 horas). O cargo persistido em `mf_users` não é alterado, e a conta não ganha permissões de owner no MiraFriends. Remova a variável para revogar novas concessões; sessões já emitidas expiram em até 8 horas.

Não configure `MIRADM_ADMIN_PASSWORD`: armazenar a senha real da conta em texto claro no servidor é desnecessário e inseguro. Não altere `JWT_SECRET`, `DATABASE_URL` nem qualquer segredo existente para habilitar esse recurso.
