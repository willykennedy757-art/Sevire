# Relatório de entrega — MiraFriends Server API 3.0.0

## Escopo desta entrega

Esta entrega contém somente o backend compartilhado para MiraFriends Revolution e MiraDM. A versão pública da API permanece `3.0.0`, e o pacote mantém todos os arquivos do servidor diretamente na raiz do ZIP, sem diretórios internos.

## Compatibilidade implementada a partir dos projetos analisados

- Autenticação compartilhada e compatível com o formato de token atual; o nome de armazenamento de token utilizado pelos clientes continua sendo atendido pela API existente.
- Cadastro, login, leitura e atualização de perfil.
- Seleção e consulta dos 19 Miraculous oficiais, com conversão dos slugs em português usados no cliente para os identificadores internos.
- Miraculous personalizados e diretório de portadores.
- Feed, publicações, reações, comentários e respostas a comentários.
- Perfis, busca, seguidores e regras de visibilidade pública, para seguidores e privada.
- MiraStorys com expiração automática; vídeos e mídia armazenados no banco.
- Conversas privadas, mensagens, anexos de imagem, histórico, contagem de não lidas e notificações.
- Conversas individuais de Kwami e encontros de Kwamis entre dois participantes. As respostas são locais/guiadas; não existe integração generativa de IA.
- Presença, configuração de tempo real, Socket.IO e sinalização WebRTC para chamadas Miraculous.
- Eventos comunitários e presença de participantes.
- Salas multiplayer, convites e placar. Foram implementadas regras de servidor para as seis modalidades multiplayer identificadas no código atual: MiraMangos, Quiz dos Kwamis, Memória Miraculous, Portal dos Enigmas, Corrida dos Kwamis e Caça aos Fragmentos.
- Rotas administrativas efetivamente chamadas pelo painel do MiraDM, com autorização por cargo e auditoria.

## Preservação de dados

- O `schema.sql` utiliza criação de tabelas/índices e adição de colunas com `IF NOT EXISTS`.
- Não há comandos `DROP`, `TRUNCATE` ou recriação do banco.
- Conversas são associadas a mensagens diretas antigas sem excluir o conteúdo das mensagens.
- A limpeza automática só remove MiraStorys já expiradas há mais de sete dias, respeitando o requisito de conteúdo temporário.
- Nenhum banco de produção foi conectado, modificado ou migrado durante esta preparação. Portanto, não é possível afirmar que o esquema real do Render já foi validado contra todas as alterações deste pacote.

**Antes de publicar:** faça backup/snapshot do PostgreSQL e confira o esquema de produção. Não remova nem substitua o serviço, o banco, `DATABASE_URL` ou `JWT_SECRET`.

## Testes realmente executados

- `node --check server.js`: passou.
- `node --check tests.js`: passou.
- `npm test`: passou com 58 verificações estáticas de rotas, 19 Miraculous, seis modalidades multiplayer, versão `3.0.0`, estruturas aditivas e ausência de comandos SQL destrutivos.
- Verificação do código-fonte dos dois projetos para mapear as rotas utilizadas pelo MiraFriends 3.6.1 e MiraDM 2.0.0.

## Testes não executados / limitações

- A instalação das dependências via npm não foi concluída porque o ambiente não conseguiu resolver `registry.npmjs.org` (`EAI_AGAIN`). Por isso não foi possível iniciar localmente o servidor com todas as dependências instaladas.
- Não foi realizado teste HTTP autenticado com banco PostgreSQL de homologação.
- Não foi realizado teste de integração no Render, pois esta entrega não possui acesso autenticado para alterar o serviço ou o repositório GitHub.
- Nenhuma publicação, atualização do Render ou push ao GitHub foi executado.
- O projeto Android/iOS e a interface dos aplicativos não fazem parte deste ZIP.
- O cliente atualmente analisado contém três jogos offline e reconhece seis modalidades online. A meta de 20 jogos realmente diferentes e jogáveis exige também uma atualização real do cliente; não pode ser declarada concluída apenas com o servidor.
- A chamada usa sinalização WebRTC; o backend não retransmite diretamente áudio/vídeo.

## Variáveis obrigatórias no Render

Mantenha somente os valores já cadastrados:

- `DATABASE_URL`: conservar exatamente a URL do banco PostgreSQL atual.
- `JWT_SECRET`: conservar exatamente o segredo JWT atual. Não gerar outro, pois isso invalidaria tokens/sessões existentes.

O Render fornece `PORT` automaticamente. Não é necessário criar outra variável obrigatória para esta versão. `NODE_ENV`, `PG_POOL_MAX`, `TRUST_PROXY`, CORS e VAPID são configurações opcionais ou já presentes no serviço.

## Comandos esperados no Render

- Build command: `npm install`
- Start command: `npm start`
- Root directory: raiz do repositório/serviço.


## Patch de compatibilidade multiportadores

- Removida a instrução administrativa que desativava todos os outros usuários associados à mesma joia.
- Atribuir uma conta agora só desativa associações anteriores dessa mesma conta a outras joias, e preserva todos os demais portadores da joia escolhida.
- A ação administrativa sem `user_id` continua sendo uma limpeza explícita de todos os portadores daquela joia e agora sincroniza o campo legado em `mf_users`.
- Nenhuma migration, tabela, coluna, endpoint de cliente ou versão de API foi alterada. A API permanece `3.0.0`.


## Estado da implantação

Os arquivos são um patch preparado e testado estaticamente. Nenhuma alteração foi publicada no Render neste ambiente. A implantação deve ocorrer no mesmo serviço e repositório já conectado, conforme `DEPLOY_EXISTING_RENDER.md`.


## Patch 4.1.0 — etiquetas oficiais de perfil

- Adicionada a tabela aditiva `mf_user_labels` com chave composta por usuário/etiqueta, referência a quem atribuiu e timestamp.
- Adicionados catálogo e endpoint de atribuição/remover com autenticação `owner/admin`, validação de chave e elegibilidade de distintivos administrativos/criador.
- As alterações de etiquetas e a auditoria gravam na mesma transação PostgreSQL.
- O catálogo é retornado em `/api/admin/profile-labels`; dados de etiqueta são anexados às rotas de perfil, busca, sugestões, feed, login e painel administrativo.
- Versão pública da API, pacote e segredo JWT permanecem preservados em `3.0.0`.
- Verificações automatizadas continuam estáticas; banco de produção e deploy Render não foram acessados.


## Complemento 4.4.4 — MiraDM sem código de acesso

- Removidos endpoint de ticket, tabela de tickets e rotina de limpeza.
- Adicionado endpoint autenticado que deriva uma sessão temporária de escopo administrativo a partir da sessão já existente no MiraFriends.
- A sessão administrativa continua limitada às rotas de administração e não acessa mensagens, feed, chamadas ou realtime.
- Não foi adicionada migração de banco.
- Testes estáticos atualizados para rejeitar regressões que reintroduzam tickets/códigos.
