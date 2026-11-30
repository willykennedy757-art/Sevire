# Atualização aditiva — proprietário configurável do MiraDM

## Nova variável

`MIRADM_ADMIN_USERNAME` (opcional): nome de usuário de uma conta MiraFriends existente que poderá abrir o MiraDM com escopo `owner`.

## Segurança e funcionamento

- A pessoa precisa autenticar-se normalmente no MiraFriends; a senha continua validada pelo hash já armazenado no banco.
- Não existe senha mestra nem senha da conta armazenada em variável de ambiente.
- A elevação ocorre somente no JWT temporário `miradm_session`, com validade de 8 horas e escopo restrito às rotas administrativas permitidas.
- O campo `role` persistido em `mf_users` não é atualizado. O cargo no MiraFriends permanece inalterado.
- O token temporário só recebe a elevação se o nome de usuário ainda corresponder à variável configurada.
- Remover/alterar a variável impede novas sessões elevadas; tokens já emitidos expiram em até 8 horas.

## Deploy

1. Faça backup normal do deploy conforme seu procedimento.
2. Atualize o código do servidor existente com os arquivos deste pacote.
3. Cadastre `MIRADM_ADMIN_USERNAME` nas Environment Variables da hospedagem, com o username exato.
4. Não altere `DATABASE_URL`, `JWT_SECRET`, banco de dados ou API keys existentes.
5. Reinicie/republique o serviço.
6. Faça login no MiraFriends com a conta configurada e teste a abertura do MiraDM.

## Compatibilidade

A API continua identificada como `3.0.0`; a mudança é aditiva e não requer migração SQL.
