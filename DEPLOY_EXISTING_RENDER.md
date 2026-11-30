# Atualização no Render existente — Server API 3.0.0

Este pacote atualiza o código do servidor já existente; não cria outro serviço e não troca a URL pública. A API continua anunciando `3.0.0` para preservar o contrato que os clientes atuais esperam.

## Preservar configurações

- Mantenha o serviço Render existente e a mesma branch/repositório conectado.
- Preserve sem alterações `DATABASE_URL` e `JWT_SECRET` existentes.
- Não crie outro banco e não altere segredos ou tokens ativos.
- Mantenha os outros parâmetros atuais do serviço, salvo se houver uma necessidade verificada. Se `CORS_ORIGINS` estiver definido, inclua as origens HTTPS do MiraFriends e da Central MiraDM (quando hospedada em endereço separado).

## Arquivos e migração

1. Faça um snapshot/backup do PostgreSQL e mantenha uma cópia do repositório atual.
2. Atualize o conteúdo do repositório do serviço com os arquivos deste diretório (`server.js`, `schema.sql`, `tests.js`, `package.json`, `README.md` e `.env.example`). Não publique um `.env` real ou segredos.
3. `npm install` continua sendo o Build Command e `npm start` continua sendo o Start Command.
4. O servidor executa `schema.sql` de forma idempotente durante a inicialização. A atualização acrescenta `mf_user_labels` sem apagar tabelas/registros existentes. Como alternativa operacional, o DBA pode aplicar `Database_Migrations/004_profile_labels.sql` antes do deploy.
5. Execute `npm run check` e `npm test` antes do commit.
6. Faça deploy no mesmo serviço Render.
7. Confirme `GET /health` e verifique que retorna `version: "3.0.0"` e `database_connected: true`.

Esta alteração de acesso do MiraDM não exige migração nova nem modifica tabelas, contas ou mensagens. O snapshot do PostgreSQL continua recomendado antes de atualizar o backend.

## Etiquetas oficiais

Após o deploy, entre no MiraDM com uma conta `owner` ou `admin`, abra a aba **Etiquetas** e atribua os distintivos. As ações passam pela rota autenticada no backend e ficam na tabela `mf_admin_audit`. Moderator/analyst podem consultar o painel, mas não gravar etiquetas. Os distintivos não atribuem cargos de segurança.

## O que ainda não foi validado em produção

Nenhum deploy foi feito por este ambiente. A instância Render/PostgreSQL não foi acessada; após publicar, teste a abertura da central com uma conta autorizada da equipe.


## Abertura direta do MiraDM

Não é necessário criar outro serviço Render, outro banco, alterar `DATABASE_URL` ou trocar `JWT_SECRET`. Não há migração específica para o fluxo de abertura. Depois do deploy, valide `GET /health` (deve continuar em `3.0.0`) e use o atalho **Central MiraDM** dentro do MiraFriends. A sessão autenticada é convertida silenciosamente em uma sessão administrativa limitada, sem ticket/código de uso único. Se o MiraDM estiver em outro domínio, configure `miradmAdminUrl` no MiraFriends e inclua as duas origens no `CORS_ORIGINS` do Render.
